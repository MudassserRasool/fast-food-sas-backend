import {
  BadRequestException,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { BlockedNumberRepository } from './blocked-number.repository';
import { normalizePhone } from '../../common/utils/phone';
import type { TransactionContext } from '../../core/database/transaction-context';

@Injectable()
export class BlockedNumberService {
  constructor(private readonly repository: BlockedNumberRepository) {}

  async assertNotBlocked(
    shopId: string,
    phone: string,
    context?: TransactionContext,
  ) {
    const blocked = await this.repository.find(
      shopId,
      normalizePhone(phone),
      context,
    );
    if (blocked)
      throw new ForbiddenException({
        code: 'CUSTOMER_BLOCKED',
        message: blocked.reason,
        details: { reason: blocked.reason },
      });
  }

  async list(shopId: string, page: number, limit: number) {
    const [data, total] = await this.repository.list(shopId, page, limit);
    return { data, meta: { page, limit, total } };
  }

  block(shopId: string, phone: string, reason: string, actorId: string) {
    if (!reason.trim())
      throw new BadRequestException('A block reason is required');
    return this.repository.block(
      shopId,
      normalizePhone(phone),
      reason.trim(),
      actorId,
    );
  }

  async unblock(shopId: string, phone: string) {
    await this.repository.unblock(shopId, normalizePhone(phone));
    return { unblocked: true };
  }
}
