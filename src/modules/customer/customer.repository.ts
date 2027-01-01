import { OnlineStock } from '../inventory/online-stock';
import { Injectable, Optional } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import {
  runWithTransaction,
  type TransactionContext,
} from '../../core/database/transaction-context';

export interface CustomerSessionRecord {
  id: string;
  shop_id: string;
  customer_id: string;
  expires_at: Date;
  revoked_at: Date | null;
}

export interface CustomerOrderRecord {
  id: string;
  shop_id: string;
  name: string;
  phone_e164: string;
}

@Injectable()
export class CustomerRepository {
  constructor(
    private readonly database: PrismaClient,
    @Optional() private readonly stock?: OnlineStock,
  ) {}

  list(shopId: string, page: number, limit: number, search?: string) {
    const filter = { contains: search, mode: 'insensitive' as const };
    const where = {
      shopId,
      deletedAt: null,
      OR: search ? [{ name: filter }, { phoneE164: filter }] : undefined,
    };
    return Promise.all([
      this.database.customers.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.database.customers.count({ where }),
    ]);
  }

  find(shopId: string, id: string) {
    return this.database.customers.findFirst({
      where: { shopId, id, deletedAt: null },
    });
  }

  async cart(shopId: string, customerId: string) {
    const saved = await this.database.customer_carts.findUnique({
      where: {
        customer_id_shop_id: { customer_id: customerId, shop_id: shopId },
      },
    });
    const items = Array.isArray(saved?.items)
      ? (saved.items as Array<Record<string, unknown>>)
      : [];
    const ids = items
      .map((item) => (typeof item.productId === 'string' ? item.productId : ''))
      .filter(Boolean);
    const products = ids.length
      ? await this.database.products.findMany({
          where: { shopId, id: { in: ids }, deletedAt: null },
          select: {
            id: true,
            name: true,
            priceMinor: true,
            prepTimeMinutes: true,
            isActive: true,
            isOutOfStock: true,
          },
        })
      : [];
    const config = await this.stock?.config(
      shopId,
      products.map((p) => p.id),
    );
    const current = new Map(products.map((product) => [product.id, product]));
    return items.map((item) => {
      const product = current.get(String(item.productId));
      if (!product || !product.isActive || product.isOutOfStock)
        return { ...item, unavailable: true };
      const itemConfig = config?.get(product.id);
      const unit = itemConfig?.unit ?? 'piece';
      const minimum = itemConfig?.minimum ?? 1;
      const available = itemConfig?.available ?? null;
      const oldPrice = Number(item.unitPrice);
      const unitPrice = product.priceMinor / 100;
      return {
        ...item,
        name: product.name,
        unitPrice,
        prepTimeMinutes: product.prepTimeMinutes,
        ...(itemConfig || item.unit != null
          ? { unit, minimum, available }
          : {}),
        unavailable:
          !!itemConfig?.isPaused ||
          itemConfig?.onlineEnabled === false ||
          (available !== null && available < Number(item.quantity)) ||
          Number(item.quantity) < minimum ||
          (unit === 'piece' && Number(item.quantity) > 99) ||
          (item.unit != null && item.unit !== unit) ||
          (item.amountMinor != null &&
            (unit === 'piece' ||
              Math.floor(
                (Number(item.amountMinor) * 1000) / product.priceMinor,
              ) !== item.quantity)),
        ...(Number.isFinite(oldPrice) && oldPrice !== unitPrice
          ? { previousUnitPrice: oldPrice }
          : {}),
      };
    });
  }

  async saveCart(shopId: string, customerId: string, items: unknown[]) {
    await this.database.customer_carts.upsert({
      where: {
        customer_id_shop_id: { customer_id: customerId, shop_id: shopId },
      },
      create: {
        customer_id: customerId,
        shop_id: shopId,
        items: items as never,
      },
      update: { items: items as never },
    });
    return { items };
  }

  async verifiedCustomer(
    shopId: string,
    phone: string,
    name: string,
    context: TransactionContext,
  ) {
    const key = { shopId, phoneE164: phone };
    return (
      await context.manager.customers.upsert({
        where: { shopId_phoneE164: key },
        create: { ...key, name },
        update: { updatedAt: new Date(), deletedAt: null },
        select: { id: true },
      })
    ).id;
  }

  async recordOrderCustomer(
    shopId: string,
    phone: string,
    name: string,
    context: TransactionContext,
  ) {
    const key = { shopId, phoneE164: phone };
    return (
      await context.manager.customers.upsert({
        where: { shopId_phoneE164: key },
        create: { ...key, name },
        update: { updatedAt: new Date() },
        select: { id: true },
      })
    ).id;
  }

  async customerForOrder(
    shopId: string,
    customerId: string,
    context: TransactionContext,
  ) {
    const customer = await context.manager.customers.findFirst({
      where: { id: customerId, shopId, deletedAt: null },
    });
    if (!customer) return undefined;
    return {
      id: customer.id,
      shop_id: shopId,
      name: customer.name,
      phone_e164: customer.phoneE164,
    };
  }

  async createSession(
    shopId: string,
    customerId: string,
    context: TransactionContext,
  ): Promise<CustomerSessionRecord> {
    return context.manager.customer_sessions.create({
      data: {
        shop_id: shopId,
        customer_id: customerId,
        expires_at: new Date(Date.now() + 86400000),
      },
    });
  }

  async session(id: string): Promise<CustomerSessionRecord | undefined> {
    return (
      (await this.database.customer_sessions.findUnique({ where: { id } })) ??
      undefined
    );
  }

  async revoke(shopId: string, id: string) {
    await this.database.customer_sessions.updateMany({
      where: { shop_id: shopId, id },
      data: { revoked_at: new Date() },
    });
  }

  async transaction<T>(work: (context: TransactionContext) => Promise<T>) {
    return runWithTransaction(this.database, work);
  }
}
