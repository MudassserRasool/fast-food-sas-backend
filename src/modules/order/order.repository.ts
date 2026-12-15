import { Injectable } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import {
  runWithTransaction,
  type TransactionContext,
} from '../../core/database/transaction-context';
import type { OrderStatus, PaymentStatus } from './order.constants';

export interface CheckoutShop {
  id: string;
  status: string;
  whatsapp_number: string | null;
  notification_tone_id: string | null;
}

export interface CheckoutProduct {
  id: string;
  name: string;
  description: string | null;
  price_minor: number;
  prep_time_minutes: number;
}

export interface CheckoutUploadRecord {
  id: string;
  shop_id: string;
  phone_e164: string;
  customer_id: string | null;
  order_id: string | null;
  file_path: string;
  status: string;
  expires_at: Date;
  review_status: string;
}

@Injectable()
export class OrderRepository {
  constructor(private readonly database: DataSource) {}

  transaction<T>(work: (context: TransactionContext) => Promise<T>) {
    return runWithTransaction(this.database, work);
  }

  async shopBySlug(slug: string, manager: EntityManager, lock = false) {
    const rows = await manager.query<CheckoutShop[]>(
      `SELECT id,status,whatsapp_number,notification_tone_id FROM shops WHERE slug=$1 AND deleted_at IS NULL${lock ? ' FOR SHARE' : ''}`,
      [slug],
    );
    return rows[0];
  }

  async products(shopId: string, ids: string[], manager: EntityManager) {
    return manager.query<CheckoutProduct[]>(
      `SELECT p.id,p.name,p.description,p.price_minor,p.prep_time_minutes
       FROM products p JOIN categories c ON c.id=p.category_id AND c.shop_id=p.shop_id
       WHERE p.shop_id=$1 AND p.id=ANY($2::uuid[]) AND p.deleted_at IS NULL
         AND p.is_active=true AND p.is_out_of_stock=false AND c.deleted_at IS NULL
       ORDER BY p.id FOR UPDATE OF p`,
      [shopId, ids],
    );
  }

  async toneForShop(shopId: string, manager: EntityManager) {
    const rows = await manager.query<{ notification_tone_id: string | null }[]>(
      'SELECT notification_tone_id FROM shops WHERE id=$1',
      [shopId],
    );
    return rows[0]?.notification_tone_id ?? null;
  }

  async reserveIdempotency(
    shopId: string,
    keyHash: string,
    fingerprint: string,
    context: TransactionContext,
  ) {
    await context.manager.query(
      'SELECT pg_advisory_xact_lock(hashtext($1),hashtext($2))',
      [shopId, keyHash],
    );
    await context.manager.query(
      'DELETE FROM idempotency_records WHERE shop_id=$1 AND key_hash=$2 AND expires_at<=now()',
      [shopId, keyHash],
    );
    await context.manager.query(
      "INSERT INTO idempotency_records (shop_id,key_hash,request_fingerprint,expires_at) VALUES ($1,$2,$3,now()+interval '24 hours') ON CONFLICT (shop_id,key_hash) DO NOTHING",
      [shopId, keyHash, fingerprint],
    );
    const rows = await context.manager.query<Record<string, unknown>[]>(
      'SELECT * FROM idempotency_records WHERE shop_id=$1 AND key_hash=$2 FOR UPDATE',
      [shopId, keyHash],
    );
    return rows[0];
  }

  async saveIdempotencyResult(
    shopId: string,
    keyHash: string,
    orderId: string,
    resultCiphertext: string,
    context: TransactionContext,
  ) {
    await context.manager.query(
      'UPDATE idempotency_records SET order_id=$3,result_ciphertext=$4,updated_at=now() WHERE shop_id=$1 AND key_hash=$2',
      [shopId, keyHash, orderId, resultCiphertext],
    );
  }

  async nextOrderNumber(shopId: string, context: TransactionContext) {
    await context.manager.query(
      'INSERT INTO order_counters (shop_id,last_number) VALUES ($1,0) ON CONFLICT (shop_id) DO NOTHING',
      [shopId],
    );
    const [rows] = await context.manager.query<
      [{ order_number: string }[], number]
    >(
      'UPDATE order_counters SET last_number=last_number+1,updated_at=now() WHERE shop_id=$1 RETURNING last_number::text AS order_number',
      [shopId],
    );
    if (!rows[0]?.order_number)
      throw new Error('Could not allocate the next order number');
    return `FS-${rows[0].order_number.padStart(6, '0')}`;
  }

  async createOrder(
    input: {
      shopId: string;
      orderNumber: string;
      customerId: string | null;
      customerName: string;
      customerPhone: string;
      address: string | null;
      notes: string | null;
      paymentMethod: string;
      paymentStatus: PaymentStatus;
      subtotalMinor: number;
      estimateMinutes: number;
      guestTokenHash: string | null;
      guestTokenExpiresAt: Date | null;
    },
    context: TransactionContext,
  ) {
    const rows = await context.manager.query<Record<string, unknown>[]>(
      `INSERT INTO orders (shop_id,order_number,customer_id,customer_name,customer_phone,address,notes,payment_method,payment_status,status,subtotal_minor,total_minor,estimated_minutes_auto,estimated_minutes_effective,guest_token_hash,guest_token_expires_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'pending',$10,$10,$11,$11,$12,$13) RETURNING *`,
      [
        input.shopId,
        input.orderNumber,
        input.customerId,
        input.customerName,
        input.customerPhone,
        input.address,
        input.notes,
        input.paymentMethod,
        input.paymentStatus,
        input.subtotalMinor,
        input.estimateMinutes,
        input.guestTokenHash,
        input.guestTokenExpiresAt,
      ],
    );
    return rows[0];
  }

  async createOrderItem(
    input: {
      shopId: string;
      orderId: string;
      productId: string;
      name: string;
      unitPriceMinor: number;
      quantity: number;
      prepTimeMinutes: number;
      lineTotalMinor: number;
    },
    context: TransactionContext,
  ) {
    await context.manager.query(
      'INSERT INTO order_items (shop_id,order_id,product_id,name,unit_price_minor,quantity,prep_time_minutes,line_total_minor) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)',
      [
        input.shopId,
        input.orderId,
        input.productId,
        input.name,
        input.unitPriceMinor,
        input.quantity,
        input.prepTimeMinutes,
        input.lineTotalMinor,
      ],
    );
  }

  async uploadForClaim(
    shopId: string,
    uploadId: string,
    context: TransactionContext,
  ) {
    const rows = await context.manager.query<CheckoutUploadRecord[]>(
      "SELECT * FROM checkout_uploads WHERE id=$1 AND shop_id=$2 AND status='ready' AND expires_at>now() FOR UPDATE",
      [uploadId, shopId],
    );
    return rows[0];
  }

  async claimUpload(
    uploadId: string,
    orderId: string,
    context: TransactionContext,
  ) {
    await context.manager.query(
      "UPDATE checkout_uploads SET status='claimed',order_id=$2,claimed_at=now(),updated_at=now() WHERE id=$1 AND status='ready'",
      [uploadId, orderId],
    );
  }

  async createUpload(
    input: {
      shopId: string;
      phone: string;
      customerId: string | null;
      filePath: string;
    },
    context: TransactionContext,
  ) {
    const rows = await context.manager.query<
      { id: string; expires_at: Date }[]
    >(
      "INSERT INTO checkout_uploads (shop_id,phone_e164,customer_id,file_path,expires_at) VALUES ($1,$2,$3,$4,now()+interval '24 hours') RETURNING id,expires_at",
      [input.shopId, input.phone, input.customerId, input.filePath],
    );
    return rows[0];
  }

  async getOrder(
    shopId: string,
    orderId: string,
    manager?: EntityManager,
    lock = false,
  ) {
    const runner = manager ?? this.database.manager;
    const rows = await runner.query<Record<string, unknown>[]>(
      `SELECT * FROM orders WHERE id=$1 AND shop_id=$2${lock ? ' FOR UPDATE' : ''}`,
      [orderId, shopId],
    );
    return rows[0];
  }

  async orderItems(shopId: string, orderId: string, manager?: EntityManager) {
    return (manager ?? this.database.manager).query<Record<string, unknown>[]>(
      'SELECT * FROM order_items WHERE shop_id=$1 AND order_id=$2 ORDER BY created_at,id',
      [shopId, orderId],
    );
  }

  async orderProofs(shopId: string, orderId: string, manager?: EntityManager) {
    return (manager ?? this.database.manager).query<Record<string, unknown>[]>(
      'SELECT id,file_path,review_status,created_at FROM checkout_uploads WHERE shop_id=$1 AND order_id=$2 ORDER BY created_at,id',
      [shopId, orderId],
    );
  }

  async attachUpload(
    uploadId: string,
    orderId: string,
    context: TransactionContext,
  ) {
    await context.manager.query(
      "UPDATE checkout_uploads SET status='claimed',order_id=$2,claimed_at=now(),review_status='pending',updated_at=now() WHERE id=$1 AND status='ready'",
      [uploadId, orderId],
    );
  }

  async setProofReview(
    shopId: string,
    orderId: string,
    status: 'accepted' | 'not_received',
    context: TransactionContext,
  ) {
    await context.manager.query(
      "UPDATE checkout_uploads SET review_status=$3,updated_at=now() WHERE shop_id=$1 AND order_id=$2 AND review_status='pending'",
      [shopId, orderId, status],
    );
  }

  async updateOrder(
    shopId: string,
    orderId: string,
    fields: Record<string, unknown>,
    context: TransactionContext,
  ) {
    const assignments = Object.keys(fields)
      .map((column, index) => `${column}=$${index + 3}`)
      .join(',');
    const values = [shopId, orderId, ...Object.values(fields)];
    await context.manager.query(
      `UPDATE orders SET ${assignments}${assignments ? ',' : ''}revision=revision+1,updated_at=now() WHERE shop_id=$1 AND id=$2`,
      values,
    );
  }

  async audit(
    input: {
      shopId: string;
      actorType: string;
      actorId: string | null;
      action: string;
      entityType: string;
      entityId: string;
      before?: Record<string, unknown> | null;
      after?: Record<string, unknown> | null;
    },
    context: TransactionContext,
  ) {
    await context.manager.query(
      'INSERT INTO audit_logs (shop_id,actor_type,actor_id,action,entity_type,entity_id,before,after) VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8::jsonb)',
      [
        input.shopId,
        input.actorType,
        input.actorId,
        input.action,
        input.entityType,
        input.entityId,
        input.before ? JSON.stringify(input.before) : null,
        input.after ? JSON.stringify(input.after) : null,
      ],
    );
  }

  async orderById(orderId: string) {
    const rows = await this.database.query<Record<string, unknown>[]>(
      'SELECT * FROM orders WHERE id=$1',
      [orderId],
    );
    return rows[0];
  }

  async shopOrders(input: {
    shopId: string;
    page: number;
    limit: number;
    status?: OrderStatus;
    paymentStatus?: PaymentStatus;
    search?: string;
    from?: Date;
    to?: Date;
  }) {
    const predicates = ['o.shop_id=$1'];
    const values: unknown[] = [input.shopId];
    const bind = (value: unknown) => {
      values.push(value);
      return `$${values.length}`;
    };
    if (input.status) predicates.push(`o.status=${bind(input.status)}`);
    if (input.paymentStatus)
      predicates.push(`o.payment_status=${bind(input.paymentStatus)}`);
    if (input.search)
      predicates.push(
        `(o.order_number ILIKE ${bind('%' + input.search + '%')} OR o.customer_name ILIKE ${bind('%' + input.search + '%')} OR o.customer_phone ILIKE ${bind('%' + input.search + '%')})`,
      );
    if (input.from) predicates.push(`o.created_at >= ${bind(input.from)}`);
    if (input.to) predicates.push(`o.created_at < ${bind(input.to)}`);
    const where = predicates.join(' AND ');
    const limit = bind(input.limit);
    const offset = bind((input.page - 1) * input.limit);
    const data = await this.database.query<Record<string, unknown>[]>(
      `SELECT o.* FROM orders o WHERE ${where} ORDER BY o.created_at DESC,o.id DESC LIMIT ${limit} OFFSET ${offset}`,
      values,
    );
    const countValues = values.slice(0, values.length - 2);
    const totals = await this.database.query<{ total: number }[]>(
      `SELECT count(*)::int AS total FROM orders o WHERE ${where}`,
      countValues,
    );
    return { data, total: Number(totals[0].total) };
  }

  async customerOrders(
    shopId: string,
    customerId: string,
    page: number,
    limit: number,
  ) {
    const data = await this.database.query<Record<string, unknown>[]>(
      'SELECT * FROM orders WHERE shop_id=$1 AND customer_id=$2 ORDER BY created_at DESC,id DESC LIMIT $3 OFFSET $4',
      [shopId, customerId, limit, (page - 1) * limit],
    );
    const totals = await this.database.query<{ total: number }[]>(
      'SELECT count(*)::int AS total FROM orders WHERE shop_id=$1 AND customer_id=$2',
      [shopId, customerId],
    );
    return { data, total: Number(totals[0].total) };
  }

  async revokeGuestToken(shopId: string, orderId: string) {
    await this.database.query(
      'UPDATE orders SET guest_token_revoked_at=now(),updated_at=now() WHERE shop_id=$1 AND id=$2 AND guest_token_hash IS NOT NULL',
      [shopId, orderId],
    );
  }

  async cleanupUploads() {
    await this.database.query(
      "UPDATE checkout_uploads SET status='expired',updated_at=now() WHERE status='ready' AND expires_at<=now()",
    );
    return this.database.query<{ file_path: string }[]>(
      "DELETE FROM checkout_uploads WHERE status='expired' AND created_at<now()-interval '1 day' RETURNING file_path",
    );
  }
}
