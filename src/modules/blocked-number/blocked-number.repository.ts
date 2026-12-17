import { Injectable } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import type { TransactionContext } from '../../core/database/transaction-context';

@Injectable()
export class BlockedNumberRepository {
  constructor(private readonly database: PrismaClient) {}

  find(shopId: string, phoneE164: string, context?: TransactionContext) {
    return (context?.manager ?? this.database).blocked_numbers.findFirst({
      where: { shopId, phoneE164 },
    });
  }

  list(shopId: string, page: number, limit: number) {
    const where = { shopId };
    return Promise.all([
      this.database.blocked_numbers.findMany({
        where,
        orderBy: { blockedAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.database.blocked_numbers.count({ where }),
    ]);
  }

  async block(
    shopId: string,
    phoneE164: string,
    reason: string,
    blockedByUserId: string,
  ) {
    const key = { shopId, phoneE164 };
    const data = { reason, blockedByUserId, blockedAt: new Date() };
    return this.database.blocked_numbers.upsert({
      where: { shopId_phoneE164: key },
      create: { ...key, ...data },
      update: data,
    });
  }

  async unblock(shopId: string, phoneE164: string) {
    await this.database.blocked_numbers.deleteMany({
      where: { shopId, phoneE164 },
    });
  }
}
