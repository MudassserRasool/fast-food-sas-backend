import { Injectable } from '@nestjs/common';
import { PrismaClient, Prisma } from '@prisma/client';
import {
  runWithTransaction,
  type TransactionContext,
} from '../../core/database/transaction-context';
import type { OrderStatus, PaymentStatus } from './order.constants';
import { allocatePickupToken } from './pickup-token';

export interface CheckoutShop {
  id: string;
  status: string;
  whatsapp_number: string | null;
  notification_tone_id: string | null;
  business_model_key: string | null;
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
  constructor(private readonly database: PrismaClient) {}

  transaction<T>(work: (context: TransactionContext) => Promise<T>) {
    return runWithTransaction(this.database, work);
  }

  async shopBySlug(slug: string, manager: Prisma.TransactionClient) {
    const shop = await manager.shops.findFirst({
      where: { slug, deletedAt: null },
      select: {
        id: true,
        status: true,
        whatsappNumber: true,
        notificationToneId: true,
        businessModel: { select: { key: true } },
      },
    });
    return (
      shop && {
        id: shop.id,
        status: shop.status,
        whatsapp_number: shop.whatsappNumber,
        notification_tone_id: shop.notificationToneId,
        business_model_key: shop.businessModel?.key ?? null,
      }
    );
  }

  async products(
    shopId: string,
    ids: string[],
    manager: Prisma.TransactionClient,
  ) {
    const products = await manager.products.findMany({
      where: {
        shopId,
        id: { in: ids },
        deletedAt: null,
        isActive: true,
        isOutOfStock: false,
        categories: { deletedAt: null },
      },
      orderBy: { id: 'asc' },
    });
    return products.map(
      ({ id, name, description, priceMinor, prepTimeMinutes }) => ({
        id,
        name,
        description,
        price_minor: priceMinor,
        prep_time_minutes: prepTimeMinutes,
      }),
    );
  }

  async toneForShop(shopId: string, manager: Prisma.TransactionClient) {
    return (
      (
        await manager.shops.findUnique({
          where: { id: shopId },
          select: { notificationToneId: true },
        })
      )?.notificationToneId ?? null
    );
  }

  async reserveIdempotency(
    shopId: string,
    keyHash: string,
    fingerprint: string,
    context: TransactionContext,
  ) {
    const key = { shop_id: shopId, key_hash: keyHash };
    const records = context.manager.idempotency_records;
    await records.deleteMany({
      where: { ...key, expires_at: { lte: new Date() } },
    });
    await records.createMany({
      data: {
        ...key,
        request_fingerprint: fingerprint,
        expires_at: new Date(Date.now() + 86400000),
      },
      skipDuplicates: true,
    });
    return records.findUniqueOrThrow({
      select: { request_fingerprint: true, result_ciphertext: true },
      where: { shop_id_key_hash: key },
    });
  }

  async saveIdempotencyResult(
    shopId: string,
    keyHash: string,
    orderId: string,
    resultCiphertext: string,
    context: TransactionContext,
  ) {
    await context.manager.idempotency_records.update({
      where: { shop_id_key_hash: { shop_id: shopId, key_hash: keyHash } },
      data: { order_id: orderId, result_ciphertext: resultCiphertext },
    });
  }

  async nextOrderNumber(shopId: string, context: TransactionContext) {
    const counter = await context.manager.order_counters.upsert({
      where: { shop_id: shopId },
      create: { shop_id: shopId, last_number: 1 },
      update: { last_number: { increment: 1 } },
    });
    return 'FS-' + counter.last_number.toString().padStart(6, '0');
  }

  nextPickupToken(shopId: string, context: TransactionContext) {
    return allocatePickupToken(context.manager, shopId);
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
      fulfillmentMode: 'delivery' | 'takeaway';
      paymentMethod: string;
      paymentStatus: PaymentStatus;
      subtotalMinor: number;
      estimateMinutes: number;
      guestTokenHash: string | null;
      guestTokenExpiresAt: Date | null;
    },
    context: TransactionContext,
  ) {
    return context.manager.orders.create({
      data: {
        shop_id: input.shopId,
        order_number: input.orderNumber,
        customer_id: input.customerId,
        customer_name: input.customerName,
        customer_phone: input.customerPhone,
        address: input.address,
        notes: input.notes,
        fulfillment_mode: input.fulfillmentMode,
        payment_method: input.paymentMethod,
        payment_status: input.paymentStatus,
        subtotal_minor: input.subtotalMinor,
        guest_token_hash: input.guestTokenHash,
        guest_token_expires_at: input.guestTokenExpiresAt,
        total_minor: input.subtotalMinor,
        estimated_minutes_auto: input.estimateMinutes,
        estimated_minutes_effective: input.estimateMinutes,
      },
    });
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
    return context.manager.order_items.create({
      data: {
        shop_id: input.shopId,
        order_id: input.orderId,
        product_id: input.productId,
        name: input.name,
        unit_price_minor: input.unitPriceMinor,
        quantity: input.quantity,
        prep_time_minutes: input.prepTimeMinutes,
        line_total_minor: input.lineTotalMinor,
      },
    });
  }

  async uploadForClaim(
    shopId: string,
    uploadId: string,
    context: TransactionContext,
  ) {
    return (
      (await context.manager.checkout_uploads.findFirst({
        select: {
          id: true,
          shop_id: true,
          phone_e164: true,
          customer_id: true,
          order_id: true,
          file_path: true,
          status: true,
          expires_at: true,
          review_status: true,
        },
        where: {
          id: uploadId,
          shop_id: shopId,
          status: 'ready',
          expires_at: { gt: new Date() },
        },
      })) ?? undefined
    );
  }

  async claimUpload(
    uploadId: string,
    orderId: string,
    context: TransactionContext,
  ) {
    await this.attachUpload(uploadId, orderId, context);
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
    return context.manager.checkout_uploads.create({
      data: {
        shop_id: input.shopId,
        phone_e164: input.phone,
        customer_id: input.customerId,
        file_path: input.filePath,
        expires_at: new Date(Date.now() + 86400000),
      },
      select: { id: true, expires_at: true },
    });
  }

  async getOrder(
    shopId: string,
    orderId: string,
    manager?: Prisma.TransactionClient,
  ) {
    return (manager ?? this.database).orders.findFirst({
      where: { id: orderId, shop_id: shopId },
    });
  }

  async orderItems(
    shopId: string,
    orderId: string,
    manager?: Prisma.TransactionClient,
  ) {
    return (manager ?? this.database).order_items.findMany({
      select: {
        id: true,
        product_id: true,
        name: true,
        unit_price_minor: true,
        quantity: true,
        prep_time_minutes: true,
        line_total_minor: true,
      },
      where: { shop_id: shopId, order_id: orderId },
      orderBy: [{ created_at: 'asc' }, { id: 'asc' }],
    });
  }

  async orderProofs(
    shopId: string,
    orderId: string,
    manager?: Prisma.TransactionClient,
  ) {
    return (manager ?? this.database).checkout_uploads.findMany({
      where: { shop_id: shopId, order_id: orderId },
      orderBy: [{ created_at: 'asc' }, { id: 'asc' }],
      select: {
        id: true,
        file_path: true,
        review_status: true,
        created_at: true,
      },
    });
  }

  async paymentBalance(
    shopId: string,
    orderId: string,
    manager?: Prisma.TransactionClient,
  ) {
    const [row] = await (manager ?? this.database).$queryRaw<
      Array<{ paid_minor: number }>
    >`
      SELECT coalesce(sum(amount_minor),0)::int AS paid_minor FROM order_payments
      WHERE shop_id=${shopId}::uuid AND order_id=${orderId}::uuid`;
    return Number(row?.paid_minor ?? 0);
  }

  async attachUpload(
    uploadId: string,
    orderId: string,
    context: TransactionContext,
  ) {
    await context.manager.checkout_uploads.update({
      where: { id: uploadId, status: 'ready' },
      data: {
        status: 'claimed',
        order_id: orderId,
        claimed_at: new Date(),
        review_status: 'pending',
      },
    });
  }

  async setProofReview(
    shopId: string,
    orderId: string,
    status: 'accepted' | 'not_received',
    context: TransactionContext,
  ) {
    await context.manager.checkout_uploads.updateMany({
      where: { shop_id: shopId, order_id: orderId, review_status: 'pending' },
      data: { review_status: status },
    });
  }

  async updateOrder(
    shopId: string,
    orderId: string,
    fields: Record<string, unknown>,
    context: TransactionContext,
  ) {
    await context.manager.orders.update({
      where: { id: orderId, shop_id: shopId },
      data: { ...fields, revision: { increment: 1 } },
    });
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
    return context.manager.audit_logs.create({
      data: {
        shop_id: input.shopId,
        actor_type: input.actorType,
        actor_id: input.actorId,
        action: input.action,
        entity_type: input.entityType,
        entity_id: input.entityId,
        before: input.before
          ? (JSON.parse(JSON.stringify(input.before)) as Prisma.InputJsonObject)
          : undefined,
        after: input.after
          ? (JSON.parse(JSON.stringify(input.after)) as Prisma.InputJsonObject)
          : undefined,
      },
    });
  }

  async orderById(orderId: string) {
    return this.database.orders.findUnique({ where: { id: orderId } });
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
    const filter = { contains: input.search, mode: 'insensitive' as const };
    return this.page(
      {
        shop_id: input.shopId,
        status: input.status,
        payment_status: input.paymentStatus,
        created_at: { gte: input.from, lt: input.to },
        OR: input.search
          ? [
              { order_number: filter },
              { customer_name: filter },
              { customer_phone: filter },
            ]
          : undefined,
      },
      input.page,
      input.limit,
    );
  }

  async customerOrders(
    shopId: string,
    customerId: string,
    page: number,
    limit: number,
  ) {
    return this.page({ shop_id: shopId, customer_id: customerId }, page, limit);
  }
  private async page(
    where: Prisma.ordersWhereInput,
    page: number,
    limit: number,
  ) {
    const [data, total] = await Promise.all([
      this.database.orders.findMany({
        where,
        orderBy: [{ created_at: 'desc' }, { id: 'desc' }],
        take: limit,
        skip: (page - 1) * limit,
      }),
      this.database.orders.count({ where }),
    ]);
    return { data, total };
  }

  async revokeGuestToken(shopId: string, orderId: string) {
    await this.database.orders.updateMany({
      where: { shop_id: shopId, id: orderId, guest_token_hash: { not: null } },
      data: { guest_token_revoked_at: new Date() },
    });
  }

  async cleanupUploads() {
    return this.database.$transaction(async (tx) => {
      await tx.checkout_uploads.updateMany({
        where: { status: 'ready', expires_at: { lte: new Date() } },
        data: { status: 'expired' },
      });
      const where = {
        status: 'expired',
        created_at: { lt: new Date(Date.now() - 86400000) },
      };
      const files = await tx.checkout_uploads.findMany({
        where,
        select: { id: true, file_path: true },
      });
      await tx.checkout_uploads.deleteMany({
        where: { id: { in: files.map((file) => file.id) }, status: 'expired' },
      });
      return files;
    });
  }
}
