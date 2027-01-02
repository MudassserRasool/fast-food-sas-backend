import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { Prisma, PrismaClient } from '@prisma/client';
import {
  runWithTransaction,
  type TransactionContext,
} from '../../core/database/transaction-context';
import { RealtimeService } from '../../core/realtime/realtime.service';
import {
  allocateOldestFirst,
  creditSaleFingerprint,
  creditPosition,
  returnedNetAmount,
  type OpenInvoice,
} from './khata-math';
import type {
  CreateCreditSaleInput,
  CreateKhataCustomerDto,
  UpdateKhataCustomerDto,
} from './dto/khata.dto';

type SqlClient = Prisma.TransactionClient;
type ActorType = 'user' | 'staff';

interface AccountRow {
  id: string;
  shop_id: string;
  name: string;
  phone_e164: string | null;
  customer_id: string | null;
  credit_limit_minor: bigint;
  balance_minor: bigint;
  outstanding_minor: bigint;
  advance_minor: bigint;
  ledger_version: bigint;
  merged_into_id: string | null;
  created_at: Date;
  updated_at: Date;
}

interface InvoiceRow {
  id: string;
  total_minor: bigint;
  created_at: Date;
  external_ref: string;
  invoice_type: 'sale' | 'opening_balance';
}

interface InvoiceItemRow {
  id: string;
  invoice_id: string;
  item_name: string;
  quantity: number;
  net_minor: bigint;
  returned_quantity: number;
}

interface TransactionRow {
  id: string;
}

function minor(value: bigint | number | string): number {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed))
    throw new RangeError('Khata amount exceeds safe integer paisa precision');
  return parsed;
}

function requiredText(value: string, label: string, max = 300): string {
  const normalized = value.trim();
  if (!normalized || normalized.length > max)
    throw new BadRequestException(
      `${label} is required and must be at most ${max} characters`,
    );
  return normalized;
}

function dbConflict(error: unknown): boolean {
  const candidate = error as { code?: string; meta?: { code?: string } };
  return candidate?.code === '23505' || candidate?.meta?.code === '23505';
}

function localParts(date: Date) {
  const values = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Karachi',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);
  const get = (kind: string) =>
    Number(values.find((part) => part.type === kind)?.value);
  return {
    year: get('year'),
    month: get('month'),
    day: get('day'),
    hour: get('hour'),
    minute: get('minute'),
  };
}

function karachiCutoffDate(now: Date, cutoffMinutes: number): Date {
  const local = localParts(now);
  let { year, month, day } = local;
  if (local.hour * 60 + local.minute >= cutoffMinutes) {
    const next = new Date(Date.UTC(year, month - 1, day + 1));
    year = next.getUTCFullYear();
    month = next.getUTCMonth() + 1;
    day = next.getUTCDate();
  }
  return new Date(Date.UTC(year, month - 1, day, 0, cutoffMinutes - 300, 0));
}

@Injectable()
export class KhataService {
  constructor(
    private readonly database: PrismaClient,
    @Optional() private readonly realtime?: RealtimeService,
  ) {}

  private async accountForWrite(
    tx: SqlClient,
    shopId: string,
    requestedId: string,
  ): Promise<AccountRow> {
    let currentId = requestedId;
    for (let depth = 0; depth < 20; depth++) {
      const rows = await tx.$queryRaw<AccountRow[]>`
        SELECT id, shop_id, name, phone_e164, customer_id, credit_limit_minor,
               balance_minor, outstanding_minor, advance_minor, ledger_version,
               merged_into_id, created_at, updated_at
        FROM khata_customers
        WHERE shop_id = ${shopId}::uuid AND id = ${currentId}::uuid
      `;
      const current = rows[0];
      if (!current) throw new NotFoundException('Khata customer not found');
      if (current.merged_into_id) {
        currentId = current.merged_into_id;
        continue;
      }
      const locked = await tx.$queryRaw<AccountRow[]>`
        SELECT id, shop_id, name, phone_e164, customer_id, credit_limit_minor,
               balance_minor, outstanding_minor, advance_minor, ledger_version,
               merged_into_id, created_at, updated_at
        FROM khata_customers
        WHERE shop_id = ${shopId}::uuid AND id = ${currentId}::uuid
        FOR UPDATE
      `;
      if (!locked[0]) throw new NotFoundException('Khata customer not found');
      if (locked[0].merged_into_id) {
        currentId = locked[0].merged_into_id;
        continue;
      }
      return locked[0];
    }
    throw new ConflictException('Khata merge chain is invalid');
  }

  private balanceView(account: AccountRow) {
    const balanceMinor = minor(account.balance_minor);
    return {
      balanceMinor,
      outstandingMinor: minor(account.outstanding_minor),
      advanceMinor: minor(account.advance_minor),
      creditLimitMinor: minor(account.credit_limit_minor),
      ledgerVersion: minor(account.ledger_version),
    };
  }

  private profileView(account: AccountRow) {
    return {
      id: account.id,
      shopId: account.shop_id,
      name: account.name,
      phone: account.phone_e164,
      onlineCustomerId: account.customer_id,
      mergedIntoId: account.merged_into_id,
      ...this.balanceView(account),
      createdAt: account.created_at,
      updatedAt: account.updated_at,
    };
  }

  private async postTransaction(
    tx: SqlClient,
    input: {
      shopId: string;
      customerId: string;
      kind: string;
      side: 'debit' | 'credit';
      amountMinor: number;
      actorId: string;
      actorType?: ActorType;
      referenceType?: string;
      referenceId?: string;
      reason?: string;
    },
  ) {
    const rows = await tx.$queryRaw<TransactionRow[]>`
      INSERT INTO khata_transactions
        (shop_id, customer_id, source_customer_id, kind, side, amount_minor,
         reference_type, reference_id, reason, actor_id)
      VALUES (${input.shopId}::uuid, ${input.customerId}::uuid, ${input.customerId}::uuid,
        ${input.kind}, ${input.side}, ${input.amountMinor}, ${input.referenceType ?? null},
        ${input.referenceId ?? null}::uuid, ${input.reason ?? null}, ${input.actorId}::uuid)
      RETURNING id
    `;
    return rows[0].id;
  }

  private async allocate(
    tx: SqlClient,
    shopId: string,
    transactionId: string,
    invoiceId: string,
    amountMinor: number,
  ) {
    if (amountMinor <= 0) return;
    await tx.$executeRaw`
      INSERT INTO khata_invoice_allocations (shop_id, transaction_id, invoice_id, amount_minor)
      VALUES (${shopId}::uuid, ${transactionId}::uuid, ${invoiceId}::uuid, ${amountMinor})
    `;
  }

  private async applyUnallocatedAdvance(
    tx: SqlClient,
    shopId: string,
    customerId: string,
    invoiceId: string,
    amountMinor: number,
  ) {
    const rows = await tx.$queryRaw<
      Array<{
        id: string;
        amount_minor: bigint;
        allocated_minor: bigint;
      }>
    >`
      SELECT t.id, t.amount_minor, COALESCE(SUM(a.amount_minor), 0) AS allocated_minor
      FROM khata_transactions t
      LEFT JOIN khata_invoice_allocations a
        ON a.transaction_id = t.id AND a.shop_id = t.shop_id
      WHERE t.shop_id = ${shopId}::uuid AND t.customer_id = ${customerId}::uuid
        AND t.side = 'credit'
      GROUP BY t.id, t.amount_minor, t.created_at
      HAVING t.amount_minor - COALESCE(SUM(a.amount_minor), 0) > 0
      ORDER BY t.created_at ASC, t.id ASC
    `;
    let remaining = amountMinor;
    for (const credit of rows) {
      if (remaining <= 0) break;
      const unallocated =
        minor(credit.amount_minor) - minor(credit.allocated_minor);
      const amount = Math.min(unallocated, remaining);
      await this.allocate(tx, shopId, credit.id, invoiceId, amount);
      remaining -= amount;
    }
    if (remaining > 0)
      throw new ConflictException(
        'Customer advance entries do not match the stored Khata balance',
      );
  }

  private async writeAudit(
    tx: SqlClient,
    input: {
      shopId: string;
      actorId: string;
      actorType?: ActorType;
      action: string;
      entityType: string;
      entityId: string;
      before?: unknown;
      after?: unknown;
    },
  ) {
    const before =
      input.before === undefined ? null : JSON.stringify(input.before);
    const after =
      input.after === undefined ? null : JSON.stringify(input.after);
    await tx.$executeRaw`
      INSERT INTO audit_logs (shop_id, actor_type, actor_id, action, entity_type, entity_id, before, after)
      VALUES (${input.shopId}::uuid, ${input.actorType ?? 'user'}, ${input.actorId}::uuid, ${input.action},
        ${input.entityType}, ${input.entityId}::uuid, ${before}::jsonb, ${after}::jsonb)
    `;
  }

  private async touchBalance(
    tx: SqlClient,
    account: AccountRow,
    deltaMinor: number,
    outstandingDeltaMinor = 0,
    advanceDeltaMinor = 0,
    usedApprovalId?: string,
    invalidationReason = 'balance_changed',
  ) {
    await tx.$executeRaw`
      UPDATE khata_customers
      SET balance_minor = balance_minor + ${deltaMinor},
          outstanding_minor = outstanding_minor + ${outstandingDeltaMinor},
          advance_minor = advance_minor + ${advanceDeltaMinor},
          ledger_version = ledger_version + 1,
          updated_at = now()
      WHERE shop_id = ${account.shop_id}::uuid AND id = ${account.id}::uuid
    `;
    await tx.$executeRaw`
      UPDATE khata_credit_approvals
      SET status = 'expired', invalidated_at = now(), invalidation_reason = ${invalidationReason}, updated_at = now()
      WHERE shop_id = ${account.shop_id}::uuid AND customer_id = ${account.id}::uuid
        AND status IN ('pending', 'approved')
        AND (${usedApprovalId ?? null}::uuid IS NULL OR id <> ${usedApprovalId ?? null}::uuid)
    `;
  }

  private async openInvoices(
    tx: SqlClient,
    shopId: string,
    customerId: string,
    invoiceIds?: string[],
  ): Promise<Array<OpenInvoice & { createdAt: Date }>> {
    const filter = invoiceIds?.length
      ? Prisma.sql`AND i.id IN (${Prisma.join(invoiceIds.map((id) => Prisma.sql`${id}::uuid`))})`
      : Prisma.empty;
    const rows = await tx.$queryRaw<
      Array<{ id: string; due_minor: bigint; created_at: Date }>
    >(Prisma.sql`
      WITH selected AS MATERIALIZED (
        SELECT i.id, i.shop_id, i.created_at, i.total_minor
        FROM khata_invoices i
        WHERE i.shop_id = ${shopId}::uuid AND i.customer_id = ${customerId}::uuid ${filter}
        ORDER BY i.created_at ASC, i.id ASC
        FOR UPDATE
      )
      SELECT i.id, i.created_at,
        GREATEST(i.total_minor - COALESCE(SUM(a.amount_minor), 0), 0) AS due_minor
      FROM selected i
      LEFT JOIN khata_invoice_allocations a ON a.invoice_id = i.id AND a.shop_id = i.shop_id
      GROUP BY i.id, i.created_at, i.total_minor
      HAVING i.total_minor - COALESCE(SUM(a.amount_minor), 0) > 0
      ORDER BY i.created_at ASC, i.id ASC
    `);
    return rows.map((row) => ({
      id: row.id,
      dueMinor: minor(row.due_minor),
      createdAt: row.created_at,
    }));
  }

  async listCustomers(
    shopId: string,
    page: number,
    limit: number,
    search?: string,
  ) {
    const safePage = Number.isFinite(page) ? Math.max(1, Math.floor(page)) : 1;
    const safeLimit = Number.isFinite(limit)
      ? Math.min(100, Math.max(1, Math.floor(limit)))
      : 20;
    const term = search?.trim();
    const where = term
      ? Prisma.sql`AND (name ILIKE ${`%${term}%`} OR phone_e164 ILIKE ${`%${term}%`})`
      : Prisma.empty;
    const [data, counts] = await Promise.all([
      this.database.$queryRaw<AccountRow[]>(Prisma.sql`
        SELECT c.id, c.shop_id, c.name, c.phone_e164, c.customer_id,
               c.credit_limit_minor, c.balance_minor, c.outstanding_minor,
               c.advance_minor, c.ledger_version,
               c.merged_into_id, c.created_at, c.updated_at
        FROM khata_customers c
        WHERE c.shop_id = ${shopId}::uuid ${where}
        ORDER BY (c.merged_into_id IS NULL) DESC, lower(c.name), c.id
        LIMIT ${safeLimit} OFFSET ${(safePage - 1) * safeLimit}
      `),
      this.database.$queryRaw<Array<{ total: bigint }>>(Prisma.sql`
        SELECT count(*) AS total FROM khata_customers c
        WHERE c.shop_id = ${shopId}::uuid ${where}
      `),
    ]);
    return {
      data: data.map((account) => ({
        id: account.id,
        shopId: account.shop_id,
        name: account.name,
        phone: account.phone_e164,
        onlineCustomerId: account.customer_id,
        mergedIntoId: account.merged_into_id,
        ...this.balanceView(account),
        createdAt: account.created_at,
      })),
      meta: { page: safePage, limit: safeLimit, total: minor(counts[0].total) },
    };
  }

  async createCustomer(
    shopId: string,
    input: CreateKhataCustomerDto,
    actorId: string,
    actorType: ActorType = 'user',
  ) {
    const name = requiredText(input.name, 'Customer name', 160);
    const phone = input.phone?.trim() || null;
    const creditLimit = input.creditLimitMinor ?? 0;
    try {
      return await runWithTransaction(this.database, async ({ manager }) => {
        const rows = await manager.$queryRaw<AccountRow[]>`
          INSERT INTO khata_customers (shop_id, name, phone_e164, credit_limit_minor)
          VALUES (${shopId}::uuid, ${name}, ${phone}, ${creditLimit})
          RETURNING id, shop_id, name, phone_e164, customer_id, credit_limit_minor,
                    balance_minor, outstanding_minor, advance_minor, ledger_version,
                    merged_into_id, created_at, updated_at
        `;
        await this.writeAudit(manager, {
          shopId,
          actorId,
          actorType,
          action: 'created',
          entityType: 'khata_customer',
          entityId: rows[0].id,
          after: { name, phone, creditLimitMinor: creditLimit },
        });
        return this.profileView(rows[0]);
      });
    } catch (error) {
      if (dbConflict(error))
        throw new ConflictException(
          'A Khata profile already uses this phone number',
        );
      throw error;
    }
  }

  async updateCustomer(
    shopId: string,
    customerId: string,
    input: UpdateKhataCustomerDto,
    actorId: string,
    actorType: ActorType = 'user',
  ) {
    if (
      input.name === undefined &&
      input.phone === undefined &&
      input.creditLimitMinor === undefined
    )
      throw new BadRequestException(
        'Provide at least one customer field to update',
      );
    const name =
      input.name === undefined
        ? undefined
        : requiredText(input.name, 'Customer name', 160);
    const phone =
      input.phone === undefined ? undefined : input.phone?.trim() || null;
    try {
      return await runWithTransaction(this.database, async ({ manager }) => {
        const account = await this.accountForWrite(manager, shopId, customerId);
        const old = {
          name: account.name,
          phone: account.phone_e164,
          creditLimitMinor: minor(account.credit_limit_minor),
        };
        const rows = await manager.$queryRaw<AccountRow[]>`
          UPDATE khata_customers
          SET name = COALESCE(${name ?? null}, name),
              phone_e164 = CASE WHEN ${input.phone !== undefined} THEN ${phone} ELSE phone_e164 END,
              credit_limit_minor = COALESCE(${input.creditLimitMinor ?? null}, credit_limit_minor),
              updated_at = now()
          WHERE shop_id = ${shopId}::uuid AND id = ${account.id}::uuid
          RETURNING id, shop_id, name, phone_e164, customer_id, credit_limit_minor,
                    balance_minor, outstanding_minor, advance_minor, ledger_version,
                    merged_into_id, created_at, updated_at
        `;
        if (input.creditLimitMinor !== undefined) {
          await manager.$executeRaw`
            UPDATE khata_credit_approvals SET status = 'expired', invalidated_at = now(),
              invalidation_reason = 'credit_limit_changed', updated_at = now()
            WHERE shop_id = ${shopId}::uuid AND customer_id = ${account.id}::uuid
              AND status IN ('pending', 'approved')
          `;
        }
        await this.writeAudit(manager, {
          shopId,
          actorId,
          actorType,
          action: 'updated',
          entityType: 'khata_customer',
          entityId: account.id,
          before: old,
          after: {
            name: rows[0].name,
            phone: rows[0].phone_e164,
            creditLimitMinor: minor(rows[0].credit_limit_minor),
          },
        });
        return this.profileView(rows[0]);
      });
    } catch (error) {
      if (dbConflict(error))
        throw new ConflictException(
          'A Khata profile already uses this phone number',
        );
      throw error;
    }
  }

  async linkOnlineCustomer(
    shopId: string,
    profileId: string,
    customerId: string,
    actorId: string,
    actorType: ActorType = 'user',
  ) {
    try {
      return await runWithTransaction(this.database, async ({ manager }) => {
        const profile = await this.accountForWrite(manager, shopId, profileId);
        if (!profile.phone_e164)
          throw new BadRequestException(
            'Add a phone number before linking an online customer',
          );
        const matched = await manager.$queryRaw<Array<{ id: string }>>`
          SELECT c.id
          FROM customers c
          WHERE c.id = ${customerId}::uuid AND c.shop_id = ${shopId}::uuid
            AND c.phone_e164 = ${profile.phone_e164} AND c.deleted_at IS NULL
            AND EXISTS (
              SELECT 1 FROM customer_sessions s
              WHERE s.shop_id = c.shop_id AND s.customer_id = c.id
                AND s.revoked_at IS NULL AND s.expires_at > now()
            )
        `;
        if (!matched[0])
          throw new ForbiddenException(
            'The online customer must have a verified active session and matching phone',
          );
        await manager.$executeRaw`
          UPDATE khata_customers SET customer_id = ${customerId}::uuid, updated_at = now()
          WHERE id = ${profile.id}::uuid AND shop_id = ${shopId}::uuid
        `;
        await this.writeAudit(manager, {
          shopId,
          actorId,
          actorType,
          action: 'linked_online_customer',
          entityType: 'khata_customer',
          entityId: profile.id,
          after: { onlineCustomerId: customerId },
        });
        return { id: profile.id, onlineCustomerId: customerId };
      });
    } catch (error) {
      if (dbConflict(error))
        throw new ConflictException(
          'This online customer is already linked to a Khata profile',
        );
      throw error;
    }
  }

  async getCustomer(shopId: string, customerId: string) {
    const rows = await this.database.$queryRaw<AccountRow[]>`
      SELECT id, shop_id, name, phone_e164, customer_id, credit_limit_minor, balance_minor,
             outstanding_minor, advance_minor, ledger_version, merged_into_id, created_at, updated_at
      FROM khata_customers WHERE id = ${customerId}::uuid AND shop_id = ${shopId}::uuid
    `;
    const account = rows[0];
    if (!account) throw new NotFoundException('Khata customer not found');
    const canonicalRows = await this.database.$queryRaw<Array<{ id: string }>>`
      WITH RECURSIVE chain AS (
        SELECT id, shop_id, merged_into_id FROM khata_customers
        WHERE id = ${account.id}::uuid AND shop_id = ${shopId}::uuid
        UNION ALL
        SELECT parent.id, parent.shop_id, parent.merged_into_id
        FROM khata_customers parent JOIN chain child
          ON parent.id = child.merged_into_id AND parent.shop_id = child.shop_id
      )
      SELECT id FROM chain WHERE merged_into_id IS NULL LIMIT 1
    `;
    const canonicalId = canonicalRows[0]?.id ?? account.id;
    const [invoices, approvals] = await Promise.all([
      this.database.$queryRaw<
        Array<InvoiceRow & { due_minor: bigint; is_pos_sale: boolean }>
      >`
        SELECT i.id, i.total_minor, i.created_at, i.external_ref, i.invoice_type,
          EXISTS (SELECT 1 FROM sales s WHERE s.shop_id=i.shop_id AND s.id::text=i.external_ref) AS is_pos_sale,
          GREATEST(i.total_minor - COALESCE(SUM(a.amount_minor), 0), 0) AS due_minor
        FROM khata_invoices i
        LEFT JOIN khata_invoice_allocations a ON a.invoice_id = i.id AND a.shop_id = i.shop_id
        WHERE i.shop_id = ${shopId}::uuid AND i.customer_id = ${canonicalId}::uuid
        GROUP BY i.id, i.total_minor, i.created_at, i.external_ref, i.invoice_type
        ORDER BY i.created_at DESC, i.id DESC LIMIT 25
      `,
      this.database.$queryRaw<Array<Record<string, unknown>>>`
        SELECT id, credit_amount_minor, over_limit_minor, reason, status, decision_method,
          expires_at, created_at, invalidated_at, invalidation_reason, approved_at, used_at
        FROM khata_credit_approvals
        WHERE shop_id = ${shopId}::uuid AND customer_id = ${canonicalId}::uuid
        ORDER BY created_at DESC LIMIT 15
      `,
    ]);
    return {
      id: account.id,
      shopId,
      name: account.name,
      phone: account.phone_e164,
      onlineCustomerId: account.customer_id,
      mergedIntoId: account.merged_into_id,
      ...this.balanceView(account),
      createdAt: account.created_at,
      invoices: invoices.map((invoice) => ({
        id: invoice.id,
        reference: invoice.external_ref,
        type: invoice.invoice_type,
        isPosSale: invoice.is_pos_sale,
        totalMinor: minor(invoice.total_minor),
        dueMinor: minor(invoice.due_minor),
        createdAt: invoice.created_at,
      })),
      approvals: approvals.map((approval) => ({
        id: String(approval.id),
        reason: String(approval.reason),
        status: String(approval.status),
        decisionMethod: approval.decision_method ?? null,
        invalidationReason: approval.invalidation_reason ?? null,
        invalidatedAt: approval.invalidated_at ?? null,
        approvedAt: approval.approved_at ?? null,
        usedAt: approval.used_at ?? null,
        expiresAt: approval.expires_at,
        createdAt: approval.created_at,
        creditAmountMinor: minor(approval.credit_amount_minor as bigint),
        overLimitMinor: minor(approval.over_limit_minor as bigint),
      })),
    };
  }

  async openingBalance(
    shopId: string,
    customerId: string,
    input: { side: 'debit' | 'credit'; amountMinor: number; reason: string },
    actorId: string,
    actorType: ActorType = 'user',
  ) {
    const reason = requiredText(input.reason, 'Reason');
    if (!Number.isSafeInteger(input.amountMinor) || input.amountMinor < 1)
      throw new BadRequestException(
        'Opening balance must be positive integer paisa',
      );
    const canonicalId = await runWithTransaction(
      this.database,
      async ({ manager }) => {
        const account = await this.accountForWrite(manager, shopId, customerId);
        const exists = await manager.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM khata_transactions
        WHERE shop_id = ${shopId}::uuid AND customer_id = ${account.id}::uuid AND kind = 'opening_balance'
        LIMIT 1
      `;
        if (exists[0])
          throw new ConflictException(
            'An opening balance has already been recorded',
          );
        let openingInvoiceId: string | undefined;
        if (input.side === 'debit') {
          const invoices = await manager.$queryRaw<Array<{ id: string }>>`
            INSERT INTO khata_invoices
              (shop_id, customer_id, source_customer_id, invoice_type, external_ref, total_minor, actor_id)
            VALUES (
              ${shopId}::uuid, ${account.id}::uuid, ${account.id}::uuid,
              'opening_balance', 'OPENING-' || gen_random_uuid()::text,
              ${input.amountMinor}, ${actorId}::uuid
            )
            RETURNING id
          `;
          openingInvoiceId = invoices[0].id;
        }
        await this.postTransaction(manager, {
          shopId,
          customerId: account.id,
          kind: 'opening_balance',
          side: input.side,
          amountMinor: input.amountMinor,
          actorId,
          actorType,
          referenceType: openingInvoiceId ? 'invoice' : undefined,
          referenceId: openingInvoiceId,
          reason,
        });
        await this.touchBalance(
          manager,
          account,
          input.side === 'debit' ? input.amountMinor : -input.amountMinor,
          input.side === 'debit' ? input.amountMinor : 0,
          input.side === 'credit' ? input.amountMinor : 0,
          undefined,
          'opening_balance_changed',
        );
        return account.id;
      },
    );
    this.realtime?.requestShopReload(shopId);
    return this.getCustomer(shopId, canonicalId);
  }

  async statement(
    shopId: string,
    customerId: string,
    from?: string,
    to?: string,
  ) {
    const profileRows = await this.database.$queryRaw<
      Array<{ id: string; merged_into_id: string | null }>
    >`
      SELECT id, merged_into_id FROM khata_customers
      WHERE shop_id = ${shopId}::uuid AND id = ${customerId}::uuid
    `;
    const profile = profileRows[0];
    if (!profile) throw new NotFoundException('Khata customer not found');
    const canonicalRows = await this.database.$queryRaw<Array<{ id: string }>>`
      WITH RECURSIVE chain AS (
        SELECT id, shop_id, merged_into_id FROM khata_customers
        WHERE id = ${profile.id}::uuid AND shop_id = ${shopId}::uuid
        UNION ALL
        SELECT parent.id, parent.shop_id, parent.merged_into_id
        FROM khata_customers parent JOIN chain child
          ON parent.id = child.merged_into_id AND parent.shop_id = child.shop_id
      )
      SELECT id FROM chain WHERE merged_into_id IS NULL LIMIT 1
    `;
    const canonicalId = canonicalRows[0]?.id ?? profile.id;
    if (
      (from && !Number.isFinite(new Date(from).getTime())) ||
      (to && !Number.isFinite(new Date(to).getTime()))
    )
      throw new BadRequestException('Statement dates must be valid ISO dates');
    if (from && to && new Date(to) <= new Date(from))
      throw new BadRequestException('Statement end must be after its start');
    const dateFilter = from
      ? Prisma.sql`AND t.created_at >= ${new Date(from)}`
      : Prisma.empty;
    const untilFilter = to
      ? Prisma.sql`AND t.created_at < ${new Date(to)}`
      : Prisma.empty;
    const rows = await this.database.$queryRaw<
      Array<Record<string, unknown>>
    >(Prisma.sql`
      SELECT t.id, t.kind, t.side, t.amount_minor, t.reason, t.reference_type, t.reference_id,
             t.source_customer_id, t.created_at,
             COALESCE(json_agg(json_build_object('invoiceId', a.invoice_id, 'amountMinor', a.amount_minor))
               FILTER (WHERE a.id IS NOT NULL), '[]'::json) AS allocations
      FROM khata_transactions t
      LEFT JOIN khata_invoice_allocations a ON a.transaction_id = t.id AND a.shop_id = t.shop_id
      WHERE t.shop_id = ${shopId}::uuid AND t.customer_id = ${canonicalId}::uuid
        ${dateFilter} ${untilFilter}
      GROUP BY t.id
      ORDER BY t.created_at ASC, t.id ASC
    `);
    return {
      customerId: profile.id,
      canonicalCustomerId: canonicalId,
      entries: rows.map((row) => ({
        id: row.id,
        kind: row.kind,
        side: row.side,
        amountMinor: minor(row.amount_minor as bigint),
        reason: row.reason,
        referenceType: row.reference_type,
        referenceId: row.reference_id,
        sourceCustomerId: row.source_customer_id,
        allocations: row.allocations,
        createdAt: row.created_at,
      })),
    };
  }

  async getInvoice(shopId: string, invoiceId: string) {
    const invoices = await this.database.$queryRaw<
      Array<{
        id: string;
        customer_id: string;
        source_customer_id: string;
        invoice_type: 'sale' | 'opening_balance';
        external_ref: string;
        total_minor: bigint;
        created_at: Date;
        is_pos_sale: boolean;
      }>
    >`
      SELECT i.id, i.customer_id, i.source_customer_id, i.invoice_type, i.external_ref,
        i.total_minor, i.created_at, EXISTS (
          SELECT 1 FROM sales s WHERE s.shop_id = i.shop_id AND s.id::text = i.external_ref
        ) AS is_pos_sale
      FROM khata_invoices i WHERE i.id = ${invoiceId}::uuid AND i.shop_id = ${shopId}::uuid
    `;
    const invoice = invoices[0];
    if (!invoice) throw new NotFoundException('Khata invoice not found');
    const [items, allocations] = await Promise.all([
      this.database.$queryRaw<
        Array<InvoiceItemRow & { product_id: string | null }>
      >`
        SELECT id, invoice_id, product_id, item_name, quantity, net_minor, returned_quantity
        FROM khata_invoice_items WHERE shop_id = ${shopId}::uuid AND invoice_id = ${invoiceId}::uuid
        ORDER BY id
      `,
      this.database.$queryRaw<Array<{ amount_minor: bigint }>>`
        SELECT COALESCE(SUM(amount_minor), 0) AS amount_minor
        FROM khata_invoice_allocations WHERE shop_id = ${shopId}::uuid AND invoice_id = ${invoiceId}::uuid
      `,
    ]);
    const dueMinor = Math.max(
      0,
      minor(invoice.total_minor) - minor(allocations[0]?.amount_minor ?? 0n),
    );
    return {
      id: invoice.id,
      customerId: invoice.customer_id,
      sourceCustomerId: invoice.source_customer_id,
      type: invoice.invoice_type,
      isPosSale: invoice.is_pos_sale,
      reference: invoice.external_ref,
      totalMinor: minor(invoice.total_minor),
      dueMinor,
      createdAt: invoice.created_at,
      items: items.map((item) => ({
        id: item.id,
        productId: item.product_id,
        name: item.item_name,
        quantity: item.quantity,
        returnedQuantity: item.returned_quantity,
        netMinor: minor(item.net_minor),
        refundableMinor:
          item.quantity > item.returned_quantity
            ? returnedNetAmount(
                minor(item.net_minor),
                item.quantity,
                item.returned_quantity,
                item.quantity - item.returned_quantity,
              )
            : 0,
      })),
    };
  }

  async requestMerge(
    shopId: string,
    sourceId: string,
    targetId: string,
    verificationNote: string,
    actorId: string,
    actorType: ActorType = 'user',
  ) {
    if (sourceId === targetId)
      throw new BadRequestException('Choose two different customer profiles');
    const note = requiredText(verificationNote, 'Identity verification note');
    return runWithTransaction(this.database, async ({ manager }) => {
      const firstId =
        sourceId.localeCompare(targetId) < 0 ? sourceId : targetId;
      const secondId = firstId === sourceId ? targetId : sourceId;
      const first = await this.accountForWrite(manager, shopId, firstId);
      const second = await this.accountForWrite(manager, shopId, secondId);
      const source = firstId === sourceId ? first : second;
      const target = firstId === targetId ? first : second;
      if (source.id === target.id)
        throw new BadRequestException(
          'Profiles already resolve to the same customer',
        );
      const rows = await manager.$queryRaw<
        Array<{ id: string; created_at: Date }>
      >`
        INSERT INTO khata_merge_requests
          (shop_id, source_customer_id, target_customer_id, verification_note, requested_by)
        VALUES (${shopId}::uuid, ${source.id}::uuid, ${target.id}::uuid, ${note}, ${actorId}::uuid)
        RETURNING id, created_at
      `;
      await this.writeAudit(manager, {
        shopId,
        actorId,
        actorType,
        action: 'requested',
        entityType: 'khata_merge_request',
        entityId: rows[0].id,
        after: {
          sourceCustomerId: source.id,
          targetCustomerId: target.id,
          verificationNote: note,
        },
      });
      return {
        id: rows[0].id,
        sourceCustomerId: source.id,
        targetCustomerId: target.id,
        status: 'pending',
        createdAt: rows[0].created_at,
      };
    });
  }

  async listMergeRequests(shopId: string) {
    const rows = await this.database.$queryRaw<Array<Record<string, unknown>>>`
      SELECT r.id, r.source_customer_id, r.target_customer_id, r.status, r.verification_note,
             r.requested_by, r.decided_by, r.decided_at, r.created_at,
             s.name AS source_name, t.name AS target_name
      FROM khata_merge_requests r
      JOIN khata_customers s ON s.id = r.source_customer_id AND s.shop_id = r.shop_id
      JOIN khata_customers t ON t.id = r.target_customer_id AND t.shop_id = r.shop_id
      WHERE r.shop_id = ${shopId}::uuid AND r.status = 'pending'
      ORDER BY r.created_at ASC
    `;
    return rows;
  }

  async decideMerge(
    shopId: string,
    requestId: string,
    approve: boolean,
    actorId: string,
    reason?: string,
    actorType: ActorType = 'user',
  ) {
    return runWithTransaction(this.database, async ({ manager }) => {
      const requests = await manager.$queryRaw<Array<Record<string, unknown>>>`
        SELECT * FROM khata_merge_requests
        WHERE id = ${requestId}::uuid AND shop_id = ${shopId}::uuid FOR UPDATE
      `;
      const request = requests[0];
      if (!request) throw new NotFoundException('Merge request not found');
      if (request.status !== 'pending')
        throw new ConflictException('Merge request was already decided');
      if (!approve) {
        await manager.$executeRaw`
          UPDATE khata_merge_requests
          SET status = 'rejected', decided_by = ${actorId}::uuid, decided_at = now()
          WHERE id = ${requestId}::uuid AND shop_id = ${shopId}::uuid
        `;
        await this.writeAudit(manager, {
          shopId,
          actorId,
          actorType,
          action: 'rejected',
          entityType: 'khata_merge_request',
          entityId: requestId,
          before: { status: 'pending' },
          after: { status: 'rejected', reason: reason ?? null },
        });
        return { id: requestId, status: 'rejected' };
      }
      const sourceId = String(request.source_customer_id);
      const targetId = String(request.target_customer_id);
      const firstId =
        sourceId.localeCompare(targetId) < 0 ? sourceId : targetId;
      const secondId = firstId === sourceId ? targetId : sourceId;
      const first = await this.accountForWrite(manager, shopId, firstId);
      const second = await this.accountForWrite(manager, shopId, secondId);
      const source = firstId === sourceId ? first : second;
      const target = firstId === targetId ? first : second;
      if (source.id === target.id)
        throw new ConflictException(
          'Profiles already resolve to the same customer',
        );
      const combinedBalance =
        minor(source.balance_minor) + minor(target.balance_minor);
      const combinedOutstanding =
        minor(source.outstanding_minor) + minor(target.outstanding_minor);
      const combinedAdvance =
        minor(source.advance_minor) + minor(target.advance_minor);
      await manager.$executeRaw`
        UPDATE khata_transactions
        SET customer_id = ${target.id}::uuid,
            source_customer_id = CASE WHEN customer_id = ${source.id}::uuid
              THEN COALESCE(source_customer_id, ${source.id}::uuid) ELSE source_customer_id END
        WHERE shop_id = ${shopId}::uuid AND customer_id = ${source.id}::uuid
      `;
      await manager.$executeRaw`
        UPDATE khata_invoices
        SET customer_id = ${target.id}::uuid,
            source_customer_id = CASE WHEN customer_id = ${source.id}::uuid
              THEN COALESCE(source_customer_id, ${source.id}::uuid) ELSE source_customer_id END
        WHERE shop_id = ${shopId}::uuid AND customer_id = ${source.id}::uuid
      `;
      await manager.$executeRaw`
        UPDATE khata_credit_approvals SET status = 'expired', invalidated_at = now(),
          invalidation_reason = 'customer_merged', updated_at = now()
        WHERE shop_id = ${shopId}::uuid AND customer_id IN (${source.id}::uuid, ${target.id}::uuid)
          AND status IN ('pending', 'approved')
      `;
      await manager.$executeRaw`
        UPDATE khata_customers
        SET balance_minor = ${combinedBalance},
            outstanding_minor = ${combinedOutstanding}, advance_minor = ${combinedAdvance},
            ledger_version = ledger_version + 1, updated_at = now()
        WHERE id = ${target.id}::uuid AND shop_id = ${shopId}::uuid
      `;
      await manager.$executeRaw`
        UPDATE khata_customers
        SET balance_minor = 0, outstanding_minor = 0, advance_minor = 0,
            merged_into_id = ${target.id}::uuid,
            ledger_version = ledger_version + 1, updated_at = now()
        WHERE id = ${source.id}::uuid AND shop_id = ${shopId}::uuid
      `;
      await manager.$executeRaw`
        UPDATE khata_merge_requests
        SET status = 'approved', decided_by = ${actorId}::uuid, decided_at = now()
        WHERE id = ${requestId}::uuid AND shop_id = ${shopId}::uuid
      `;
      await this.writeAudit(manager, {
        shopId,
        actorId,
        actorType,
        action: 'approved',
        entityType: 'khata_merge_request',
        entityId: requestId,
        before: { sourceCustomerId: source.id, targetCustomerId: target.id },
        after: {
          sourceCustomerId: source.id,
          targetCustomerId: target.id,
          balanceMinor: combinedBalance,
          reason: reason ?? null,
        },
      });
      return {
        id: requestId,
        status: 'approved',
        sourceCustomerId: source.id,
        targetCustomerId: target.id,
        balanceMinor: combinedBalance,
      };
    });
  }

  async ownerPinStatus(shopId: string) {
    const rows = await this.database.$queryRaw<Array<{ configured: boolean }>>`
      SELECT khata_owner_pin_hash IS NOT NULL AS configured
      FROM shops WHERE id = ${shopId}::uuid`;
    if (!rows[0]) throw new NotFoundException('Shop not found');
    return { configured: rows[0].configured };
  }

  async setOwnerPin(
    shopId: string,
    pin: string,
    currentPin: string | undefined,
    actorId: string,
  ) {
    if (!/^\d{6}$/.test(pin))
      throw new BadRequestException(
        'Owner PIN must contain exactly six digits',
      );
    return runWithTransaction(this.database, async ({ manager }) => {
      const rows = await manager.$queryRaw<
        Array<{
          khata_owner_pin_salt: string | null;
          khata_owner_pin_hash: string | null;
        }>
      >`
        SELECT khata_owner_pin_salt, khata_owner_pin_hash
        FROM shops WHERE id = ${shopId}::uuid FOR UPDATE`;
      const shop = rows[0];
      if (!shop) throw new NotFoundException('Shop not found');
      if (shop.khata_owner_pin_hash) {
        if (
          !currentPin ||
          !this.matchesOwnerPin(
            currentPin,
            shop.khata_owner_pin_salt!,
            shop.khata_owner_pin_hash,
          )
        )
          throw new ForbiddenException('Current owner PIN is incorrect');
      }
      const salt = randomBytes(16).toString('hex');
      const digest = scryptSync(pin, salt, 64).toString('hex');
      await manager.$executeRaw`
        UPDATE shops SET khata_owner_pin_salt = ${salt}, khata_owner_pin_hash = ${digest},
          khata_owner_pin_failures = 0, khata_owner_pin_locked_until = NULL, updated_at = now()
        WHERE id = ${shopId}::uuid`;
      await this.writeAudit(manager, {
        shopId,
        actorId,
        action: 'owner_pin_updated',
        entityType: 'shop',
        entityId: shopId,
      });
      return { configured: true };
    });
  }

  private matchesOwnerPin(pin: string, salt: string, digest: string) {
    if (
      !/^\d{6}$/.test(pin) ||
      !/^[a-f0-9]{32}$/.test(salt) ||
      !/^[a-f0-9]{128}$/.test(digest)
    )
      return false;
    const expected = Buffer.from(digest, 'hex');
    const actual = scryptSync(pin, salt, expected.length);
    return timingSafeEqual(actual, expected);
  }

  private async verifyOwnerPin(shopId: string, pin: string) {
    const result = await runWithTransaction(
      this.database,
      async ({ manager }) => {
        const rows = await manager.$queryRaw<
          Array<{
            khata_owner_pin_salt: string | null;
            khata_owner_pin_hash: string | null;
            khata_owner_pin_failures: number;
            khata_owner_pin_locked_until: Date | null;
          }>
        >`
        SELECT khata_owner_pin_salt, khata_owner_pin_hash, khata_owner_pin_failures,
          khata_owner_pin_locked_until
        FROM shops WHERE id = ${shopId}::uuid FOR UPDATE`;
        const shop = rows[0];
        if (!shop) return { error: 'Shop not found' };
        if (!shop.khata_owner_pin_hash || !shop.khata_owner_pin_salt)
          return { error: 'Owner PIN is not configured' };
        if (
          shop.khata_owner_pin_locked_until &&
          shop.khata_owner_pin_locked_until > new Date()
        )
          return {
            error: 'Owner PIN is temporarily locked after failed attempts',
          };
        if (
          !this.matchesOwnerPin(
            pin,
            shop.khata_owner_pin_salt,
            shop.khata_owner_pin_hash,
          )
        ) {
          await manager.$executeRaw`
          UPDATE shops SET khata_owner_pin_failures = khata_owner_pin_failures + 1,
            khata_owner_pin_locked_until = CASE WHEN khata_owner_pin_failures + 1 >= 5
              THEN now() + interval '15 minutes' ELSE khata_owner_pin_locked_until END,
            updated_at = now()
          WHERE id = ${shopId}::uuid`;
          return { error: 'Owner PIN is incorrect' };
        }
        await manager.$executeRaw`
        UPDATE shops SET khata_owner_pin_failures = 0, khata_owner_pin_locked_until = NULL,
          updated_at = now() WHERE id = ${shopId}::uuid`;
        const owners = await manager.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM users WHERE shop_id = ${shopId}::uuid AND role = 'shopkeeper'
          AND status = 'active' ORDER BY created_at LIMIT 1`;
        if (!owners[0]) return { error: 'Active shop owner was not found' };
        return { ownerId: owners[0].id };
      },
    );
    return result;
  }

  async approveCreditWithOwnerPin(
    shopId: string,
    approvalId: string,
    pin: string,
    staffId: string,
    reason?: string,
  ) {
    const verified = await this.verifyOwnerPin(shopId, pin);
    if ('error' in verified) throw new ForbiddenException(verified.error);
    const decision = await this.decideCreditApproval(
      shopId,
      approvalId,
      true,
      staffId,
      reason,
      'owner_pin',
      verified.ownerId,
      'staff',
    );
    return { ...decision, decisionMethod: 'owner_pin' as const };
  }

  async getCreditApproval(shopId: string, approvalId: string) {
    const result = await runWithTransaction(
      this.database,
      async ({ manager }) => {
        const rows = await manager.$queryRaw<Array<Record<string, unknown>>>`
        SELECT id, customer_id, invoice_ref, status, decision_method, reason,
          credit_amount_minor, over_limit_minor, expires_at, invalidated_at, invalidation_reason
        FROM khata_credit_approvals
        WHERE shop_id = ${shopId}::uuid AND id = ${approvalId}::uuid FOR UPDATE`;
        const approval = rows[0];
        if (!approval)
          throw new NotFoundException('Credit approval request not found');
        if (
          ['pending', 'approved'].includes(String(approval.status)) &&
          approval.expires_at instanceof Date &&
          approval.expires_at <= new Date()
        ) {
          await manager.$executeRaw`
          UPDATE khata_credit_approvals SET status = 'expired', invalidated_at = now(),
            invalidation_reason = 'business_day_ended', updated_at = now()
          WHERE id = ${approvalId}::uuid AND shop_id = ${shopId}::uuid`;
          approval.status = 'expired';
          approval.invalidation_reason = 'business_day_ended';
          approval.invalidated_at = new Date();
        }
        return approval;
      },
    );
    return {
      id: String(result.id),
      customerId: String(result.customer_id),
      invoiceRef: String(result.invoice_ref),
      status: String(result.status),
      decisionMethod: result.decision_method ?? null,
      reason: String(result.reason),
      creditAmountMinor: minor(result.credit_amount_minor as bigint),
      overLimitMinor: minor(result.over_limit_minor as bigint),
      expiresAt: result.expires_at,
      invalidatedAt: result.invalidated_at ?? null,
      invalidationReason: result.invalidation_reason ?? null,
    };
  }

  async invalidateCreditApprovalInTransaction(
    context: TransactionContext,
    input: {
      shopId: string;
      customerId: string;
      invoiceRef: string;
      reason: string;
      actorId?: string;
      actorType?: ActorType;
    },
  ) {
    const reason = requiredText(input.reason, 'Invalidation reason', 160);
    const rows = await context.manager.$queryRaw<Array<{ id: string }>>`
      UPDATE khata_credit_approvals SET status = 'expired', invalidated_at = now(),
        invalidation_reason = ${reason}, updated_at = now()
      WHERE shop_id = ${input.shopId}::uuid AND customer_id = ${input.customerId}::uuid
        AND invoice_ref = ${input.invoiceRef} AND status IN ('pending', 'approved')
      RETURNING id`;
    if (input.actorId)
      for (const row of rows)
        await this.writeAudit(context.manager, {
          shopId: input.shopId,
          actorId: input.actorId,
          actorType: input.actorType,
          action: 'invalidated',
          entityType: 'khata_credit_approval',
          entityId: row.id,
          after: { reason },
        });
    return rows.length;
  }

  private async approvalExpiry(tx: SqlClient, shopId: string) {
    const models = await tx.$queryRaw<Array<{ cutoff_minutes: number | null }>>`
      SELECT COALESCE(s.cutoff_minutes, m.cutoff_minutes, 0) AS cutoff_minutes
      FROM shops s LEFT JOIN shop_models m ON m.id = s.business_model_id
      WHERE s.id = ${shopId}::uuid
    `;
    if (!models[0]) throw new NotFoundException('Shop not found');
    return karachiCutoffDate(
      new Date(),
      Math.max(0, Math.min(1439, Number(models[0].cutoff_minutes ?? 0))),
    );
  }

  async requestCreditApproval(
    shopId: string,
    customerId: string,
    sale: {
      invoiceRef: string;
      totalMinor: number;
      collectedMinor: number;
      items: Array<{
        productId?: string;
        name: string;
        quantity: number;
        netMinor: number;
      }>;
      applyAdvance?: boolean;
    },
    reasonText: string,
    actorId: string,
    actorType: ActorType = 'user',
  ) {
    const reason = requiredText(reasonText, 'Approval reason');
    const invoiceRef = requiredText(sale.invoiceRef, 'Invoice reference', 120);
    if (
      !Number.isSafeInteger(sale.totalMinor) ||
      sale.totalMinor < 1 ||
      !Number.isSafeInteger(sale.collectedMinor) ||
      sale.collectedMinor < 0 ||
      sale.collectedMinor >= sale.totalMinor ||
      !sale.items.length
    )
      throw new BadRequestException(
        'Sale snapshot must include an invoice total, collected amount and items',
      );
    for (const item of sale.items) {
      if (
        !Number.isSafeInteger(item.quantity) ||
        item.quantity < 1 ||
        !Number.isSafeInteger(item.netMinor) ||
        item.netMinor < 0
      )
        throw new BadRequestException(
          'Sale item quantities and net amounts must use valid integer units',
        );
      requiredText(item.name, 'Item name', 160);
    }
    const itemTotal = sale.items.reduce((sum, item) => sum + item.netMinor, 0);
    if (!Number.isSafeInteger(itemTotal) || itemTotal !== sale.totalMinor)
      throw new BadRequestException(
        'Invoice item net amounts must equal the invoice total',
      );
    const creditAmountMinor = sale.totalMinor - sale.collectedMinor;
    const saleFingerprint = creditSaleFingerprint({ ...sale, invoiceRef });
    const result = await runWithTransaction(
      this.database,
      async ({ manager }) => {
        const account = await this.accountForWrite(manager, shopId, customerId);
        const position = creditPosition({
          outstandingMinor: minor(account.outstanding_minor),
          advanceMinor: minor(account.advance_minor),
          creditLimitMinor: minor(account.credit_limit_minor),
          creditAmountMinor,
          applyAdvance: sale.applyAdvance !== false,
        });
        if (!position.overLimitMinor)
          throw new BadRequestException(
            'This sale is within the current credit limit',
          );
        const existing = await manager.$queryRaw<
          Array<{
            id: string;
            sale_fingerprint: string;
            ledger_version: bigint;
            expires_at: Date;
            status: string;
          }>
        >`
        SELECT id, sale_fingerprint, ledger_version, expires_at, status
        FROM khata_credit_approvals
        WHERE shop_id = ${shopId}::uuid AND invoice_ref = ${invoiceRef}
          AND status IN ('pending', 'approved') FOR UPDATE`;
        if (existing[0]) {
          const row = existing[0];
          if (
            row.sale_fingerprint === saleFingerprint &&
            minor(row.ledger_version) === minor(account.ledger_version) &&
            row.expires_at > new Date()
          )
            return {
              id: row.id,
              customerId: account.id,
              invoiceRef,
              saleFingerprint,
              creditAmountMinor,
              overLimitMinor: position.overLimitMinor,
              ledgerVersion: minor(account.ledger_version),
              expiresAt: row.expires_at,
              status: row.status,
            };
          const invalidationReason =
            row.expires_at <= new Date()
              ? 'business_day_ended'
              : row.sale_fingerprint !== saleFingerprint
                ? 'bill_changed'
                : 'ledger_changed';
          await manager.$executeRaw`
          UPDATE khata_credit_approvals SET status = 'expired', invalidated_at = now(),
            invalidation_reason = ${invalidationReason}, updated_at = now()
          WHERE id = ${row.id}::uuid`;
        }
        const expiresAt = await this.approvalExpiry(manager, shopId);
        const rows = await manager.$queryRaw<Array<{ id: string }>>`
        INSERT INTO khata_credit_approvals
          (shop_id, customer_id, invoice_ref, sale_fingerprint, credit_amount_minor,
           over_limit_minor, reason, ledger_version, requested_by, expires_at)
        VALUES (${shopId}::uuid, ${account.id}::uuid, ${invoiceRef}, ${saleFingerprint},
          ${creditAmountMinor}, ${position.overLimitMinor}, ${reason}, ${account.ledger_version},
          ${actorId}::uuid, ${expiresAt})
        RETURNING id
      `;
        await this.writeAudit(manager, {
          shopId,
          actorId,
          actorType,
          action: 'requested',
          entityType: 'khata_credit_approval',
          entityId: rows[0].id,
          after: {
            customerId: account.id,
            invoiceRef,
            saleFingerprint,
            creditAmountMinor,
            overLimitMinor: position.overLimitMinor,
          },
        });
        return {
          id: rows[0].id,
          customerId: account.id,
          invoiceRef,
          saleFingerprint,
          creditAmountMinor,
          overLimitMinor: position.overLimitMinor,
          ledgerVersion: minor(account.ledger_version),
          expiresAt,
          status: 'pending',
        };
      },
    );
    this.realtime?.requestShopReload(shopId);
    return result;
  }

  async decideCreditApproval(
    shopId: string,
    approvalId: string,
    approve: boolean,
    actorId: string,
    reason?: string,
    decisionMethod: 'remote' | 'owner_pin' = 'remote',
    approvedById = actorId,
    actorType: ActorType = 'user',
  ) {
    const result = await runWithTransaction(
      this.database,
      async ({ manager }) => {
        const preview = await manager.$queryRaw<Array<{ customer_id: string }>>`
          SELECT customer_id FROM khata_credit_approvals
          WHERE id = ${approvalId}::uuid AND shop_id = ${shopId}::uuid
        `;
        if (!preview[0])
          throw new NotFoundException('Credit approval request not found');
        const account = await this.accountForWrite(
          manager,
          shopId,
          preview[0].customer_id,
        );
        const rows = await manager.$queryRaw<Array<Record<string, unknown>>>`
        SELECT * FROM khata_credit_approvals
        WHERE id = ${approvalId}::uuid AND shop_id = ${shopId}::uuid FOR UPDATE
      `;
        const approval = rows[0];
        if (!approval)
          throw new NotFoundException('Credit approval request not found');
        if (approval.status !== 'pending')
          throw new ConflictException(
            'Credit approval request was already decided',
          );
        if (String(approval.customer_id) !== account.id)
          throw new ConflictException(
            'Customer account changed; request a new approval',
          );
        if (
          minor(account.ledger_version) !==
          minor(approval.ledger_version as bigint)
        ) {
          await manager.$executeRaw`UPDATE khata_credit_approvals SET status = 'expired', invalidated_at = now(), invalidation_reason = 'ledger_changed', updated_at = now() WHERE id = ${approvalId}::uuid`;
          return { id: approvalId, status: 'expired', stale: true as const };
        }
        if (
          !(approval.expires_at instanceof Date) ||
          approval.expires_at <= new Date()
        ) {
          await manager.$executeRaw`UPDATE khata_credit_approvals SET status = 'expired', invalidated_at = now(), invalidation_reason = 'business_day_ended', updated_at = now() WHERE id = ${approvalId}::uuid`;
          return { id: approvalId, status: 'expired', stale: true as const };
        }
        if (!approve) {
          await manager.$executeRaw`
          UPDATE khata_credit_approvals SET status = 'rejected', approved_by = ${approvedById}::uuid,
            decision_method = ${decisionMethod}, approved_at = now(), updated_at = now()
          WHERE id = ${approvalId}::uuid
        `;
          await this.writeAudit(manager, {
            shopId,
            actorId,
            actorType,
            action: 'rejected',
            entityType: 'khata_credit_approval',
            entityId: approvalId,
            before: { status: 'pending' },
            after: { status: 'rejected', reason: reason ?? null },
          });
          return { id: approvalId, status: 'rejected' };
        }
        const expiresAt = approval.expires_at;
        await manager.$executeRaw`
        UPDATE khata_credit_approvals SET status = 'approved', approved_by = ${approvedById}::uuid,
          decision_method = ${decisionMethod}, approved_at = now(), updated_at = now()
        WHERE id = ${approvalId}::uuid
      `;
        await this.writeAudit(manager, {
          shopId,
          actorId,
          actorType,
          action: 'approved',
          entityType: 'khata_credit_approval',
          entityId: approvalId,
          before: { status: 'pending' },
          after: {
            status: 'approved',
            expiresAt,
            approvalMethod: decisionMethod,
          },
        });
        return {
          id: approvalId,
          status: 'approved',
          expiresAt,
          decisionMethod,
        };
      },
    );
    this.realtime?.requestShopReload(shopId);
    if ('stale' in result && result.stale)
      throw new ConflictException(
        'Customer balance changed; request a new approval',
      );
    return result;
  }

  async recordCreditSaleInTransaction(
    context: TransactionContext,
    input: CreateCreditSaleInput,
  ) {
    const { shopId, invoiceRef, actorId } = input;
    if (!shopId || !actorId)
      throw new BadRequestException('Shop and actor are required');
    const reference = requiredText(invoiceRef, 'Invoice reference', 120);
    const total = input.totalMinor;
    const collected = input.collectedMinor;
    if (
      !Number.isSafeInteger(total) ||
      total < 1 ||
      !Number.isSafeInteger(collected) ||
      collected < 0 ||
      collected >= total
    )
      throw new BadRequestException(
        'Credit sale needs a positive total and an unpaid amount greater than zero',
      );
    if (!input.items.length)
      throw new BadRequestException('A credit sale needs invoice items');
    for (const item of input.items) {
      if (
        !Number.isSafeInteger(item.quantity) ||
        item.quantity < 1 ||
        !Number.isSafeInteger(item.netMinor) ||
        item.netMinor < 0
      )
        throw new BadRequestException(
          'Invoice item quantities and net amounts must use valid integer units',
        );
      requiredText(item.name, 'Item name', 160);
    }
    const itemTotal = input.items.reduce((sum, item) => sum + item.netMinor, 0);
    if (!Number.isSafeInteger(itemTotal) || itemTotal !== total)
      throw new BadRequestException(
        'Invoice item net amounts must equal the invoice total',
      );
    const tx = context.manager;
    const account = await this.accountForWrite(tx, shopId, input.customerId);
    const creditAmount = total - collected;
    const fingerprint = creditSaleFingerprint({
      invoiceRef: reference,
      totalMinor: total,
      collectedMinor: collected,
      applyAdvance: input.applyAdvance,
      items: input.items,
    });
    const position = creditPosition({
      outstandingMinor: minor(account.outstanding_minor),
      advanceMinor: minor(account.advance_minor),
      creditLimitMinor: minor(account.credit_limit_minor),
      creditAmountMinor: creditAmount,
      applyAdvance: input.applyAdvance !== false,
    });
    let approvalId: string | undefined;
    if (position.overLimitMinor > 0) {
      if (!input.creditApprovalId) {
        throw new ForbiddenException({
          code: 'KHATA_CREDIT_LIMIT_EXCEEDED',
          message: 'Customer credit limit would be exceeded',
          details: {
            overLimitMinor: position.overLimitMinor,
            creditLimitMinor: minor(account.credit_limit_minor),
          },
        });
      }
      const approvals = await tx.$queryRaw<Array<Record<string, unknown>>>`
        SELECT * FROM khata_credit_approvals
        WHERE id = ${input.creditApprovalId}::uuid AND shop_id = ${shopId}::uuid
          AND customer_id = ${account.id}::uuid FOR UPDATE
      `;
      const approval = approvals[0];
      if (
        !approval ||
        approval.status !== 'approved' ||
        approval.sale_fingerprint !== fingerprint ||
        minor(approval.credit_amount_minor as bigint) !== creditAmount ||
        minor(approval.over_limit_minor as bigint) !==
          position.overLimitMinor ||
        minor(approval.ledger_version as bigint) !==
          minor(account.ledger_version) ||
        !(approval.expires_at instanceof Date) ||
        approval.expires_at <= new Date()
      )
        throw new ForbiddenException(
          'Credit approval is expired, used, or no longer matches this sale',
        );
      approvalId = String(approval.id);
    }

    const invoices = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO khata_invoices (shop_id, customer_id, source_customer_id, external_ref, total_minor, actor_id)
      VALUES (${shopId}::uuid, ${account.id}::uuid, ${account.id}::uuid, ${reference}, ${total}, ${actorId}::uuid)
      RETURNING id
    `;
    const invoiceId = invoices[0].id;
    for (const item of input.items) {
      await tx.$executeRaw`
        INSERT INTO khata_invoice_items (shop_id, invoice_id, product_id, item_name, quantity, net_minor)
        VALUES (${shopId}::uuid, ${invoiceId}::uuid, ${item.productId ?? null}::uuid,
          ${requiredText(item.name, 'Item name', 160)}, ${item.quantity}, ${item.netMinor})
      `;
    }
    const saleTransactionId = await this.postTransaction(tx, {
      shopId,
      customerId: account.id,
      kind: 'credit_sale',
      side: 'debit',
      amountMinor: total,
      actorId,
      referenceType: 'invoice',
      referenceId: invoiceId,
    });
    const saleBalanceDelta = total;
    let creditedMinor = 0;
    if (collected > 0) {
      const paymentId = await this.postTransaction(tx, {
        shopId,
        customerId: account.id,
        kind: 'collection',
        side: 'credit',
        amountMinor: collected,
        actorId,
        referenceType: 'invoice',
        referenceId: invoiceId,
        reason: 'Payment collected with sale',
      });
      await this.allocate(tx, shopId, paymentId, invoiceId, collected);
      creditedMinor += collected;
    }
    if (position.advanceAppliedMinor > 0) {
      await this.applyUnallocatedAdvance(
        tx,
        shopId,
        account.id,
        invoiceId,
        position.advanceAppliedMinor,
      );
    }
    if (approvalId) {
      await tx.$executeRaw`
        UPDATE khata_credit_approvals
        SET status = 'used', used_at = now(), updated_at = now()
        WHERE id = ${approvalId}::uuid AND status = 'approved'
      `;
    }
    await this.touchBalance(
      tx,
      account,
      saleBalanceDelta - creditedMinor,
      saleBalanceDelta - creditedMinor - position.advanceAppliedMinor,
      -position.advanceAppliedMinor,
      approvalId,
    );
    await this.writeAudit(tx, {
      shopId,
      actorId,
      action: 'credit_sale',
      entityType: 'khata_invoice',
      entityId: invoiceId,
      after: {
        invoiceRef: reference,
        totalMinor: total,
        collectedMinor: collected,
        advanceAppliedMinor: position.advanceAppliedMinor,
        creditAmountMinor: creditAmount,
        approvalId: approvalId ?? null,
      },
    });
    return {
      invoiceId,
      invoiceRef: reference,
      customerId: account.id,
      totalMinor: total,
      collectedMinor: collected,
      advanceAppliedMinor: position.advanceAppliedMinor,
      creditAmountMinor: creditAmount,
      amountDueMinor: Math.max(0, creditAmount - position.advanceAppliedMinor),
      projectedBalanceMinor: position.projectedBalanceMinor,
      outstandingMinor: position.outstandingMinor,
      advanceMinor: position.advanceMinor,
      saleTransactionId,
    };
  }

  async recordCreditSale(input: CreateCreditSaleInput) {
    return runWithTransaction(this.database, (context) =>
      this.recordCreditSaleInTransaction(context, input),
    );
  }

  async collect(
    shopId: string,
    customerId: string,
    amountMinor: number,
    invoiceIds: string[] | undefined,
    confirmExcessAllocation: boolean | undefined,
    note: string | undefined,
    actorId: string,
    method: 'cash' | 'online' | 'qr' = 'cash',
    actorType: ActorType = 'user',
  ) {
    const reason = note?.trim() || 'Customer collection';
    if (!Number.isSafeInteger(amountMinor) || amountMinor < 1)
      throw new BadRequestException(
        'Collection must be positive integer paisa',
      );
    if (invoiceIds && new Set(invoiceIds).size !== invoiceIds.length)
      throw new BadRequestException('Invoice IDs must be unique');
    return runWithTransaction(this.database, async (context) => {
      const tx = context.manager;
      const account = await this.accountForWrite(tx, shopId, customerId);
      const invoices = await this.openInvoices(
        tx,
        shopId,
        account.id,
        invoiceIds,
      );
      if (invoiceIds?.length && invoices.length !== invoiceIds.length)
        throw new BadRequestException(
          'Selected invoices must belong to this customer and have an open balance',
        );
      const selectedPlan = allocateOldestFirst(invoices, amountMinor);
      let plan = selectedPlan;
      if (invoiceIds?.length && selectedPlan.unallocatedMinor > 0) {
        const selected = new Set(invoiceIds);
        const otherInvoices = (
          await this.openInvoices(tx, shopId, account.id)
        ).filter((invoice) => !selected.has(invoice.id));
        const otherPlan = allocateOldestFirst(
          otherInvoices,
          selectedPlan.unallocatedMinor,
        );
        if (!confirmExcessAllocation) {
          throw new ConflictException({
            code: 'KHATA_CONFIRM_EXCESS_ALLOCATION',
            message:
              'Confirm how selected-invoice excess should be allocated before recording the collection',
            details: {
              proposedOtherDebtMinor:
                selectedPlan.unallocatedMinor - otherPlan.unallocatedMinor,
              proposedAdvanceMinor: otherPlan.unallocatedMinor,
            },
          });
        }
        plan = {
          allocations: [...selectedPlan.allocations, ...otherPlan.allocations],
          unallocatedMinor: otherPlan.unallocatedMinor,
        };
      }
      const transactionId = await this.postTransaction(tx, {
        shopId,
        customerId: account.id,
        kind: 'collection',
        side: 'credit',
        amountMinor,
        actorId,
        actorType,
        reason,
      });
      for (const allocation of plan.allocations) {
        await this.allocate(
          tx,
          shopId,
          transactionId,
          allocation.invoiceId,
          allocation.amountMinor,
        );
        const invoices = await tx.$queryRaw<Array<{ external_ref: string }>>`
          SELECT external_ref FROM khata_invoices
          WHERE shop_id = ${shopId}::uuid AND id = ${allocation.invoiceId}::uuid`;
        const externalRef = invoices[0]?.external_ref;
        if (!externalRef) continue;
        const sales = await tx.$queryRaw<Array<{ id: string }>>`
          UPDATE sales SET outstanding_minor = greatest(outstanding_minor - ${allocation.amountMinor}, 0),
            paid_minor = paid_minor + ${allocation.amountMinor}, updated_at = now()
          WHERE shop_id = ${shopId}::uuid AND id::text = ${externalRef}
          RETURNING id`;
        if (sales[0])
          await tx.$executeRaw`
            INSERT INTO sale_tenders (shop_id, sale_id, kind, method, amount_minor, reference, reason, actor_id)
            VALUES (${shopId}::uuid, ${sales[0].id}::uuid, 'collection', ${method},
              ${allocation.amountMinor}, ${transactionId}, ${reason}, ${actorId}::uuid)
            ON CONFLICT (shop_id, sale_id, kind, reference) DO NOTHING`;
      }
      const allocatedMinor = amountMinor - plan.unallocatedMinor;
      await this.touchBalance(
        tx,
        account,
        -amountMinor,
        -allocatedMinor,
        plan.unallocatedMinor,
        undefined,
        'collection_recorded',
      );
      await this.writeAudit(tx, {
        shopId,
        actorId,
        actorType,
        action: 'collection',
        entityType: 'khata_transaction',
        entityId: transactionId,
        after: {
          amountMinor,
          allocations: plan.allocations,
          advanceMinor: plan.unallocatedMinor,
        },
      });
      return {
        transactionId,
        customerId: account.id,
        amountMinor,
        allocations: plan.allocations,
        advanceCreatedMinor: plan.unallocatedMinor,
        balance: this.balanceView({
          ...account,
          balance_minor: account.balance_minor - BigInt(amountMinor),
          outstanding_minor: account.outstanding_minor - BigInt(allocatedMinor),
          advance_minor: account.advance_minor + BigInt(plan.unallocatedMinor),
          ledger_version: account.ledger_version + 1n,
        }),
      };
    });
  }

  async returnInvoice(
    shopId: string,
    invoiceId: string,
    items: Array<{
      invoiceItemId: string;
      quantity: number;
      disposition: string;
    }>,
    reasonText: string,
    actorId: string,
    actorType: ActorType = 'user',
  ) {
    const reason = requiredText(reasonText, 'Return reason');
    return runWithTransaction(this.database, async ({ manager }) => {
      const invoiceRows = await manager.$queryRaw<
        Array<{
          id: string;
          customer_id: string;
          invoice_type: 'sale' | 'opening_balance';
          total_minor: bigint;
          external_ref: string;
          is_pos_sale: boolean;
        }>
      >`
        SELECT i.id, i.customer_id, i.invoice_type, i.total_minor, i.external_ref,
          EXISTS (SELECT 1 FROM sales s WHERE s.shop_id = i.shop_id AND s.id::text = i.external_ref) AS is_pos_sale
        FROM khata_invoices i WHERE i.id = ${invoiceId}::uuid AND i.shop_id = ${shopId}::uuid
      `;
      if (!invoiceRows[0])
        throw new NotFoundException('Khata invoice not found');
      if (invoiceRows[0].invoice_type !== 'sale')
        throw new BadRequestException(
          'Opening balances cannot be returned as sale items',
        );
      if (invoiceRows[0].is_pos_sale)
        throw new ConflictException(
          'POS invoices must be returned from the POS sale workflow',
        );
      if (!items.length)
        throw new BadRequestException(
          'Select at least one invoice item to return',
        );
      if (
        new Set(items.map((item) => item.invoiceItemId)).size !== items.length
      )
        throw new BadRequestException('Return item IDs must be unique');
      const account = await this.accountForWrite(
        manager,
        shopId,
        invoiceRows[0].customer_id,
      );
      const lockedInvoices = await manager.$queryRaw<
        Array<{
          id: string;
          customer_id: string;
          invoice_type: 'sale' | 'opening_balance';
          total_minor: bigint;
          external_ref: string;
        }>
      >`
        SELECT id, customer_id, invoice_type, total_minor, external_ref FROM khata_invoices
        WHERE id = ${invoiceId}::uuid AND shop_id = ${shopId}::uuid FOR UPDATE
      `;
      const invoice = lockedInvoices[0];
      if (!invoice) throw new NotFoundException('Khata invoice not found');
      if (invoice.customer_id !== account.id)
        throw new ConflictException(
          'Invoice ownership changed; reload and retry the return',
        );
      const requestedIds = items.map((item) => item.invoiceItemId);
      const rows = await manager.$queryRaw<InvoiceItemRow[]>(Prisma.sql`
        SELECT id, invoice_id, item_name, quantity, net_minor, returned_quantity
        FROM khata_invoice_items
        WHERE shop_id = ${shopId}::uuid AND invoice_id = ${invoiceId}::uuid
          AND id IN (${Prisma.join(requestedIds.map((id) => Prisma.sql`${id}::uuid`))})
        FOR UPDATE
      `);
      if (rows.length !== items.length)
        throw new BadRequestException(
          'Return items must belong to the original invoice',
        );
      const byId = new Map(rows.map((row) => [row.id, row]));
      const amounts: Array<{
        item: InvoiceItemRow;
        quantity: number;
        amountMinor: number;
        disposition: string;
      }> = [];
      for (const request of items) {
        const item = byId.get(request.invoiceItemId)!;
        const amountMinor = returnedNetAmount(
          minor(item.net_minor),
          item.quantity,
          item.returned_quantity,
          request.quantity,
        );
        amounts.push({
          item,
          quantity: request.quantity,
          amountMinor,
          disposition: request.disposition,
        });
      }
      const refundMinor = amounts.reduce(
        (sum, item) => sum + item.amountMinor,
        0,
      );
      if (!Number.isSafeInteger(refundMinor) || refundMinor < 0)
        throw new BadRequestException('Return amount is invalid');
      const txId = await this.postTransaction(manager, {
        shopId,
        customerId: account.id,
        kind: 'return',
        side: 'credit',
        amountMinor: refundMinor,
        actorId,
        actorType,
        referenceType: 'invoice',
        referenceId: invoiceId,
        reason,
      });
      const open = await this.openInvoices(manager, shopId, account.id, [
        invoiceId,
      ]);
      const amountAgainstDebt = Math.min(refundMinor, open[0]?.dueMinor ?? 0);
      await this.allocate(manager, shopId, txId, invoiceId, amountAgainstDebt);
      for (const item of amounts) {
        await manager.$executeRaw`
          UPDATE khata_invoice_items SET returned_quantity = returned_quantity + ${item.quantity}
          WHERE id = ${item.item.id}::uuid AND shop_id = ${shopId}::uuid
        `;
        await manager.$executeRaw`
          INSERT INTO khata_return_items (shop_id, transaction_id, invoice_item_id, quantity, amount_minor, disposition)
          VALUES (${shopId}::uuid, ${txId}::uuid, ${item.item.id}::uuid,
            ${item.quantity}, ${item.amountMinor}, ${item.disposition})
        `;
      }
      const advanceCreatedMinor = refundMinor - amountAgainstDebt;
      await this.touchBalance(
        manager,
        account,
        -refundMinor,
        -amountAgainstDebt,
        advanceCreatedMinor,
      );
      await this.writeAudit(manager, {
        shopId,
        actorId,
        actorType,
        action: 'return',
        entityType: 'khata_invoice',
        entityId: invoiceId,
        after: {
          transactionId: txId,
          refundMinor,
          amountAgainstDebt,
          advanceCreatedMinor: refundMinor - amountAgainstDebt,
          reason,
          items: amounts.map(
            ({ item, quantity, amountMinor, disposition }) => ({
              invoiceItemId: item.id,
              quantity,
              amountMinor,
              disposition,
            }),
          ),
        },
      });
      return {
        transactionId: txId,
        invoiceId,
        invoiceRef: invoice.external_ref,
        refundMinor,
        amountAgainstDebtMinor: amountAgainstDebt,
        advanceCreatedMinor: refundMinor - amountAgainstDebt,
        items: amounts.map(({ item, quantity, amountMinor, disposition }) => ({
          invoiceItemId: item.id,
          itemName: item.item_name,
          quantity,
          amountMinor,
          disposition,
        })),
        balance: this.balanceView({
          ...account,
          balance_minor: account.balance_minor - BigInt(refundMinor),
          outstanding_minor:
            account.outstanding_minor - BigInt(amountAgainstDebt),
          advance_minor: account.advance_minor + BigInt(advanceCreatedMinor),
          ledger_version: account.ledger_version + 1n,
        }),
      };
    });
  }

  async outstandingReport(shopId: string) {
    const rows = await this.database.$queryRaw<AccountRow[]>`
      SELECT id, shop_id, name, phone_e164, customer_id, credit_limit_minor, balance_minor,
             outstanding_minor, advance_minor, ledger_version, merged_into_id, created_at, updated_at
      FROM khata_customers WHERE shop_id = ${shopId}::uuid AND merged_into_id IS NULL
      ORDER BY outstanding_minor DESC, lower(name)
    `;
    const customers = rows.map((account) => ({
      id: account.id,
      name: account.name,
      phone: account.phone_e164,
      ...this.balanceView(account),
    }));
    return {
      customers,
      outstandingMinor: customers.reduce(
        (sum, customer) => sum + customer.outstandingMinor,
        0,
      ),
      advancesMinor: customers.reduce(
        (sum, customer) => sum + customer.advanceMinor,
        0,
      ),
    };
  }
}
