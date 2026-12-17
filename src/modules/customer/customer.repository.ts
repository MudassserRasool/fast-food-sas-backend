import { Injectable } from '@nestjs/common';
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
  constructor(private readonly database: PrismaClient) {}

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
