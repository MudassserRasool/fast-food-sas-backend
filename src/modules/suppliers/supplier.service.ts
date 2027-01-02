import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { runWithTransaction } from '../../core/database/transaction-context';
import { StockLedger } from '../inventory/stock-ledger';
import {
  CreateSupplierDto,
  CreateSupplierPurchaseDto,
  CreateSupplierReturnDto,
  CreateSupplierReturnSettlementDto,
  HandoverSupplierReturnDto,
  ListSuppliersDto,
  ReceiveSupplierReplacementDto,
  RecordSupplierPaymentDto,
  UpdateSupplierDto,
} from './dto/supplier.dto';
import {
  allocatedClaimCost,
  allocateSupplierPayment,
  cashRefundBalanceDelta,
  creditApplied,
  settledReturnValue,
} from './supplier-math';

type Queryable = PrismaClient | Prisma.TransactionClient;

export type PosReturnSupplierIntakeInput = {
  shopId: string;
  actorId: string;
  saleReturnLineId: string;
  productId: string;
  quantity: number;
  originalCostMinor: number;
  supplierId: string;
  purchaseId?: string;
  reason: string;
};

interface SupplierRow {
  id: string;
  name: string;
  phone: string | null;
  notes: string | null;
  createdAt: Date;
  balanceMinor: bigint | number | string;
}

interface InventoryCostRow {
  on_hand: bigint;
  value_minor: bigint;
  reserved: bigint;
  pending_return: bigint;
  cost_mode: string;
}

interface PurchaseCostRow {
  id: string;
  quantity: number;
  total_minor: bigint | number | string;
}

interface ReturnLineRow {
  id: string;
  return_id: string;
  product_id: string;
  requested_quantity: number;
  handed_over_quantity: number;
  released_quantity: number;
  claim_cost_minor: bigint | number | string;
}

interface ReturnDetailLineRow extends Record<string, unknown> {
  id: string;
  requestedQuantity: number | bigint;
  handedOverQuantity: number | bigint;
  releasedQuantity: number | bigint;
  claimCostMinor: bigint | number | string;
  replacementApprovedQuantity: number | bigint;
  rejectedQuantity: number | bigint;
}

interface ReturnHeaderRow {
  id: string;
  supplier_id: string;
  status: string;
}

interface SettlementTotalsRow {
  replacement_quantity: number;
  rejected_quantity: number;
  replacement_reserved_value_minor: bigint | number | string;
  rejected_value_minor: bigint | number | string;
  money_value_minor: bigint | number | string;
}

function toMinor(value: bigint | number | string | null | undefined): number {
  const parsed = typeof value === 'bigint' ? value : BigInt(value ?? 0);
  const result = Number(parsed);
  if (!Number.isSafeInteger(result))
    throw new RangeError('Supplier amount exceeds safe precision');
  return result;
}

function cleanRequired(value: string, field: string, maximum: number): string {
  const cleaned = value.trim();
  if (!cleaned || cleaned.length > maximum)
    throw new BadRequestException(`${field} is required`);
  return cleaned;
}

function uniqueConflict(error: unknown): boolean {
  const candidate = error as {
    code?: string;
    meta?: { code?: string };
    message?: string;
  };
  return (
    candidate?.code === 'P2002' ||
    candidate?.meta?.code === '23505' ||
    candidate?.message?.includes('23505') === true
  );
}

@Injectable()
export class SupplierService {
  constructor(
    private readonly database: PrismaClient,
    private readonly stockLedger: StockLedger,
  ) {}

  /**
   * Starts a supplier claim for a POS return already received into stock.
   * The POS return owns the customer refund and stock receipt; this only moves
   * that received quantity from sellable stock into pending-return quarantine.
   * The caller owns `tx`, so this operation can share the POS transaction.
   */
  async intakePosReturn(
    tx: Prisma.TransactionClient,
    input: PosReturnSupplierIntakeInput,
  ) {
    const reason = cleanRequired(input.reason, 'Return reason', 1000);
    if (!Number.isSafeInteger(input.quantity) || input.quantity <= 0)
      throw new BadRequestException(
        'Return quantity must be a positive whole number',
      );
    if (
      !Number.isSafeInteger(input.originalCostMinor) ||
      input.originalCostMinor < 0
    )
      throw new BadRequestException(
        'Original cost must be a non-negative amount',
      );

    const source = await this.first<{
      id: string;
      product_id: string;
      quantity: bigint;
      cost_amount_minor: bigint | null;
      restock: boolean;
      disposition: string;
    }>(
      tx,
      Prisma.sql`SELECT l.id,l.quantity,l.cost_amount_minor,l.restock,l.disposition,s.product_id
        FROM sale_return_lines l
        JOIN sale_lines s ON s.id=l.sale_line_id AND s.sale_id=l.sale_id AND s.shop_id=l.shop_id
        WHERE l.id=${input.saleReturnLineId}::uuid AND l.shop_id=${input.shopId}::uuid
        FOR UPDATE OF l`,
    );
    if (!source) throw new NotFoundException('POS return line not found');
    if (source.product_id !== input.productId)
      throw new ConflictException(
        'POS return product does not match supplier intake',
      );
    if (!source.restock)
      throw new ConflictException(
        'POS return line was not received into inventory',
      );
    if (source.disposition !== 'supplier_claim')
      throw new ConflictException(
        'POS return line is not marked for supplier claim',
      );
    if (Number(source.quantity) !== input.quantity)
      throw new ConflictException(
        'Supplier intake quantity must match the POS return line',
      );
    if (source.cost_amount_minor === null)
      throw new ConflictException('POS return line has no cost snapshot');
    if (Number(source.cost_amount_minor) !== input.originalCostMinor)
      throw new ConflictException(
        'Original cost does not match the POS return snapshot',
      );

    const prior = await this.first<{ id: string }>(
      tx,
      Prisma.sql`SELECT r.id FROM supplier_return_lines l
        JOIN supplier_returns r ON r.id=l.return_id AND r.shop_id=l.shop_id
        WHERE l.shop_id=${input.shopId}::uuid AND l.sale_return_line_id=${input.saleReturnLineId}::uuid`,
    );
    if (prior) return this.getReturn(input.shopId, prior.id, tx);

    await this.lockSupplier(tx, input.shopId, input.supplierId);
    let purchaseLineId: string | null = null;
    if (input.purchaseId) {
      const purchase = await this.first<{ id: string }>(
        tx,
        Prisma.sql`SELECT id FROM supplier_purchases
          WHERE id=${input.purchaseId}::uuid AND shop_id=${input.shopId}::uuid
            AND supplier_id=${input.supplierId}::uuid FOR UPDATE`,
      );
      if (!purchase) throw new NotFoundException('Supplier purchase not found');
      const purchaseLine = await this.first<{ id: string; quantity: number }>(
        tx,
        Prisma.sql`SELECT id,quantity FROM supplier_purchase_lines
          WHERE shop_id=${input.shopId}::uuid AND purchase_id=${input.purchaseId}::uuid
            AND product_id=${input.productId}::uuid FOR UPDATE`,
      );
      if (!purchaseLine)
        throw new BadRequestException(
          'Product is not on the referenced purchase',
        );
      const claimed = await this.first<{ quantity: bigint | number | string }>(
        tx,
        Prisma.sql`SELECT COALESCE(SUM(requested_quantity),0)::bigint AS quantity
          FROM supplier_return_lines
          WHERE shop_id=${input.shopId}::uuid AND purchase_line_id=${purchaseLine.id}::uuid`,
      );
      if (toMinor(claimed?.quantity) + input.quantity > purchaseLine.quantity)
        throw new ConflictException(
          'Supplier return exceeds the unreturned purchase quantity',
        );
      purchaseLineId = purchaseLine.id;
    }

    const header = await this.first<{ id: string }>(
      tx,
      Prisma.sql`INSERT INTO supplier_returns(shop_id,supplier_id,purchase_id,reason,created_by)
        VALUES (${input.shopId}::uuid,${input.supplierId}::uuid,${input.purchaseId ?? null}::uuid,${reason},${input.actorId}::uuid)
        RETURNING id`,
    );
    if (!header) throw new Error('Supplier return insert returned no row');
    const line = await this.first<{ id: string }>(
      tx,
      Prisma.sql`INSERT INTO supplier_return_lines(shop_id,return_id,purchase_id,purchase_line_id,
          product_id,requested_quantity,claim_cost_minor,reason,sale_return_line_id)
        VALUES (${input.shopId}::uuid,${header.id}::uuid,${input.purchaseId ?? null}::uuid,
          ${purchaseLineId}::uuid,${input.productId}::uuid,${input.quantity},${input.originalCostMinor},
          ${reason},${input.saleReturnLineId}::uuid) RETURNING id`,
    );
    if (!line) throw new Error('Supplier return line insert returned no row');
    await this.stockLedger.post(tx, {
      shopId: input.shopId,
      productId: input.productId,
      actorId: input.actorId,
      kind: 'quarantine',
      quantity: input.quantity,
      reference: `supplier-return-quarantine:${line.id}`,
      reason,
    });
    return this.getReturn(input.shopId, header.id, tx);
  }

  private rows<T>(db: Queryable, query: Prisma.Sql) {
    return db.$queryRaw<T[]>(query);
  }

  private async first<T>(db: Queryable, query: Prisma.Sql) {
    const result = await this.rows<T>(db, query);
    return result[0] ?? null;
  }

  private async supplierBalance(
    db: Queryable,
    shopId: string,
    supplierId: string,
  ) {
    const row = await this.first<{ balance_minor: bigint | number | string }>(
      db,
      Prisma.sql`SELECT COALESCE(SUM(amount_delta_minor),0)::bigint AS balance_minor
        FROM supplier_ledger_entries WHERE shop_id=${shopId}::uuid AND supplier_id=${supplierId}::uuid`,
    );
    return toMinor(row?.balance_minor);
  }

  private async lockSupplier(
    db: Prisma.TransactionClient,
    shopId: string,
    supplierId: string,
  ) {
    const supplier = await this.first<{ id: string }>(
      db,
      Prisma.sql`SELECT id FROM suppliers WHERE id=${supplierId}::uuid AND shop_id=${shopId}::uuid FOR UPDATE`,
    );
    if (!supplier) throw new NotFoundException('Supplier not found');
    return supplier;
  }

  async list(shopId: string, input: ListSuppliersDto) {
    const search = input.search?.trim();
    const filter = search
      ? Prisma.sql`AND s.name ILIKE ${`%${search}%`}`
      : Prisma.empty;
    const [data, totalRows] = await Promise.all([
      this.rows<SupplierRow & { purchaseCount: bigint | number | string }>(
        this.database,
        Prisma.sql`SELECT s.id,s.name,s.phone,s.notes,s.created_at AS "createdAt",
            COALESCE(SUM(l.amount_delta_minor),0)::bigint AS "balanceMinor",
            (SELECT COUNT(*) FROM supplier_purchases p WHERE p.shop_id=s.shop_id AND p.supplier_id=s.id) AS "purchaseCount"
          FROM suppliers s LEFT JOIN supplier_ledger_entries l ON l.shop_id=s.shop_id AND l.supplier_id=s.id
          WHERE s.shop_id=${shopId}::uuid ${filter}
          GROUP BY s.id ORDER BY lower(s.name),s.id
          LIMIT ${input.limit} OFFSET ${(input.page - 1) * input.limit}`,
      ),
      this.first<{ total: bigint | number | string }>(
        this.database,
        Prisma.sql`SELECT COUNT(*) AS total FROM suppliers s WHERE s.shop_id=${shopId}::uuid ${filter}`,
      ),
    ]);
    return {
      data: data.map((row) => ({
        ...row,
        balanceMinor: toMinor(row.balanceMinor),
        purchaseCount: Number(row.purchaseCount),
      })),
      meta: {
        page: input.page,
        limit: input.limit,
        total: Number(totalRows?.total ?? 0),
      },
    };
  }

  async create(shopId: string, actorId: string, input: CreateSupplierDto) {
    const name = cleanRequired(input.name, 'Supplier name', 160);
    try {
      return await runWithTransaction(this.database, async ({ manager }) => {
        const supplier = await this.first<SupplierRow>(
          manager,
          Prisma.sql`INSERT INTO suppliers(shop_id,name,phone,notes,created_by)
            VALUES (${shopId}::uuid,${name},${input.phone?.trim() || null},${input.notes?.trim() || null},${actorId}::uuid)
            RETURNING id,name,phone,notes,created_at AS "createdAt",0::bigint AS "balanceMinor"`,
        );
        if (!supplier) throw new Error('Supplier insert returned no row');
        const opening = input.openingBalanceMinor ?? 0;
        if (!Number.isSafeInteger(opening))
          throw new BadRequestException(
            'Opening balance must be a whole paisa amount',
          );
        if (opening !== 0) {
          await manager.$queryRaw`
            INSERT INTO supplier_ledger_entries(shop_id,supplier_id,entry_type,amount_delta_minor,reference,actor_id)
            VALUES (${shopId}::uuid,${supplier.id}::uuid,'opening_balance',${opening},${`supplier-opening:${supplier.id}`},${actorId}::uuid)`;
        }
        return { ...supplier, balanceMinor: opening };
      });
    } catch (error) {
      if (uniqueConflict(error))
        throw new ConflictException('Supplier profile could not be saved');
      throw error;
    }
  }

  async get(shopId: string, supplierId: string) {
    const supplier = await this.first<SupplierRow>(
      this.database,
      Prisma.sql`SELECT s.id,s.name,s.phone,s.notes,s.created_at AS "createdAt",
          COALESCE(SUM(l.amount_delta_minor),0)::bigint AS "balanceMinor"
        FROM suppliers s LEFT JOIN supplier_ledger_entries l ON l.shop_id=s.shop_id AND l.supplier_id=s.id
        WHERE s.id=${supplierId}::uuid AND s.shop_id=${shopId}::uuid GROUP BY s.id`,
    );
    if (!supplier) throw new NotFoundException('Supplier not found');
    const [
      purchases,
      payments,
      ledger,
      returnSettlements,
      returnClaims,
      purchaseLines,
    ] = await Promise.all([
      this.rows<
        Record<string, unknown> & {
          totalMinor: bigint | number | string;
          appliedCreditMinor: bigint | number | string;
          paidMinor: bigint | number | string;
          openMinor: bigint | number | string;
        }
      >(
        this.database,
        Prisma.sql`SELECT p.id,p.reference,p.purchased_at AS "purchasedAt",p.total_minor AS "totalMinor",
            p.applied_credit_minor AS "appliedCreditMinor",p.notes,p.created_at AS "createdAt",
            COALESCE(SUM(a.amount_minor),0)::bigint AS "paidMinor",
            GREATEST(p.total_minor-p.applied_credit_minor-COALESCE(SUM(a.amount_minor),0),0)::bigint AS "openMinor"
          FROM supplier_purchases p LEFT JOIN supplier_payment_allocations a ON a.shop_id=p.shop_id AND a.purchase_id=p.id
          WHERE p.shop_id=${shopId}::uuid AND p.supplier_id=${supplierId}::uuid
          GROUP BY p.id ORDER BY p.purchased_at DESC,p.id`,
      ),
      this.rows<
        Record<string, unknown> & { amountMinor: bigint | number | string }
      >(
        this.database,
        Prisma.sql`SELECT id,amount_minor AS "amountMinor",paid_at AS "paidAt",method,reference,notes,created_at AS "createdAt"
          FROM supplier_payments WHERE shop_id=${shopId}::uuid AND supplier_id=${supplierId}::uuid
          ORDER BY paid_at DESC,id`,
      ),
      this.rows<
        Record<string, unknown> & { amountDeltaMinor: bigint | number | string }
      >(
        this.database,
        Prisma.sql`SELECT id,entry_type AS "entryType",amount_delta_minor AS "amountDeltaMinor",reference,notes,created_at AS "createdAt"
          FROM supplier_ledger_entries WHERE shop_id=${shopId}::uuid AND supplier_id=${supplierId}::uuid
          ORDER BY created_at DESC,id`,
      ),
      this.rows<
        Record<string, unknown> & { amountMinor: bigint | number | string }
      >(
        this.database,
        Prisma.sql`SELECT s.id,s.return_id AS "returnId",s.line_id AS "lineId",
            l.product_id AS "productId",s.kind,s.quantity,s.amount_minor AS "amountMinor",
            s.reference,s.reason,s.created_at AS "createdAt"
          FROM supplier_return_settlements s
          JOIN supplier_returns r ON r.id=s.return_id AND r.shop_id=s.shop_id
          JOIN supplier_return_lines l ON l.id=s.line_id AND l.shop_id=s.shop_id
          WHERE s.shop_id=${shopId}::uuid AND r.supplier_id=${supplierId}::uuid
          ORDER BY s.created_at DESC,s.id`,
      ),
      this.rows<
        Record<string, unknown> & { claimCostMinor: bigint | number | string }
      >(
        this.database,
        Prisma.sql`SELECT r.id,r.purchase_id AS "purchaseId",r.status,r.reason,
            r.created_at AS "createdAt",r.closed_at AS "closedAt",
            COALESCE(SUM(l.claim_cost_minor),0)::bigint AS "claimCostMinor"
          FROM supplier_returns r LEFT JOIN supplier_return_lines l ON l.shop_id=r.shop_id AND l.return_id=r.id
          WHERE r.shop_id=${shopId}::uuid AND r.supplier_id=${supplierId}::uuid
          GROUP BY r.id ORDER BY r.created_at DESC,r.id`,
      ),
      this.rows<
        Record<string, unknown> & { totalMinor: bigint | number | string }
      >(
        this.database,
        Prisma.sql`SELECT l.id,l.purchase_id AS "purchaseId",l.product_id AS "productId",
            p.name AS "productName",l.quantity,l.total_minor AS "totalMinor",l.expires_on AS "expiresOn"
          FROM supplier_purchase_lines l
          JOIN supplier_purchases h ON h.id=l.purchase_id AND h.shop_id=l.shop_id
          JOIN products p ON p.id=l.product_id AND p.shop_id=l.shop_id
          WHERE l.shop_id=${shopId}::uuid AND h.supplier_id=${supplierId}::uuid
          ORDER BY h.purchased_at DESC,h.id,l.id`,
      ),
    ]);
    return {
      ...supplier,
      balanceMinor: toMinor(supplier.balanceMinor),
      purchases: purchases.map((purchase) => ({
        ...purchase,
        totalMinor: toMinor(purchase.totalMinor),
        appliedCreditMinor: toMinor(purchase.appliedCreditMinor),
        paidMinor: toMinor(purchase.paidMinor),
        openMinor: toMinor(purchase.openMinor),
        lines: purchaseLines
          .filter((line) => line.purchaseId === purchase.id)
          .map((line) => ({ ...line, totalMinor: toMinor(line.totalMinor) })),
      })),
      payments: payments.map((payment) => ({
        ...payment,
        amountMinor: toMinor(payment.amountMinor),
      })),
      ledger: ledger.map((entry) => ({
        ...entry,
        amountDeltaMinor: toMinor(entry.amountDeltaMinor),
      })),
      returnSettlements: returnSettlements.map((settlement) => ({
        ...settlement,
        amountMinor: toMinor(settlement.amountMinor),
      })),
      returns: returnClaims.map((claim) => ({
        ...claim,
        claimCostMinor: toMinor(claim.claimCostMinor),
      })),
    };
  }

  async update(shopId: string, supplierId: string, input: UpdateSupplierDto) {
    if (
      input.name === undefined &&
      input.phone === undefined &&
      input.notes === undefined
    )
      throw new BadRequestException(
        'Provide a supplier profile field to update',
      );
    const name =
      input.name === undefined
        ? undefined
        : cleanRequired(input.name, 'Supplier name', 160);
    return runWithTransaction(this.database, async ({ manager }) => {
      await this.lockSupplier(manager, shopId, supplierId);
      const supplier = await this.first<SupplierRow>(
        manager,
        Prisma.sql`UPDATE suppliers SET
            name=COALESCE(${name ?? null},name),
            phone=CASE WHEN ${input.phone !== undefined} THEN ${input.phone?.trim() || null} ELSE phone END,
            notes=CASE WHEN ${input.notes !== undefined} THEN ${input.notes?.trim() || null} ELSE notes END,
            updated_at=now()
          WHERE id=${supplierId}::uuid AND shop_id=${shopId}::uuid
          RETURNING id,name,phone,notes,created_at AS "createdAt",
            (SELECT COALESCE(SUM(amount_delta_minor),0)::bigint FROM supplier_ledger_entries l
             WHERE l.shop_id=suppliers.shop_id AND l.supplier_id=suppliers.id) AS "balanceMinor"`,
      );
      if (!supplier) throw new NotFoundException('Supplier not found');
      return { ...supplier, balanceMinor: toMinor(supplier.balanceMinor) };
    });
  }

  async createPurchase(
    shopId: string,
    actorId: string,
    supplierId: string | null,
    input: CreateSupplierPurchaseDto,
  ) {
    const reference = cleanRequired(input.reference, 'Purchase reference', 120);
    if (!input.lines.length)
      throw new BadRequestException('Add at least one purchase line');
    const productIds = input.lines.map((line) => line.productId);
    if (new Set(productIds).size !== productIds.length)
      throw new BadRequestException(
        'A product can appear only once per purchase',
      );
    const totalMinor = input.lines.reduce((total, line) => {
      const next = BigInt(total) + BigInt(line.totalMinor);
      if (next > BigInt(Number.MAX_SAFE_INTEGER))
        throw new BadRequestException('Purchase total exceeds safe precision');
      return Number(next);
    }, 0);
    if (!Number.isSafeInteger(totalMinor))
      throw new BadRequestException(
        'Purchase total must use whole paisa amounts',
      );

    try {
      return await runWithTransaction(this.database, async ({ manager }) => {
        let balanceBefore = 0;
        if (supplierId) {
          await this.lockSupplier(manager, shopId, supplierId);
          balanceBefore = await this.supplierBalance(
            manager,
            shopId,
            supplierId,
          );
        }
        const appliedCreditMinor = supplierId
          ? creditApplied(balanceBefore, totalMinor)
          : 0;
        for (const line of [...input.lines].sort((left, right) =>
          left.productId.localeCompare(right.productId),
        )) {
          const row = await this.first<InventoryCostRow>(
            manager,
            Prisma.sql`SELECT on_hand,value_minor,reserved,pending_return,cost_mode FROM inventory_items
              WHERE shop_id=${shopId}::uuid AND product_id=${line.productId}::uuid FOR UPDATE`,
          );
          if (!row) throw new NotFoundException('Inventory item not found');
          if (row.cost_mode !== 'automatic')
            throw new ConflictException(
              'Track this item before recording a purchase',
            );
        }
        const purchase = await this.first<{ id: string }>(
          manager,
          Prisma.sql`INSERT INTO supplier_purchases(shop_id,supplier_id,reference,purchased_at,total_minor,applied_credit_minor,notes,created_by)
            VALUES (${shopId}::uuid,${supplierId}::uuid,${reference},${input.purchasedAt ? new Date(input.purchasedAt) : new Date()},${totalMinor},${appliedCreditMinor},${input.notes?.trim() || null},${actorId}::uuid)
            RETURNING id`,
        );
        if (!purchase) throw new Error('Purchase insert returned no row');
        for (const line of input.lines) {
          const purchaseLine = await this.first<{ id: string }>(
            manager,
            Prisma.sql`INSERT INTO supplier_purchase_lines(shop_id,purchase_id,product_id,quantity,total_minor,expires_on)
              VALUES (${shopId}::uuid,${purchase.id}::uuid,${line.productId}::uuid,${line.quantity},${line.totalMinor},${line.expiresOn ?? null}::date)
              RETURNING id`,
          );
          if (!purchaseLine)
            throw new Error('Purchase line insert returned no row');
          await this.stockLedger.post(manager, {
            shopId,
            productId: line.productId,
            actorId,
            kind: 'purchase',
            quantity: line.quantity,
            totalMinor: line.totalMinor,
            reference: `supplier-purchase:${purchase.id}:${purchaseLine.id}`,
            expiresOn: line.expiresOn,
          });
        }
        if (supplierId && totalMinor > 0) {
          await manager.$queryRaw`
            INSERT INTO supplier_ledger_entries(shop_id,supplier_id,entry_type,amount_delta_minor,reference,purchase_id,actor_id,notes)
            VALUES (${shopId}::uuid,${supplierId}::uuid,'purchase',${totalMinor},${`supplier-purchase:${purchase.id}`},${purchase.id}::uuid,${actorId}::uuid,${input.notes?.trim() || null})`;
        }
        const balanceMinor = supplierId
          ? await this.supplierBalance(manager, shopId, supplierId)
          : null;
        return {
          ...purchase,
          supplierId,
          reference,
          totalMinor,
          appliedCreditMinor,
          balanceMinor,
          lines: input.lines,
        };
      });
    } catch (error) {
      if (uniqueConflict(error))
        throw new ConflictException(
          'Purchase reference or stock movement already exists',
        );
      throw error;
    }
  }

  async recordPayment(
    shopId: string,
    actorId: string,
    supplierId: string,
    input: RecordSupplierPaymentDto,
  ) {
    if (!Number.isSafeInteger(input.amountMinor) || input.amountMinor <= 0)
      throw new BadRequestException(
        'Payment amount must be a positive whole paisa amount',
      );
    const reference =
      input.reference?.trim() || `supplier-payment:${randomUUID()}`;
    if (reference.length > 120)
      throw new BadRequestException('Payment reference is too long');
    try {
      return await runWithTransaction(this.database, async ({ manager }) => {
        await this.lockSupplier(manager, shopId, supplierId);
        const open = await this.rows<{
          id: string;
          open_minor: bigint | number | string;
        }>(
          manager,
          Prisma.sql`SELECT p.id,
              GREATEST(p.total_minor-p.applied_credit_minor-COALESCE(SUM(a.amount_minor),0),0)::bigint AS open_minor
            FROM supplier_purchases p LEFT JOIN supplier_payment_allocations a ON a.shop_id=p.shop_id AND a.purchase_id=p.id
            WHERE p.shop_id=${shopId}::uuid AND p.supplier_id=${supplierId}::uuid
            GROUP BY p.id HAVING p.total_minor-p.applied_credit_minor-COALESCE(SUM(a.amount_minor),0)>0
            ORDER BY p.purchased_at,p.id`,
        );
        const allocation = allocateSupplierPayment(
          input.amountMinor,
          open.map((row) => ({
            purchaseId: row.id,
            openMinor: toMinor(row.open_minor),
          })),
        );
        const payment = await this.first<{ id: string }>(
          manager,
          Prisma.sql`INSERT INTO supplier_payments(shop_id,supplier_id,amount_minor,paid_at,method,reference,notes,created_by)
            VALUES (${shopId}::uuid,${supplierId}::uuid,${input.amountMinor},${input.paidAt ? new Date(input.paidAt) : new Date()},${input.method?.trim() || 'cash'},${reference},${input.notes?.trim() || null},${actorId}::uuid)
            RETURNING id`,
        );
        if (!payment) throw new Error('Payment insert returned no row');
        for (const item of allocation.allocations) {
          await manager.$queryRaw`
            INSERT INTO supplier_payment_allocations(shop_id,payment_id,purchase_id,amount_minor)
            VALUES (${shopId}::uuid,${payment.id}::uuid,${item.purchaseId}::uuid,${item.amountMinor})`;
        }
        await manager.$queryRaw`
          INSERT INTO supplier_ledger_entries(shop_id,supplier_id,entry_type,amount_delta_minor,reference,payment_id,actor_id,notes)
          VALUES (${shopId}::uuid,${supplierId}::uuid,'payment',${-input.amountMinor},${`supplier-payment:${payment.id}`},${payment.id}::uuid,${actorId}::uuid,${input.notes?.trim() || null})`;
        return {
          ...payment,
          supplierId,
          reference,
          amountMinor: input.amountMinor,
          allocations: allocation.allocations,
          advanceMinor: allocation.advanceMinor,
          balanceMinor: await this.supplierBalance(manager, shopId, supplierId),
        };
      });
    } catch (error) {
      if (uniqueConflict(error))
        throw new ConflictException('Payment reference already exists');
      throw error;
    }
  }

  async createReturn(
    shopId: string,
    actorId: string,
    input: CreateSupplierReturnDto,
  ) {
    if (!input.lines.length)
      throw new BadRequestException('Add at least one return line');
    if (
      new Set(input.lines.map((line) => line.productId)).size !==
      input.lines.length
    )
      throw new BadRequestException(
        'A product can appear only once per supplier return',
      );
    const reason = cleanRequired(input.reason, 'Return reason', 1000);
    return runWithTransaction(this.database, async ({ manager }) => {
      await this.lockSupplier(manager, shopId, input.supplierId);
      if (input.purchaseId) {
        const purchase = await this.first<{ id: string }>(
          manager,
          Prisma.sql`SELECT id FROM supplier_purchases WHERE id=${input.purchaseId}::uuid AND shop_id=${shopId}::uuid AND supplier_id=${input.supplierId}::uuid FOR UPDATE`,
        );
        if (!purchase)
          throw new NotFoundException('Supplier purchase not found');
      }
      const prepared: {
        productId: string;
        quantity: number;
        purchaseLineId: string | null;
        claimCostMinor: number;
        reason?: string;
      }[] = [];
      for (const productId of input.lines
        .map((line) => line.productId)
        .sort()) {
        const item = await this.first<InventoryCostRow>(
          manager,
          Prisma.sql`SELECT on_hand,value_minor,reserved,pending_return,cost_mode FROM inventory_items
            WHERE shop_id=${shopId}::uuid AND product_id=${productId}::uuid FOR UPDATE`,
        );
        if (!item) throw new NotFoundException('Inventory item not found');
      }
      for (const line of input.lines) {
        const item = await this.first<InventoryCostRow>(
          manager,
          Prisma.sql`SELECT on_hand,value_minor,reserved,pending_return,cost_mode FROM inventory_items
            WHERE shop_id=${shopId}::uuid AND product_id=${line.productId}::uuid FOR UPDATE`,
        );
        if (!item) throw new NotFoundException('Inventory item not found');
        if (item.cost_mode !== 'automatic')
          throw new ConflictException(
            'Track this item before creating a supplier claim',
          );
        const available = Number(
          item.on_hand - item.reserved - item.pending_return,
        );
        if (line.quantity > available)
          throw new ConflictException(
            'Supplier return exceeds available stock',
          );
        let purchaseLineId: string | null = null;
        let claimCostMinor: number;
        if (input.purchaseId) {
          const purchaseLine = await this.first<PurchaseCostRow>(
            manager,
            Prisma.sql`SELECT id,quantity,total_minor FROM supplier_purchase_lines
              WHERE shop_id=${shopId}::uuid AND purchase_id=${input.purchaseId}::uuid AND product_id=${line.productId}::uuid FOR UPDATE`,
          );
          if (!purchaseLine)
            throw new BadRequestException(
              'Product is not on the referenced purchase',
            );
          const previouslyClaimed = await this.first<{
            quantity: bigint | number | string;
          }>(
            manager,
            Prisma.sql`SELECT COALESCE(SUM(requested_quantity),0)::bigint AS quantity FROM supplier_return_lines
              WHERE shop_id=${shopId}::uuid AND purchase_line_id=${purchaseLine.id}::uuid`,
          );
          const priorQuantity = toMinor(previouslyClaimed?.quantity);
          const purchaseQuantity = Number(purchaseLine.quantity);
          if (priorQuantity + line.quantity > purchaseQuantity)
            throw new ConflictException(
              'Supplier return exceeds the unreturned purchase quantity',
            );
          claimCostMinor = allocatedClaimCost(
            toMinor(purchaseLine.total_minor),
            purchaseQuantity,
            priorQuantity,
            line.quantity,
          );
          purchaseLineId = purchaseLine.id;
        } else {
          const onHand = Number(item.on_hand);
          const inventoryValue = toMinor(item.value_minor);
          if (!Number.isSafeInteger(onHand) || onHand <= 0)
            throw new ConflictException('No stock is available to claim');
          claimCostMinor = allocatedClaimCost(
            inventoryValue,
            onHand,
            0,
            line.quantity,
          );
        }
        prepared.push({
          productId: line.productId,
          quantity: line.quantity,
          purchaseLineId,
          claimCostMinor,
          reason: line.reason?.trim() || undefined,
        });
      }
      const result = await this.first<{ id: string }>(
        manager,
        Prisma.sql`INSERT INTO supplier_returns(shop_id,supplier_id,purchase_id,reason,created_by)
          VALUES (${shopId}::uuid,${input.supplierId}::uuid,${input.purchaseId ?? null}::uuid,${reason},${actorId}::uuid) RETURNING id`,
      );
      if (!result) throw new Error('Supplier return insert returned no row');
      for (const line of prepared) {
        const returnLine = await this.first<{ id: string }>(
          manager,
          Prisma.sql`INSERT INTO supplier_return_lines(shop_id,return_id,purchase_id,purchase_line_id,product_id,requested_quantity,claim_cost_minor,reason)
            VALUES (${shopId}::uuid,${result.id}::uuid,${input.purchaseId ?? null}::uuid,${line.purchaseLineId}::uuid,${line.productId}::uuid,${line.quantity},${line.claimCostMinor},${line.reason ?? null})
            RETURNING id`,
        );
        if (!returnLine)
          throw new Error('Supplier return line insert returned no row');
        await this.stockLedger.post(manager, {
          shopId,
          productId: line.productId,
          actorId,
          kind: 'quarantine',
          quantity: line.quantity,
          reference: `supplier-return-quarantine:${returnLine.id}`,
          reason,
        });
      }
      return this.getReturn(shopId, result.id, manager);
    });
  }

  async handoverReturn(
    shopId: string,
    actorId: string,
    returnId: string,
    input: HandoverSupplierReturnDto,
  ) {
    if (!input.lines.length)
      throw new BadRequestException('Add at least one handover line');
    if (
      new Set(input.lines.map((line) => line.lineId)).size !==
      input.lines.length
    )
      throw new BadRequestException(
        'A return line can appear only once per handover',
      );
    return runWithTransaction(this.database, async ({ manager }) => {
      const header = await this.lockReturn(manager, shopId, returnId);
      await this.lockSupplier(manager, shopId, header.supplier_id);
      for (const inputLine of input.lines) {
        const line = await this.returnLine(
          manager,
          shopId,
          returnId,
          inputLine.lineId,
          true,
        );
        const remaining =
          Number(line.requested_quantity) -
          Number(line.handed_over_quantity) -
          Number(line.released_quantity);
        if (inputLine.quantity > remaining)
          throw new ConflictException(
            'Handover exceeds the pending supplier return quantity',
          );
        const reference = `supplier-return-handover:${randomUUID()}`;
        await this.stockLedger.post(manager, {
          shopId,
          productId: line.product_id,
          actorId,
          kind: 'supplier_return',
          quantity: inputLine.quantity,
          reference,
        });
        await manager.$queryRaw`
          INSERT INTO supplier_return_handovers(shop_id,return_id,line_id,quantity,reference,actor_id)
          VALUES (${shopId}::uuid,${returnId}::uuid,${line.id}::uuid,${inputLine.quantity},${reference},${actorId}::uuid)`;
        await manager.$queryRaw`
          UPDATE supplier_return_lines SET handed_over_quantity=handed_over_quantity+${inputLine.quantity}
          WHERE shop_id=${shopId}::uuid AND id=${line.id}::uuid`;
      }
      await this.refreshReturnStatus(manager, shopId, returnId);
      return this.getReturn(shopId, returnId, manager);
    });
  }

  async settleReturn(
    shopId: string,
    actorId: string,
    returnId: string,
    input: CreateSupplierReturnSettlementDto,
  ) {
    return runWithTransaction(this.database, async ({ manager }) => {
      const header = await this.lockReturn(manager, shopId, returnId);
      await this.lockSupplier(manager, shopId, header.supplier_id);
      const line = await this.returnLine(
        manager,
        shopId,
        returnId,
        input.lineId,
        true,
      );
      const totals = await this.returnSettlementTotals(
        manager,
        shopId,
        line.id,
      );
      const handed = Number(line.handed_over_quantity);
      const requested = Number(line.requested_quantity);
      const resolvedQuantity =
        Number(totals.replacement_quantity) + Number(totals.rejected_quantity);
      const claimCost = toMinor(line.claim_cost_minor);
      const activeCost = allocatedClaimCost(claimCost, requested, 0, handed);
      const reservedPhysicalValue =
        toMinor(totals.replacement_reserved_value_minor) +
        toMinor(totals.rejected_value_minor);
      const moneyValue = toMinor(totals.money_value_minor);
      const stillRecoverable = settledReturnValue(
        activeCost,
        reservedPhysicalValue,
        moneyValue,
      );
      const reference =
        input.reference?.trim() || `supplier-return-settlement:${randomUUID()}`;
      if (reference.length > 160)
        throw new BadRequestException('Settlement reference is too long');
      if (input.kind === 'refund' || input.kind === 'credit') {
        if (!input.amountMinor || input.amountMinor > stillRecoverable)
          throw new ConflictException(
            'Settlement exceeds the unsettled supplier claim value',
          );
        const settlement = await this.insertSettlement(
          manager,
          shopId,
          returnId,
          line.id,
          input.kind,
          0,
          input.amountMinor,
          reference,
          input.reason?.trim() || null,
          actorId,
        );
        const balanceDelta =
          input.kind === 'refund'
            ? cashRefundBalanceDelta(
                await this.supplierBalance(manager, shopId, header.supplier_id),
                input.amountMinor,
              )
            : -input.amountMinor;
        if (balanceDelta !== 0) {
          await manager.$queryRaw`
            INSERT INTO supplier_ledger_entries(shop_id,supplier_id,entry_type,amount_delta_minor,reference,return_id,settlement_id,actor_id,notes)
            VALUES (${shopId}::uuid,${header.supplier_id}::uuid,${input.kind === 'refund' ? 'return_refund' : 'return_credit'},${balanceDelta},${`supplier-return-money:${settlement.id}`},${returnId}::uuid,${settlement.id}::uuid,${actorId}::uuid,${input.reason?.trim() || null})`;
        }
      } else if (input.kind === 'replacement' || input.kind === 'rejected') {
        const quantity = input.quantity ?? 0;
        if (
          input.kind === 'replacement' &&
          (!quantity || quantity > handed - resolvedQuantity)
        )
          throw new ConflictException(
            'Settlement quantity exceeds handed-over supplier return stock',
          );
        if (input.kind === 'rejected' && quantity > handed - resolvedQuantity)
          throw new ConflictException(
            'Rejected quantity exceeds handed-over supplier return stock',
          );
        if (input.kind === 'rejected' && !input.reason?.trim())
          throw new BadRequestException(
            'Enter a reason for the rejected claim',
          );
        const amountMinor = quantity
          ? allocatedClaimCost(claimCost, requested, resolvedQuantity, quantity)
          : 0;
        if (amountMinor > stillRecoverable)
          throw new ConflictException(
            'Settlement exceeds the unsettled supplier claim value',
          );
        const settlement = await this.insertSettlement(
          manager,
          shopId,
          returnId,
          line.id,
          input.kind,
          quantity,
          amountMinor,
          reference,
          input.reason?.trim() || null,
          actorId,
        );
        if (input.kind === 'rejected') {
          const unreleased =
            requested - handed - Number(line.released_quantity);
          if (unreleased > 0) {
            await this.stockLedger.post(manager, {
              shopId,
              productId: line.product_id,
              actorId,
              kind: 'unquarantine',
              quantity: unreleased,
              reference: `supplier-return-rejected-release:${settlement.id}`,
            });
            await manager.$queryRaw`
              UPDATE supplier_return_lines SET released_quantity=released_quantity+${unreleased}
              WHERE shop_id=${shopId}::uuid AND id=${line.id}::uuid`;
          }
        }
      } else {
        throw new BadRequestException('Invalid supplier return settlement');
      }
      await this.refreshReturnStatus(manager, shopId, returnId);
      return this.getReturn(shopId, returnId, manager);
    });
  }

  async receiveReplacement(
    shopId: string,
    actorId: string,
    returnId: string,
    input: ReceiveSupplierReplacementDto,
  ) {
    const reference = cleanRequired(
      input.reference,
      'Replacement reference',
      120,
    );
    return runWithTransaction(this.database, async ({ manager }) => {
      const header = await this.lockReturn(manager, shopId, returnId);
      await this.lockSupplier(manager, shopId, header.supplier_id);
      const settlement = await this.first<{
        id: string;
        line_id: string;
        quantity: number;
        amount_minor: bigint | number | string;
        product_id: string;
        requested_quantity: number;
      }>(
        manager,
        Prisma.sql`SELECT s.id,s.line_id,s.quantity,s.amount_minor,l.product_id,l.requested_quantity
          FROM supplier_return_settlements s JOIN supplier_return_lines l ON l.id=s.line_id AND l.shop_id=s.shop_id
          WHERE s.id=${input.settlementId}::uuid AND s.return_id=${returnId}::uuid AND s.shop_id=${shopId}::uuid AND s.kind='replacement'
          FOR UPDATE OF s`,
      );
      if (!settlement)
        throw new NotFoundException('Replacement settlement not found');
      const received = await this.first<{ quantity: bigint | number | string }>(
        manager,
        Prisma.sql`SELECT COALESCE(SUM(quantity),0)::bigint AS quantity FROM supplier_return_replacement_receipts
          WHERE shop_id=${shopId}::uuid AND settlement_id=${settlement.id}::uuid`,
      );
      const alreadyReceived = toMinor(received?.quantity);
      if (input.quantity > Number(settlement.quantity) - alreadyReceived)
        throw new ConflictException(
          'Replacement receipt exceeds the approved replacement quantity',
        );
      const claimValueMinor = allocatedClaimCost(
        toMinor(settlement.amount_minor),
        Number(settlement.quantity),
        alreadyReceived,
        input.quantity,
      );
      let receipt: { id: string } | null;
      try {
        receipt = await this.first<{ id: string }>(
          manager,
          Prisma.sql`INSERT INTO supplier_return_replacement_receipts(shop_id,return_id,line_id,settlement_id,quantity,stock_value_minor,claim_value_minor,reference,expires_on,actor_id)
            VALUES (${shopId}::uuid,${returnId}::uuid,${settlement.line_id}::uuid,${settlement.id}::uuid,${input.quantity},${input.totalMinor},${claimValueMinor},${reference},${input.expiresOn ?? null}::date,${actorId}::uuid)
            RETURNING id`,
        );
      } catch (error) {
        if (uniqueConflict(error))
          throw new ConflictException('Replacement reference already exists');
        throw error;
      }
      if (!receipt)
        throw new Error('Replacement receipt insert returned no row');
      await this.stockLedger.post(manager, {
        shopId,
        productId: settlement.product_id,
        actorId,
        kind: 'replacement',
        quantity: input.quantity,
        totalMinor: input.totalMinor,
        reference: `supplier-replacement:${receipt.id}`,
        expiresOn: input.expiresOn,
      });
      await this.refreshReturnStatus(manager, shopId, returnId);
      return this.getReturn(shopId, returnId, manager);
    });
  }

  async getReturn(
    shopId: string,
    returnId: string,
    db: Queryable = this.database,
  ) {
    const header = await this.first<Record<string, unknown> & { id: string }>(
      db,
      Prisma.sql`SELECT r.id,r.supplier_id AS "supplierId",r.purchase_id AS "purchaseId",r.status,r.reason,
          r.created_by AS "createdBy",r.created_at AS "createdAt",r.closed_at AS "closedAt",s.name AS "supplierName"
        FROM supplier_returns r JOIN suppliers s ON s.id=r.supplier_id AND s.shop_id=r.shop_id
        WHERE r.id=${returnId}::uuid AND r.shop_id=${shopId}::uuid`,
    );
    if (!header) throw new NotFoundException('Supplier return not found');
    const lines = await this.rows<ReturnDetailLineRow>(
      db,
      Prisma.sql`SELECT l.id,l.product_id AS "productId",p.name AS "productName",l.purchase_line_id AS "purchaseLineId",
          l.requested_quantity AS "requestedQuantity",l.handed_over_quantity AS "handedOverQuantity",l.released_quantity AS "releasedQuantity",
          l.claim_cost_minor AS "claimCostMinor",l.reason,
          l.sale_return_line_id AS "saleReturnLineId",
          COALESCE((SELECT SUM(s.quantity) FROM supplier_return_settlements s WHERE s.shop_id=l.shop_id AND s.line_id=l.id AND s.kind='replacement'),0)::bigint AS "replacementApprovedQuantity",
          COALESCE((SELECT SUM(s.quantity) FROM supplier_return_settlements s WHERE s.shop_id=l.shop_id AND s.line_id=l.id AND s.kind='rejected'),0)::bigint AS "rejectedQuantity"
        FROM supplier_return_lines l JOIN products p ON p.id=l.product_id AND p.shop_id=l.shop_id
        WHERE l.shop_id=${shopId}::uuid AND l.return_id=${returnId}::uuid ORDER BY l.created_at,l.id`,
    );
    const lineIds = lines.map((line) => line.id);
    let settlements: Record<string, unknown>[] = [];
    let handovers: Record<string, unknown>[] = [];
    let replacementReceipts: Record<string, unknown>[] = [];
    if (lineIds.length) {
      settlements = await this.rows<Record<string, unknown>>(
        db,
        Prisma.sql`SELECT id,line_id AS "lineId",kind,quantity,amount_minor AS "amountMinor",reference,reason,created_at AS "createdAt"
          FROM supplier_return_settlements WHERE shop_id=${shopId}::uuid AND return_id=${returnId}::uuid ORDER BY created_at,id`,
      );
      handovers = await this.rows<Record<string, unknown>>(
        db,
        Prisma.sql`SELECT id,line_id AS "lineId",quantity,reference,handed_over_at AS "handedOverAt"
          FROM supplier_return_handovers WHERE shop_id=${shopId}::uuid AND return_id=${returnId}::uuid ORDER BY handed_over_at,id`,
      );
      replacementReceipts = await this.rows<Record<string, unknown>>(
        db,
        Prisma.sql`SELECT id,line_id AS "lineId",settlement_id AS "settlementId",quantity,
            stock_value_minor AS "stockValueMinor",claim_value_minor AS "claimValueMinor",reference,
            expires_on AS "expiresOn",received_at AS "receivedAt"
          FROM supplier_return_replacement_receipts WHERE shop_id=${shopId}::uuid AND return_id=${returnId}::uuid ORDER BY received_at,id`,
      );
    }
    const money = (row: Record<string, unknown>, key: string) => ({
      ...row,
      [key]: toMinor(row[key] as bigint | number | string | null | undefined),
    });
    return {
      ...header,
      lines: lines.map((line) => ({
        ...line,
        claimCostMinor: toMinor(line.claimCostMinor),
        requestedQuantity: Number(line.requestedQuantity),
        handedOverQuantity: Number(line.handedOverQuantity),
        releasedQuantity: Number(line.releasedQuantity),
        replacementApprovedQuantity: Number(line.replacementApprovedQuantity),
        rejectedQuantity: Number(line.rejectedQuantity),
        settlements: settlements
          .filter((entry) => entry.lineId === line.id)
          .map((entry) => money(entry, 'amountMinor')),
        handovers: handovers.filter((entry) => entry.lineId === line.id),
        replacementReceipts: replacementReceipts
          .filter((entry) => entry.lineId === line.id)
          .map((entry) =>
            money(money(entry, 'stockValueMinor'), 'claimValueMinor'),
          ),
      })),
    };
  }

  private async lockReturn(
    db: Prisma.TransactionClient,
    shopId: string,
    returnId: string,
  ) {
    const header = await this.first<ReturnHeaderRow>(
      db,
      Prisma.sql`SELECT id,supplier_id,status FROM supplier_returns
        WHERE id=${returnId}::uuid AND shop_id=${shopId}::uuid FOR UPDATE`,
    );
    if (!header) throw new NotFoundException('Supplier return not found');
    return header;
  }

  private async returnLine(
    db: Prisma.TransactionClient,
    shopId: string,
    returnId: string,
    lineId: string,
    lock = false,
  ) {
    const line = await this.first<ReturnLineRow>(
      db,
      Prisma.sql`SELECT id,return_id,product_id,requested_quantity,handed_over_quantity,released_quantity,claim_cost_minor
        FROM supplier_return_lines WHERE id=${lineId}::uuid AND return_id=${returnId}::uuid AND shop_id=${shopId}::uuid${lock ? Prisma.sql` FOR UPDATE` : Prisma.empty}`,
    );
    if (!line) throw new NotFoundException('Supplier return line not found');
    return line;
  }

  private async returnSettlementTotals(
    db: Prisma.TransactionClient,
    shopId: string,
    lineId: string,
  ) {
    return (
      (await this.first<SettlementTotalsRow>(
        db,
        Prisma.sql`SELECT
            COALESCE(SUM(s.quantity) FILTER (WHERE s.kind='replacement'),0)::bigint AS replacement_quantity,
            COALESCE(SUM(s.quantity) FILTER (WHERE s.kind='rejected'),0)::bigint AS rejected_quantity,
            COALESCE((SELECT SUM(x.amount_minor) FROM supplier_return_settlements x
              WHERE x.shop_id=${shopId}::uuid AND x.line_id=${lineId}::uuid AND x.kind='replacement'),0)::bigint AS replacement_reserved_value_minor,
            COALESCE((SELECT SUM(x.amount_minor) FROM supplier_return_settlements x
              WHERE x.shop_id=${shopId}::uuid AND x.line_id=${lineId}::uuid AND x.kind='rejected'),0)::bigint AS rejected_value_minor,
            COALESCE((SELECT SUM(x.amount_minor) FROM supplier_return_settlements x
              WHERE x.shop_id=${shopId}::uuid AND x.line_id=${lineId}::uuid AND x.kind IN ('refund','credit')),0)::bigint AS money_value_minor
          FROM supplier_return_settlements s WHERE s.shop_id=${shopId}::uuid AND s.line_id=${lineId}::uuid`,
      )) ?? {
        replacement_quantity: 0,
        rejected_quantity: 0,
        replacement_reserved_value_minor: 0,
        rejected_value_minor: 0,
        money_value_minor: 0,
      }
    );
  }

  private async insertSettlement(
    db: Prisma.TransactionClient,
    shopId: string,
    returnId: string,
    lineId: string,
    kind: CreateSupplierReturnSettlementDto['kind'],
    quantity: number,
    amountMinor: number,
    reference: string,
    reason: string | null,
    actorId: string,
  ) {
    let settlement: { id: string } | null;
    try {
      settlement = await this.first<{ id: string }>(
        db,
        Prisma.sql`INSERT INTO supplier_return_settlements(shop_id,return_id,line_id,kind,quantity,amount_minor,reference,reason,actor_id)
          VALUES (${shopId}::uuid,${returnId}::uuid,${lineId}::uuid,${kind},${quantity},${amountMinor},${reference},${reason},${actorId}::uuid)
          RETURNING id`,
      );
    } catch (error) {
      if (uniqueConflict(error))
        throw new ConflictException(
          'Supplier return settlement reference already exists',
        );
      throw error;
    }
    if (!settlement)
      throw new Error('Supplier return settlement insert returned no row');
    return settlement;
  }

  private async refreshReturnStatus(
    db: Prisma.TransactionClient,
    shopId: string,
    returnId: string,
  ) {
    const summary = await this.first<{
      requested_quantity: bigint | number | string;
      handed_over_quantity: bigint | number | string;
      released_quantity: bigint | number | string;
      active_claim_minor: bigint | number | string;
      settled_claim_minor: bigint | number | string;
    }>(
      db,
      Prisma.sql`SELECT
          COALESCE(SUM(l.requested_quantity),0)::bigint AS requested_quantity,
          COALESCE(SUM(l.handed_over_quantity),0)::bigint AS handed_over_quantity,
          COALESCE(SUM(l.released_quantity),0)::bigint AS released_quantity,
          COALESCE(SUM(round(l.claim_cost_minor::numeric*l.handed_over_quantity/l.requested_quantity)),0)::bigint AS active_claim_minor,
          COALESCE((SELECT SUM(s.amount_minor) FROM supplier_return_settlements s
            WHERE s.shop_id=l.shop_id AND s.return_id=l.return_id AND s.kind IN ('refund','credit','rejected')),0)
          + COALESCE((SELECT SUM(r.claim_value_minor) FROM supplier_return_replacement_receipts r
            WHERE r.shop_id=l.shop_id AND r.return_id=l.return_id),0) AS settled_claim_minor
        FROM supplier_return_lines l WHERE l.shop_id=${shopId}::uuid AND l.return_id=${returnId}::uuid GROUP BY l.return_id,l.shop_id`,
    );
    const requested = toMinor(summary?.requested_quantity);
    const closedUnits =
      toMinor(summary?.handed_over_quantity) +
      toMinor(summary?.released_quantity);
    const activeClaim = toMinor(summary?.active_claim_minor);
    const settledClaim = toMinor(summary?.settled_claim_minor);
    const status =
      closedUnits >= requested && settledClaim >= activeClaim
        ? 'settled'
        : closedUnits >= requested
          ? 'handed_over'
          : closedUnits > 0
            ? 'partially_handed_over'
            : 'pending';
    await db.$queryRaw`
      UPDATE supplier_returns SET status=${status},closed_at=${status === 'settled' ? new Date() : null}
      WHERE id=${returnId}::uuid AND shop_id=${shopId}::uuid`;
  }
}
