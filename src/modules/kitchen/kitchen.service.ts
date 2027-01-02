import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { RealtimeService } from '../../core/realtime/realtime.service';
import type { RealtimePayload } from '../../core/realtime/realtime.gateway';
import type {
  AddTableItemsDto,
  AssignWaiterDto,
  CancelTableItemDto,
  ConfirmSharePaymentDto,
  CreateBillSplitsDto,
  DiningAreaDto,
  DiningTableDto,
  OpenTableDto,
  RequestTableItemCancellationDto,
  ReviewTableItemCancellationDto,
  RefundTableDepositDto,
  TableDepositDto,
  TableAdjustmentDto,
  SharePaymentDto,
  TicketStateDto,
  UpdateKitchenSettingsDto,
} from './dto/kitchen.dto';
import { RegisterTransactionsService } from '../register/register.service';
import { KhataService } from '../khata/khata.service';
import { TableStockService } from '../pos/table-stock.service';

export type KitchenSourceType = 'online' | 'pos' | 'table';
export type KitchenPaymentTiming =
  'before_preparation' | 'after_service' | 'partial_advance';

export interface WaiterMenuItem {
  id: string;
  name: string;
  priceMinor: number;
  unit: string | null;
}

export type TableDepositView = {
  id: string;
  status: 'pending' | 'confirmed' | 'rejected';
  method: 'cash' | 'online' | 'qr';
  amountMinor: number;
};

export interface KitchenItemSnapshot {
  sourceItemId: string;
  productId?: string | null;
  name: string;
  quantity: number;
  note?: string | null;
}

export interface EnqueueKitchenItemsInput {
  shopId: string;
  sourceType: KitchenSourceType;
  sourceId: string;
  roundKey: string;
  items: KitchenItemSnapshot[];
  tableId?: string | null;
  tableToken?: string | null;
  waiterUserId?: string | null;
  note?: string | null;
  actorId?: string | null;
}

interface TicketRow {
  id: string;
  shop_id: string;
  source_type: KitchenSourceType;
  source_id: string;
  round_key: string;
  token: string;
  table_id: string | null;
  table_token: string | null;
  waiter_actor_id: string | null;
  status: 'new' | 'preparing' | 'ready' | 'cancelled';
  note: string | null;
  started_at: Date | null;
  ready_at: Date | null;
  cancelled_at: Date | null;
  cancel_reason: string | null;
  created_at: Date;
  updated_at: Date;
}

interface TicketItemRow {
  ticket_id: string;
  id: string;
  source_item_id: string;
  product_id: string | null;
  name: string;
  quantity: number | string;
  note: string | null;
  status: 'new' | 'preparing' | 'ready' | 'cancelled';
  cancel_reason: string | null;
  created_at: Date;
}

interface TableItemSnapshot extends KitchenItemSnapshot {
  unitPriceMinor: number;
  unit: 'piece' | 'kg' | 'liter';
  costMode: 'automatic' | 'recipe' | 'manual' | 'unspecified';
  costMinor: number | null;
}

export interface ProvisionalBillView {
  sessionId: string;
  token: string;
  items: Array<Record<string, unknown>>;
  subtotalMinor: number;
  discountMinor: number;
  roundingMinor: number;
  totalMinor: number;
  paidMinor: number;
  dueMinor: number;
}

@Injectable()
export class KitchenService {
  constructor(
    private readonly database: PrismaClient,
    private readonly realtime: RealtimeService,
    private readonly tableStock: TableStockService,
    private readonly register: RegisterTransactionsService,
    private readonly khata: KhataService,
  ) {}

  async settings(shopId: string) {
    const rows = await this.database.$queryRaw<
      Array<{
        order_type: 'online' | 'pos';
        timing: KitchenPaymentTiming;
        advance_percent: number;
        updated_at: Date | null;
      }>
    >(Prisma.sql`
      SELECT order_type,timing,advance_percent,updated_at
      FROM kitchen_payment_policies WHERE shop_id=${shopId}::uuid
      ORDER BY order_type
    `);
    const defaults: Record<
      'online' | 'pos',
      {
        timing: KitchenPaymentTiming;
        advancePercent: number;
        configured: boolean;
      }
    > = {
      online: { timing: 'after_service', advancePercent: 0, configured: false },
      pos: { timing: 'after_service', advancePercent: 0, configured: false },
    };
    for (const row of rows) {
      defaults[row.order_type] = {
        timing: row.timing,
        advancePercent: row.advance_percent,
        configured: true,
      };
    }
    return {
      policies: [
        { orderType: 'online', ...defaults.online },
        { orderType: 'pos', ...defaults.pos },
      ],
    };
  }

  async recordTableDeposit(
    shopId: string,
    sessionId: string,
    actorId: string,
    input: TableDepositDto,
  ): Promise<TableDepositView> {
    const result = await this.database.$transaction(
      async (tx) => {
        await this.assertEditableSession(tx, shopId, sessionId);
        await this.assertAssignedWaiter(tx, shopId, sessionId, actorId);
        const prior = await tx.$queryRaw<
          Array<{
            id: string;
            status: 'pending' | 'confirmed' | 'rejected';
            method: 'cash' | 'online' | 'qr';
            amount_minor: number;
          }>
        >(Prisma.sql`
          SELECT id,status,method,amount_minor FROM table_deposits
          WHERE shop_id=${shopId}::uuid AND session_id=${sessionId}::uuid
            AND idempotency_key=${input.idempotencyKey} FOR UPDATE
        `);
        if (prior[0]) {
          if (
            prior[0].method !== input.method ||
            Number(prior[0].amount_minor) !== input.amountMinor
          )
            throw new ConflictException(
              'Deposit key was used for another request',
            );
          return {
            id: prior[0].id,
            status: prior[0].status,
            method: prior[0].method,
            amountMinor: Number(prior[0].amount_minor),
          };
        }
        const bill = await this.sessionWithClient(tx, shopId, sessionId);
        const requirement = await this.paymentRequirement(
          shopId,
          'pos',
          bill.totalMinor,
          tx,
        );
        const balance = await this.tableDepositBalance(tx, shopId, sessionId);
        const pendingBalance = await this.pendingTableDepositBalance(
          tx,
          shopId,
          sessionId,
        );
        const shortfall = Math.max(
          0,
          requirement.requiredAdvanceMinor - balance - pendingBalance,
        );
        if (!shortfall || input.amountMinor > shortfall)
          throw new BadRequestException(
            `Deposit must not exceed the current preparation advance of ${shortfall} minor units`,
          );
        if (input.method === 'cash' && !input.shiftId)
          throw new BadRequestException(
            'Cash deposits require an open register shift',
          );
        if (input.method !== 'cash' && input.shiftId)
          throw new BadRequestException(
            'A register shift is only used for cash deposits',
          );
        const id = randomUUID();
        let registerEntryId: string | null = null;
        let waiterMovementId: string | undefined;
        if (input.method === 'cash') {
          const custody = await this.register.recordTableDepositInTransaction({
            tx,
            shopId,
            sessionId,
            actorId,
            amountMinor: input.amountMinor,
            shiftId: input.shiftId!,
            idempotencyKey: input.idempotencyKey,
            waiterId:
              (await this.actorType(tx, shopId, actorId)) === 'staff'
                ? (bill.waiterUserId ?? undefined)
                : undefined,
          });
          registerEntryId = custody.registerEntryId;
          waiterMovementId = custody.waiterMovementId;
        }
        await tx.$executeRaw(Prisma.sql`
          INSERT INTO table_deposits(id,shop_id,session_id,idempotency_key,method,amount_minor,status,
            shift_id,register_entry_id,waiter_movement_id,created_by,confirmed_by,confirmed_at)
          VALUES(${id}::uuid,${shopId}::uuid,${sessionId}::uuid,${input.idempotencyKey},${input.method},
            ${input.amountMinor},${input.method === 'cash' ? 'confirmed' : 'pending'},${input.shiftId ?? null}::uuid,
            ${registerEntryId}::uuid,${waiterMovementId ?? null}::uuid,${actorId}::uuid,
            ${input.method === 'cash' ? actorId : null}::uuid,${input.method === 'cash' ? new Date() : null})
        `);
        await this.audit(
          tx,
          shopId,
          actorId,
          'table.deposit_created',
          sessionId,
          {
            depositId: id,
            amountMinor: input.amountMinor,
            method: input.method,
            status: input.method === 'cash' ? 'confirmed' : 'pending',
            registerEntryId,
            waiterMovementId: waiterMovementId ?? null,
          },
        );
        return {
          id,
          status:
            input.method === 'cash'
              ? ('confirmed' as const)
              : ('pending' as const),
          method: input.method,
          amountMinor: input.amountMinor,
        };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
    if (result.status === 'confirmed')
      await this.queueEligibleTableRounds(shopId, sessionId, actorId);
    return result;
  }

  async confirmTableDeposit(
    shopId: string,
    sessionId: string,
    depositId: string,
    actorId: string,
    status: 'confirmed' | 'rejected',
  ) {
    const result = await this.database.$transaction(async (tx) => {
      await this.assertEditableSession(tx, shopId, sessionId);
      const bill = await this.sessionWithClient(tx, shopId, sessionId);
      const requirement = await this.paymentRequirement(
        shopId,
        'pos',
        bill.totalMinor,
        tx,
      );
      const rows = await tx.$queryRaw<
        Array<{ status: string; method: string; amount_minor: number }>
      >(Prisma.sql`
        SELECT status,method,amount_minor FROM table_deposits
        WHERE shop_id=${shopId}::uuid AND session_id=${sessionId}::uuid AND id=${depositId}::uuid FOR UPDATE
      `);
      const deposit = rows[0];
      if (!deposit) throw new NotFoundException('Table deposit not found');
      if (deposit.method === 'cash')
        throw new ConflictException(
          'Cash deposits are confirmed when recorded',
        );
      if (deposit.status !== 'pending')
        throw new ConflictException('Table deposit is no longer pending');
      const confirmed = await this.tableDepositBalance(tx, shopId, sessionId);
      const pending = await this.pendingTableDepositBalance(
        tx,
        shopId,
        sessionId,
        depositId,
      );
      if (
        Number(deposit.amount_minor) >
        Math.max(0, requirement.requiredAdvanceMinor - confirmed - pending)
      )
        throw new ConflictException(
          'Another deposit already covered this preparation advance',
        );
      await tx.$executeRaw(Prisma.sql`
        UPDATE table_deposits SET status=${status},confirmed_by=${status === 'confirmed' ? actorId : null}::uuid,
          confirmed_at=CASE WHEN ${status}='confirmed' THEN now() ELSE NULL END
        WHERE shop_id=${shopId}::uuid AND id=${depositId}::uuid
      `);
      await this.audit(
        tx,
        shopId,
        actorId,
        `table.deposit_${status}`,
        sessionId,
        {
          depositId,
          amountMinor: Number(deposit.amount_minor),
          method: deposit.method,
        },
      );
      return { id: depositId, status };
    });
    if (status === 'confirmed')
      await this.queueEligibleTableRounds(shopId, sessionId, actorId);
    return result;
  }

  async refundTableDeposit(
    shopId: string,
    sessionId: string,
    depositId: string,
    actorId: string,
    input: RefundTableDepositDto,
  ) {
    return this.database.$transaction(async (tx) => {
      if ((await this.actorType(tx, shopId, actorId)) !== 'user')
        throw new ForbiddenException(
          'Only the shop owner can refund a table deposit',
        );
      const rows = await tx.$queryRaw<
        Array<{ idempotency_key: string; amount_minor: number; status: string }>
      >(Prisma.sql`
        SELECT idempotency_key,amount_minor,status FROM table_deposits
        WHERE shop_id=${shopId}::uuid AND session_id=${sessionId}::uuid AND id=${depositId}::uuid FOR UPDATE
      `);
      const deposit = rows[0];
      if (!deposit || deposit.status !== 'confirmed')
        throw new NotFoundException('Confirmed table deposit not found');
      const previous = await tx.$queryRaw<
        Array<{ amount_minor: number }>
      >(Prisma.sql`
        SELECT amount_minor FROM table_deposit_refunds
        WHERE shop_id=${shopId}::uuid AND deposit_id=${depositId}::uuid AND idempotency_key=${input.idempotencyKey}
      `);
      if (previous[0])
        return {
          depositId,
          refundedMinor: Number(previous[0].amount_minor),
          alreadyRefunded: true,
        };
      const aggregate = await tx.$queryRaw<
        Array<{ refunded_minor: number }>
      >(Prisma.sql`
        SELECT coalesce(sum(amount_minor),0)::int AS refunded_minor FROM table_deposit_refunds
        WHERE shop_id=${shopId}::uuid AND deposit_id=${depositId}::uuid
      `);
      if (
        input.amountMinor >
        Number(deposit.amount_minor) - Number(aggregate[0]?.refunded_minor ?? 0)
      )
        throw new BadRequestException(
          'Refund exceeds the remaining deposit balance',
        );
      const refundReference = `table-deposit:${sessionId}:${deposit.idempotency_key}`;
      const custody = await this.register.recordTableDepositRefundInTransaction(
        {
          tx,
          shopId,
          sessionId,
          actorId,
          shiftId: input.shiftId,
          depositReference: refundReference,
          amountMinor: input.amountMinor,
          idempotencyKey: input.idempotencyKey,
        },
      );
      await tx.$executeRaw(Prisma.sql`
        INSERT INTO table_deposit_refunds(shop_id,session_id,deposit_id,idempotency_key,amount_minor,shift_id,
          register_entry_id,waiter_movement_id,created_by)
        VALUES(${shopId}::uuid,${sessionId}::uuid,${depositId}::uuid,${input.idempotencyKey},${input.amountMinor},
          ${input.shiftId}::uuid,${custody.registerEntryId}::uuid,${custody.waiterMovementId ?? null}::uuid,${actorId}::uuid)
      `);
      await this.audit(
        tx,
        shopId,
        actorId,
        'table.deposit_refunded',
        sessionId,
        {
          depositId,
          amountMinor: input.amountMinor,
          registerEntryId: custody.registerEntryId,
          waiterMovementId: custody.waiterMovementId ?? null,
        },
      );
      return {
        depositId,
        refundedMinor: input.amountMinor,
        alreadyRefunded: false,
      };
    });
  }

  async waiterMenu(shopId: string): Promise<WaiterMenuItem[]> {
    const rows = await this.database.$queryRaw<WaiterMenuItem[]>(Prisma.sql`
      SELECT p.id,p.name,p.price_minor AS "priceMinor",i.unit
      FROM products p
      LEFT JOIN inventory_items i ON i.shop_id=p.shop_id AND i.product_id=p.id
      WHERE p.shop_id=${shopId}::uuid AND p.deleted_at IS NULL AND p.is_active=true
        AND COALESCE(i.pos_enabled,true)=true
      ORDER BY p.name,p.id
    `);
    return rows.map((item) => ({
      ...item,
      priceMinor: Number(item.priceMinor),
    }));
  }

  async updateSettings(
    shopId: string,
    actorId: string,
    input: UpdateKitchenSettingsDto,
  ) {
    const supplied = new Map(
      input.policies.map((policy) => [policy.orderType, policy]),
    );
    if (
      supplied.size !== 2 ||
      !supplied.has('online') ||
      !supplied.has('pos')
    ) {
      throw new BadRequestException(
        'Provide one payment policy for online and POS orders',
      );
    }
    for (const policy of input.policies) {
      if (policy.timing === 'partial_advance' && !policy.advancePercent) {
        throw new BadRequestException(
          'Partial advance requires a percentage from 1 to 100',
        );
      }
      if (
        policy.timing !== 'partial_advance' &&
        (policy.advancePercent ?? 0) !== 0
      ) {
        throw new BadRequestException(
          'Advance percent is only valid for partial advance',
        );
      }
    }
    return this.database.$transaction(
      async (tx) => {
        for (const policy of input.policies) {
          await tx.$executeRaw(Prisma.sql`
          INSERT INTO kitchen_payment_policies(shop_id,order_type,timing,advance_percent,updated_by,updated_at)
          VALUES(${shopId}::uuid,${policy.orderType},${policy.timing},${policy.advancePercent ?? 0},${actorId}::uuid,now())
          ON CONFLICT(shop_id,order_type) DO UPDATE SET
            timing=EXCLUDED.timing,advance_percent=EXCLUDED.advance_percent,
            updated_by=EXCLUDED.updated_by,updated_at=now()
        `);
        }
        await this.audit(
          tx,
          shopId,
          actorId,
          'kitchen.payment_policy_updated',
          shopId,
          {
            policies: input.policies.map(
              ({ orderType, timing, advancePercent }) => ({
                orderType,
                timing,
                advancePercent: advancePercent ?? 0,
              }),
            ),
          },
        );
        return this.settingsWithClient(tx, shopId);
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
  }

  async paymentRequirement(
    shopId: string,
    orderType: 'online' | 'pos',
    totalMinor: number,
    client: PrismaClient | Prisma.TransactionClient = this.database,
  ) {
    if (!Number.isSafeInteger(totalMinor) || totalMinor < 0) {
      throw new BadRequestException(
        'Bill total must be a non-negative integer amount',
      );
    }
    const rows = await client.$queryRaw<
      Array<{ timing: KitchenPaymentTiming; advance_percent: number }>
    >(Prisma.sql`
      SELECT timing,advance_percent FROM kitchen_payment_policies
      WHERE shop_id=${shopId}::uuid AND order_type=${orderType}
    `);
    const timing = rows[0]?.timing ?? 'after_service';
    const advancePercent = Number(rows[0]?.advance_percent ?? 0);
    const requiredAdvanceMinor =
      timing === 'before_preparation'
        ? totalMinor
        : timing === 'partial_advance'
          ? Math.floor((totalMinor * advancePercent) / 100 + 0.5)
          : 0;
    return {
      orderType,
      timing,
      advancePercent,
      totalMinor,
      requiredAdvanceMinor,
      configured: rows.length > 0,
    };
  }

  notifyTicketEnqueued(
    shopId: string,
    ticket: { ticketId: string; state: string },
  ) {
    this.publishKitchenEvent(
      'kitchen.ticket.updated',
      shopId,
      ticket.ticketId,
      ticket.state,
    );
  }

  async listTickets(
    shopId: string,
    state?: string,
    sourceType?: KitchenSourceType,
  ) {
    if (state && !['new', 'preparing', 'ready', 'cancelled'].includes(state)) {
      throw new BadRequestException('Unknown kitchen ticket state');
    }
    const rows = await this.database.$queryRaw<TicketRow[]>(Prisma.sql`
      SELECT id,shop_id,source_type,source_id,round_key,token,table_id,table_token,
        waiter_actor_id,status,note,started_at,ready_at,cancelled_at,cancel_reason,
        created_at,updated_at
      FROM kitchen_tickets
      WHERE shop_id=${shopId}::uuid
        AND (${state ?? null}::text IS NULL OR status=${state ?? null})
        AND (${sourceType ?? null}::text IS NULL OR source_type=${sourceType ?? null})
      ORDER BY CASE status WHEN 'new' THEN 0 WHEN 'preparing' THEN 1 WHEN 'ready' THEN 2 ELSE 3 END,
        created_at ASC,id ASC
      LIMIT 250
    `);
    return this.ticketViews(this.database, rows);
  }

  async ticket(shopId: string, ticketId: string) {
    const rows = await this.database.$queryRaw<TicketRow[]>(Prisma.sql`
      SELECT id,shop_id,source_type,source_id,round_key,token,table_id,table_token,
        waiter_actor_id,status,note,started_at,ready_at,cancelled_at,cancel_reason,
        created_at,updated_at
      FROM kitchen_tickets WHERE shop_id=${shopId}::uuid AND id=${ticketId}::uuid
    `);
    if (!rows[0]) throw new NotFoundException('Kitchen ticket not found');
    return (await this.ticketViews(this.database, rows))[0];
  }

  async updateTicketState(
    shopId: string,
    ticketId: string,
    actorId: string,
    input: TicketStateDto,
  ) {
    if (input.state === 'cancelled' && !input.reason?.trim()) {
      throw new BadRequestException('A cancellation reason is required');
    }
    const updated = await this.database.$transaction(
      async (tx) => {
        const rows = await tx.$queryRaw<TicketRow[]>(Prisma.sql`
        SELECT id,shop_id,source_type,source_id,round_key,token,table_id,table_token,
          waiter_actor_id,status,note,started_at,ready_at,cancelled_at,cancel_reason,
          created_at,updated_at
        FROM kitchen_tickets WHERE shop_id=${shopId}::uuid AND id=${ticketId}::uuid FOR UPDATE
      `);
        const current = rows[0];
        if (!current) throw new NotFoundException('Kitchen ticket not found');
        if (current.status === input.state) return current;
        const allowed =
          (input.state === 'preparing' && current.status === 'new') ||
          (input.state === 'ready' && current.status === 'preparing') ||
          (input.state === 'cancelled' &&
            ['new', 'preparing'].includes(current.status));
        if (!allowed)
          throw new ConflictException(
            'Kitchen ticket state transition is not allowed',
          );
        const cancelled = input.state === 'cancelled';
        const changed = await tx.$queryRaw<TicketRow[]>(Prisma.sql`
        UPDATE kitchen_tickets SET status=${input.state},
          started_at=CASE WHEN ${input.state}='preparing' THEN now() ELSE started_at END,
          started_by=CASE WHEN ${input.state}='preparing' THEN ${actorId}::uuid ELSE started_by END,
          ready_at=CASE WHEN ${input.state}='ready' THEN now() ELSE ready_at END,
          ready_by=CASE WHEN ${input.state}='ready' THEN ${actorId}::uuid ELSE ready_by END,
          cancelled_at=CASE WHEN ${cancelled} THEN now() ELSE cancelled_at END,
          cancelled_by=CASE WHEN ${cancelled} THEN ${actorId}::uuid ELSE cancelled_by END,
          cancel_reason=CASE WHEN ${cancelled} THEN ${input.reason?.trim() ?? null} ELSE cancel_reason END,
          updated_at=now()
        WHERE shop_id=${shopId}::uuid AND id=${ticketId}::uuid
        RETURNING id,shop_id,source_type,source_id,round_key,token,table_id,table_token,
          waiter_actor_id,status,note,started_at,ready_at,cancelled_at,cancel_reason,
          created_at,updated_at
      `);
        await tx.$executeRaw(Prisma.sql`
        UPDATE kitchen_ticket_items SET status=${input.state},
          cancelled_at=CASE WHEN ${cancelled} THEN now() ELSE cancelled_at END,
          cancelled_by=CASE WHEN ${cancelled} THEN ${actorId}::uuid ELSE cancelled_by END,
          cancel_reason=CASE WHEN ${cancelled} THEN ${input.reason?.trim() ?? null} ELSE cancel_reason END,
          updated_at=now()
        WHERE shop_id=${shopId}::uuid AND ticket_id=${ticketId}::uuid
          AND status IN ('new','preparing')
      `);
        await this.audit(
          tx,
          shopId,
          actorId,
          'kitchen.ticket_state_changed',
          ticketId,
          {
            before: current.status,
            state: input.state,
            reason: input.reason?.trim() ?? null,
          },
        );
        return changed[0];
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
    this.publishKitchenEvent(
      updated.status === 'ready'
        ? 'kitchen.ticket.ready'
        : 'kitchen.ticket.updated',
      shopId,
      updated.id,
      updated.status,
    );
    return this.ticket(shopId, updated.id);
  }

  /** Called by order/POS owners inside the transaction which creates the source items. */
  async enqueueItems(
    input: EnqueueKitchenItemsInput,
    tx: Prisma.TransactionClient,
  ) {
    this.validateEnqueue(input);
    const existing = await tx.$queryRaw<TicketRow[]>(Prisma.sql`
      SELECT id,shop_id,source_type,source_id,round_key,token,table_id,table_token,
        waiter_actor_id,status,note,started_at,ready_at,cancelled_at,cancel_reason,
        created_at,updated_at
      FROM kitchen_tickets
      WHERE shop_id=${input.shopId}::uuid AND source_type=${input.sourceType}
        AND source_id=${input.sourceId}::uuid AND round_key=${input.roundKey}
    `);
    if (existing[0]) return this.kitchenTicketSummary(existing[0]);
    const token = await this.nextKitchenToken(tx, input.shopId);
    const ticketId = randomUUID();
    const inserted = await tx.$queryRaw<TicketRow[]>(Prisma.sql`
      INSERT INTO kitchen_tickets(
        id,shop_id,source_type,source_id,round_key,token,table_id,table_token,
        waiter_actor_id,status,note,created_by
      ) VALUES(
        ${ticketId}::uuid,${input.shopId}::uuid,${input.sourceType},${input.sourceId}::uuid,
        ${input.roundKey},${token},${input.tableId ?? null}::uuid,${input.tableToken ?? null},
        ${input.waiterUserId ?? null}::uuid,'new',${input.note ?? null},${input.actorId ?? null}::uuid
      )
      RETURNING id,shop_id,source_type,source_id,round_key,token,table_id,table_token,
        waiter_actor_id,status,note,started_at,ready_at,cancelled_at,cancel_reason,
        created_at,updated_at
    `);
    for (const item of input.items) {
      await tx.$executeRaw(Prisma.sql`
        INSERT INTO kitchen_ticket_items(shop_id,ticket_id,source_item_id,product_id,name,quantity,note)
        VALUES(${input.shopId}::uuid,${ticketId}::uuid,${item.sourceItemId}::uuid,
          ${item.productId ?? null}::uuid,${item.name.trim()},${item.quantity},${item.note?.trim() || null})
      `);
    }
    return this.kitchenTicketSummary(inserted[0]);
  }

  /** Order acceptance hook. The caller passes its transaction client and controls when prep begins. */
  async enqueueOnlineOrder(
    shopId: string,
    orderId: string,
    actorId: string,
    tx: Prisma.TransactionClient,
  ) {
    const order = await tx.$queryRaw<
      Array<{ status: string; notes: string | null }>
    >(Prisma.sql`
      SELECT status,notes FROM orders WHERE shop_id=${shopId}::uuid AND id=${orderId}::uuid FOR UPDATE
    `);
    if (!order[0]) throw new NotFoundException('Order not found');
    if (order[0].status !== 'in_progress') {
      throw new ConflictException(
        'Only an accepted online order can enter preparation',
      );
    }
    const items = await tx.$queryRaw<
      Array<{
        id: string;
        product_id: string | null;
        name: string;
        quantity: number;
        note: string | null;
      }>
    >(Prisma.sql`
      SELECT id,product_id,name,quantity,NULL::text AS note
      FROM order_items WHERE shop_id=${shopId}::uuid AND order_id=${orderId}::uuid
      ORDER BY created_at,id
    `);
    if (!items.length)
      throw new ConflictException('Online order has no items to prepare');
    const result = await this.enqueueItems(
      {
        shopId,
        sourceType: 'online',
        sourceId: orderId,
        roundKey: 'accepted-initial',
        items: items.map((item) => ({
          sourceItemId: item.id,
          productId: item.product_id,
          name: item.name,
          quantity: Number(item.quantity),
          note: item.note,
        })),
        note: order[0].notes,
        actorId,
      },
      tx,
    );
    return result;
  }

  /** Called by an order/POS owner for a source correction; stock return remains external. */
  async cancelSourceItems(
    shopId: string,
    sourceType: KitchenSourceType,
    sourceId: string,
    itemIds: string[],
    reason: string,
    actorId: string,
    tx: Prisma.TransactionClient,
  ) {
    if (!itemIds.length || itemIds.length > 100 || !reason.trim()) {
      throw new BadRequestException(
        'Select items and provide a cancellation reason',
      );
    }
    const ids = Prisma.join(itemIds.map((id) => Prisma.sql`${id}::uuid`));
    const changed = await tx.$queryRaw<
      Array<{ id: string; ticket_id: string }>
    >(Prisma.sql`
      UPDATE kitchen_ticket_items i SET status='cancelled',cancelled_by=${actorId}::uuid,
        cancelled_at=now(),cancel_reason=${reason.trim()},updated_at=now()
      FROM kitchen_tickets t
      WHERE i.shop_id=${shopId}::uuid AND i.ticket_id=t.id AND t.shop_id=i.shop_id
        AND t.source_type=${sourceType} AND t.source_id=${sourceId}::uuid
        AND i.source_item_id IN (${ids}) AND i.status IN ('new','preparing')
      RETURNING i.id,i.ticket_id
    `);
    for (const ticketId of [...new Set(changed.map((row) => row.ticket_id))]) {
      const remaining = await tx.$queryRaw<Array<{ count: bigint }>>(Prisma.sql`
        SELECT count(*) AS count FROM kitchen_ticket_items
        WHERE shop_id=${shopId}::uuid AND ticket_id=${ticketId}::uuid AND status<>'cancelled'
      `);
      if (Number(remaining[0]?.count ?? 0) === 0) {
        await tx.$executeRaw(Prisma.sql`
          UPDATE kitchen_tickets SET status='cancelled',cancelled_at=now(),
            cancelled_by=${actorId}::uuid,cancel_reason=${reason.trim()},updated_at=now()
          WHERE shop_id=${shopId}::uuid AND id=${ticketId}::uuid AND status IN ('new','preparing')
        `);
      }
      await this.audit(
        tx,
        shopId,
        actorId,
        'kitchen.source_items_cancelled',
        ticketId,
        {
          sourceType,
          sourceId,
          itemIds,
          reason: reason.trim(),
        },
      );
    }
    return { cancelledItemCount: changed.length };
  }

  async areas(shopId: string) {
    const rows = await this.database.$queryRaw<
      Array<Record<string, unknown>>
    >(Prisma.sql`
      SELECT id,name,sort_order AS "sortOrder",active FROM dining_areas
      WHERE shop_id=${shopId}::uuid ORDER BY sort_order,name,id
    `);
    return rows;
  }

  async createArea(shopId: string, actorId: string, input: DiningAreaDto) {
    return this.database.$transaction(
      async (tx) => {
        const rows = await tx.$queryRaw<
          Array<Record<string, unknown>>
        >(Prisma.sql`
      INSERT INTO dining_areas(shop_id,name,sort_order,active)
      VALUES(${shopId}::uuid,${input.name.trim()},${input.sortOrder ?? 0},${input.active ?? true})
      RETURNING id,name,sort_order AS "sortOrder",active
    `);
        await this.audit(
          tx,
          shopId,
          actorId,
          'table.area_created',
          String(rows[0].id),
          rows[0],
        );
        return rows[0];
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
  }

  async updateArea(
    shopId: string,
    areaId: string,
    actorId: string,
    input: DiningAreaDto,
  ) {
    return this.database.$transaction(
      async (tx) => {
        const rows = await tx.$queryRaw<
          Array<Record<string, unknown>>
        >(Prisma.sql`
      UPDATE dining_areas SET name=${input.name.trim()},sort_order=${input.sortOrder ?? 0},
        active=${input.active ?? true},updated_at=now()
      WHERE shop_id=${shopId}::uuid AND id=${areaId}::uuid
      RETURNING id,name,sort_order AS "sortOrder",active
    `);
        if (!rows[0]) throw new NotFoundException('Dining area not found');
        await this.audit(
          tx,
          shopId,
          actorId,
          'table.area_updated',
          areaId,
          rows[0],
        );
        return rows[0];
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
  }

  async tables(shopId: string) {
    const rows = await this.database.$queryRaw<
      Array<Record<string, unknown>>
    >(Prisma.sql`
      SELECT t.id,t.area_id AS "areaId",a.name AS "areaName",t.name,t.seats,
        t.active,t.assigned_waiter_id AS "assignedWaiterId",
        s.id AS "sessionId",s.token AS "tableToken",s.guest_count AS "guestCount",
        s.waiter_actor_id AS "waiterUserId",s.opened_at AS "openedAt",
        s.bill_requested_at AS "billRequestedAt",
        coalesce(b.total_minor,0) AS "totalMinor",coalesce(b.paid_minor,0) AS "paidMinor"
      FROM dining_tables t JOIN dining_areas a ON a.id=t.area_id AND a.shop_id=t.shop_id
      LEFT JOIN LATERAL (
        SELECT id,token,guest_count,waiter_actor_id,opened_at,bill_requested_at
        FROM table_sessions WHERE shop_id=t.shop_id AND table_id=t.id AND state='open' LIMIT 1
      ) s ON true
      LEFT JOIN LATERAL (
        SELECT ss.id,
          coalesce((SELECT sum(round(line_total_minor * (quantity-cancelled_quantity) / quantity)::int)
            FROM table_bill_items WHERE shop_id=t.shop_id AND session_id=ss.id),0)
            -ss.discount_minor+ss.rounding_minor AS total_minor,
          coalesce((SELECT sum(paid_minor) FROM table_bill_splits WHERE shop_id=t.shop_id AND session_id=ss.id),0) AS paid_minor
        FROM table_sessions ss WHERE ss.shop_id=t.shop_id AND ss.table_id=t.id AND ss.state='open' LIMIT 1
      ) b ON b.id=s.id
      WHERE t.shop_id=${shopId}::uuid
      ORDER BY a.sort_order,a.name,t.name,t.id
    `);
    return rows.map((row) => ({
      ...row,
      totalMinor: Number(row.totalMinor),
      paidMinor: Number(row.paidMinor),
    }));
  }

  async createTable(shopId: string, actorId: string, input: DiningTableDto) {
    return this.database.$transaction(
      async (tx) => {
        const area = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      SELECT id FROM dining_areas WHERE shop_id=${shopId}::uuid AND id=${input.areaId}::uuid AND active=true
    `);
        if (!area[0])
          throw new NotFoundException('Active dining area not found');
        const rows = await tx.$queryRaw<
          Array<Record<string, unknown>>
        >(Prisma.sql`
      INSERT INTO dining_tables(shop_id,area_id,name,seats,active)
      VALUES(${shopId}::uuid,${input.areaId}::uuid,${input.name.trim()},${input.seats},${input.active ?? true})
      RETURNING id,area_id AS "areaId",name,seats,active
    `);
        await this.audit(
          tx,
          shopId,
          actorId,
          'table.created',
          String(rows[0].id),
          rows[0],
        );
        return rows[0];
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
  }

  async updateTable(
    shopId: string,
    tableId: string,
    actorId: string,
    input: DiningTableDto,
  ) {
    return this.database.$transaction(
      async (tx) => {
        const table = await tx.$queryRaw<
          Array<{ id: string; area_id: string }>
        >(Prisma.sql`
        SELECT id,area_id FROM dining_tables WHERE shop_id=${shopId}::uuid AND id=${tableId}::uuid FOR UPDATE
      `);
        if (!table[0]) throw new NotFoundException('Dining table not found');
        const open = await tx.$queryRaw<
          Array<{ id: string; guest_count: number }>
        >(Prisma.sql`
        SELECT id,guest_count FROM table_sessions
        WHERE shop_id=${shopId}::uuid AND table_id=${tableId}::uuid AND state='open' FOR UPDATE
      `);
        if (
          open.length &&
          (!input.active || input.areaId !== table[0].area_id)
        ) {
          throw new ConflictException(
            'An occupied table cannot be moved or disabled',
          );
        }
        if (open.length && input.seats < Number(open[0].guest_count)) {
          throw new ConflictException(
            'Table seats cannot be reduced below the current guest count',
          );
        }
        const area = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      SELECT id FROM dining_areas WHERE shop_id=${shopId}::uuid AND id=${input.areaId}::uuid AND active=true
    `);
        if (!area[0])
          throw new NotFoundException('Active dining area not found');
        const rows = await tx.$queryRaw<
          Array<Record<string, unknown>>
        >(Prisma.sql`
      UPDATE dining_tables SET area_id=${input.areaId}::uuid,name=${input.name.trim()},seats=${input.seats},
        active=${input.active ?? true},updated_at=now()
      WHERE shop_id=${shopId}::uuid AND id=${tableId}::uuid
      RETURNING id,area_id AS "areaId",name,seats,active
    `);
        await this.audit(
          tx,
          shopId,
          actorId,
          'table.updated',
          tableId,
          rows[0],
        );
        return rows[0];
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
  }

  async openTable(
    shopId: string,
    tableId: string,
    actorId: string,
    input: OpenTableDto,
  ) {
    return this.database.$transaction(
      async (tx) => {
        const table = await tx.$queryRaw<
          Array<{ id: string; name: string; seats: number; active: boolean }>
        >(Prisma.sql`
        SELECT id,name,seats,active FROM dining_tables
        WHERE shop_id=${shopId}::uuid AND id=${tableId}::uuid FOR UPDATE
      `);
        if (!table[0] || !table[0].active)
          throw new NotFoundException('Active dining table not found');
        const existing = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
          SELECT id FROM table_sessions
          WHERE shop_id=${shopId}::uuid AND table_id=${tableId}::uuid AND state='open'
          LIMIT 1
        `);
        if (existing.length)
          throw new ConflictException('This table already has an active bill');
        if (input.guestCount > table[0].seats)
          throw new BadRequestException('Guest count exceeds table seats');
        if (
          (await this.actorType(tx, shopId, actorId)) === 'staff' &&
          input.waiterUserId &&
          input.waiterUserId !== actorId
        ) {
          throw new ForbiddenException('Waiters can only assign themselves');
        }
        if (input.waiterUserId)
          await this.assertOperationalActor(tx, shopId, input.waiterUserId);
        const token = await this.nextTableToken(tx, shopId);
        const sessionId = randomUUID();
        const rows = await tx.$queryRaw<
          Array<Record<string, unknown>>
        >(Prisma.sql`
        INSERT INTO table_sessions(id,shop_id,table_id,token,guest_count,waiter_actor_id,opened_by)
        VALUES(${sessionId}::uuid,${shopId}::uuid,${tableId}::uuid,${token},${input.guestCount},
          ${input.waiterUserId ?? null}::uuid,${actorId}::uuid)
        RETURNING id,table_id AS "tableId",token,guest_count AS "guestCount",
          waiter_actor_id AS "waiterUserId",state,opened_at AS "openedAt"
      `);
        await this.audit(
          tx,
          shopId,
          actorId,
          'table.session_opened',
          sessionId,
          rows[0],
        );
        return rows[0];
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted },
    );
  }

  async session(shopId: string, sessionId: string, actorId?: string) {
    if (actorId)
      await this.assertAssignedWaiter(
        this.database,
        shopId,
        sessionId,
        actorId,
      );
    const sessions = await this.database.$queryRaw<
      Array<Record<string, unknown>>
    >(Prisma.sql`
      SELECT s.id,s.table_id AS "tableId",t.name AS "tableName",a.name AS "areaName",
        s.token,s.guest_count AS "guestCount",s.waiter_actor_id AS "waiterUserId",s.state,
        s.discount_minor AS "discountMinor",s.rounding_minor AS "roundingMinor",
        s.opened_at AS "openedAt",s.closed_at AS "closedAt"
      FROM table_sessions s JOIN dining_tables t ON t.id=s.table_id AND t.shop_id=s.shop_id
      JOIN dining_areas a ON a.id=t.area_id AND a.shop_id=t.shop_id
      WHERE s.shop_id=${shopId}::uuid AND s.id=${sessionId}::uuid
    `);
    if (!sessions[0]) throw new NotFoundException('Table session not found');
    const [items, shares] = await Promise.all([
      this.database.$queryRaw<Array<Record<string, unknown>>>(Prisma.sql`
        SELECT id,product_id AS "productId",name,quantity,cancelled_quantity AS "cancelledQuantity",
          unit_price_minor AS "unitPriceMinor",
          round(line_total_minor * (quantity-cancelled_quantity) / quantity)::int AS "lineTotalMinor",
          note,round_key AS "roundKey",created_at AS "createdAt",
          served_at AS "servedAt",
          (SELECT k.status FROM table_item_rounds r
           JOIN kitchen_ticket_items k ON k.shop_id=r.shop_id AND k.ticket_id=r.ticket_id
           WHERE r.shop_id=table_bill_items.shop_id AND r.session_id=table_bill_items.session_id
             AND r.round_key=table_bill_items.round_key AND k.source_item_id=table_bill_items.source_item_id
           LIMIT 1) AS "kitchenStatus"
        FROM table_bill_items WHERE shop_id=${shopId}::uuid AND session_id=${sessionId}::uuid
        ORDER BY created_at,id
      `),
      this.database.$queryRaw<Array<Record<string, unknown>>>(Prisma.sql`
        SELECT id,split_number AS "splitNumber",label,method,total_minor AS "totalMinor",
          paid_minor AS "paidMinor",locked_at AS "lockedAt"
        FROM table_bill_splits WHERE shop_id=${shopId}::uuid AND session_id=${sessionId}::uuid
        ORDER BY split_number
      `),
    ]);
    const totalMinor =
      items.reduce((sum, item) => sum + Number(item.lineTotalMinor), 0) -
      Number(sessions[0].discountMinor) +
      Number(sessions[0].roundingMinor);
    const paidMinor = shares.reduce(
      (sum, share) => sum + Number(share.paidMinor),
      0,
    );
    const requirement = await this.paymentRequirement(
      shopId,
      'pos',
      totalMinor,
      this.database,
    );
    const depositCollectedMinor = await this.tableDepositBalance(
      this.database,
      shopId,
      sessionId,
    );
    const depositPendingMinor = await this.pendingTableDepositBalance(
      this.database,
      shopId,
      sessionId,
    );
    const deposits = await this.database.$queryRaw<
      Array<Record<string, unknown>>
    >(Prisma.sql`
      SELECT d.id,d.method,d.status,d.amount_minor AS "amountMinor",
        coalesce((SELECT sum(r.amount_minor) FROM table_deposit_refunds r
          WHERE r.shop_id=d.shop_id AND r.session_id=d.session_id AND r.deposit_id=d.id),0)::int AS "refundedMinor",
        d.register_entry_id AS "registerEntryId",d.waiter_movement_id AS "waiterMovementId",
        d.created_at AS "createdAt"
      FROM table_deposits d WHERE d.shop_id=${shopId}::uuid AND d.session_id=${sessionId}::uuid
      ORDER BY d.created_at,d.id
    `);
    return {
      ...sessions[0],
      items,
      shares,
      totalMinor,
      paidMinor,
      dueMinor: Math.max(0, totalMinor - paidMinor),
      paymentTiming: requirement.timing,
      depositRequiredMinor: requirement.requiredAdvanceMinor,
      depositCollectedMinor,
      depositPendingMinor,
      depositDueMinor: Math.max(
        0,
        requirement.requiredAdvanceMinor -
          depositCollectedMinor -
          depositPendingMinor,
      ),
      deposits,
    };
  }

  async addSessionItems(
    shopId: string,
    sessionId: string,
    actorId: string,
    input: AddTableItemsDto,
  ) {
    if (
      new Set(input.items.map((item) => item.productId)).size !==
      input.items.length
    ) {
      throw new BadRequestException(
        'Add each product once per round and combine its quantity',
      );
    }
    const ticket = await this.database.$transaction(
      async (tx) => {
        const session = await tx.$queryRaw<
          Array<{
            id: string;
            table_id: string;
            token: string;
            waiter_actor_id: string | null;
            state: string;
          }>
        >(Prisma.sql`
        SELECT id,table_id,token,waiter_actor_id,state,discount_minor
        FROM table_sessions WHERE shop_id=${shopId}::uuid AND id=${sessionId}::uuid FOR UPDATE
      `);
        if (!session[0] || session[0].state !== 'open')
          throw new ConflictException('Table session is not open');
        await this.assertAssignedWaiter(tx, shopId, sessionId, actorId);
        const prior = await tx.$queryRaw<
          Array<{ ticket_id: string }>
        >(Prisma.sql`
        SELECT ticket_id FROM table_item_rounds
        WHERE shop_id=${shopId}::uuid AND session_id=${sessionId}::uuid AND round_key=${input.idempotencyKey}
      `);
        if (prior[0])
          return this.kitchenTicketSummaryById(tx, shopId, prior[0].ticket_id);
        const pendingPrior = await tx.$queryRaw<
          Array<{ status: string; ticket_id: string | null }>
        >(Prisma.sql`
          SELECT status,ticket_id FROM table_pending_rounds
          WHERE shop_id=${shopId}::uuid AND session_id=${sessionId}::uuid AND round_key=${input.idempotencyKey}
        `);
        if (pendingPrior[0]?.status === 'pending')
          return {
            ticketId: null,
            token: session[0].token,
            state: 'awaiting_deposit',
            roundKey: input.idempotencyKey,
          };
        if (pendingPrior[0]?.ticket_id)
          return this.kitchenTicketSummaryById(
            tx,
            shopId,
            pendingPrior[0].ticket_id,
          );
        const ids = [...new Set(input.items.map((item) => item.productId))];
        const catalog = await tx.$queryRaw<
          Array<{
            id: string;
            name: string;
            pos_enabled: boolean | null;
          }>
        >(Prisma.sql`
        SELECT p.id,p.name,i.pos_enabled
        FROM products p LEFT JOIN inventory_items i ON i.shop_id=p.shop_id AND i.product_id=p.id
        WHERE p.shop_id=${shopId}::uuid AND p.id IN (${Prisma.join(ids.map((id) => Prisma.sql`${id}::uuid`))})
          AND p.deleted_at IS NULL AND p.is_active=true
      `);
        const byId = new Map(catalog.map((item) => [item.id, item]));
        if (byId.size !== ids.length)
          throw new BadRequestException('One or more products are unavailable');
        for (const item of input.items) {
          const product = byId.get(item.productId)!;
          if (product.pos_enabled === false)
            throw new BadRequestException(
              `${product.name} is not enabled for POS`,
            );
        }
        const sourceLineIds = input.items.map(() => randomUUID());
        const stockSnapshots =
          await this.tableStock.reserveTableItemsInTransaction({
            tx,
            shopId,
            sessionId,
            actorId,
            roundKey: input.idempotencyKey,
            items: input.items.map((item, index) => ({
              ...item,
              sourceLineId: sourceLineIds[index],
            })),
          });
        const snapshots: TableItemSnapshot[] = stockSnapshots.map(
          (snapshot, index) => {
            const item = input.items[index];
            return {
              sourceItemId: sourceLineIds[index],
              productId: snapshot.productId,
              name: snapshot.name,
              quantity: snapshot.quantity,
              unitPriceMinor: snapshot.unitPriceMinor,
              unit: snapshot.unit,
              costMode: snapshot.costMode,
              costMinor: snapshot.costMinor,
              note: item.note?.trim() || null,
            };
          },
        );
        const billItemIds: string[] = [];
        const billItemAmounts = new Map<
          string,
          { quantity: number; amountMinor: number }
        >();
        for (const item of snapshots) {
          const lineTotalMinor = Math.floor(
            item.unitPriceMinor * item.quantity + 0.5,
          );
          if (!Number.isSafeInteger(lineTotalMinor) || lineTotalMinor < 0) {
            throw new BadRequestException(
              'Item quantity produces an invalid bill amount',
            );
          }
          await tx.$executeRaw(Prisma.sql`
          INSERT INTO table_bill_items(id,shop_id,session_id,round_key,source_item_id,product_id,
            name,quantity,unit_price_minor,line_total_minor,note,created_by,inventory_unit,cost_mode_snapshot,cost_minor_snapshot)
          VALUES(${item.sourceItemId}::uuid,${shopId}::uuid,${sessionId}::uuid,${input.idempotencyKey},
            ${item.sourceItemId}::uuid,${item.productId}::uuid,${item.name},${item.quantity},
            ${item.unitPriceMinor},${lineTotalMinor},${item.note},${actorId}::uuid,
            ${item.unit},${item.costMode},${item.costMinor})
        `);
          billItemIds.push(item.sourceItemId);
          billItemAmounts.set(item.sourceItemId, {
            quantity: item.quantity,
            amountMinor: lineTotalMinor,
          });
        }
        const splitRows = await tx.$queryRaw<
          Array<{
            id: string;
            split_number: number;
            total_minor: number;
            paid_minor: number;
          }>
        >(Prisma.sql`
        SELECT id,split_number,total_minor,paid_minor FROM table_bill_splits
        WHERE shop_id=${shopId}::uuid AND session_id=${sessionId}::uuid
        ORDER BY split_number FOR UPDATE
      `);
        if (splitRows.length) {
          const amountMinor = [...billItemAmounts.values()].reduce(
            (sum, item) => sum + item.amountMinor,
            0,
          );
          let share = splitRows.find(
            (row) => Number(row.paid_minor) < Number(row.total_minor),
          );
          if (!share) {
            const id = randomUUID();
            const splitNumber =
              splitRows.reduce(
                (max, row) => Math.max(max, row.split_number),
                0,
              ) + 1;
            await tx.$executeRaw(Prisma.sql`
            INSERT INTO table_bill_splits(id,shop_id,session_id,split_number,label,method,total_minor)
            VALUES(${id}::uuid,${shopId}::uuid,${sessionId}::uuid,${splitNumber},'Additional items','custom',${amountMinor})
          `);
            share = {
              id,
              split_number: splitNumber,
              total_minor: amountMinor,
              paid_minor: 0,
            };
          } else {
            await tx.$executeRaw(Prisma.sql`
            UPDATE table_bill_splits SET total_minor=total_minor+${amountMinor},updated_at=now()
            WHERE shop_id=${shopId}::uuid AND id=${share.id}::uuid
          `);
          }
          for (const itemId of billItemIds) {
            const allocation = billItemAmounts.get(itemId)!;
            await tx.$executeRaw(Prisma.sql`
            INSERT INTO table_bill_split_items(shop_id,session_id,split_id,bill_item_id,quantity,allocated_minor)
            VALUES(${shopId}::uuid,${sessionId}::uuid,${share.id}::uuid,${itemId}::uuid,
              ${allocation.quantity},${allocation.amountMinor})
          `);
          }
        }
        const bill = await this.sessionWithClient(tx, shopId, sessionId);
        const requirement = await this.paymentRequirement(
          shopId,
          'pos',
          bill.totalMinor,
          tx,
        );
        const deposits = await this.tableDepositBalance(tx, shopId, sessionId);
        if (deposits < requirement.requiredAdvanceMinor) {
          await tx.$executeRaw(Prisma.sql`
            INSERT INTO table_pending_rounds(shop_id,session_id,round_key,required_advance_minor)
            VALUES(${shopId}::uuid,${sessionId}::uuid,${input.idempotencyKey},${requirement.requiredAdvanceMinor})
          `);
          await this.audit(
            tx,
            shopId,
            actorId,
            'table.items_waiting_for_deposit',
            sessionId,
            {
              itemCount: billItemIds.length,
              roundKey: input.idempotencyKey,
              requiredAdvanceMinor: requirement.requiredAdvanceMinor,
              depositedMinor: deposits,
            },
          );
          return {
            ticketId: null,
            token: session[0].token,
            state: 'awaiting_deposit',
            roundKey: input.idempotencyKey,
          };
        }
        await this.tableStock.consumeReservedTableItemsInTransaction({
          tx,
          shopId,
          sessionId,
          actorId,
          roundKey: input.idempotencyKey,
        });
        const ticket = await this.enqueueItems(
          {
            shopId,
            sourceType: 'table',
            sourceId: sessionId,
            roundKey: input.idempotencyKey,
            items: snapshots,
            tableId: session[0].table_id,
            tableToken: session[0].token,
            waiterUserId: session[0].waiter_actor_id,
            actorId,
          },
          tx,
        );
        await tx.$executeRaw(Prisma.sql`
          INSERT INTO table_item_rounds(shop_id,session_id,round_key,ticket_id)
          VALUES(${shopId}::uuid,${sessionId}::uuid,${input.idempotencyKey},${ticket.ticketId}::uuid)
        `);
        await this.audit(tx, shopId, actorId, 'table.items_added', sessionId, {
          itemCount: billItemIds.length,
          roundKey: input.idempotencyKey,
          ticketId: ticket.ticketId,
        });
        await tx.$executeRaw(Prisma.sql`
          INSERT INTO table_pending_rounds(shop_id,session_id,round_key,required_advance_minor,status,ticket_id)
          VALUES(${shopId}::uuid,${sessionId}::uuid,${input.idempotencyKey},${requirement.requiredAdvanceMinor},'queued',${ticket.ticketId}::uuid)
        `);
        return ticket;
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
    if (ticket.ticketId) this.notifyTicketEnqueued(shopId, ticket);
    return ticket;
  }

  async cancelTableItem(
    shopId: string,
    sessionId: string,
    billItemId: string,
    actorId: string,
    input: CancelTableItemDto,
  ) {
    return this.database.$transaction(
      async (tx) => {
        if ((await this.actorType(tx, shopId, actorId)) === 'staff')
          throw new ForbiddenException(
            'Waiters must request item cancellation for owner review',
          );
        await this.assertEditableSession(tx, shopId, sessionId);
        await this.assertAssignedWaiter(tx, shopId, sessionId, actorId);
        await this.assertNoSplits(tx, shopId, sessionId);
        const items = await tx.$queryRaw<
          Array<{
            source_item_id: string;
            round_key: string;
            product_id: string;
            status: string | null;
          }>
        >(Prisma.sql`
          SELECT i.source_item_id,i.round_key,i.product_id,k.status FROM table_bill_items i
          JOIN table_sessions s ON s.id=i.session_id AND s.shop_id=i.shop_id
          LEFT JOIN table_item_rounds r ON r.shop_id=i.shop_id AND r.session_id=i.session_id AND r.round_key=i.round_key
          LEFT JOIN kitchen_ticket_items k ON k.shop_id=i.shop_id AND k.ticket_id=r.ticket_id AND k.source_item_id=i.source_item_id
          WHERE i.shop_id=${shopId}::uuid AND i.session_id=${sessionId}::uuid AND i.id=${billItemId}::uuid
          FOR UPDATE OF i
        `);
        const item = items[0];
        if (!item) throw new NotFoundException('Active table item not found');
        if (item.status && !['new', 'preparing'].includes(item.status))
          throw new ConflictException(
            'Ready or served items need a POS return instead of table cancellation',
          );
        if (!item.status) {
          const release =
            input.disposition === 'unused'
              ? this.tableStock.releaseUnusedTableItemsInTransaction.bind(
                  this.tableStock,
                )
              : this.tableStock.wasteReservedTableItemsInTransaction.bind(
                  this.tableStock,
                );
          await release({
            tx,
            shopId,
            sessionId,
            actorId,
            roundKey: item.round_key,
            sourceLineId: item.source_item_id,
            reason: input.reason,
          });
        }
        const subtotalBeforeCancellation = await this.tableSubtotal(
          tx,
          shopId,
          sessionId,
        );
        const result = await this.tableStock.cancelTableItemInTransaction({
          tx,
          shopId,
          sessionId,
          billItemId,
          actorId,
          reason: input.reason,
          disposition: input.disposition,
        });
        await this.cancelSourceItems(
          shopId,
          'table',
          sessionId,
          [item.source_item_id],
          input.reason,
          actorId,
          tx,
        );
        await this.reconcileTableAdjustment(
          tx,
          shopId,
          sessionId,
          subtotalBeforeCancellation,
        );
        await this.audit(
          tx,
          shopId,
          actorId,
          'table.item_cancelled',
          billItemId,
          {
            disposition: input.disposition,
            reason: input.reason.trim(),
          },
        );
        return result;
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
  }

  async serveTableItem(
    shopId: string,
    sessionId: string,
    billItemId: string,
    actorId: string,
  ) {
    return this.database.$transaction(async (tx) => {
      await this.assertEditableSession(tx, shopId, sessionId);
      await this.assertAssignedWaiter(tx, shopId, sessionId, actorId);
      const rows = await tx.$queryRaw<
        Array<{ status: string; served_at: Date | null }>
      >(Prisma.sql`
        SELECT k.status,i.served_at FROM table_bill_items i
        JOIN table_item_rounds r ON r.shop_id=i.shop_id AND r.session_id=i.session_id AND r.round_key=i.round_key
        JOIN kitchen_ticket_items k ON k.shop_id=i.shop_id AND k.ticket_id=r.ticket_id AND k.source_item_id=i.source_item_id
        WHERE i.shop_id=${shopId}::uuid AND i.session_id=${sessionId}::uuid AND i.id=${billItemId}::uuid
        FOR UPDATE OF i
      `);
      const item = rows[0];
      if (!item) throw new NotFoundException('Table item not found');
      if (item.status !== 'ready')
        throw new ConflictException('Only ready items can be marked served');
      if (item.served_at)
        return { billItemId, servedAt: item.served_at, alreadyServed: true };
      const updated = await tx.$queryRaw<Array<{ served_at: Date }>>(Prisma.sql`
        UPDATE table_bill_items SET served_at=now(),served_by=${actorId}::uuid
        WHERE shop_id=${shopId}::uuid AND session_id=${sessionId}::uuid AND id=${billItemId}::uuid
        RETURNING served_at
      `);
      await this.audit(tx, shopId, actorId, 'table.item_served', billItemId, {
        servedAt: updated[0].served_at,
      });
      return {
        billItemId,
        servedAt: updated[0].served_at,
        alreadyServed: false,
      };
    });
  }

  async requestTableItemCancellation(
    shopId: string,
    sessionId: string,
    billItemId: string,
    actorId: string,
    input: RequestTableItemCancellationDto,
  ) {
    return this.database.$transaction(async (tx) => {
      await this.assertEditableSession(tx, shopId, sessionId);
      await this.assertAssignedWaiter(tx, shopId, sessionId, actorId);
      await this.assertNoSplits(tx, shopId, sessionId);
      const items = await tx.$queryRaw<
        Array<{ status: string | null }>
      >(Prisma.sql`
        SELECT k.status
        FROM table_bill_items i
        LEFT JOIN table_item_rounds r ON r.shop_id=i.shop_id AND r.session_id=i.session_id AND r.round_key=i.round_key
        LEFT JOIN kitchen_ticket_items k ON k.shop_id=i.shop_id AND k.ticket_id=r.ticket_id AND k.source_item_id=i.source_item_id
        WHERE i.shop_id=${shopId}::uuid AND i.session_id=${sessionId}::uuid AND i.id=${billItemId}::uuid
        FOR UPDATE OF i
      `);
      if (!items[0]) throw new NotFoundException('Active table item not found');
      if (items[0].status && !['new', 'preparing'].includes(items[0].status))
        throw new ConflictException(
          'Ready or served items cannot be cancelled',
        );
      const existing = await tx.$queryRaw<
        Array<Record<string, unknown>>
      >(Prisma.sql`
        SELECT id,shop_id AS "shopId",session_id AS "sessionId",bill_item_id AS "billItemId",
          requested_by AS "requestedBy",reason,status,created_at AS "createdAt"
        FROM table_cancellation_requests
        WHERE shop_id=${shopId}::uuid AND bill_item_id=${billItemId}::uuid AND status='pending'
        FOR UPDATE
      `);
      if (existing[0]) return existing[0];
      const requestId = randomUUID();
      const rows = await tx.$queryRaw<
        Array<Record<string, unknown>>
      >(Prisma.sql`
        INSERT INTO table_cancellation_requests(id,shop_id,session_id,bill_item_id,requested_by,reason)
        VALUES(${requestId}::uuid,${shopId}::uuid,${sessionId}::uuid,${billItemId}::uuid,${actorId}::uuid,${input.reason.trim()})
        RETURNING id,shop_id AS "shopId",session_id AS "sessionId",bill_item_id AS "billItemId",
          requested_by AS "requestedBy",reason,status,created_at AS "createdAt"
      `);
      await this.audit(
        tx,
        shopId,
        actorId,
        'table.item_cancellation_requested',
        billItemId,
        {
          requestId,
          reason: input.reason.trim(),
        },
      );
      return rows[0];
    });
  }

  async pendingTableItemCancellations(shopId: string) {
    return this.database.$queryRaw<Array<Record<string, unknown>>>(Prisma.sql`
      SELECT r.id,r.session_id AS "sessionId",r.bill_item_id AS "billItemId",
        r.requested_by AS "requestedBy",r.reason,r.created_at AS "createdAt",
        i.name AS "itemName",i.quantity,t.name AS "tableName",s.token AS "tableToken"
      FROM table_cancellation_requests r
      JOIN table_bill_items i ON i.id=r.bill_item_id AND i.shop_id=r.shop_id
      JOIN table_sessions s ON s.id=r.session_id AND s.shop_id=r.shop_id
      JOIN dining_tables t ON t.id=s.table_id AND t.shop_id=s.shop_id
      WHERE r.shop_id=${shopId}::uuid AND r.status='pending'
      ORDER BY r.created_at,r.id
    `);
  }

  async reviewTableItemCancellation(
    shopId: string,
    requestId: string,
    actorId: string,
    input: ReviewTableItemCancellationDto,
  ) {
    return this.database.$transaction(
      async (tx) => {
        if ((await this.actorType(tx, shopId, actorId)) !== 'user')
          throw new ForbiddenException(
            'Only the shop owner can review cancellation requests',
          );
        const requests = await tx.$queryRaw<
          Array<{
            session_id: string;
            bill_item_id: string;
            reason: string;
            status: string;
          }>
        >(Prisma.sql`
          SELECT session_id,bill_item_id,reason,status FROM table_cancellation_requests
          WHERE shop_id=${shopId}::uuid AND id=${requestId}::uuid FOR UPDATE
        `);
        const request = requests[0];
        if (!request)
          throw new NotFoundException('Cancellation request not found');
        if (request.status !== 'pending')
          throw new ConflictException(
            'Cancellation request was already reviewed',
          );
        if (input.status === 'approved' && !input.disposition)
          throw new BadRequestException(
            'Choose whether the item was unused or wasted',
          );

        let stockResult: unknown = undefined;
        if (input.status === 'approved') {
          await this.assertEditableSession(tx, shopId, request.session_id);
          await this.assertNoSplits(tx, shopId, request.session_id);
          const itemRows = await tx.$queryRaw<
            Array<{
              source_item_id: string;
              round_key: string;
              product_id: string;
              status: string | null;
            }>
          >(Prisma.sql`
            SELECT i.source_item_id,i.round_key,i.product_id,k.status FROM table_bill_items i
            LEFT JOIN table_item_rounds r ON r.shop_id=i.shop_id AND r.session_id=i.session_id AND r.round_key=i.round_key
            LEFT JOIN kitchen_ticket_items k ON k.shop_id=i.shop_id AND k.ticket_id=r.ticket_id AND k.source_item_id=i.source_item_id
            WHERE i.shop_id=${shopId}::uuid AND i.session_id=${request.session_id}::uuid AND i.id=${request.bill_item_id}::uuid
            FOR UPDATE OF i
          `);
          const item = itemRows[0];
          if (
            !item ||
            (item.status && !['new', 'preparing'].includes(item.status))
          )
            throw new ConflictException(
              'Item is no longer eligible for cancellation',
            );
          if (!item.status) {
            const release =
              input.disposition === 'unused'
                ? this.tableStock.releaseUnusedTableItemsInTransaction.bind(
                    this.tableStock,
                  )
                : this.tableStock.wasteReservedTableItemsInTransaction.bind(
                    this.tableStock,
                  );
            await release({
              tx,
              shopId,
              sessionId: request.session_id,
              actorId,
              roundKey: item.round_key,
              sourceLineId: item.source_item_id,
              reason: request.reason,
            });
          }
          const subtotalBeforeCancellation = await this.tableSubtotal(
            tx,
            shopId,
            request.session_id,
          );
          stockResult = await this.tableStock.cancelTableItemInTransaction({
            tx,
            shopId,
            sessionId: request.session_id,
            billItemId: request.bill_item_id,
            actorId,
            reason: request.reason,
            disposition: input.disposition!,
          });
          await this.cancelSourceItems(
            shopId,
            'table',
            request.session_id,
            [item.source_item_id],
            request.reason,
            actorId,
            tx,
          );
          await this.reconcileTableAdjustment(
            tx,
            shopId,
            request.session_id,
            subtotalBeforeCancellation,
          );
        }
        const rows = await tx.$queryRaw<
          Array<Record<string, unknown>>
        >(Prisma.sql`
          UPDATE table_cancellation_requests SET status=${input.status},
            disposition=${input.status === 'approved' ? input.disposition : null},
            decision_reason=${input.decisionReason?.trim() || null},decided_by=${actorId}::uuid,decided_at=now()
          WHERE shop_id=${shopId}::uuid AND id=${requestId}::uuid
          RETURNING id,status,disposition,decision_reason AS "decisionReason",decided_at AS "decidedAt"
        `);
        await this.audit(
          tx,
          shopId,
          actorId,
          `table.item_cancellation_${input.status}`,
          request.bill_item_id,
          {
            requestId,
            disposition: input.disposition ?? null,
            decisionReason: input.decisionReason?.trim() || null,
          },
        );
        return { ...rows[0], stockResult };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
  }

  async assignWaiter(
    shopId: string,
    sessionId: string,
    actorId: string,
    input: AssignWaiterDto,
  ) {
    return this.database.$transaction(async (tx) => {
      const session = await tx.$queryRaw<
        Array<{ id: string; state: string }>
      >(Prisma.sql`
        SELECT id,state FROM table_sessions WHERE shop_id=${shopId}::uuid AND id=${sessionId}::uuid FOR UPDATE
      `);
      if (!session[0] || session[0].state !== 'open')
        throw new NotFoundException('Open table session not found');
      const actorType = await this.actorType(tx, shopId, actorId);
      if (actorType === 'staff' && input.waiterUserId !== actorId)
        throw new ForbiddenException('Waiters can only assign themselves');
      await this.assertAssignedWaiter(tx, shopId, sessionId, actorId, true);
      if (input.waiterUserId)
        await this.assertOperationalActor(tx, shopId, input.waiterUserId);
      const changed = await tx.$queryRaw<
        Array<Record<string, unknown>>
      >(Prisma.sql`
        UPDATE table_sessions SET waiter_actor_id=${input.waiterUserId ?? null}::uuid,updated_at=now()
        WHERE shop_id=${shopId}::uuid AND id=${sessionId}::uuid
        RETURNING id,waiter_actor_id AS "waiterUserId"
      `);
      await tx.$executeRaw(Prisma.sql`
        UPDATE dining_tables SET assigned_waiter_id=${input.waiterUserId ?? null}::uuid,updated_at=now()
        WHERE shop_id=${shopId}::uuid AND id=(SELECT table_id FROM table_sessions WHERE id=${sessionId}::uuid)
      `);
      await this.audit(
        tx,
        shopId,
        actorId,
        'table.waiter_assigned',
        sessionId,
        changed[0],
      );
      return changed[0];
    });
  }

  async requestBill(shopId: string, sessionId: string, actorId: string) {
    const result = await this.database.$transaction(async (tx) => {
      await this.assertAssignedWaiter(tx, shopId, sessionId, actorId);
      const rows = await tx.$queryRaw<
        Array<Record<string, unknown>>
      >(Prisma.sql`
      UPDATE table_sessions SET bill_requested_at=now(),updated_at=now()
      WHERE shop_id=${shopId}::uuid AND id=${sessionId}::uuid AND state='open'
      RETURNING id,bill_requested_at AS "billRequestedAt"
    `);
      if (!rows[0]) throw new NotFoundException('Open table session not found');
      await this.audit(
        tx,
        shopId,
        actorId,
        'table.bill_requested',
        sessionId,
        rows[0],
      );
      return rows[0];
    });
    this.realtime.publish('kitchen.ticket.updated', {
      shopId,
      toneId: null,
      state: 'bill_requested',
    });
    return result;
  }

  async setTableAdjustment(
    shopId: string,
    sessionId: string,
    actorId: string,
    input: TableAdjustmentDto,
    tx?: Prisma.TransactionClient,
  ): Promise<ProvisionalBillView> {
    if (!tx) {
      return this.database.$transaction(
        (manager) =>
          this.setTableAdjustment(shopId, sessionId, actorId, input, manager),
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      );
    }
    const client = tx;
    const openSession = await client.$queryRaw<
      Array<{ id: string }>
    >(Prisma.sql`
      SELECT id FROM table_sessions
      WHERE shop_id=${shopId}::uuid AND id=${sessionId}::uuid AND state='open' FOR UPDATE
    `);
    if (!openSession[0])
      throw new NotFoundException('Open table session not found');
    await this.assertAssignedWaiter(client, shopId, sessionId, actorId);
    const { discountMinor, roundingMinor } = input;
    if (
      !Number.isInteger(discountMinor) ||
      discountMinor < 0 ||
      !Number.isInteger(roundingMinor) ||
      roundingMinor < -99 ||
      roundingMinor > 99
    ) {
      throw new BadRequestException('Bill adjustment values are invalid');
    }
    const result = await client.$queryRaw<Array<{ total: bigint }>>(Prisma.sql`
      SELECT coalesce(sum(round(line_total_minor * (quantity-cancelled_quantity) / quantity)::int),0) AS total
      FROM table_bill_items
      WHERE shop_id=${shopId}::uuid AND session_id=${sessionId}::uuid
    `);
    const subtotal = Number(result[0]?.total ?? 0);
    const actorType = await this.actorType(client, shopId, actorId);
    const settings = await client.$queryRaw<
      Array<{ staff_discount_percent: number; below_cost: string }>
    >(Prisma.sql`
      SELECT coalesce(p.staff_discount_percent,0) AS staff_discount_percent,
        coalesce(s.below_cost,m.below_cost,'approval') AS below_cost
      FROM shops s LEFT JOIN pos_settings p ON p.shop_id=s.id
      LEFT JOIN shop_models m ON m.id=s.business_model_id
      WHERE s.id=${shopId}::uuid
    `);
    const effectiveDiscount = discountMinor - roundingMinor;
    if (
      actorType === 'staff' &&
      BigInt(effectiveDiscount) * 100n >
        BigInt(subtotal) * BigInt(settings[0]?.staff_discount_percent ?? 0)
    )
      throw new ForbiddenException({
        code: 'DISCOUNT_OWNER_REQUIRED',
        message: 'The table adjustment exceeds the staff discount limit',
      });
    if (
      discountMinor > subtotal ||
      subtotal - discountMinor + roundingMinor < 0
    ) {
      throw new BadRequestException(
        'Discount or rounding exceeds the bill value',
      );
    }
    const existing = await client.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      SELECT id FROM table_bill_splits WHERE shop_id=${shopId}::uuid AND session_id=${sessionId}::uuid LIMIT 1
    `);
    if (existing.length)
      throw new ConflictException(
        'Bill adjustments are locked after splitting',
      );
    const costLines = await client.$queryRaw<
      Array<{
        id: string;
        line_total_minor: number;
        cost_minor_snapshot: number | null;
      }>
    >(Prisma.sql`
      SELECT id,round(line_total_minor*(quantity-cancelled_quantity)/quantity)::int AS line_total_minor,
        cost_minor_snapshot
      FROM table_bill_items WHERE shop_id=${shopId}::uuid AND session_id=${sessionId}::uuid
        AND cancelled_quantity<quantity ORDER BY id FOR UPDATE
    `);
    const belowCost = costLines.some((line) => {
      if (line.cost_minor_snapshot === null) return false;
      const allocated = subtotal
        ? Math.floor(
            (effectiveDiscount * line.line_total_minor) / subtotal + 0.5,
          )
        : 0;
      return line.line_total_minor - allocated < line.cost_minor_snapshot;
    });
    const belowCostPolicy = settings[0]?.below_cost ?? 'approval';
    if (belowCost && belowCostPolicy === 'block')
      throw new ForbiddenException('Sales below cost are disabled');
    if (
      belowCost &&
      belowCostPolicy === 'approval' &&
      (actorType !== 'user' || !input.belowCostApprovalReason?.trim())
    )
      throw new ForbiddenException({
        code: 'OWNER_APPROVAL_REQUIRED',
        message:
          'An owner must approve the below-cost adjustment with a reason',
      });
    const changed = await client.$executeRaw(Prisma.sql`
      UPDATE table_sessions SET discount_minor=${discountMinor},rounding_minor=${roundingMinor},updated_at=now()
      WHERE shop_id=${shopId}::uuid AND id=${sessionId}::uuid AND state='open'
    `);
    if (!changed) throw new NotFoundException('Open table session not found');
    await this.audit(
      client,
      shopId,
      actorId,
      'table.bill_adjusted',
      sessionId,
      {
        discountMinor,
        roundingMinor,
        belowCostApprovalReason:
          belowCost && belowCostPolicy === 'approval'
            ? input.belowCostApprovalReason!.trim()
            : null,
        belowCostPolicy,
      },
    );
    return this.provisionalBill(shopId, sessionId, client);
  }

  async provisionalBill(
    shopId: string,
    sessionId: string,
    client: PrismaClient | Prisma.TransactionClient = this.database,
    actorId?: string,
  ): Promise<ProvisionalBillView> {
    if (actorId)
      await this.assertAssignedWaiter(client, shopId, sessionId, actorId);
    const session = await this.sessionWithClient(client, shopId, sessionId);
    return {
      sessionId,
      token: session.token,
      items: session.items,
      subtotalMinor: session.subtotalMinor,
      discountMinor: session.discountMinor,
      roundingMinor: session.roundingMinor,
      totalMinor: session.totalMinor,
      paidMinor: session.paidMinor,
      dueMinor: session.dueMinor,
    };
  }

  async createSplits(
    shopId: string,
    sessionId: string,
    actorId: string,
    input: CreateBillSplitsDto,
  ) {
    return this.database.$transaction(
      async (tx) => {
        await this.assertAssignedWaiter(tx, shopId, sessionId, actorId);
        const session = await this.sessionWithClient(
          tx,
          shopId,
          sessionId,
          true,
        );
        if (session.state !== 'open')
          throw new ConflictException('Table session is not open');
        if (session.shares.length)
          throw new ConflictException('This bill already has shares');
        const totalMinor = session.totalMinor;
        if (totalMinor <= 0)
          throw new BadRequestException(
            'A bill must contain a positive amount before splitting',
          );
        const allocations = this.calculateSplit(
          input,
          session.items,
          totalMinor,
        );
        const shares: Array<{
          id: string;
          label: string;
          totalMinor: number;
          paidMinor: number;
          lockedAt: Date | null;
        }> = [];
        for (let index = 0; index < allocations.length; index++) {
          const allocation = allocations[index];
          const id = randomUUID();
          await tx.$executeRaw(Prisma.sql`
          INSERT INTO table_bill_splits(id,shop_id,session_id,split_number,label,method,total_minor)
          VALUES(${id}::uuid,${shopId}::uuid,${sessionId}::uuid,${index + 1},
            ${allocation.label},${input.method},${allocation.totalMinor})
        `);
          for (const item of allocation.items) {
            await tx.$executeRaw(Prisma.sql`
            INSERT INTO table_bill_split_items(shop_id,session_id,split_id,bill_item_id,quantity,allocated_minor)
            VALUES(${shopId}::uuid,${sessionId}::uuid,${id}::uuid,${item.billItemId}::uuid,
              ${item.quantity},${item.allocatedMinor})
          `);
          }
          shares.push({
            id,
            label: allocation.label,
            totalMinor: allocation.totalMinor,
            paidMinor: 0,
            lockedAt: null,
          });
        }
        const depositRows = await tx.$queryRaw<
          Array<{ id: string; available_minor: number }>
        >(Prisma.sql`
          SELECT d.id,(d.amount_minor-coalesce((SELECT sum(r.amount_minor) FROM table_deposit_refunds r
            WHERE r.shop_id=d.shop_id AND r.session_id=d.session_id AND r.deposit_id=d.id),0))::int AS available_minor
          FROM table_deposits d WHERE d.shop_id=${shopId}::uuid AND d.session_id=${sessionId}::uuid AND d.status='confirmed'
          ORDER BY d.created_at,d.id FOR UPDATE
        `);
        const deposits = depositRows.map((row) => ({
          id: row.id,
          remaining: Number(row.available_minor),
        }));
        let depositIndex = 0;
        for (const share of shares) {
          let remaining = Math.min(
            share.totalMinor,
            deposits.reduce((sum, deposit) => sum + deposit.remaining, 0),
          );
          if (!remaining) continue;
          const paidMinor = remaining;
          while (remaining > 0 && depositIndex < deposits.length) {
            const deposit = deposits[depositIndex];
            if (deposit.remaining <= 0) {
              depositIndex++;
              continue;
            }
            const amount = Math.min(remaining, deposit.remaining);
            await tx.$executeRaw(Prisma.sql`
              INSERT INTO table_deposit_allocations(shop_id,session_id,deposit_id,split_id,amount_minor)
              VALUES(${shopId}::uuid,${sessionId}::uuid,${deposit.id}::uuid,${share.id}::uuid,${amount})
            `);
            deposit.remaining -= amount;
            remaining -= amount;
          }
          share.paidMinor = paidMinor;
          const lockedAt = paidMinor === share.totalMinor ? new Date() : null;
          const updated = await tx.$queryRaw<
            Array<{ locked_at: Date | null }>
          >(Prisma.sql`
            UPDATE table_bill_splits SET paid_minor=${paidMinor},locked_at=${lockedAt}::timestamptz,updated_at=now()
            WHERE shop_id=${shopId}::uuid AND session_id=${sessionId}::uuid AND id=${share.id}::uuid
            RETURNING locked_at
          `);
          share.lockedAt = updated[0].locked_at;
        }
        await this.audit(tx, shopId, actorId, 'table.bill_split', sessionId, {
          method: input.method,
          shares: shares.map(
            ({ id, label, totalMinor: amount, paidMinor }) => ({
              id,
              label,
              amountMinor: amount,
              depositPaidMinor: paidMinor,
            }),
          ),
        });
        if (shares.every((share) => share.paidMinor === share.totalMinor))
          await this.tableStock.recognizeTableSaleInTransaction({
            tx,
            shopId,
            sessionId,
            actorId,
          });
        return shares;
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
  }

  async recordSharePayment(
    shopId: string,
    sessionId: string,
    shareId: string,
    actorId: string,
    input: SharePaymentDto,
  ) {
    return this.database.$transaction(
      async (tx) => {
        await this.assertAssignedWaiter(tx, shopId, sessionId, actorId);
        const prior = await tx.$queryRaw<
          Array<{
            id: string;
            split_id: string;
            method: string;
            amount_minor: number;
            status: string;
            created_at: Date;
          }>
        >(Prisma.sql`
          SELECT id,split_id,method,amount_minor,status,created_at
          FROM table_share_payments
          WHERE shop_id=${shopId}::uuid AND session_id=${sessionId}::uuid
            AND idempotency_key=${input.idempotencyKey} FOR UPDATE
        `);
        if (prior[0]) {
          if (
            prior[0].split_id !== shareId ||
            prior[0].method !== input.method ||
            Number(prior[0].amount_minor) !== input.amountMinor
          ) {
            throw new ConflictException(
              'Payment idempotency key was used for another request',
            );
          }
          return {
            id: prior[0].id,
            method: prior[0].method,
            amountMinor: Number(prior[0].amount_minor),
            status: prior[0].status,
            createdAt: prior[0].created_at,
          };
        }
        const shares = await tx.$queryRaw<
          Array<{
            id: string;
            total_minor: number;
            paid_minor: number;
            locked_at: Date | null;
          }>
        >(Prisma.sql`
        SELECT id,total_minor,paid_minor,locked_at FROM table_bill_splits
        WHERE shop_id=${shopId}::uuid AND session_id=${sessionId}::uuid AND id=${shareId}::uuid FOR UPDATE
      `);
        const share = shares[0];
        if (!share) throw new NotFoundException('Bill share not found');
        if (share.locked_at)
          throw new ConflictException('Paid share is locked');
        const sessions = await tx.$queryRaw<
          Array<{ token: string; waiter_actor_id: string | null }>
        >(Prisma.sql`
          SELECT token,waiter_actor_id FROM table_sessions
          WHERE shop_id=${shopId}::uuid AND id=${sessionId}::uuid AND state='open'
        `);
        const session = sessions[0];
        if (!session) throw new ConflictException('Table session is not open');
        const reserved = await tx.$queryRaw<
          Array<{ amount: bigint }>
        >(Prisma.sql`
        SELECT coalesce(sum(amount_minor),0) AS amount FROM table_share_payments
        WHERE shop_id=${shopId}::uuid AND session_id=${sessionId}::uuid AND split_id=${shareId}::uuid
          AND status IN ('pending','confirmed')
      `);
        if (
          Number(reserved[0]?.amount ?? 0) + input.amountMinor >
          Number(share.total_minor)
        ) {
          throw new ConflictException(
            'Payment exceeds the unpaid share balance',
          );
        }
        const paymentId = randomUUID();
        const rows = await tx.$queryRaw<
          Array<Record<string, unknown>>
        >(Prisma.sql`
        INSERT INTO table_share_payments(id,shop_id,session_id,split_id,idempotency_key,method,amount_minor,note,created_by)
        VALUES(${paymentId}::uuid,${shopId}::uuid,${sessionId}::uuid,${shareId}::uuid,
          ${input.idempotencyKey},${input.method},${input.amountMinor},${input.note?.trim() || null},${actorId}::uuid)
        RETURNING id,method,amount_minor AS "amountMinor",status,created_at AS "createdAt"
      `);
        if (input.method === 'cash') {
          if (!input.shiftId)
            throw new BadRequestException(
              'A register shift is required to record cash for this share',
            );
          const registerInput = {
            shopId,
            shiftId: input.shiftId,
            actorId,
            amountMinor: input.amountMinor,
            sourceReference: `table-share:${paymentId}`,
            reason: input.note,
          };
          if (session.waiter_actor_id) {
            await this.register.recordWaiterCashCollected(
              { manager: tx },
              { ...registerInput, waiterId: session.waiter_actor_id },
            );
          } else {
            await this.register.recordSaleCash({ manager: tx }, registerInput);
          }
          return this.settleSharePaymentInTransaction(
            tx,
            shopId,
            sessionId,
            shareId,
            paymentId,
            actorId,
            null,
          );
        }
        if (input.method === 'credit') {
          if (!input.customerId)
            throw new BadRequestException(
              'Select a Khata customer before charging a share to credit',
            );
          const credit = await this.khata.recordCreditSaleInTransaction(
            { manager: tx },
            {
              shopId,
              customerId: input.customerId,
              invoiceRef: `table-share:${paymentId}`,
              items: [
                {
                  name: `Table ${session.token} share`,
                  quantity: 1,
                  netMinor: input.amountMinor,
                },
              ],
              totalMinor: input.amountMinor,
              collectedMinor: 0,
              actorId,
              applyAdvance: true,
              creditApprovalId: input.creditApprovalId,
            },
          );
          return this.settleSharePaymentInTransaction(
            tx,
            shopId,
            sessionId,
            shareId,
            paymentId,
            actorId,
            credit.saleTransactionId,
          );
        }
        await this.audit(
          tx,
          shopId,
          actorId,
          'table.share_payment_requested',
          sessionId,
          {
            shareId,
            paymentId,
            method: input.method,
            amountMinor: input.amountMinor,
          },
        );
        return rows[0];
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
  }

  private async settleSharePaymentInTransaction(
    tx: Prisma.TransactionClient,
    shopId: string,
    sessionId: string,
    shareId: string,
    paymentId: string,
    actorId: string,
    khataEntryId: string | null,
  ) {
    await tx.$executeRaw(Prisma.sql`
      UPDATE table_share_payments SET status='confirmed',
        khata_entry_id=${khataEntryId}::uuid,confirmed_by=${actorId}::uuid,confirmed_at=now()
      WHERE shop_id=${shopId}::uuid AND id=${paymentId}::uuid AND status='pending'
    `);
    const totals = await tx.$queryRaw<Array<{ amount: bigint }>>(Prisma.sql`
      SELECT coalesce(sum(amount_minor),0) AS amount FROM table_share_payments
      WHERE shop_id=${shopId}::uuid AND split_id=${shareId}::uuid AND status='confirmed'
    `);
    const paidMinor = Number(totals[0]?.amount ?? 0);
    const shares = await tx.$queryRaw<
      Array<{ total_minor: number }>
    >(Prisma.sql`
      SELECT total_minor FROM table_bill_splits
      WHERE shop_id=${shopId}::uuid AND session_id=${sessionId}::uuid AND id=${shareId}::uuid FOR UPDATE
    `);
    if (!shares[0] || paidMinor > Number(shares[0].total_minor))
      throw new ConflictException('Confirmed payments exceed the share');
    const locked = paidMinor === Number(shares[0].total_minor) && paidMinor > 0;
    await tx.$executeRaw(Prisma.sql`
      UPDATE table_bill_splits SET paid_minor=${paidMinor},
        locked_at=CASE WHEN ${locked} THEN now() ELSE NULL END,updated_at=now()
      WHERE shop_id=${shopId}::uuid AND session_id=${sessionId}::uuid AND id=${shareId}::uuid
    `);
    if (locked) {
      await tx.$executeRaw(Prisma.sql`
        UPDATE table_share_payments SET status='voided',confirmed_by=${actorId}::uuid,confirmed_at=now()
        WHERE shop_id=${shopId}::uuid AND split_id=${shareId}::uuid
          AND status='pending' AND id<>${paymentId}::uuid
      `);
    }
    if (locked) {
      await this.recognizeTableSaleIfSettled(tx, shopId, sessionId, actorId);
    }
    await this.audit(
      tx,
      shopId,
      actorId,
      'table.share_payment_confirmed',
      sessionId,
      {
        paymentId,
        status: 'confirmed',
        paidMinor,
        khataEntryId,
        locked,
      },
    );
    return { paymentId, status: 'confirmed', paidMinor, locked };
  }

  private async recognizeTableSaleIfSettled(
    tx: Prisma.TransactionClient,
    shopId: string,
    sessionId: string,
    actorId: string,
  ) {
    const [shares] = await tx.$queryRaw<
      Array<{ count: bigint; settled: bigint }>
    >(Prisma.sql`
      SELECT count(*) AS count,
        count(*) FILTER (WHERE paid_minor=total_minor AND total_minor>0) AS settled
      FROM table_bill_splits WHERE shop_id=${shopId}::uuid AND session_id=${sessionId}::uuid
    `);
    if (Number(shares?.count ?? 0) > 0 && shares?.count === shares?.settled) {
      return this.tableStock.recognizeTableSaleInTransaction({
        tx,
        shopId,
        sessionId,
        actorId,
      });
    }
    return null;
  }

  /** Register/Khata call this only after their own payment ledger entry is committed. */
  async confirmSharePayment(
    shopId: string,
    paymentId: string,
    actorId: string,
    input: ConfirmSharePaymentDto,
    sessionId?: string,
    shareId?: string,
  ) {
    return this.database.$transaction(
      async (tx) => {
        if (sessionId)
          await this.assertAssignedWaiter(tx, shopId, sessionId, actorId);
        const payments = await tx.$queryRaw<
          Array<{
            id: string;
            session_id: string;
            split_id: string;
            amount_minor: number;
            status: string;
            locked_at: Date | null;
            total_minor: number;
          }>
        >(Prisma.sql`
        SELECT p.id,p.session_id,p.split_id,p.amount_minor,p.status,s.locked_at,s.total_minor
        FROM table_share_payments p JOIN table_bill_splits s ON s.id=p.split_id AND s.shop_id=p.shop_id
        WHERE p.shop_id=${shopId}::uuid AND p.id=${paymentId}::uuid
          AND (${sessionId ?? null}::uuid IS NULL OR p.session_id=${sessionId ?? null}::uuid)
          AND (${shareId ?? null}::uuid IS NULL OR p.split_id=${shareId ?? null}::uuid)
        FOR UPDATE OF p,s
      `);
        const payment = payments[0];
        if (!payment) throw new NotFoundException('Share payment not found');
        if (payment.status === input.status)
          return { paymentId, status: input.status };
        if (payment.status !== 'pending')
          throw new ConflictException('Share payment is no longer pending');
        if (payment.locked_at)
          throw new ConflictException('Paid share is locked');
        await tx.$executeRaw(Prisma.sql`
        UPDATE table_share_payments SET status=${input.status},
          register_entry_id=${input.registerEntryId ?? null}::uuid,
          khata_entry_id=${input.khataEntryId ?? null}::uuid,
          confirmed_by=${actorId}::uuid,confirmed_at=CASE WHEN ${input.status}='confirmed' THEN now() ELSE NULL END
        WHERE shop_id=${shopId}::uuid AND id=${paymentId}::uuid
      `);
        const total = await tx.$queryRaw<Array<{ amount: bigint }>>(Prisma.sql`
        SELECT coalesce(sum(amount_minor),0) AS amount FROM table_share_payments
        WHERE shop_id=${shopId}::uuid AND split_id=${payment.split_id}::uuid AND status='confirmed'
      `);
        const paidMinor = Number(total[0]?.amount ?? 0);
        if (paidMinor > Number(payment.total_minor))
          throw new ConflictException('Confirmed payments exceed the share');
        await tx.$executeRaw(Prisma.sql`
        UPDATE table_bill_splits SET paid_minor=${paidMinor},
          locked_at=CASE WHEN ${paidMinor}=total_minor AND total_minor>0 THEN now() ELSE NULL END,
          updated_at=now()
        WHERE shop_id=${shopId}::uuid AND id=${payment.split_id}::uuid
      `);
        if (input.status === 'confirmed') {
          await this.recognizeTableSaleIfSettled(
            tx,
            shopId,
            payment.session_id,
            actorId,
          );
        }
        if (paidMinor === Number(payment.total_minor) && paidMinor > 0) {
          await tx.$executeRaw(Prisma.sql`
            UPDATE table_share_payments SET status='voided',confirmed_by=${actorId}::uuid,confirmed_at=now()
            WHERE shop_id=${shopId}::uuid AND split_id=${payment.split_id}::uuid
              AND status='pending' AND id<>${paymentId}::uuid
          `);
        }
        await this.audit(
          tx,
          shopId,
          actorId,
          'table.share_payment_confirmed',
          payment.session_id,
          {
            paymentId,
            status: input.status,
            paidMinor,
            registerEntryId: input.registerEntryId ?? null,
            khataEntryId: input.khataEntryId ?? null,
          },
        );
        return {
          paymentId,
          status: input.status,
          paidMinor,
          locked: paidMinor === Number(payment.total_minor),
        };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
  }

  async transferTable(
    shopId: string,
    sessionId: string,
    actorId: string,
    input: { targetTableId: string },
  ) {
    return this.database.$transaction(
      async (tx) => {
        await this.assertAssignedWaiter(tx, shopId, sessionId, actorId);
        const session = await this.assertEditableSession(tx, shopId, sessionId);
        await this.assertNoSplits(tx, shopId, sessionId);
        const target = await tx.$queryRaw<
          Array<{ id: string; seats: number; active: boolean }>
        >(Prisma.sql`
        SELECT id,seats,active FROM dining_tables WHERE shop_id=${shopId}::uuid AND id=${input.targetTableId}::uuid FOR UPDATE
      `);
        if (!target[0] || !target[0].active)
          throw new NotFoundException('Active target table not found');
        if (Number(session.guest_count) > target[0].seats)
          throw new BadRequestException('Target table has too few seats');
        const occupied = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
        SELECT id FROM table_sessions WHERE shop_id=${shopId}::uuid AND table_id=${input.targetTableId}::uuid AND state='open'
      `);
        if (occupied.length)
          throw new ConflictException('Target table is occupied');
        await tx.$executeRaw(Prisma.sql`
        UPDATE table_sessions SET table_id=${input.targetTableId}::uuid,updated_at=now()
        WHERE shop_id=${shopId}::uuid AND id=${sessionId}::uuid
      `);
        await this.audit(
          tx,
          shopId,
          actorId,
          'table.session_transferred',
          sessionId,
          {
            fromTableId: session.table_id,
            toTableId: input.targetTableId,
          },
        );
        return this.sessionWithClient(tx, shopId, sessionId);
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
  }

  async mergeTables(
    shopId: string,
    sessionId: string,
    actorId: string,
    input: { targetSessionId: string },
  ) {
    if (sessionId === input.targetSessionId)
      throw new BadRequestException('Choose a different active table');
    return this.database.$transaction(
      async (tx) => {
        await this.assertAssignedWaiter(tx, shopId, sessionId, actorId);
        await this.assertAssignedWaiter(
          tx,
          shopId,
          input.targetSessionId,
          actorId,
        );
        const source = await this.assertEditableSession(tx, shopId, sessionId);
        const target = await this.assertEditableSession(
          tx,
          shopId,
          input.targetSessionId,
        );
        await this.assertNoSplits(tx, shopId, sessionId);
        await this.assertNoSplits(tx, shopId, input.targetSessionId);
        if (
          Number(source.discount_minor) !== 0 ||
          Number(source.rounding_minor) !== 0 ||
          Number(target.discount_minor) !== 0 ||
          Number(target.rounding_minor) !== 0
        )
          throw new ConflictException(
            'Clear bill adjustments before merging sessions',
          );
        if (
          Number(source.guest_count) + Number(target.guest_count) >
          Number(target.seats)
        ) {
          throw new BadRequestException(
            'Target table does not have enough seats',
          );
        }
        await tx.$executeRaw(Prisma.sql`
        UPDATE table_bill_items SET session_id=${input.targetSessionId}::uuid
        WHERE shop_id=${shopId}::uuid AND session_id=${sessionId}::uuid
      `);
        await tx.$executeRaw(Prisma.sql`
        UPDATE table_sessions SET state='merged',merged_into_id=${input.targetSessionId}::uuid,
          updated_at=now() WHERE shop_id=${shopId}::uuid AND id=${sessionId}::uuid
      `);
        await tx.$executeRaw(Prisma.sql`
        UPDATE table_sessions SET guest_count=guest_count+${Number(source.guest_count)},updated_at=now()
        WHERE shop_id=${shopId}::uuid AND id=${input.targetSessionId}::uuid
      `);
        await this.audit(
          tx,
          shopId,
          actorId,
          'table.sessions_merged',
          sessionId,
          {
            targetSessionId: input.targetSessionId,
          },
        );
        return this.sessionWithClient(tx, shopId, input.targetSessionId);
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
  }

  async closeTable(shopId: string, sessionId: string, actorId: string) {
    return this.database.$transaction(
      async (tx) => {
        await this.assertAssignedWaiter(tx, shopId, sessionId, actorId);
        await this.assertEditableSession(tx, shopId, sessionId);
        const summary = await this.sessionWithClient(tx, shopId, sessionId);
        if (
          !summary.shares.length ||
          summary.shares.some(
            (share) => Number(share.paidMinor) !== Number(share.totalMinor),
          )
        ) {
          throw new ConflictException(
            'Every bill share must be paid before the table is released',
          );
        }
        const recognized =
          await this.tableStock.recognizeTableSaleInTransaction({
            tx,
            shopId,
            sessionId,
            actorId,
          });
        const updated = await tx.$queryRaw<
          Array<Record<string, unknown>>
        >(Prisma.sql`
        UPDATE table_sessions SET state='closed',closed_by=${actorId}::uuid,closed_at=now(),updated_at=now()
        WHERE shop_id=${shopId}::uuid AND id=${sessionId}::uuid AND state='open'
        RETURNING id,state,closed_at AS "closedAt"
      `);
        if (!updated[0])
          throw new ConflictException('Table session has already closed');
        await this.audit(
          tx,
          shopId,
          actorId,
          'table.session_closed',
          sessionId,
          { totalMinor: summary.totalMinor },
        );
        return {
          ...updated[0],
          saleId: recognized.saleId,
          saleNumber: recognized.saleNumber,
        };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
  }

  async myTables(shopId: string, waiterUserId: string) {
    const sessions = await this.database.$queryRaw<
      Array<{ id: string }>
    >(Prisma.sql`
      SELECT id FROM table_sessions WHERE shop_id=${shopId}::uuid AND waiter_actor_id=${waiterUserId}::uuid
        AND state='open' ORDER BY opened_at
    `);
    const data = [];
    for (const row of sessions) data.push(await this.session(shopId, row.id));
    return data;
  }

  async myHistory(shopId: string, waiterUserId: string) {
    const rows = await this.database.$queryRaw<
      Array<Record<string, unknown>>
    >(Prisma.sql`
      SELECT s.id,s.token,s.state,s.opened_at AS "openedAt",s.closed_at AS "closedAt",
        t.name AS "tableName",a.name AS "areaName"
      FROM table_sessions s JOIN dining_tables t ON t.id=s.table_id AND t.shop_id=s.shop_id
      JOIN dining_areas a ON a.id=t.area_id AND a.shop_id=t.shop_id
      WHERE s.shop_id=${shopId}::uuid AND s.waiter_actor_id=${waiterUserId}::uuid
      ORDER BY s.opened_at DESC LIMIT 100
    `);
    return rows;
  }

  private validateEnqueue(input: EnqueueKitchenItemsInput) {
    if (!input.roundKey.trim() || input.roundKey.length > 120)
      throw new BadRequestException('A valid kitchen round key is required');
    if (!input.items.length || input.items.length > 100)
      throw new BadRequestException(
        'A kitchen round must contain 1 to 100 items',
      );
    for (const item of input.items) {
      if (
        !item.sourceItemId ||
        !item.name.trim() ||
        item.name.length > 240 ||
        !Number.isFinite(item.quantity) ||
        item.quantity <= 0
      ) {
        throw new BadRequestException('Kitchen item snapshots are invalid');
      }
    }
  }

  private async nextKitchenToken(tx: Prisma.TransactionClient, shopId: string) {
    const rows = await tx.$queryRaw<
      Array<{ service_date: Date; last_number: number }>
    >(Prisma.sql`
      INSERT INTO kitchen_token_counters(shop_id,service_date,last_number)
      VALUES(${shopId}::uuid,(CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Karachi')::date,1)
      ON CONFLICT(shop_id,service_date) DO UPDATE
        SET last_number=kitchen_token_counters.last_number+1
      RETURNING service_date,last_number
    `);
    const day = new Date(rows[0].service_date)
      .toISOString()
      .slice(0, 10)
      .replaceAll('-', '')
      .slice(2);
    return `K${day}-${String(rows[0].last_number).padStart(4, '0')}`;
  }

  private async nextTableToken(tx: Prisma.TransactionClient, shopId: string) {
    const rows = await tx.$queryRaw<
      Array<{ service_date: Date; last_number: number }>
    >(Prisma.sql`
      INSERT INTO table_token_counters(shop_id,service_date,last_number)
      VALUES(${shopId}::uuid,(CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Karachi')::date,1)
      ON CONFLICT(shop_id,service_date) DO UPDATE
        SET last_number=table_token_counters.last_number+1
      RETURNING service_date,last_number
    `);
    const day = new Date(rows[0].service_date)
      .toISOString()
      .slice(0, 10)
      .replaceAll('-', '')
      .slice(2);
    return `T${day}-${String(rows[0].last_number).padStart(4, '0')}`;
  }

  private kitchenTicketSummary(row: TicketRow) {
    return {
      ticketId: row.id,
      token: row.token,
      state: row.status,
      createdAt: row.created_at,
    };
  }

  private async kitchenTicketSummaryById(
    client: Prisma.TransactionClient,
    shopId: string,
    ticketId: string,
  ) {
    const rows = await client.$queryRaw<TicketRow[]>(Prisma.sql`
      SELECT id,shop_id,source_type,source_id,round_key,token,table_id,table_token,
        waiter_actor_id,status,note,started_at,ready_at,cancelled_at,cancel_reason,created_at,updated_at
      FROM kitchen_tickets WHERE shop_id=${shopId}::uuid AND id=${ticketId}::uuid
    `);
    if (!rows[0]) throw new NotFoundException('Kitchen ticket not found');
    return this.kitchenTicketSummary(rows[0]);
  }

  private async ticketViews(
    client: PrismaClient | Prisma.TransactionClient,
    rows: TicketRow[],
  ) {
    if (!rows.length) return [];
    const ids = Prisma.join(rows.map((row) => Prisma.sql`${row.id}::uuid`));
    const items = await client.$queryRaw<TicketItemRow[]>(Prisma.sql`
      SELECT ticket_id,id,source_item_id,product_id,name,quantity,note,status,cancel_reason,created_at
      FROM kitchen_ticket_items WHERE ticket_id IN (${ids}) ORDER BY created_at,id
    `);
    return rows.map((row) => ({
      ...row,
      elapsedSeconds: Math.max(
        0,
        Math.floor((Date.now() - new Date(row.created_at).getTime()) / 1000),
      ),
      items: items
        .filter((item) => item.ticket_id === row.id)
        .map((item) => ({
          id: item.id,
          sourceItemId: item.source_item_id,
          productId: item.product_id,
          name: item.name,
          quantity: Number(item.quantity),
          note: item.note,
          state: item.status,
          cancellationReason: item.cancel_reason,
          createdAt: item.created_at,
        })),
    }));
  }

  private async sessionWithClient(
    client: PrismaClient | Prisma.TransactionClient,
    shopId: string,
    sessionId: string,
    lock = false,
  ) {
    const rows = await client.$queryRaw<
      Array<{
        id: string;
        token: string;
        state: string;
        discount_minor: number;
        rounding_minor: number;
        table_id: string;
        guest_count: number;
        waiter_actor_id: string | null;
      }>
    >(Prisma.sql`
      SELECT id,token,state,discount_minor,rounding_minor,table_id,guest_count,waiter_actor_id
      FROM table_sessions WHERE shop_id=${shopId}::uuid AND id=${sessionId}::uuid ${lock ? Prisma.sql`FOR UPDATE` : Prisma.empty}
    `);
    const row = rows[0];
    if (!row) throw new NotFoundException('Table session not found');
    const items = await client.$queryRaw<
      Array<Record<string, unknown>>
    >(Prisma.sql`
      SELECT id,name,quantity,cancelled_quantity AS "cancelledQuantity",
        unit_price_minor AS "unitPriceMinor",
        round(line_total_minor * (quantity-cancelled_quantity) / quantity)::int AS "lineTotalMinor"
      FROM table_bill_items WHERE shop_id=${shopId}::uuid AND session_id=${sessionId}::uuid
      ORDER BY created_at,id
    `);
    const shareRows = await client.$queryRaw<
      Array<{
        id: string;
        label: string;
        totalMinor: number;
        paidMinor: number;
        lockedAt: Date | null;
      }>
    >(Prisma.sql`
      SELECT id,label,total_minor AS "totalMinor",paid_minor AS "paidMinor",locked_at AS "lockedAt"
      FROM table_bill_splits WHERE shop_id=${shopId}::uuid AND session_id=${sessionId}::uuid ORDER BY split_number
    `);
    const allocations = await client.$queryRaw<
      Array<{
        splitId: string;
        billItemId: string;
        quantity: number;
        allocatedMinor: number;
      }>
    >(Prisma.sql`
      SELECT a.split_id AS "splitId",a.bill_item_id AS "billItemId",
        least(a.quantity,greatest(i.quantity-i.cancelled_quantity,0)) AS quantity,
        CASE WHEN a.quantity>0 THEN round(a.allocated_minor *
          least(a.quantity,greatest(i.quantity-i.cancelled_quantity,0)) / a.quantity)::int ELSE 0 END AS "allocatedMinor"
      FROM table_bill_split_items a
      JOIN table_bill_splits s ON s.id=a.split_id AND s.shop_id=a.shop_id AND s.session_id=a.session_id
      JOIN table_bill_items i ON i.id=a.bill_item_id AND i.shop_id=a.shop_id AND i.session_id=a.session_id
      WHERE a.shop_id=${shopId}::uuid AND a.session_id=${sessionId}::uuid
        AND a.quantity>0 AND i.quantity>i.cancelled_quantity
      ORDER BY s.split_number,i.created_at,i.id
    `);
    const shares = shareRows.map((share) => ({
      ...share,
      items: allocations
        .filter((allocation) => allocation.splitId === share.id)
        .map(({ billItemId, quantity, allocatedMinor }) => ({
          billItemId,
          quantity: Number(quantity),
          allocatedMinor: Number(allocatedMinor),
        })),
    }));
    const subtotalMinor = items.reduce(
      (sum, item) => sum + Number(item.lineTotalMinor),
      0,
    );
    const totalMinor =
      subtotalMinor - Number(row.discount_minor) + Number(row.rounding_minor);
    const paidMinor = shares.reduce(
      (sum, item) => sum + Number(item.paidMinor),
      0,
    );
    let discountAllocated = 0;
    const discountedItems = items.map((item, index) => {
      const gross = Number(item.lineTotalMinor);
      const discount =
        index === items.length - 1
          ? Number(row.discount_minor) - discountAllocated
          : subtotalMinor > 0
            ? Math.floor((Number(row.discount_minor) * gross) / subtotalMinor)
            : 0;
      discountAllocated += discount;
      return {
        ...item,
        grossLineTotalMinor: gross,
        discountMinor: discount,
        lineTotalMinor: gross - discount,
      };
    });
    return {
      id: row.id,
      token: row.token,
      state: row.state,
      tableId: row.table_id,
      guestCount: row.guest_count,
      waiterUserId: row.waiter_actor_id,
      discountMinor: Number(row.discount_minor),
      roundingMinor: Number(row.rounding_minor),
      subtotalMinor,
      totalMinor,
      paidMinor,
      dueMinor: Math.max(0, totalMinor - paidMinor),
      items: discountedItems,
      shares,
    };
  }

  private calculateSplit(
    input: CreateBillSplitsDto,
    items: Array<Record<string, unknown>>,
    totalMinor: number,
  ) {
    if (input.method === 'equal') {
      const amount = Math.floor(totalMinor / input.shares.length);
      let remainder = totalMinor - amount * input.shares.length;
      return input.shares.map((share) => ({
        label: share.label.trim(),
        totalMinor: amount + (remainder-- > 0 ? 1 : 0),
        items: [] as Array<{
          billItemId: string;
          quantity: number;
          allocatedMinor: number;
        }>,
      }));
    }
    if (input.method === 'custom') {
      const sum = input.shares.reduce(
        (value, share) => value + share.amountMinor,
        0,
      );
      if (sum !== totalMinor)
        throw new BadRequestException(
          'Custom shares must add up to the bill total exactly',
        );
      return input.shares.map((share) => ({
        label: share.label.trim(),
        totalMinor: share.amountMinor,
        items: [],
      }));
    }
    const shareAllocations = input.shares.map((share) => ({
      label: share.label.trim(),
      totalMinor: 0,
      items: [] as Array<{
        billItemId: string;
        quantity: number;
        allocatedMinor: number;
      }>,
    }));
    const byId = new Map(items.map((item) => [String(item.id), item]));
    const assigned = new Map<string, number>();
    for (const [shareIndex, share] of input.shares.entries()) {
      if (!share.items?.length)
        throw new BadRequestException(
          'By-item shares must specify their item portions',
        );
      for (const portion of share.items) {
        const item = byId.get(portion.billItemId);
        if (!item)
          throw new BadRequestException(
            'A split item does not belong to this bill',
          );
        const quantity = Number(item.quantity);
        const already = assigned.get(portion.billItemId) ?? 0;
        if (already + portion.quantity > quantity + 0.0005)
          throw new BadRequestException(
            'A split allocates more than an item quantity',
          );
        assigned.set(portion.billItemId, already + portion.quantity);
        shareAllocations[shareIndex].items.push({
          billItemId: portion.billItemId,
          quantity: portion.quantity,
          allocatedMinor: 0,
        });
      }
    }
    if (
      [...byId.keys()].some(
        (id) =>
          Math.abs((assigned.get(id) ?? 0) - Number(byId.get(id)!.quantity)) >
          0.0005,
      )
    ) {
      throw new BadRequestException(
        'Split item portions must account for every bill quantity',
      );
    }
    for (const [id, item] of byId) {
      const related = shareAllocations.flatMap((share) =>
        share.items
          .filter((portion) => portion.billItemId === id)
          .map((portion) => ({ share, portion })),
      );
      const lineTotalMinor = Number(item.lineTotalMinor);
      let allocatedMinor = 0;
      related.forEach(({ share, portion }, index) => {
        const amount =
          index === related.length - 1
            ? lineTotalMinor - allocatedMinor
            : Math.floor(
                (lineTotalMinor * portion.quantity) / Number(item.quantity) +
                  0.5,
              );
        portion.allocatedMinor = amount;
        share.totalMinor += amount;
        allocatedMinor += amount;
      });
    }
    const preAdjustmentTotal = shareAllocations.reduce(
      (sum, share) => sum + share.totalMinor,
      0,
    );
    const adjustment = totalMinor - preAdjustmentTotal;
    shareAllocations[shareAllocations.length - 1].totalMinor += adjustment;
    if (shareAllocations.some((share) => share.totalMinor < 0))
      throw new BadRequestException('Split totals cannot be negative');
    return shareAllocations;
  }

  private async assertOperationalActor(
    client: PrismaClient | Prisma.TransactionClient,
    shopId: string,
    userId: string,
  ) {
    const rows = await client.$queryRaw<
      Array<{ id: string; actor_type: string }>
    >(Prisma.sql`
      SELECT id,actor_type FROM operational_actors
      WHERE id=${userId}::uuid AND shop_id=${shopId}::uuid AND actor_type IN ('user','staff')
    `);
    if (!rows[0])
      throw new NotFoundException(
        'Active waiter account not found in this shop',
      );
  }

  private async actorType(
    client: PrismaClient | Prisma.TransactionClient,
    shopId: string,
    actorId: string,
  ) {
    const rows = await client.$queryRaw<
      Array<{ actor_type: string }>
    >(Prisma.sql`
      SELECT actor_type FROM operational_actors
      WHERE id=${actorId}::uuid AND shop_id=${shopId}::uuid
    `);
    if (!rows[0]) throw new NotFoundException('Operational actor not found');
    return rows[0].actor_type;
  }

  private async tableDepositBalance(
    client: PrismaClient | Prisma.TransactionClient,
    shopId: string,
    sessionId: string,
  ) {
    const rows = await client.$queryRaw<
      Array<{ balance_minor: number }>
    >(Prisma.sql`
      SELECT (
        coalesce((SELECT sum(amount_minor) FROM table_deposits
          WHERE shop_id=${shopId}::uuid AND session_id=${sessionId}::uuid AND status='confirmed'),0)
        -coalesce((SELECT sum(r.amount_minor) FROM table_deposit_refunds r
          JOIN table_deposits d ON d.id=r.deposit_id AND d.shop_id=r.shop_id AND d.session_id=r.session_id
          WHERE r.shop_id=${shopId}::uuid AND r.session_id=${sessionId}::uuid),0)
      )::int AS balance_minor
    `);
    return Number(rows[0]?.balance_minor ?? 0);
  }

  private async pendingTableDepositBalance(
    client: PrismaClient | Prisma.TransactionClient,
    shopId: string,
    sessionId: string,
    exceptDepositId?: string,
  ) {
    const rows = await client.$queryRaw<
      Array<{ pending_minor: number }>
    >(Prisma.sql`
      SELECT coalesce(sum(amount_minor),0)::int AS pending_minor FROM table_deposits
      WHERE shop_id=${shopId}::uuid AND session_id=${sessionId}::uuid AND status='pending'
        AND (${exceptDepositId ?? null}::uuid IS NULL OR id<>${exceptDepositId ?? null}::uuid)
    `);
    return Number(rows[0]?.pending_minor ?? 0);
  }

  private async queueEligibleTableRounds(
    shopId: string,
    sessionId: string,
    actorId: string,
  ) {
    const tickets = await this.database.$transaction(async (tx) => {
      const sessions = await tx.$queryRaw<
        Array<{
          table_id: string;
          token: string;
          waiter_actor_id: string | null;
          state: string;
        }>
      >(Prisma.sql`
        SELECT table_id,token,waiter_actor_id,state FROM table_sessions
        WHERE shop_id=${shopId}::uuid AND id=${sessionId}::uuid FOR UPDATE
      `);
      const session = sessions[0];
      if (!session || session.state !== 'open')
        throw new ConflictException('Table session is not open');
      const bill = await this.sessionWithClient(tx, shopId, sessionId);
      const requirement = await this.paymentRequirement(
        shopId,
        'pos',
        bill.totalMinor,
        tx,
      );
      const balance = await this.tableDepositBalance(tx, shopId, sessionId);
      if (balance < requirement.requiredAdvanceMinor) return [];
      const pending = await tx.$queryRaw<
        Array<{ round_key: string }>
      >(Prisma.sql`
        SELECT round_key FROM table_pending_rounds
        WHERE shop_id=${shopId}::uuid AND session_id=${sessionId}::uuid AND status='pending'
        ORDER BY created_at,id FOR UPDATE
      `);
      const queued = [];
      for (const round of pending) {
        await this.tableStock.consumeReservedTableItemsInTransaction({
          tx,
          shopId,
          sessionId,
          actorId,
          roundKey: round.round_key,
        });
        const rows = await tx.$queryRaw<
          Array<Record<string, unknown>>
        >(Prisma.sql`
          SELECT id AS "sourceItemId",product_id AS "productId",name,quantity,note,
            unit_price_minor AS "unitPriceMinor",inventory_unit AS unit,
            cost_mode_snapshot AS "costMode",cost_minor_snapshot AS "costMinor"
          FROM table_bill_items WHERE shop_id=${shopId}::uuid AND session_id=${sessionId}::uuid
            AND round_key=${round.round_key} AND cancelled_quantity<quantity ORDER BY created_at,id
        `);
        if (!rows.length) continue;
        const ticket = await this.enqueueItems(
          {
            shopId,
            sourceType: 'table',
            sourceId: sessionId,
            roundKey: round.round_key,
            items: rows.map((row) => ({
              sourceItemId: String(row.sourceItemId),
              productId: String(row.productId),
              name: String(row.name),
              quantity: Number(row.quantity),
              note: typeof row.note === 'string' ? row.note : null,
              unitPriceMinor: Number(row.unitPriceMinor),
              unit: String(row.unit) as TableItemSnapshot['unit'],
              costMode: String(row.costMode) as TableItemSnapshot['costMode'],
              costMinor: row.costMinor === null ? null : Number(row.costMinor),
            })),
            tableId: session.table_id,
            tableToken: session.token,
            waiterUserId: session.waiter_actor_id,
            actorId,
          },
          tx,
        );
        await tx.$executeRaw(Prisma.sql`
          INSERT INTO table_item_rounds(shop_id,session_id,round_key,ticket_id)
          VALUES(${shopId}::uuid,${sessionId}::uuid,${round.round_key},${ticket.ticketId}::uuid)
          ON CONFLICT(shop_id,session_id,round_key) DO NOTHING
        `);
        await tx.$executeRaw(Prisma.sql`
          UPDATE table_pending_rounds SET status='queued',ticket_id=${ticket.ticketId}::uuid
          WHERE shop_id=${shopId}::uuid AND session_id=${sessionId}::uuid AND round_key=${round.round_key}
        `);
        queued.push(ticket);
      }
      return queued;
    });
    for (const ticket of tickets) this.notifyTicketEnqueued(shopId, ticket);
    return tickets;
  }

  private async assertAssignedWaiter(
    client: PrismaClient | Prisma.TransactionClient,
    shopId: string,
    sessionId: string,
    actorId: string,
    allowUnassigned = false,
  ) {
    const rows = await client.$queryRaw<
      Array<{ actor_type: string; waiter_actor_id: string | null }>
    >(Prisma.sql`
      SELECT a.actor_type,s.waiter_actor_id
      FROM operational_actors a
      JOIN table_sessions s ON s.shop_id=a.shop_id AND s.id=${sessionId}::uuid
      WHERE a.shop_id=${shopId}::uuid AND a.id=${actorId}::uuid
    `);
    const row = rows[0];
    if (!row) throw new NotFoundException('Table session or actor not found');
    if (
      row.actor_type === 'staff' &&
      row.waiter_actor_id !== actorId &&
      !(allowUnassigned && row.waiter_actor_id === null)
    ) {
      throw new ForbiddenException('This table is assigned to another waiter');
    }
  }

  private async assertEditableSession(
    client: Prisma.TransactionClient,
    shopId: string,
    sessionId: string,
  ) {
    const rows = await client.$queryRaw<
      Array<{
        id: string;
        table_id: string;
        guest_count: number;
        seats: number;
        discount_minor: number;
        rounding_minor: number;
      }>
    >(Prisma.sql`
      SELECT s.id,s.table_id,s.guest_count,t.seats,s.discount_minor,s.rounding_minor FROM table_sessions s
      JOIN dining_tables t ON t.id=s.table_id AND t.shop_id=s.shop_id
      WHERE s.shop_id=${shopId}::uuid AND s.id=${sessionId}::uuid AND s.state='open' FOR UPDATE OF s,t
    `);
    if (!rows[0]) throw new NotFoundException('Open table session not found');
    return rows[0];
  }

  private async tableSubtotal(
    client: Prisma.TransactionClient,
    shopId: string,
    sessionId: string,
  ): Promise<number> {
    const rows = await client.$queryRaw<Array<{ total: bigint }>>(Prisma.sql`
      SELECT coalesce(sum(round(line_total_minor*(quantity-cancelled_quantity)/quantity)::int),0) AS total
      FROM table_bill_items WHERE shop_id=${shopId}::uuid AND session_id=${sessionId}::uuid
    `);
    return Number(rows[0]?.total ?? 0);
  }

  private async reconcileTableAdjustment(
    client: Prisma.TransactionClient,
    shopId: string,
    sessionId: string,
    subtotalBeforeCancellation: number,
  ): Promise<void> {
    const rows = await client.$queryRaw<
      Array<{ discount_minor: number; rounding_minor: number }>
    >(Prisma.sql`
      SELECT discount_minor,rounding_minor FROM table_sessions
      WHERE shop_id=${shopId}::uuid AND id=${sessionId}::uuid AND state='open' FOR UPDATE
    `);
    const current = rows[0];
    if (!current) return;
    const subtotalAfterCancellation = await this.tableSubtotal(
      client,
      shopId,
      sessionId,
    );
    const discountMinor =
      subtotalBeforeCancellation > 0
        ? Math.min(
            subtotalAfterCancellation,
            Math.round(
              (Number(current.discount_minor) * subtotalAfterCancellation) /
                subtotalBeforeCancellation,
            ),
          )
        : 0;
    const roundingMinor = Math.max(
      -99,
      Math.min(99, Number(current.rounding_minor)),
    );
    await client.$executeRaw(Prisma.sql`
      UPDATE table_sessions SET discount_minor=${discountMinor},rounding_minor=${roundingMinor},updated_at=now()
      WHERE shop_id=${shopId}::uuid AND id=${sessionId}::uuid AND state='open'
    `);
  }

  private async assertNoSplits(
    client: Prisma.TransactionClient,
    shopId: string,
    sessionId: string,
  ) {
    const rows = await client.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      SELECT id FROM table_bill_splits WHERE shop_id=${shopId}::uuid AND session_id=${sessionId}::uuid LIMIT 1
    `);
    if (rows.length)
      throw new ConflictException(
        'A bill with shares cannot be moved or merged',
      );
  }

  private async settingsWithClient(
    client: Prisma.TransactionClient,
    shopId: string,
  ) {
    const rows = await client.$queryRaw<
      Array<{
        order_type: 'online' | 'pos';
        timing: KitchenPaymentTiming;
        advance_percent: number;
      }>
    >(Prisma.sql`
      SELECT order_type,timing,advance_percent FROM kitchen_payment_policies WHERE shop_id=${shopId}::uuid
    `);
    const defaults: Record<
      'online' | 'pos',
      {
        timing: KitchenPaymentTiming;
        advancePercent: number;
        configured: boolean;
      }
    > = {
      online: { timing: 'after_service', advancePercent: 0, configured: false },
      pos: { timing: 'after_service', advancePercent: 0, configured: false },
    };
    for (const row of rows)
      defaults[row.order_type] = {
        timing: row.timing,
        advancePercent: row.advance_percent,
        configured: true,
      };
    return {
      policies: [
        { orderType: 'online', ...defaults.online },
        { orderType: 'pos', ...defaults.pos },
      ],
    };
  }

  private async audit(
    client: PrismaClient | Prisma.TransactionClient,
    shopId: string,
    actorId: string,
    action: string,
    entityId: string,
    after: unknown,
  ) {
    await client.$executeRaw(Prisma.sql`
      INSERT INTO audit_logs(shop_id,actor_type,actor_id,action,entity_type,entity_id,after)
      VALUES(${shopId}::uuid,'user',${actorId}::uuid,${action},'kitchen_table',${entityId}::uuid,
        ${JSON.stringify(after)}::jsonb)
    `);
  }

  private publishKitchenEvent(
    event: 'kitchen.ticket.updated' | 'kitchen.ticket.ready',
    shopId: string,
    ticketId: string,
    state: string,
  ) {
    const payload: RealtimePayload = {
      shopId,
      toneId: null,
      state,
      ticketId,
    };
    this.realtime.publish(event, payload);
  }
}
