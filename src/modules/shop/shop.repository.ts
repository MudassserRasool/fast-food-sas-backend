import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { DataSource, QueryFailedError } from 'typeorm';
import { Shop } from './entities/shop.entity';
import { User } from '../user/entities/user.entity';
import { Role, ShopStatus, UserStatus } from '../../common/constants/access';

@Injectable()
export class ShopRepository {
  constructor(private readonly database: DataSource) {}

  create(input: Partial<Shop>) {
    return this.database.getRepository(Shop).save(input);
  }

  async createWithShopkeeper(
    input: Partial<Shop>,
    account: Pick<User, 'email' | 'passwordHash' | 'passwordSetupAdminId'>,
  ) {
    try {
      return await this.database.transaction(async (manager) => {
        const shop = await manager.getRepository(Shop).save(input);
        await manager.getRepository(User).insert({
          ...account,
          role: Role.Shopkeeper,
          status: UserStatus.Active,
          shopId: shop.id,
        });
        return shop;
      });
    } catch (error) {
      if (
        error instanceof QueryFailedError &&
        (error.driverError as { code?: string }).code === '23505'
      ) {
        throw new ConflictException(
          'The shop slug or shopkeeper email is already in use',
        );
      }
      throw error;
    }
  }

  async update(id: string, input: Partial<Shop>) {
    await this.database.getRepository(Shop).update({ id }, input);
    return this.findById(id);
  }

  async list(page: number, limit: number, status?: ShopStatus) {
    const query = this.database.getRepository(Shop).createQueryBuilder('shop');
    if (status) query.andWhere('shop.status = :status', { status });
    const [data, total] = await query
      .orderBy('shop.createdAt', 'DESC')
      .skip((page - 1) * limit)
      .take(limit)
      .getManyAndCount();
    const counts: { shop_id: string; orders: string; customers: string }[] =
      await this.database.query(
        'SELECT s.id AS shop_id, (SELECT count(*) FROM orders o WHERE o.shop_id = s.id) AS orders, (SELECT count(*) FROM customers c WHERE c.shop_id = s.id AND c.deleted_at IS NULL) AS customers FROM shops s WHERE s.id = ANY($1::uuid[])',
        [data.map((shop) => shop.id)],
      );
    return {
      data: data.map((shop) => ({
        ...shop,
        counts: counts.find((row) => row.shop_id === shop.id),
      })),
      meta: { page, limit, total },
    };
  }

  replaceLogo(id: string, logoPath: string) {
    return this.database.transaction(async (manager) => {
      const shops = manager.getRepository(Shop);
      const shop = await shops.findOne({
        where: { id },
        lock: { mode: 'pessimistic_write' },
      });
      if (!shop) throw new NotFoundException('Shop not found');
      await shops.update(id, { logoPath });
      return shop.logoPath;
    });
  }

  findById(id: string) {
    return this.database.getRepository(Shop).findOneBy({ id });
  }

  findBySlug(slug: string) {
    return this.database.getRepository(Shop).findOneBy({ slug });
  }

  findByDomain(customDomain: string) {
    return this.database
      .getRepository(Shop)
      .findOneBy({ customDomain, domainStatus: 'connected' });
  }

  async changeStatus(
    id: string,
    expected: ShopStatus,
    status: ShopStatus,
    reason: string | null,
    actorId: string,
  ): Promise<boolean> {
    return this.database.transaction(async (manager) => {
      const before = await manager
        .getRepository(Shop)
        .findOne({ where: { id }, lock: { mode: 'pessimistic_write' } });
      if (!before || before.status !== expected) return false;
      await manager.getRepository(Shop).update(id, {
        status,
        suspensionReason: reason,
        suspendedAt: status === ShopStatus.Suspended ? new Date() : null,
      });
      if (status === ShopStatus.Suspended) {
        await manager.query(
          'UPDATE refresh_sessions SET revoked_at = now(), updated_at = now() WHERE user_id IN (SELECT id FROM users WHERE shop_id = $1)',
          [id],
        );
      }
      await manager.query(
        'INSERT INTO audit_logs (shop_id,actor_type,actor_id,action,entity_type,entity_id,before,after) VALUES ($1,$2,$3,$4,$5,$1,$6,$7)',
        [
          id,
          'user',
          actorId,
          status,
          'shop',
          JSON.stringify({ status: before.status }),
          JSON.stringify({ status, reason }),
        ],
      );
      return true;
    });
  }
}
