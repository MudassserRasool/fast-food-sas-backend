import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { BlockedNumber } from './entities/blocked-number.entity';
import type { TransactionContext } from '../../core/database/transaction-context';

@Injectable()
export class BlockedNumberRepository {
  constructor(private readonly database: DataSource) {}

  find(shopId: string, phoneE164: string, context?: TransactionContext) {
    return (context?.manager ?? this.database.manager)
      .getRepository(BlockedNumber)
      .findOneBy({ shopId, phoneE164 });
  }

  list(shopId: string, page: number, limit: number) {
    return this.database.getRepository(BlockedNumber).findAndCount({
      where: { shopId },
      order: { blockedAt: 'DESC' },
      skip: (page - 1) * limit,
      take: limit,
    });
  }

  async block(
    shopId: string,
    phoneE164: string,
    reason: string,
    blockedByUserId: string,
  ) {
    await this.database
      .getRepository(BlockedNumber)
      .upsert(
        { shopId, phoneE164, reason, blockedByUserId, blockedAt: new Date() },
        ['shopId', 'phoneE164'],
      );
    return this.find(shopId, phoneE164);
  }

  async unblock(shopId: string, phoneE164: string) {
    await this.database
      .getRepository(BlockedNumber)
      .delete({ shopId, phoneE164 });
  }
}
