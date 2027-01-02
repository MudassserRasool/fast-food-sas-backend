import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, PrismaClient } from '@prisma/client';
import {
  serializable,
  type TransactionContext,
} from '../../core/database/transaction-context';
import {
  StorageService,
  StorageVisibility,
} from '../../core/storage/storage.service';
import { cashDiscrepancy, waiterBalanceAfterSettlement } from './register.math';

type SqlClient = Prisma.TransactionClient;
type DbAmount = bigint | number | string;
type RegisterRow = {
  id: string;
  shop_id: string;
  name: string;
  is_active: boolean;
  created_at: Date;
  shift_id: string | null;
  cashier_id: string | null;
  shift_status: string | null;
  opening_cash_minor: DbAmount | null;
  expected_cash_minor: DbAmount | null;
};
type OpenShiftSummary = {
  id: string;
  cashierId: string;
  isOwnedByCaller: boolean;
  openingCashMinor: number;
  expectedCashMinor: number;
};
type RegisterSummary = {
  id: string;
  name: string;
  isActive: boolean;
  createdAt: Date;
  openShift: OpenShiftSummary | null;
};

export interface RegisterCashInput {
  shopId: string;
  shiftId: string;
  actorId: string;
  amountMinor: number;
  sourceReference: string;
  reason?: string;
}

@Injectable()
export class RegisterService {
  constructor(
    private readonly database: PrismaClient,
    private readonly storage: StorageService,
  ) {}

  private async audit(
    db: SqlClient,
    shopId: string,
    actorId: string,
    action: string,
    entityType: string,
    entityId: string,
    after: Record<string, unknown>,
  ) {
    const actors = await db.$queryRaw<Array<{ actor_type: 'user' | 'staff' }>>`
      SELECT actor_type FROM operational_actors
      WHERE id=${actorId}::uuid AND shop_id=${shopId}::uuid
    `;
    if (!actors[0])
      throw new NotFoundException('Operational actor was not found');
    await db.$executeRaw`
      INSERT INTO audit_logs (shop_id,actor_type,actor_id,action,entity_type,entity_id,after)
      VALUES (${shopId}::uuid,${actors[0].actor_type},${actorId}::uuid,${action},${entityType},${entityId}::uuid,${JSON.stringify(after)}::jsonb)
    `;
  }

  private async shiftExpected(db: SqlClient, shopId: string, shiftId: string) {
    const rows = await db.$queryRaw<Array<{ amount: DbAmount }>>`
      SELECT (s.opening_cash_minor + coalesce(sum(m.amount_minor) FILTER (WHERE m.kind<>'opening'),0))::bigint AS amount
      FROM cashier_shifts s
      LEFT JOIN cash_movements m ON m.shop_id=s.shop_id AND m.shift_id=s.id
      WHERE s.shop_id=${shopId}::uuid AND s.id=${shiftId}::uuid
      GROUP BY s.id,s.opening_cash_minor
    `;
    if (!rows[0]) throw new NotFoundException('Cashier shift was not found');
    return Number(rows[0].amount);
  }

  private async openShiftForCashier(
    db: SqlClient,
    shopId: string,
    shiftId: string,
    cashierId?: string,
  ) {
    const rows = await db.$queryRaw<
      Array<{
        id: string;
        register_id: string;
        cashier_id: string;
        status: string;
      }>
    >`
      SELECT id,register_id,cashier_id,status FROM cashier_shifts
      WHERE shop_id=${shopId}::uuid AND id=${shiftId}::uuid FOR UPDATE
    `;
    const shift = rows[0];
    if (!shift) throw new NotFoundException('Cashier shift was not found');
    if (shift.status !== 'open')
      throw new ConflictException('This cashier shift is closed');
    if (cashierId && shift.cashier_id !== cashierId)
      throw new ConflictException('This shift belongs to another cashier');
    return shift;
  }

  private async postCash(
    db: SqlClient,
    input: RegisterCashInput & {
      kind:
        | 'sale'
        | 'refund'
        | 'expense'
        | 'expense_recovery'
        | 'owner_deposit'
        | 'khata_collection'
        | 'waiter_settlement'
        | 'adjustment';
      direction: 'in' | 'out';
    },
  ) {
    if (!Number.isSafeInteger(input.amountMinor) || input.amountMinor <= 0)
      throw new BadRequestException(
        'Cash movement must be a positive whole number of paisa',
      );
    const source = input.sourceReference.trim();
    if (!source || source.length > 180)
      throw new BadRequestException('A cash movement reference is required');
    const shift = await this.openShiftForCashier(
      db,
      input.shopId,
      input.shiftId,
      input.actorId,
    );
    const amount =
      BigInt(input.amountMinor) * (input.direction === 'in' ? 1n : -1n);
    if (input.direction === 'out') {
      const expected = await this.shiftExpected(
        db,
        input.shopId,
        input.shiftId,
      );
      if (expected < input.amountMinor)
        throw new ConflictException(
          'The register does not have enough cash for this outflow',
        );
    }
    await db.$executeRaw`
      INSERT INTO cash_movements (shop_id,register_id,shift_id,kind,amount_minor,source_reference,actor_id,reason)
      VALUES (${input.shopId}::uuid,${shift.register_id}::uuid,${input.shiftId}::uuid,${input.kind},${amount},${source},${input.actorId}::uuid,${input.reason?.trim() || null})
      ON CONFLICT (shop_id,kind,source_reference) DO NOTHING
    `;
    const rows = await db.$queryRaw<
      Array<{ amount_minor: DbAmount; shift_id: string }>
    >`
      SELECT amount_minor,shift_id FROM cash_movements
      WHERE shop_id=${input.shopId}::uuid AND kind=${input.kind} AND source_reference=${source}
    `;
    if (
      !rows[0] ||
      rows[0].shift_id !== input.shiftId ||
      Number(rows[0].amount_minor) !== Number(amount)
    )
      throw new ConflictException(
        'This reference already has a different cash movement',
      );
  }

  async recordSaleCash(context: TransactionContext, input: RegisterCashInput) {
    return this.postCash(context.manager, {
      ...input,
      kind: 'sale',
      direction: 'in',
    });
  }

  async recordCashReceived(
    context: TransactionContext,
    input: RegisterCashInput & { kind: 'owner_deposit' | 'khata_collection' },
  ) {
    return this.postCash(context.manager, { ...input, direction: 'in' });
  }

  async recordKhataCashCollection(
    context: TransactionContext,
    input: RegisterCashInput,
  ) {
    return this.postCash(context.manager, {
      ...input,
      kind: 'khata_collection',
      direction: 'in',
    });
  }

  async recordCashRefund(
    context: TransactionContext,
    input: RegisterCashInput,
  ) {
    return this.postCash(context.manager, {
      ...input,
      kind: 'refund',
      direction: 'out',
    });
  }

  async recordWaiterCashCollected(
    context: TransactionContext,
    input: RegisterCashInput & {
      waiterId: string;
      collectorIsWaiter?: boolean;
    },
  ) {
    if (!Number.isSafeInteger(input.amountMinor) || input.amountMinor <= 0)
      throw new BadRequestException(
        'Waiter cash must be a positive whole number of paisa',
      );
    if (
      !input.sourceReference.trim() ||
      input.sourceReference.trim().length > 180
    )
      throw new BadRequestException('A waiter cash reference is required');
    const db = context.manager;
    const waiter = await db.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM operational_actors WHERE id=${input.waiterId}::uuid AND shop_id=${input.shopId}::uuid
    `;
    if (!waiter[0])
      throw new NotFoundException('Waiter was not found in this shop');
    if (input.collectorIsWaiter) {
      if (input.actorId !== input.waiterId)
        throw new ForbiddenException(
          'Only the assigned waiter can record waiter-held cash',
        );
      await this.openShiftForCashier(db, input.shopId, input.shiftId);
    } else {
      await this.openShiftForCashier(
        db,
        input.shopId,
        input.shiftId,
        input.actorId,
      );
    }
    await db.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`${input.shopId}:${input.waiterId}`},0))::text`;
    await db.$executeRaw`
      INSERT INTO waiter_cash_movements (shop_id,waiter_id,amount_minor,kind,source_reference,actor_id)
      VALUES (${input.shopId}::uuid,${input.waiterId}::uuid,${BigInt(input.amountMinor)},'cash_collected',${input.sourceReference},${input.actorId}::uuid)
      ON CONFLICT (shop_id,kind,source_reference) DO NOTHING
    `;
    const rows = await db.$queryRaw<
      Array<{ waiter_id: string; amount_minor: DbAmount }>
    >`
      SELECT waiter_id,amount_minor FROM waiter_cash_movements WHERE shop_id=${input.shopId}::uuid AND kind='cash_collected' AND source_reference=${input.sourceReference}
    `;
    if (
      !rows[0] ||
      rows[0].waiter_id !== input.waiterId ||
      Number(rows[0].amount_minor) !== input.amountMinor
    )
      throw new ConflictException(
        'This waiter collection reference was already used',
      );
  }

  listRegisters(shopId: string, actorId?: string) {
    return this.database.$queryRaw<RegisterRow[]>`
      SELECT r.id,r.shop_id,r.name,r.is_active,r.created_at,
        s.id AS shift_id,s.cashier_id,s.status AS shift_status,s.opening_cash_minor,
        CASE WHEN s.id IS NULL THEN NULL ELSE (
          SELECT (s.opening_cash_minor+coalesce(sum(m.amount_minor) FILTER (WHERE m.kind<>'opening'),0))::bigint
          FROM cash_movements m WHERE m.shop_id=s.shop_id AND m.shift_id=s.id
        ) END AS expected_cash_minor
      FROM cash_registers r
      LEFT JOIN cashier_shifts s ON s.shop_id=r.shop_id AND s.register_id=r.id AND s.status='open'
      WHERE r.shop_id=${shopId}::uuid
      ORDER BY r.is_active DESC,r.name ASC
    `.then((rows) =>
      rows.map((r) => ({
        id: r.id,
        name: r.name,
        isActive: r.is_active,
        createdAt: r.created_at,
        openShift: r.shift_id
          ? {
              id: r.shift_id,
              cashierId: r.cashier_id,
              isOwnedByCaller:
                actorId !== undefined && r.cashier_id === actorId,
              openingCashMinor: Number(r.opening_cash_minor),
              expectedCashMinor: Number(r.expected_cash_minor),
            }
          : null,
      })),
    );
  }

  async createRegister(
    shopId: string,
    actorId: string,
    name: string,
  ): Promise<RegisterSummary> {
    const clean = name.trim();
    if (!clean) throw new BadRequestException('Register name is required');
    try {
      return await serializable(this.database, async (db) => {
        const rows = await db.$queryRaw<
          Array<{
            id: string;
            name: string;
            is_active: boolean;
            created_at: Date;
          }>
        >`
          INSERT INTO cash_registers (shop_id,name,created_by) VALUES (${shopId}::uuid,${clean},${actorId}::uuid)
          RETURNING id,name,is_active,created_at
        `;
        const row = rows[0];
        await this.audit(
          db,
          shopId,
          actorId,
          'register.created',
          'cash_register',
          row.id,
          { name: row.name },
        );
        const openShift: OpenShiftSummary | null = null;
        return {
          id: row.id,
          name: row.name,
          isActive: row.is_active,
          createdAt: row.created_at,
          openShift,
        };
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      )
        throw new ConflictException('A register with this name already exists');
      throw error;
    }
  }

  async recordTableDepositInTransaction(input: {
    tx: Prisma.TransactionClient;
    shopId: string;
    sessionId: string;
    actorId: string;
    amountMinor: number;
    shiftId: string;
    idempotencyKey: string;
    waiterId?: string;
  }): Promise<{ registerEntryId: string | null; waiterMovementId?: string }> {
    const key = input.idempotencyKey.trim();
    if (!Number.isSafeInteger(input.amountMinor) || input.amountMinor <= 0)
      throw new BadRequestException(
        'Table deposit must be positive whole paisa',
      );
    if (!key || key.length > 100)
      throw new BadRequestException(
        'A table deposit idempotency key is required',
      );
    const sessions = await input.tx.$queryRaw<
      Array<{ id: string; waiter_actor_id: string | null }>
    >`
      SELECT id,waiter_actor_id FROM table_sessions
      WHERE shop_id=${input.shopId}::uuid AND id=${input.sessionId}::uuid AND state='open'
      FOR UPDATE
    `;
    if (!sessions[0]) throw new ConflictException('Table session is not open');
    if (input.waiterId && sessions[0].waiter_actor_id !== input.waiterId)
      throw new ForbiddenException(
        'Only the assigned waiter can hold this table deposit',
      );
    if (!input.waiterId || input.actorId !== input.waiterId)
      await this.openShiftForCashier(
        input.tx,
        input.shopId,
        input.shiftId,
        input.actorId,
      );
    const sourceReference = `table-deposit:${input.sessionId}:${key}`;
    const prior = await input.tx.$queryRaw<
      Array<{
        custody: 'register' | 'waiter';
        id: string;
        amount_minor: DbAmount;
        waiter_id: string | null;
      }>
    >`
      SELECT 'register'::text AS custody,id,amount_minor,NULL::uuid AS waiter_id
      FROM cash_movements WHERE shop_id=${input.shopId}::uuid
        AND kind='owner_deposit' AND source_reference=${sourceReference}
      UNION ALL
      SELECT 'waiter'::text AS custody,id,amount_minor,waiter_id
      FROM waiter_cash_movements WHERE shop_id=${input.shopId}::uuid
        AND kind='cash_collected' AND source_reference=${sourceReference}
    `;
    if (prior[0]) {
      const sameCustody = input.waiterId
        ? prior[0].custody === 'waiter' && prior[0].waiter_id === input.waiterId
        : prior[0].custody === 'register';
      if (!sameCustody || Number(prior[0].amount_minor) !== input.amountMinor)
        throw new ConflictException(
          'This table deposit key has different details',
        );
      return prior[0].custody === 'register'
        ? { registerEntryId: prior[0].id }
        : { registerEntryId: null, waiterMovementId: prior[0].id };
    }
    if (input.waiterId) {
      await this.recordWaiterCashCollected(
        { manager: input.tx },
        {
          shopId: input.shopId,
          shiftId: input.shiftId,
          actorId: input.actorId,
          waiterId: input.waiterId,
          amountMinor: input.amountMinor,
          sourceReference,
          reason: 'Pre-sale table deposit held by waiter',
          collectorIsWaiter: input.actorId === input.waiterId,
        },
      );
      const rows = await input.tx.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM waiter_cash_movements
        WHERE shop_id=${input.shopId}::uuid AND kind='cash_collected'
          AND source_reference=${sourceReference}
      `;
      if (!rows[0])
        throw new Error('Table deposit waiter movement was not recorded');
      return { registerEntryId: null, waiterMovementId: rows[0].id };
    }
    await this.recordCashReceived(
      { manager: input.tx },
      {
        shopId: input.shopId,
        shiftId: input.shiftId,
        actorId: input.actorId,
        amountMinor: input.amountMinor,
        sourceReference,
        kind: 'owner_deposit',
        reason: `Pre-sale table deposit ${input.sessionId}`,
      },
    );
    const rows = await input.tx.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM cash_movements
      WHERE shop_id=${input.shopId}::uuid AND kind='owner_deposit'
        AND source_reference=${sourceReference}
    `;
    if (!rows[0])
      throw new Error('Table deposit register movement was not recorded');
    return { registerEntryId: rows[0].id };
  }

  async recordTableDepositRefundInTransaction(input: {
    tx: Prisma.TransactionClient;
    shopId: string;
    sessionId: string;
    actorId: string;
    shiftId: string;
    depositReference: string;
    amountMinor: number;
    idempotencyKey: string;
  }): Promise<{ registerEntryId: string | null; waiterMovementId?: string }> {
    const key = input.idempotencyKey.trim();
    if (!Number.isSafeInteger(input.amountMinor) || input.amountMinor <= 0)
      throw new BadRequestException(
        'Table deposit refund must be positive whole paisa',
      );
    if (!key || key.length > 100)
      throw new BadRequestException(
        'A table deposit refund idempotency key is required',
      );
    const expectedDepositReference = `table-deposit:${input.sessionId}:`;
    if (!input.depositReference.startsWith(expectedDepositReference))
      throw new BadRequestException(
        'Deposit reference does not belong to this table session',
      );
    const sessions = await input.tx.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM table_sessions
      WHERE shop_id=${input.shopId}::uuid AND id=${input.sessionId}::uuid
      FOR UPDATE
    `;
    if (!sessions[0])
      throw new NotFoundException('Table session was not found');
    await this.openShiftForCashier(
      input.tx,
      input.shopId,
      input.shiftId,
      input.actorId,
    );
    const refundReference = `table-deposit-refund:${input.depositReference}:${key}`;
    const existingRefund = await input.tx.$queryRaw<
      Array<{ id: string; amount_minor: DbAmount; shift_id: string }>
    >`
      SELECT id,amount_minor,shift_id FROM cash_movements
      WHERE shop_id=${input.shopId}::uuid AND kind='refund'
        AND source_reference=${refundReference}
    `;
    if (existingRefund[0]) {
      if (Number(existingRefund[0].amount_minor) !== -input.amountMinor)
        throw new ConflictException(
          'This table refund key has different details',
        );
      return { registerEntryId: existingRefund[0].id };
    }
    const deposits = await input.tx.$queryRaw<
      Array<{ amount_minor: DbAmount; waiter_id: string | null }>
    >`
      SELECT amount_minor,NULL::uuid AS waiter_id FROM cash_movements
      WHERE shop_id=${input.shopId}::uuid AND kind='owner_deposit'
        AND source_reference=${input.depositReference}
      UNION ALL
      SELECT amount_minor,waiter_id FROM waiter_cash_movements
      WHERE shop_id=${input.shopId}::uuid AND kind='cash_collected'
        AND source_reference=${input.depositReference}
    `;
    const deposit = deposits[0];
    if (!deposit) throw new NotFoundException('Table deposit was not found');
    const refunded = await input.tx.$queryRaw<
      Array<{ amount_minor: DbAmount }>
    >`
      SELECT COALESCE(SUM(-amount_minor),0)::bigint AS amount_minor
      FROM cash_movements WHERE shop_id=${input.shopId}::uuid AND kind='refund'
        AND left(source_reference,length(${`table-deposit-refund:${input.depositReference}:`}))=${`table-deposit-refund:${input.depositReference}:`}
    `;
    if (
      Number(refunded[0]?.amount_minor ?? 0) + input.amountMinor >
      Number(deposit.amount_minor)
    )
      throw new BadRequestException(
        'Table deposit refund exceeds the unrefunded amount',
      );

    if (deposit.waiter_id) {
      const balance = await input.tx.$queryRaw<
        Array<{ amount_minor: DbAmount }>
      >`
        SELECT COALESCE(SUM(amount_minor),0)::bigint AS amount_minor
        FROM waiter_cash_movements WHERE shop_id=${input.shopId}::uuid
          AND waiter_id=${deposit.waiter_id}::uuid
      `;
      if (Number(balance[0]?.amount_minor ?? 0) < input.amountMinor)
        throw new ConflictException(
          'Waiter-held deposit must be settled before refund',
        );
      const waiterReference = `table-deposit-refund-waiter:${input.depositReference}:${key}`;
      await this.postCash(input.tx, {
        shopId: input.shopId,
        shiftId: input.shiftId,
        actorId: input.actorId,
        amountMinor: input.amountMinor,
        sourceReference: `table-deposit-refund-settlement:${input.depositReference}:${key}`,
        kind: 'waiter_settlement',
        direction: 'in',
        reason: 'Waiter-held table deposit returned to cashier for refund',
      });
      await input.tx.$executeRaw`
        INSERT INTO waiter_cash_movements (shop_id,waiter_id,amount_minor,kind,source_reference,shift_id,actor_id)
        VALUES (${input.shopId}::uuid,${deposit.waiter_id}::uuid,${-BigInt(input.amountMinor)},'cash_settlement',${waiterReference},${input.shiftId}::uuid,${input.actorId}::uuid)
      `;
      await this.recordCashRefund(
        { manager: input.tx },
        {
          shopId: input.shopId,
          shiftId: input.shiftId,
          actorId: input.actorId,
          amountMinor: input.amountMinor,
          sourceReference: refundReference,
          reason: 'Refund of waiter-held pre-sale table deposit',
        },
      );
      const rows = await input.tx.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM waiter_cash_movements
        WHERE shop_id=${input.shopId}::uuid AND kind='cash_settlement'
          AND source_reference=${waiterReference}
      `;
      const refundRows = await input.tx.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM cash_movements
        WHERE shop_id=${input.shopId}::uuid AND kind='refund'
          AND source_reference=${refundReference}
      `;
      return {
        registerEntryId: refundRows[0]?.id ?? null,
        waiterMovementId: rows[0]?.id,
      };
    }
    await this.recordCashRefund(
      { manager: input.tx },
      {
        shopId: input.shopId,
        shiftId: input.shiftId,
        actorId: input.actorId,
        amountMinor: input.amountMinor,
        sourceReference: refundReference,
        reason: 'Refund of pre-sale table deposit',
      },
    );
    const rows = await input.tx.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM cash_movements
      WHERE shop_id=${input.shopId}::uuid AND kind='refund'
        AND source_reference=${refundReference}
    `;
    return { registerEntryId: rows[0]?.id ?? null };
  }

  async updateRegister(
    shopId: string,
    actorId: string,
    registerId: string,
    input: { name?: string; isActive?: boolean },
  ) {
    if (input.name === undefined && input.isActive === undefined)
      throw new BadRequestException('Choose a register change');
    if (input.name !== undefined && !input.name.trim())
      throw new BadRequestException('Register name is required');
    const result = await serializable(this.database, async (db) => {
      if (input.isActive === false) {
        const open = await db.$queryRaw<Array<{ id: string }>>`
          SELECT id FROM cashier_shifts WHERE shop_id=${shopId}::uuid AND register_id=${registerId}::uuid AND status='open'
        `;
        if (open[0])
          throw new ConflictException(
            'Close or hand over this register before deactivating it',
          );
      }
      const rows = await db.$queryRaw<
        Array<{
          id: string;
          name: string;
          is_active: boolean;
          created_at: Date;
        }>
      >`
        UPDATE cash_registers SET name=coalesce(${input.name?.trim() ?? null},name), is_active=coalesce(${input.isActive ?? null},is_active),updated_at=now()
        WHERE shop_id=${shopId}::uuid AND id=${registerId}::uuid RETURNING id,name,is_active,created_at
      `;
      if (!rows[0]) throw new NotFoundException('Register was not found');
      await this.audit(
        db,
        shopId,
        actorId,
        'register.updated',
        'cash_register',
        registerId,
        { name: rows[0].name, isActive: rows[0].is_active },
      );
      return {
        id: rows[0].id,
        name: rows[0].name,
        isActive: rows[0].is_active,
        createdAt: rows[0].created_at,
      };
    });
    return result;
  }

  async openShift(
    shopId: string,
    actorId: string,
    registerId: string,
    input: { openingCashMinor: number; note?: string },
  ) {
    if (
      !Number.isSafeInteger(input.openingCashMinor) ||
      input.openingCashMinor < 0
    )
      throw new BadRequestException(
        'Opening cash must be a non-negative whole number of paisa',
      );
    return serializable(this.database, async (db) => {
      const registers = await db.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM cash_registers WHERE shop_id=${shopId}::uuid AND id=${registerId}::uuid AND is_active=true FOR UPDATE
      `;
      if (!registers[0])
        throw new NotFoundException('Active register was not found');
      const shifts = await db.$queryRaw<Array<{ id: string; opened_at: Date }>>`
        INSERT INTO cashier_shifts (shop_id,register_id,cashier_id,opening_cash_minor)
        VALUES (${shopId}::uuid,${registerId}::uuid,${actorId}::uuid,${BigInt(input.openingCashMinor)}) RETURNING id,opened_at
      `;
      if (input.openingCashMinor > 0) {
        await db.$executeRaw`
          INSERT INTO cash_movements (shop_id,register_id,shift_id,kind,amount_minor,source_reference,actor_id,reason)
          VALUES (${shopId}::uuid,${registerId}::uuid,${shifts[0].id}::uuid,'opening',${BigInt(input.openingCashMinor)},${`shift-opening:${shifts[0].id}`},${actorId}::uuid,${input.note?.trim() || null})
        `;
      }
      await this.audit(
        db,
        shopId,
        actorId,
        'register.shift_opened',
        'cashier_shift',
        shifts[0].id,
        { openingCashMinor: input.openingCashMinor },
      );
      return {
        id: shifts[0].id,
        registerId,
        cashierId: actorId,
        openedAt: shifts[0].opened_at,
        openingCashMinor: input.openingCashMinor,
        expectedCashMinor: input.openingCashMinor,
        status: 'open',
      };
    });
  }

  async closeShift(
    shopId: string,
    actorId: string,
    shiftId: string,
    input: { countedCashMinor: number; note: string },
  ) {
    return serializable(this.database, async (db) => {
      await this.openShiftForCashier(db, shopId, shiftId, actorId);
      const expected = await this.shiftExpected(db, shopId, shiftId);
      const discrepancy = cashDiscrepancy(input.countedCashMinor, expected);
      const rows = await db.$queryRaw<Array<{ closed_at: Date }>>`
        UPDATE cashier_shifts SET status='closed',closing_count_minor=${BigInt(input.countedCashMinor)},discrepancy_minor=${BigInt(discrepancy)},closing_note=${input.note.trim()},closed_at=now(),closed_by=${actorId}::uuid,review_status=${discrepancy === 0 ? 'not_required' : 'pending'},updated_at=now()
        WHERE shop_id=${shopId}::uuid AND id=${shiftId}::uuid AND status='open' RETURNING closed_at
      `;
      if (!rows[0])
        throw new ConflictException('This shift was already closed');
      await this.audit(
        db,
        shopId,
        actorId,
        'register.shift_closed',
        'cashier_shift',
        shiftId,
        {
          expectedCashMinor: expected,
          countedCashMinor: input.countedCashMinor,
          discrepancyMinor: discrepancy,
        },
      );
      return {
        shiftId,
        expectedCashMinor: expected,
        countedCashMinor: input.countedCashMinor,
        discrepancyMinor: discrepancy,
        reviewStatus: discrepancy === 0 ? 'not_required' : 'pending',
        closedAt: rows[0].closed_at,
      };
    });
  }

  async handover(
    shopId: string,
    actorId: string,
    shiftId: string,
    input: { countedCashMinor: number; note: string },
  ) {
    return serializable(this.database, async (db) => {
      const shift = await this.openShiftForCashier(
        db,
        shopId,
        shiftId,
        actorId,
      );
      const expected = await this.shiftExpected(db, shopId, shiftId);
      const discrepancy = cashDiscrepancy(input.countedCashMinor, expected);
      const closed = await db.$queryRaw<Array<{ id: string }>>`
        UPDATE cashier_shifts SET status='handover',closing_count_minor=${BigInt(input.countedCashMinor)},discrepancy_minor=${BigInt(discrepancy)},closing_note=${input.note.trim()},closed_at=now(),closed_by=${actorId}::uuid,review_status=${discrepancy === 0 ? 'not_required' : 'pending'},updated_at=now()
        WHERE shop_id=${shopId}::uuid AND id=${shiftId}::uuid AND status='open' RETURNING id
      `;
      if (!closed[0])
        throw new ConflictException('This shift was already closed');
      const rows = await db.$queryRaw<Array<{ id: string; created_at: Date }>>`
        INSERT INTO cash_handovers (shop_id,register_id,source_shift_id,source_cashier_id,sender_count_minor)
        VALUES (${shopId}::uuid,${shift.register_id}::uuid,${shiftId}::uuid,${actorId}::uuid,${BigInt(input.countedCashMinor)}) RETURNING id,created_at
      `;
      await this.audit(
        db,
        shopId,
        actorId,
        'register.handover_started',
        'cash_handover',
        rows[0].id,
        {
          expectedCashMinor: expected,
          senderCountMinor: input.countedCashMinor,
          discrepancyMinor: discrepancy,
        },
      );
      return {
        id: rows[0].id,
        registerId: shift.register_id,
        sourceShiftId: shiftId,
        senderCountMinor: input.countedCashMinor,
        expectedCashMinor: expected,
        discrepancyMinor: discrepancy,
        status: 'awaiting_receiver',
        createdAt: rows[0].created_at,
      };
    });
  }

  async receiveHandover(
    shopId: string,
    actorId: string,
    handoverId: string,
    receivedCashMinor: number,
  ) {
    return serializable(this.database, async (db) => {
      const handovers = await db.$queryRaw<
        Array<{
          id: string;
          register_id: string;
          source_shift_id: string;
          source_cashier_id: string;
          sender_count_minor: DbAmount;
          status: string;
        }>
      >`
        SELECT id,register_id,source_shift_id,source_cashier_id,sender_count_minor,status FROM cash_handovers
        WHERE shop_id=${shopId}::uuid AND id=${handoverId}::uuid FOR UPDATE
      `;
      const handover = handovers[0];
      if (!handover) throw new NotFoundException('Cash handover was not found');
      if (handover.status !== 'awaiting_receiver')
        throw new ConflictException(
          'This handover is no longer awaiting a count',
        );
      if (handover.source_cashier_id === actorId)
        throw new ConflictException(
          'The receiving cashier must record an independent count',
        );
      const regs = await db.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM cash_registers WHERE shop_id=${shopId}::uuid AND id=${handover.register_id}::uuid AND is_active=true FOR UPDATE
      `;
      if (!regs[0]) throw new ConflictException('This register is inactive');
      const shifts = await db.$queryRaw<Array<{ id: string; opened_at: Date }>>`
        INSERT INTO cashier_shifts (shop_id,register_id,cashier_id,opening_cash_minor)
        VALUES (${shopId}::uuid,${handover.register_id}::uuid,${actorId}::uuid,${BigInt(receivedCashMinor)}) RETURNING id,opened_at
      `;
      if (receivedCashMinor > 0) {
        await db.$executeRaw`
          INSERT INTO cash_movements (shop_id,register_id,shift_id,kind,amount_minor,source_reference,actor_id,reason)
          VALUES (${shopId}::uuid,${handover.register_id}::uuid,${shifts[0].id}::uuid,'opening',${BigInt(receivedCashMinor)},${`handover-opening:${handoverId}`},${actorId}::uuid,'Cash counted by receiving cashier')
        `;
      }
      const discrepancy =
        receivedCashMinor - Number(handover.sender_count_minor);
      await db.$executeRaw`
        UPDATE cash_handovers SET receiving_cashier_id=${actorId}::uuid,receiver_count_minor=${BigInt(receivedCashMinor)},destination_shift_id=${shifts[0].id}::uuid,discrepancy_minor=${BigInt(discrepancy)},status=${discrepancy === 0 ? 'resolved' : 'review'},received_at=now()
        WHERE shop_id=${shopId}::uuid AND id=${handoverId}::uuid
      `;
      await this.audit(
        db,
        shopId,
        actorId,
        'register.handover_received',
        'cash_handover',
        handoverId,
        {
          receiverCountMinor: receivedCashMinor,
          discrepancyMinor: discrepancy,
          destinationShiftId: shifts[0].id,
        },
      );
      return {
        handoverId,
        destinationShiftId: shifts[0].id,
        receiverCountMinor: receivedCashMinor,
        discrepancyMinor: discrepancy,
        status: discrepancy === 0 ? 'resolved' : 'review',
        openedAt: shifts[0].opened_at,
      };
    });
  }

  async listReconciliation(shopId: string, actorId?: string) {
    const [shifts, handovers, waiterHandovers, reviews] = await Promise.all([
      this.database.$queryRaw<
        Array<{
          id: string;
          register_name: string;
          cashier_id: string;
          opening_cash_minor: DbAmount;
          expected_cash_minor: DbAmount;
          closing_count_minor: DbAmount;
          discrepancy_minor: DbAmount;
          review_status: string;
          closed_at: Date;
        }>
      >`
        SELECT s.id,r.name AS register_name,s.cashier_id,s.opening_cash_minor,
          (s.opening_cash_minor+coalesce(sum(m.amount_minor) FILTER (WHERE m.kind<>'opening'),0))::bigint AS expected_cash_minor,
          s.closing_count_minor,s.discrepancy_minor,s.review_status,s.closed_at
        FROM cashier_shifts s JOIN cash_registers r ON r.id=s.register_id AND r.shop_id=s.shop_id
        LEFT JOIN cash_movements m ON m.shop_id=s.shop_id AND m.shift_id=s.id
        WHERE s.shop_id=${shopId}::uuid AND s.status IN ('closed','handover')
        GROUP BY s.id,r.name ORDER BY s.closed_at DESC LIMIT 100
      `,
      this.database.$queryRaw<
        Array<{
          id: string;
          register_name: string;
          source_cashier_id: string;
          sender_count_minor: DbAmount;
          receiver_count_minor: DbAmount | null;
          discrepancy_minor: DbAmount | null;
          status: string;
          created_at: Date;
          received_at: Date | null;
        }>
      >`
        SELECT h.id,r.name AS register_name,h.source_cashier_id,h.sender_count_minor,h.receiver_count_minor,h.discrepancy_minor,h.status,h.created_at,h.received_at
        FROM cash_handovers h JOIN cash_registers r ON r.id=h.register_id AND r.shop_id=h.shop_id
        WHERE h.shop_id=${shopId}::uuid ORDER BY h.created_at DESC LIMIT 100
      `,
      this.database.$queryRaw<
        Array<{
          id: string;
          waiter_id: string;
          declared_amount_minor: DbAmount;
          received_amount_minor: DbAmount | null;
          discrepancy_minor: DbAmount | null;
          status: string;
          initiated_by: string;
          created_at: Date;
        }>
      >`
        SELECT id,waiter_id,declared_amount_minor,received_amount_minor,discrepancy_minor,status,initiated_by,created_at
        FROM waiter_handovers WHERE shop_id=${shopId}::uuid ORDER BY created_at DESC LIMIT 100
      `,
      this.database.$queryRaw<
        Array<{
          entity_type: string;
          entity_id: string;
          resolution: string;
          actor_id: string;
          created_at: Date;
        }>
      >`
        SELECT entity_type,entity_id,resolution,actor_id,created_at FROM cash_reconciliation_reviews WHERE shop_id=${shopId}::uuid ORDER BY created_at DESC LIMIT 300
      `,
    ]);
    const reviewMap = new Map<
      string,
      Array<{ resolution: string; actorId: string; createdAt: Date }>
    >();
    for (const review of reviews) {
      const key = `${review.entity_type}:${review.entity_id}`;
      reviewMap.set(key, [
        ...(reviewMap.get(key) ?? []),
        {
          resolution: review.resolution,
          actorId: review.actor_id,
          createdAt: review.created_at,
        },
      ]);
    }
    return {
      shifts: shifts.map((s) => ({
        id: s.id,
        registerName: s.register_name,
        cashierId: s.cashier_id,
        openingCashMinor: Number(s.opening_cash_minor),
        expectedCashMinor: Number(s.expected_cash_minor),
        countedCashMinor: Number(s.closing_count_minor),
        discrepancyMinor: Number(s.discrepancy_minor),
        reviewStatus: s.review_status,
        closedAt: s.closed_at,
        reviews: reviewMap.get(`shift:${s.id}`) ?? [],
      })),
      handovers: handovers.map((h) => ({
        id: h.id,
        registerName: h.register_name,
        canReceive: actorId !== undefined && h.source_cashier_id !== actorId,
        senderCountMinor: Number(h.sender_count_minor),
        receiverCountMinor:
          h.receiver_count_minor === null
            ? null
            : Number(h.receiver_count_minor),
        discrepancyMinor:
          h.discrepancy_minor === null ? null : Number(h.discrepancy_minor),
        status: h.status,
        createdAt: h.created_at,
        receivedAt: h.received_at,
        reviews: reviewMap.get(`handover:${h.id}`) ?? [],
      })),
      waiterHandovers: waiterHandovers.map((h) => ({
        id: h.id,
        waiterId: h.waiter_id,
        canVerify: actorId !== undefined && h.initiated_by !== actorId,
        declaredAmountMinor: Number(h.declared_amount_minor),
        receivedAmountMinor:
          h.received_amount_minor === null
            ? null
            : Number(h.received_amount_minor),
        discrepancyMinor:
          h.discrepancy_minor === null ? null : Number(h.discrepancy_minor),
        status: h.status,
        createdAt: h.created_at,
        reviews: reviewMap.get(`waiter_handover:${h.id}`) ?? [],
      })),
    };
  }

  async reviewReconciliation(
    shopId: string,
    actorId: string,
    entityType: 'shift' | 'handover' | 'waiter_handover',
    entityId: string,
    resolution: string,
  ) {
    return serializable(this.database, async (db) => {
      if (entityType === 'shift') {
        const rows = await db.$queryRaw<
          Array<{ id: string; discrepancy_minor: DbAmount | null }>
        >`
          UPDATE cashier_shifts SET review_status='resolved',updated_at=now()
          WHERE shop_id=${shopId}::uuid AND id=${entityId}::uuid AND status IN ('closed','handover') AND review_status='pending'
          RETURNING id,discrepancy_minor
        `;
        if (!rows[0])
          throw new NotFoundException(
            'Unresolved cashier discrepancy was not found',
          );
      } else if (entityType === 'handover') {
        const rows = await db.$queryRaw<Array<{ id: string }>>`
          UPDATE cash_handovers SET status='resolved' WHERE shop_id=${shopId}::uuid AND id=${entityId}::uuid AND status='review' RETURNING id
        `;
        if (!rows[0])
          throw new NotFoundException('Unresolved cash handover was not found');
      } else {
        const rows = await db.$queryRaw<Array<{ id: string }>>`
          UPDATE waiter_handovers SET status='resolved' WHERE shop_id=${shopId}::uuid AND id=${entityId}::uuid AND status='review' RETURNING id
        `;
        if (!rows[0])
          throw new NotFoundException(
            'Unresolved waiter handover was not found',
          );
      }
      await db.$executeRaw`
        INSERT INTO cash_reconciliation_reviews (shop_id,entity_type,entity_id,actor_id,resolution)
        VALUES (${shopId}::uuid,${entityType},${entityId}::uuid,${actorId}::uuid,${resolution.trim()})
      `;
      return {
        entityType,
        entityId,
        status: 'resolved',
        resolution: resolution.trim(),
      };
    });
  }

  async listExpenseCategories(shopId: string) {
    const rows = await this.database.$queryRaw<
      Array<{
        id: string;
        name: string;
        funding_source: string;
        approval_required: boolean;
        max_amount_minor: DbAmount | null;
        is_active: boolean;
      }>
    >`
      SELECT id,name,funding_source,approval_required,max_amount_minor,is_active FROM expense_categories WHERE shop_id=${shopId}::uuid ORDER BY is_active DESC,name ASC
    `;
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      fundingSource: r.funding_source,
      approvalRequired: r.approval_required,
      maxAmountMinor:
        r.max_amount_minor === null ? null : Number(r.max_amount_minor),
      isActive: r.is_active,
    }));
  }

  async createExpenseCategory(
    shopId: string,
    actorId: string,
    input: {
      name: string;
      fundingSource: 'cash' | 'bank' | 'either';
      approvalRequired: boolean;
      maxAmountMinor?: number | null;
    },
  ) {
    return serializable(this.database, async (db) => {
      const rows = await db.$queryRaw<
        Array<{
          id: string;
          name: string;
          funding_source: string;
          approval_required: boolean;
          max_amount_minor: DbAmount | null;
          is_active: boolean;
        }>
      >`
        INSERT INTO expense_categories (shop_id,name,funding_source,approval_required,max_amount_minor,created_by)
        VALUES (${shopId}::uuid,${input.name.trim()},${input.fundingSource},${input.approvalRequired},${input.maxAmountMinor ?? null},${actorId}::uuid)
        RETURNING id,name,funding_source,approval_required,max_amount_minor,is_active
      `;
      await this.audit(
        db,
        shopId,
        actorId,
        'expense.category_created',
        'expense_category',
        rows[0].id,
        { name: rows[0].name },
      );
      const r = rows[0];
      return {
        id: r.id,
        name: r.name,
        fundingSource: r.funding_source,
        approvalRequired: r.approval_required,
        maxAmountMinor:
          r.max_amount_minor === null ? null : Number(r.max_amount_minor),
        isActive: r.is_active,
      };
    });
  }

  async updateExpenseCategory(
    shopId: string,
    actorId: string,
    categoryId: string,
    input: {
      name?: string;
      fundingSource?: 'cash' | 'bank' | 'either';
      approvalRequired?: boolean;
      maxAmountMinor?: number | null;
      isActive?: boolean;
    },
  ) {
    if (Object.values(input).every((value) => value === undefined))
      throw new BadRequestException('Choose an expense rule to update');
    return serializable(this.database, async (db) => {
      const rows = await db.$queryRaw<
        Array<{
          id: string;
          name: string;
          funding_source: string;
          approval_required: boolean;
          max_amount_minor: DbAmount | null;
          is_active: boolean;
        }>
      >`
        UPDATE expense_categories SET name=coalesce(${input.name?.trim() ?? null},name),funding_source=coalesce(${input.fundingSource ?? null},funding_source),approval_required=coalesce(${input.approvalRequired ?? null},approval_required),max_amount_minor=CASE WHEN ${input.maxAmountMinor === undefined} THEN max_amount_minor ELSE ${input.maxAmountMinor ?? null} END,is_active=coalesce(${input.isActive ?? null},is_active),updated_at=now()
        WHERE shop_id=${shopId}::uuid AND id=${categoryId}::uuid RETURNING id,name,funding_source,approval_required,max_amount_minor,is_active
      `;
      if (!rows[0])
        throw new NotFoundException('Expense category was not found');
      const r = rows[0];
      await this.audit(
        db,
        shopId,
        actorId,
        'expense.category_updated',
        'expense_category',
        categoryId,
        {
          name: r.name,
          fundingSource: r.funding_source,
          approvalRequired: r.approval_required,
          maxAmountMinor:
            r.max_amount_minor === null ? null : Number(r.max_amount_minor),
          isActive: r.is_active,
        },
      );
      return {
        id: r.id,
        name: r.name,
        fundingSource: r.funding_source,
        approvalRequired: r.approval_required,
        maxAmountMinor:
          r.max_amount_minor === null ? null : Number(r.max_amount_minor),
        isActive: r.is_active,
      };
    });
  }

  async listExpenses(shopId: string, actorId: string) {
    const actorType = await this.database.$queryRaw<
      Array<{ actor_type: 'user' | 'staff' }>
    >`
      SELECT actor_type FROM operational_actors
      WHERE id=${actorId}::uuid AND shop_id=${shopId}::uuid
    `;
    if (!actorType[0])
      throw new NotFoundException('Operational actor was not found');
    const rows = await this.database.$queryRaw<
      Array<{
        id: string;
        category_id: string;
        category_name: string;
        amount_minor: DbAmount;
        recovered_amount_minor: DbAmount;
        funding_source: string;
        shift_id: string | null;
        status: string;
        emergency_exception: boolean;
        paid_at: Date | null;
        receipt_reference: string | null;
        reason: string;
        submitted_by: string;
        reviewed_by: string | null;
        review_note: string | null;
        created_at: Date;
      }>
    >`
      SELECT e.id,e.category_id,c.name AS category_name,e.amount_minor,e.recovered_amount_minor,e.funding_source,e.shift_id,e.status,e.emergency_exception,e.paid_at,e.receipt_reference,e.reason,e.submitted_by,e.reviewed_by,e.review_note,e.created_at
      FROM expenses e JOIN expense_categories c ON c.id=e.category_id AND c.shop_id=e.shop_id
      WHERE e.shop_id=${shopId}::uuid
        AND (${actorType[0].actor_type}='user' OR e.submitted_by=${actorId}::uuid)
      ORDER BY e.created_at DESC LIMIT 200
    `;
    const attachments = await this.database.$queryRaw<
      Array<{
        id: string;
        expense_id: string;
        original_name: string;
        mime_type: string;
        byte_size: number;
        created_at: Date;
      }>
    >`
      SELECT id,expense_id,original_name,mime_type,byte_size,created_at FROM expense_attachments
      WHERE shop_id=${shopId}::uuid
        AND (${actorType[0].actor_type}='user' OR expense_id IN (
          SELECT id FROM expenses WHERE shop_id=${shopId}::uuid AND submitted_by=${actorId}::uuid
        ))
      ORDER BY created_at,id
    `;
    const attachmentsByExpense = new Map<string, typeof attachments>();
    for (const attachment of attachments) {
      attachmentsByExpense.set(attachment.expense_id, [
        ...(attachmentsByExpense.get(attachment.expense_id) ?? []),
        attachment,
      ]);
    }
    return rows.map((r) => ({
      id: r.id,
      categoryId: r.category_id,
      categoryName: r.category_name,
      amountMinor: Number(r.amount_minor),
      recoveredAmountMinor: Number(r.recovered_amount_minor),
      fundingSource: r.funding_source,
      shiftId: r.shift_id,
      status: r.status,
      emergencyException: r.emergency_exception,
      paidAt: r.paid_at,
      receiptReference: r.receipt_reference,
      reason: r.reason,
      submittedBy: r.submitted_by,
      reviewedBy: r.reviewed_by,
      reviewNote: r.review_note,
      createdAt: r.created_at,
      attachments: (attachmentsByExpense.get(r.id) ?? []).map((attachment) => ({
        id: attachment.id,
        name: attachment.original_name,
        mimeType: attachment.mime_type,
        sizeBytes: attachment.byte_size,
        createdAt: attachment.created_at,
      })),
    }));
  }

  async uploadExpenseAttachment(
    shopId: string,
    actorId: string,
    expenseId: string,
    file: {
      buffer: Buffer;
      mimetype: string;
      originalname: string;
      size: number;
    },
  ) {
    const extension =
      file.mimetype === 'image/jpeg'
        ? 'jpg'
        : file.mimetype === 'image/png'
          ? 'png'
          : file.mimetype === 'application/pdf'
            ? 'pdf'
            : null;
    if (!extension || file.size < 1 || file.size > 10 * 1024 * 1024)
      throw new BadRequestException(
        'Attach a JPEG, PNG or PDF receipt up to 10 MB',
      );
    const expense = await this.database.$queryRaw<
      Array<{ id: string; submitted_by: string; actor_type: 'user' | 'staff' }>
    >`
      SELECT e.id,e.submitted_by,oa.actor_type FROM expenses e
      JOIN operational_actors oa ON oa.id=${actorId}::uuid AND oa.shop_id=e.shop_id
      WHERE e.shop_id=${shopId}::uuid AND e.id=${expenseId}::uuid
    `;
    if (!expense[0]) throw new NotFoundException('Expense was not found');
    if (
      expense[0].actor_type === 'staff' &&
      expense[0].submitted_by !== actorId
    )
      throw new NotFoundException('Expense was not found');
    const safeName =
      Array.from(file.originalname.trim())
        .filter((character) => {
          const code = character.charCodeAt(0);
          return code >= 32 && code !== 127;
        })
        .join('')
        .replace(/[\\/]/g, '_')
        .slice(0, 200) || `receipt.${extension}`;
    const storagePath = await this.storage.write({
      ownerId: shopId,
      resourceId: expenseId,
      bytes: file.buffer,
      extension,
      visibility: StorageVisibility.Private,
    });
    try {
      const rows = await this.database.$queryRaw<
        Array<{
          id: string;
          original_name: string;
          mime_type: string;
          byte_size: number;
          created_at: Date;
        }>
      >`
        INSERT INTO expense_attachments (shop_id,expense_id,original_name,mime_type,byte_size,storage_path,uploaded_by)
        VALUES (${shopId}::uuid,${expenseId}::uuid,${safeName},${file.mimetype},${file.size},${storagePath},${actorId}::uuid)
        RETURNING id,original_name,mime_type,byte_size,created_at
      `;
      return {
        id: rows[0].id,
        name: rows[0].original_name,
        mimeType: rows[0].mime_type,
        sizeBytes: rows[0].byte_size,
        createdAt: rows[0].created_at,
      };
    } catch (error) {
      await this.storage.remove(storagePath);
      throw error;
    }
  }

  async expenseAttachment(
    shopId: string,
    actorId: string,
    expenseId: string,
    attachmentId: string,
  ) {
    const rows = await this.database.$queryRaw<
      Array<{ original_name: string; mime_type: string; storage_path: string }>
    >`
      SELECT a.original_name,a.mime_type,a.storage_path
      FROM expense_attachments a
      JOIN expenses e ON e.id=a.expense_id AND e.shop_id=a.shop_id
      JOIN operational_actors oa ON oa.id=${actorId}::uuid AND oa.shop_id=e.shop_id
      WHERE a.shop_id=${shopId}::uuid AND a.expense_id=${expenseId}::uuid AND a.id=${attachmentId}::uuid
        AND (oa.actor_type='user' OR e.submitted_by=${actorId}::uuid)
    `;
    if (!rows[0])
      throw new NotFoundException('Expense attachment was not found');
    return {
      name: rows[0].original_name,
      mimeType: rows[0].mime_type,
      bytes: await this.storage.read(rows[0].storage_path),
    };
  }

  async createExpense(
    shopId: string,
    actorId: string,
    input: {
      categoryId: string;
      amountMinor: number;
      fundingSource: 'cash' | 'bank';
      shiftId?: string;
      emergencyException?: boolean;
      paidImmediately?: boolean;
      receiptReference?: string;
      reason: string;
    },
  ) {
    return serializable(this.database, async (db) => {
      const categories = await db.$queryRaw<
        Array<{
          id: string;
          funding_source: string;
          approval_required: boolean;
          max_amount_minor: DbAmount | null;
          is_active: boolean;
        }>
      >`
        SELECT id,funding_source,approval_required,max_amount_minor,is_active FROM expense_categories WHERE shop_id=${shopId}::uuid AND id=${input.categoryId}::uuid FOR SHARE
      `;
      const category = categories[0];
      if (!category || !category.is_active)
        throw new NotFoundException('Active expense category was not found');
      if (
        category.funding_source !== 'either' &&
        category.funding_source !== input.fundingSource
      )
        throw new BadRequestException(
          'This expense category does not allow that funding source',
        );
      if (
        category.max_amount_minor !== null &&
        input.amountMinor > Number(category.max_amount_minor) &&
        !input.emergencyException
      )
        throw new BadRequestException(
          'Expense exceeds the category limit; record an emergency exception for owner review',
        );
      if (
        input.paidImmediately &&
        category.approval_required &&
        !input.emergencyException
      )
        throw new BadRequestException(
          'This expense needs owner approval before payment',
        );
      if (
        input.fundingSource === 'cash' &&
        input.paidImmediately &&
        !input.shiftId
      )
        throw new BadRequestException(
          'Choose the open shift that paid this cash expense',
        );
      if (input.fundingSource === 'bank' && input.shiftId)
        throw new BadRequestException(
          'Bank funded expenses cannot use a register shift',
        );
      if (input.paidImmediately && input.fundingSource === 'cash')
        await this.openShiftForCashier(db, shopId, input.shiftId!, actorId);
      const requiresReview =
        category.approval_required || !!input.emergencyException;
      const status = requiresReview ? 'pending_approval' : 'approved';
      const rows = await db.$queryRaw<
        Array<{ id: string; status: string; created_at: Date }>
      >`
        INSERT INTO expenses (shop_id,category_id,amount_minor,funding_source,shift_id,status,emergency_exception,paid_at,receipt_reference,reason,submitted_by)
        VALUES (${shopId}::uuid,${input.categoryId}::uuid,${BigInt(input.amountMinor)},${input.fundingSource},${input.paidImmediately && input.fundingSource === 'cash' ? input.shiftId! : null}::uuid,${status},${!!input.emergencyException},${input.paidImmediately ? new Date() : null},${input.receiptReference?.trim() || null},${input.reason.trim()},${actorId}::uuid)
        RETURNING id,status,created_at
      `;
      if (input.paidImmediately && input.fundingSource === 'cash') {
        await this.postCash(db, {
          shopId,
          shiftId: input.shiftId!,
          actorId,
          amountMinor: input.amountMinor,
          sourceReference: `expense:${rows[0].id}`,
          kind: 'expense',
          direction: 'out',
          reason: input.reason,
        });
      }
      await this.audit(
        db,
        shopId,
        actorId,
        'expense.submitted',
        'expense',
        rows[0].id,
        {
          amountMinor: input.amountMinor,
          fundingSource: input.fundingSource,
          emergencyException: !!input.emergencyException,
          paidImmediately: !!input.paidImmediately,
          status,
        },
      );
      return {
        id: rows[0].id,
        status: rows[0].status,
        createdAt: rows[0].created_at,
      };
    });
  }

  async reviewExpense(
    shopId: string,
    actorId: string,
    expenseId: string,
    input: { decision: 'approve' | 'reject' | 'resolve'; note: string },
  ) {
    return serializable(this.database, async (db) => {
      const rows = await db.$queryRaw<
        Array<{
          id: string;
          status: string;
          paid_at: Date | null;
          submitted_by: string;
        }>
      >`
        SELECT id,status,paid_at,submitted_by FROM expenses WHERE shop_id=${shopId}::uuid AND id=${expenseId}::uuid FOR UPDATE
      `;
      const expense = rows[0];
      if (!expense) throw new NotFoundException('Expense was not found');
      const actor = await db.$queryRaw<Array<{ actor_type: 'user' | 'staff' }>>`
        SELECT actor_type FROM operational_actors
        WHERE id=${actorId}::uuid AND shop_id=${shopId}::uuid
      `;
      if (!actor[0])
        throw new NotFoundException('Operational actor was not found');
      if (actor[0].actor_type !== 'user')
        throw new ForbiddenException('Only an owner can review expenses');
      if (expense.submitted_by === actorId)
        throw new ConflictException('You cannot review your own expense');
      let status: string;
      if (input.decision === 'approve' && expense.status === 'pending_approval')
        status = 'approved';
      else if (
        input.decision === 'reject' &&
        expense.status === 'pending_approval'
      )
        status = expense.paid_at ? 'recovery_required' : 'rejected';
      else if (
        input.decision === 'resolve' &&
        expense.status === 'recovery_required'
      )
        status = 'resolved';
      else
        throw new ConflictException(
          'This expense is not awaiting that decision',
        );
      await db.$executeRaw`
        UPDATE expenses SET status=${status},reviewed_by=${actorId}::uuid,reviewed_at=now(),review_note=${input.note.trim()},updated_at=now()
        WHERE shop_id=${shopId}::uuid AND id=${expenseId}::uuid
      `;
      await db.$executeRaw`
        INSERT INTO expense_reviews (shop_id,expense_id,actor_id,decision,note)
        VALUES (${shopId}::uuid,${expenseId}::uuid,${actorId}::uuid,${input.decision === 'approve' ? 'approved' : input.decision === 'reject' ? 'rejected' : 'resolved'},${input.note.trim()})
      `;
      await this.audit(
        db,
        shopId,
        actorId,
        `expense.${status}`,
        'expense',
        expenseId,
        { status, note: input.note.trim() },
      );
      return { id: expenseId, status, reviewNote: input.note.trim() };
    });
  }

  async recoverExpense(
    shopId: string,
    actorId: string,
    expenseId: string,
    input: { shiftId?: string; amountMinor: number; note: string },
  ) {
    return serializable(this.database, async (db) => {
      const rows = await db.$queryRaw<
        Array<{
          id: string;
          amount_minor: DbAmount;
          recovered_amount_minor: DbAmount;
          funding_source: string;
          status: string;
        }>
      >`
        SELECT id,amount_minor,recovered_amount_minor,funding_source,status FROM expenses WHERE shop_id=${shopId}::uuid AND id=${expenseId}::uuid FOR UPDATE
      `;
      const expense = rows[0];
      if (!expense) throw new NotFoundException('Expense was not found');
      if (expense.status !== 'recovery_required')
        throw new ConflictException('This expense is not awaiting recovery');
      const remaining =
        Number(expense.amount_minor) - Number(expense.recovered_amount_minor);
      if (input.amountMinor > remaining)
        throw new BadRequestException(
          'Recovery exceeds the outstanding amount',
        );
      if (expense.funding_source === 'cash') {
        if (!input.shiftId)
          throw new BadRequestException(
            'Choose the open shift that received this recovery',
          );
        await this.openShiftForCashier(db, shopId, input.shiftId, actorId);
        await this.postCash(db, {
          shopId,
          shiftId: input.shiftId,
          actorId,
          amountMinor: input.amountMinor,
          sourceReference: `expense-recovery:${expenseId}:${expense.recovered_amount_minor}`,
          kind: 'expense_recovery',
          direction: 'in',
          reason: input.note,
        });
      } else if (input.shiftId)
        throw new BadRequestException(
          'Bank expense recovery cannot use a register shift',
        );
      const recovered =
        Number(expense.recovered_amount_minor) + input.amountMinor;
      const status =
        recovered === Number(expense.amount_minor)
          ? 'resolved'
          : 'recovery_required';
      await db.$executeRaw`
        UPDATE expenses SET recovered_amount_minor=${BigInt(recovered)},status=${status},reviewed_by=${actorId}::uuid,reviewed_at=now(),review_note=${input.note.trim()},updated_at=now()
        WHERE shop_id=${shopId}::uuid AND id=${expenseId}::uuid
      `;
      await db.$executeRaw`
        INSERT INTO expense_reviews (shop_id,expense_id,actor_id,decision,note)
        VALUES (${shopId}::uuid,${expenseId}::uuid,${actorId}::uuid,'recovered',${input.note.trim()})
      `;
      await this.audit(
        db,
        shopId,
        actorId,
        'expense.recovered',
        'expense',
        expenseId,
        { recoveredAmountMinor: recovered, status },
      );
      return {
        id: expenseId,
        recoveredAmountMinor: recovered,
        remainingAmountMinor: Number(expense.amount_minor) - recovered,
        status,
      };
    });
  }

  async payExpense(
    shopId: string,
    actorId: string,
    expenseId: string,
    input: { shiftId?: string; receiptReference?: string },
  ) {
    return serializable(this.database, async (db) => {
      const rows = await db.$queryRaw<
        Array<{
          id: string;
          amount_minor: DbAmount;
          funding_source: string;
          shift_id: string | null;
          status: string;
          paid_at: Date | null;
        }>
      >`
        SELECT id,amount_minor,funding_source,shift_id,status,paid_at FROM expenses WHERE shop_id=${shopId}::uuid AND id=${expenseId}::uuid FOR UPDATE
      `;
      const expense = rows[0];
      if (!expense) throw new NotFoundException('Expense was not found');
      if (expense.status !== 'approved' || expense.paid_at)
        throw new ConflictException(
          'Only an approved unpaid expense can be paid',
        );
      if (expense.funding_source === 'cash') {
        if (!input.shiftId)
          throw new BadRequestException(
            'Choose the open register shift that paid this expense',
          );
        await this.openShiftForCashier(db, shopId, input.shiftId, actorId);
        await this.postCash(db, {
          shopId,
          shiftId: input.shiftId,
          actorId,
          amountMinor: Number(expense.amount_minor),
          sourceReference: `expense:${expenseId}`,
          kind: 'expense',
          direction: 'out',
          reason: 'Approved expense payout',
        });
      } else if (input.shiftId)
        throw new BadRequestException(
          'Bank funded expenses do not use a register shift',
        );
      await db.$executeRaw`
        UPDATE expenses SET paid_at=now(),shift_id=CASE WHEN funding_source='cash' THEN ${input.shiftId ?? null}::uuid ELSE null END,receipt_reference=coalesce(${input.receiptReference?.trim() ?? null},receipt_reference),updated_at=now()
        WHERE shop_id=${shopId}::uuid AND id=${expenseId}::uuid
      `;
      await this.audit(
        db,
        shopId,
        actorId,
        'expense.paid',
        'expense',
        expenseId,
        {
          amountMinor: Number(expense.amount_minor),
          fundingSource: expense.funding_source,
          shiftId: input.shiftId ?? null,
        },
      );
      return {
        id: expenseId,
        status: 'approved',
        paidAt: new Date(),
        shiftId: input.shiftId ?? null,
      };
    });
  }

  async listWaiterBalances(shopId: string) {
    const rows = await this.database.$queryRaw<
      Array<{
        waiter_id: string;
        waiter_name: string;
        balance_minor: DbAmount;
        collected_count: bigint;
        settlement_count: bigint;
      }>
    >`
      SELECT m.waiter_id,coalesce(s.display_name,u.email,'Staff') AS waiter_name,
        sum(m.amount_minor)::bigint AS balance_minor,
        count(*) FILTER (WHERE m.kind='cash_collected') AS collected_count,
        count(*) FILTER (WHERE m.kind='cash_settlement') AS settlement_count
      FROM waiter_cash_movements m
      JOIN operational_actors oa ON oa.id=m.waiter_id AND oa.shop_id=m.shop_id
      LEFT JOIN users u ON oa.actor_type='user' AND u.id=oa.id AND u.shop_id=oa.shop_id
      LEFT JOIN staff_accounts s ON oa.actor_type='staff' AND s.id=oa.id AND s.shop_id=oa.shop_id
      WHERE m.shop_id=${shopId}::uuid
      GROUP BY m.waiter_id,u.email,s.display_name
      ORDER BY sum(m.amount_minor) DESC,waiter_name ASC
    `;
    return rows.map((r) => ({
      waiterId: r.waiter_id,
      waiterName: r.waiter_name,
      balanceMinor: Number(r.balance_minor),
      collections: Number(r.collected_count),
      settlements: Number(r.settlement_count),
    }));
  }

  async createWaiterHandover(
    shopId: string,
    actorId: string,
    waiterId: string,
    input: { shiftId: string; declaredAmountMinor: number },
  ) {
    return serializable(this.database, async (db) => {
      await this.openShiftForCashier(db, shopId, input.shiftId, actorId);
      const waiters = await db.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM operational_actors WHERE id=${waiterId}::uuid AND shop_id=${shopId}::uuid
      `;
      if (!waiters[0]) throw new NotFoundException('Waiter was not found');
      await db.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`${shopId}:${waiterId}`},0))::text`;
      const balances = await db.$queryRaw<Array<{ amount: DbAmount }>>`
        SELECT coalesce(sum(amount_minor),0)::bigint AS amount FROM waiter_cash_movements WHERE shop_id=${shopId}::uuid AND waiter_id=${waiterId}::uuid
      `;
      if (Number(balances[0]?.amount ?? 0) < input.declaredAmountMinor)
        throw new ConflictException(
          'Declared waiter cash exceeds the outstanding balance',
        );
      const rows = await db.$queryRaw<Array<{ id: string; created_at: Date }>>`
        INSERT INTO waiter_handovers (shop_id,waiter_id,shift_id,declared_amount_minor,initiated_by)
        VALUES (${shopId}::uuid,${waiterId}::uuid,${input.shiftId}::uuid,${BigInt(input.declaredAmountMinor)},${actorId}::uuid) RETURNING id,created_at
      `;
      return {
        id: rows[0].id,
        waiterId,
        shiftId: input.shiftId,
        declaredAmountMinor: input.declaredAmountMinor,
        status: 'awaiting_cashier',
        createdAt: rows[0].created_at,
      };
    });
  }

  async verifyWaiterHandover(
    shopId: string,
    actorId: string,
    handoverId: string,
    receivingShiftId: string,
    receivedAmountMinor: number,
  ) {
    return serializable(this.database, async (db) => {
      const rows = await db.$queryRaw<
        Array<{
          id: string;
          waiter_id: string;
          shift_id: string;
          declared_amount_minor: DbAmount;
          initiated_by: string;
          status: string;
        }>
      >`
        SELECT id,waiter_id,shift_id,declared_amount_minor,initiated_by,status FROM waiter_handovers WHERE shop_id=${shopId}::uuid AND id=${handoverId}::uuid FOR UPDATE
      `;
      const handover = rows[0];
      if (!handover)
        throw new NotFoundException('Waiter handover was not found');
      if (handover.status !== 'awaiting_cashier')
        throw new ConflictException(
          'This waiter handover is no longer awaiting verification',
        );
      if (handover.initiated_by === actorId)
        throw new ConflictException('A different cashier must verify receipt');
      const shift = await this.openShiftForCashier(
        db,
        shopId,
        receivingShiftId,
        actorId,
      );
      await db.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`${shopId}:${handover.waiter_id}`},0))::text`;
      const balances = await db.$queryRaw<Array<{ amount: DbAmount }>>`
        SELECT coalesce(sum(amount_minor),0)::bigint AS amount FROM waiter_cash_movements WHERE shop_id=${shopId}::uuid AND waiter_id=${handover.waiter_id}::uuid
      `;
      const remaining = waiterBalanceAfterSettlement(
        Number(balances[0]?.amount ?? 0),
        receivedAmountMinor,
      );
      if (receivedAmountMinor > 0) {
        await db.$executeRaw`
          INSERT INTO cash_movements (shop_id,register_id,shift_id,kind,amount_minor,source_reference,actor_id,reason)
          VALUES (${shopId}::uuid,${shift.register_id}::uuid,${receivingShiftId}::uuid,'waiter_settlement',${BigInt(receivedAmountMinor)},${`waiter-handover:${handoverId}`},${actorId}::uuid,'Cash verified from waiter')
        `;
        await db.$executeRaw`
          INSERT INTO waiter_cash_movements (shop_id,waiter_id,amount_minor,kind,source_reference,shift_id,actor_id)
          VALUES (${shopId}::uuid,${handover.waiter_id}::uuid,${-BigInt(receivedAmountMinor)},'cash_settlement',${`waiter-handover:${handoverId}`},${receivingShiftId}::uuid,${actorId}::uuid)
        `;
      }
      const discrepancy =
        receivedAmountMinor - Number(handover.declared_amount_minor);
      const status = discrepancy === 0 ? 'resolved' : 'review';
      await db.$executeRaw`
        UPDATE waiter_handovers SET received_amount_minor=${BigInt(receivedAmountMinor)},discrepancy_minor=${BigInt(discrepancy)},status=${status},verified_by=${actorId}::uuid,verified_at=now()
        WHERE shop_id=${shopId}::uuid AND id=${handoverId}::uuid
      `;
      await this.audit(
        db,
        shopId,
        actorId,
        'waiter.cash_verified',
        'waiter_handover',
        handoverId,
        {
          declaredAmountMinor: Number(handover.declared_amount_minor),
          receivedAmountMinor,
          discrepancyMinor: discrepancy,
        },
      );
      return {
        id: handoverId,
        waiterId: handover.waiter_id,
        declaredAmountMinor: Number(handover.declared_amount_minor),
        receivedAmountMinor,
        remainingBalanceMinor: remaining,
        discrepancyMinor: discrepancy,
        status,
      };
    });
  }

  async listRegisterMovements(shopId: string, shiftId: string) {
    const rows = await this.database.$queryRaw<
      Array<{
        id: string;
        kind: string;
        amount_minor: DbAmount;
        source_reference: string;
        actor_id: string | null;
        reason: string | null;
        created_at: Date;
      }>
    >`
      SELECT id,kind,amount_minor,source_reference,actor_id,reason,created_at FROM cash_movements
      WHERE shop_id=${shopId}::uuid AND shift_id=${shiftId}::uuid ORDER BY created_at DESC,id DESC
    `;
    return rows.map((r) => ({
      id: r.id,
      kind: r.kind,
      amountMinor: Number(r.amount_minor),
      reference: r.source_reference,
      actorId: r.actor_id,
      reason: r.reason,
      createdAt: r.created_at,
    }));
  }
}

/** Transaction-safe register entry points for POS and Khata modules. */
@Injectable()
export class RegisterTransactionsService {
  constructor(private readonly registers: RegisterService) {}

  recordSaleCash(context: TransactionContext, input: RegisterCashInput) {
    return this.registers.recordSaleCash(context, input);
  }

  recordKhataCashCollection(
    context: TransactionContext,
    input: RegisterCashInput,
  ) {
    return this.registers.recordKhataCashCollection(context, input);
  }

  recordCashRefund(context: TransactionContext, input: RegisterCashInput) {
    return this.registers.recordCashRefund(context, input);
  }

  recordWaiterCashCollected(
    context: TransactionContext,
    input: RegisterCashInput & { waiterId: string },
  ) {
    return this.registers.recordWaiterCashCollected(context, input);
  }

  recordTableDepositInTransaction(input: {
    tx: Prisma.TransactionClient;
    shopId: string;
    sessionId: string;
    actorId: string;
    amountMinor: number;
    shiftId: string;
    idempotencyKey: string;
    waiterId?: string;
  }) {
    return this.registers.recordTableDepositInTransaction(input);
  }

  recordTableDepositRefundInTransaction(input: {
    tx: Prisma.TransactionClient;
    shopId: string;
    sessionId: string;
    actorId: string;
    shiftId: string;
    depositReference: string;
    amountMinor: number;
    idempotencyKey: string;
  }) {
    return this.registers.recordTableDepositRefundInTransaction(input);
  }
}
