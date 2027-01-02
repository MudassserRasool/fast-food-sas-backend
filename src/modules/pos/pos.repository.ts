import { Injectable } from '@nestjs/common';
import { Prisma, PrismaClient } from '@prisma/client';
import { serializable } from '../../core/database/transaction-context';

export interface PosSaleRow {
  id: string;
  shop_id: string;
  sale_number: bigint;
  channel: 'pos' | 'online';
  fulfillment_mode: string | null;
  pickup_token: string | null;
  pickup_business_date: Date | null;
  pickup_number: number | null;
  pickup_status: string | null;
  source_order_id: string | null;
  customer_id: string | null;
  khata_customer_id?: string | null;
  customer_name: string | null;
  customer_phone: string | null;
  status: string;
  subtotal_minor: bigint;
  discount_minor: bigint;
  total_minor: bigint;
  paid_minor: bigint;
  outstanding_minor: bigint;
  cost_minor: bigint | null;
  approval_reason: string | null;
  held_until: Date | null;
  reservation_active: boolean;
  reservation_generation: number;
  created_at: Date;
  settled_at: Date | null;
  updated_at: Date;
}

@Injectable()
export class PosRepository {
  constructor(private readonly database: PrismaClient) {}

  transaction<T>(work: (tx: Prisma.TransactionClient) => Promise<T>) {
    return serializable(this.database, work);
  }

  async catalog(shopId: string, query: string, limit: number) {
    return this.database.$queryRaw<
      Array<{
        product_id: string;
        product_name: string;
        product_price_minor: number;
        barcode: string | null;
        plu: string | null;
        unit: string | null;
        minimum: number | null;
        cost_mode: string | null;
        pos_price_minor: number | null;
        manual_cost_minor: number | null;
        available: bigint | null;
        ingredients: Array<{ itemId: string; quantity: number }>;
      }>
    >`
      SELECT p.id AS product_id,p.name AS product_name,p.price_minor AS product_price_minor,
        i.barcode,i.plu,i.unit,i.minimum,i.cost_mode,i.pos_price_minor,i.manual_cost_minor,
        CASE WHEN i.cost_mode='automatic'
          THEN CASE WHEN i.paused_indefinitely OR i.paused_until>now() THEN 0
            ELSE greatest(i.on_hand-i.reserved-i.pending_return,0) END
          ELSE NULL END AS available,
        COALESCE((SELECT jsonb_agg(jsonb_build_object('itemId',r.ingredient_id,'quantity',r.quantity)
          ORDER BY r.ingredient_id) FROM inventory_recipes r
          WHERE r.shop_id=p.shop_id AND r.product_id=p.id),'[]'::jsonb) AS ingredients
      FROM products p
      LEFT JOIN inventory_items i ON i.shop_id=p.shop_id AND i.product_id=p.id
      JOIN categories c ON c.shop_id=p.shop_id AND c.id=p.category_id AND c.deleted_at IS NULL
      WHERE p.shop_id=${shopId}::uuid AND p.deleted_at IS NULL AND p.is_active
        AND (i.product_id IS NULL OR i.pos_enabled)
        AND (${query}='' OR p.name ILIKE '%'||${query}||'%'
          OR i.barcode ILIKE '%'||${query}||'%' OR i.plu ILIKE '%'||${query}||'%')
      ORDER BY p.sort_order,p.name,p.id LIMIT ${limit}`;
  }

  async sale(
    tx: Prisma.TransactionClient,
    shopId: string,
    saleId: string,
    lock = false,
  ) {
    const rows = lock
      ? await tx.$queryRaw<PosSaleRow[]>`
          SELECT * FROM sales WHERE shop_id=${shopId}::uuid AND id=${saleId}::uuid FOR UPDATE`
      : await tx.$queryRaw<PosSaleRow[]>`
          SELECT * FROM sales WHERE shop_id=${shopId}::uuid AND id=${saleId}::uuid`;
    return rows[0] ?? null;
  }

  async saleByOrder(
    tx: Prisma.TransactionClient,
    shopId: string,
    orderId: string,
  ) {
    const rows = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM sales WHERE shop_id=${shopId}::uuid AND source_order_id=${orderId}::uuid`;
    return rows[0] ?? null;
  }

  async detail(shopId: string, saleId: string) {
    return this.database.$transaction(async (tx) => {
      const sale = await this.sale(tx, shopId, saleId);
      if (!sale) return null;
      const lines = await tx.$queryRaw<Array<Record<string, unknown>>>`
        SELECT id,product_id,product_name,barcode,plu,unit,unit_size,quantity,unit_price_minor,
          gross_minor,discount_minor,total_minor,rounding_minor,cost_minor,cost_mode,
          returned_quantity,recipe_snapshot
        FROM sale_lines WHERE shop_id=${shopId}::uuid AND sale_id=${saleId}::uuid ORDER BY created_at,id`;
      const tenders = await tx.$queryRaw<Array<Record<string, unknown>>>`
        SELECT id,kind,method,amount_minor,reason,created_at FROM sale_tenders
        WHERE shop_id=${shopId}::uuid AND sale_id=${saleId}::uuid ORDER BY created_at,id`;
      const returns = await tx.$queryRaw<Array<Record<string, unknown>>>`
        SELECT r.id,r.return_number,r.total_minor,r.credit_applied_minor,r.refund_minor,r.reason,r.created_at,
          COALESCE(jsonb_agg(jsonb_build_object('saleLineId',l.sale_line_id,'quantity',l.quantity,
            'netAmountMinor',l.net_amount_minor,'restock',l.restock,'reason',l.reason)
            ORDER BY l.created_at,l.id) FILTER (WHERE l.id IS NOT NULL),'[]'::jsonb) AS lines
        FROM sale_returns r LEFT JOIN sale_return_lines l ON l.return_id=r.id
        WHERE r.shop_id=${shopId}::uuid AND r.sale_id=${saleId}::uuid
        GROUP BY r.id ORDER BY r.created_at,r.id`;
      const cancellations = await tx.$queryRaw<Array<Record<string, unknown>>>`
        SELECT disposition,reason,refund_method,refunded_minor,wasted_cost_minor,created_at
        FROM pos_running_bill_cancellations
        WHERE shop_id=${shopId}::uuid AND sale_id=${saleId}::uuid`;
      const [warning] = await tx.$queryRaw<{ warned: boolean }[]>`
        SELECT EXISTS(SELECT 1 FROM audit_logs WHERE shop_id=${shopId}::uuid
          AND entity_type='pos_sale' AND entity_id=${saleId}::uuid
          AND action='below_cost_warning') AS warned`;
      return {
        belowCostWarning: warning.warned,
        sale: this.mapSale(sale),
        lines: safeJson(lines),
        tenders: safeJson(tenders),
        returns: safeJson(returns),
        runningBillCancellation: safeJson(cancellations[0] ?? null),
      };
    });
  }

  async list(shopId: string, page: number, limit: number, held = false) {
    return this.database.$transaction(async (tx) => {
      const offset = (page - 1) * limit;
      const rows = await tx.$queryRaw<PosSaleRow[]>`
        SELECT * FROM sales WHERE shop_id=${shopId}::uuid
          AND (status='held')=${held} AND (${held} OR status<>'running')
        ORDER BY created_at DESC,id DESC LIMIT ${limit} OFFSET ${offset}`;
      const [count] = await tx.$queryRaw<Array<{ total: bigint }>>`
        SELECT count(*)::bigint AS total FROM sales WHERE shop_id=${shopId}::uuid
          AND (status='held')=${held} AND (${held} OR status<>'running')`;
      return {
        data: rows.map((row) => this.mapSale(row)),
        meta: { total: Number(count?.total ?? 0n), page, limit },
      };
    });
  }

  async listRunning(shopId: string, page: number, limit: number) {
    return this.database.$transaction(async (tx) => {
      const offset = (page - 1) * limit;
      const rows = await tx.$queryRaw<PosSaleRow[]>`
        SELECT * FROM sales WHERE shop_id=${shopId}::uuid AND status='running'
        ORDER BY created_at DESC,id DESC LIMIT ${limit} OFFSET ${offset}`;
      const [count] = await tx.$queryRaw<Array<{ total: bigint }>>`
        SELECT count(*)::bigint AS total FROM sales
        WHERE shop_id=${shopId}::uuid AND status='running'`;
      return {
        data: rows.map((row) => this.mapSale(row)),
        meta: { total: Number(count?.total ?? 0n), page, limit },
      };
    });
  }

  mapSale(row: PosSaleRow) {
    return {
      id: row.id,
      shopId: row.shop_id,
      saleNumber: Number(row.sale_number),
      channel: row.channel,
      fulfillmentMode: row.fulfillment_mode,
      pickupToken: row.pickup_token,
      pickupBusinessDate:
        row.pickup_business_date?.toISOString().slice(0, 10) ?? null,
      pickupStatus: row.pickup_status,
      sourceOrderId: row.source_order_id,
      customerId: row.customer_id,
      khataCustomerId: row.khata_customer_id,
      customerName: row.customer_name,
      customerPhone: row.customer_phone,
      status: row.status,
      subtotalMinor: Number(row.subtotal_minor),
      discountMinor: Number(row.discount_minor),
      totalMinor: Number(row.total_minor),
      paidMinor: Number(row.paid_minor),
      outstandingMinor: Number(row.outstanding_minor),
      costMinor: row.cost_minor === null ? null : Number(row.cost_minor),
      approvalReason: row.approval_reason,
      heldUntil: row.held_until?.toISOString() ?? null,
      reservationActive: row.reservation_active,
      reservationGeneration: row.reservation_generation,
      createdAt: row.created_at.toISOString(),
      settledAt: row.settled_at?.toISOString() ?? null,
      updatedAt: row.updated_at.toISOString(),
    };
  }
}

function safeJson(value: unknown): unknown {
  if (typeof value === 'bigint') return Number(value);
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(safeJson);
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value).map(([key, child]) => [key, safeJson(child)]),
    );
  return value;
}
