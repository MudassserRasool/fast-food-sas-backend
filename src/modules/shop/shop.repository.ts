import { serializable } from '../../core/database/transaction-context';
import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaClient, Prisma } from '@prisma/client';
import { Shop } from './entities/shop.entity';
import { User } from '../user/entities/user.entity';
import { Role, ShopStatus, UserStatus } from '../../common/constants/access';

@Injectable()
export class ShopRepository {
  constructor(private readonly database: PrismaClient) {}

  create(input: Prisma.shopsUncheckedCreateInput) {
    return this.database.shops.create({ data: input }) as Promise<Shop>;
  }

  async createWithShopkeeper(
    input: Prisma.shopsUncheckedCreateInput,
    account: Pick<User, 'email' | 'passwordHash' | 'passwordSetupAdminId'>,
  ) {
    try {
      return await this.database.$transaction(async (tx) => {
        const shop = await tx.shops.create({ data: input });
        await tx.users.create({
          data: {
            ...account,
            role: Role.Shopkeeper,
            status: UserStatus.Active,
            shopId: shop.id,
          },
        });
        return shop as Shop;
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      )
        throw new ConflictException(
          'The shop slug or shopkeeper email is already in use',
        );
      throw error;
    }
  }

  async update(id: string, input: Partial<Shop>) {
    await this.database.shops.updateMany({
      where: { id, deletedAt: null },
      data: input,
    });
    return this.findById(id);
  }

  async list(page: number, limit: number, status?: ShopStatus) {
    const where = { status, deletedAt: null };
    const [data, total] = await Promise.all([
      this.database.shops.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
        include: {
          _count: {
            select: { orders: true, customers: { where: { deletedAt: null } } },
          },
        },
      }),
      this.database.shops.count({ where }),
    ]);
    return {
      data: data.map(({ _count, ...shop }) => ({
        ...shop,
        counts: {
          shop_id: shop.id,
          orders: String(_count.orders),
          customers: String(_count.customers),
        },
      })),
      meta: { page, limit, total },
    };
  }

  replaceLogo(id: string, logoPath: string) {
    return serializable(this.database, async (tx) => {
      const shop = await tx.shops.findFirst({ where: { id, deletedAt: null } });
      if (!shop) throw new NotFoundException('Shop not found');
      await tx.shops.update({ where: { id }, data: { logoPath } });
      return shop.logoPath;
    });
  }

  findById(id: string) {
    return this.database.shops.findFirst({
      where: { id, deletedAt: null },
    }) as Promise<Shop | null>;
  }

  findBySlug(slug: string) {
    return this.database.shops.findFirst({
      where: { slug, deletedAt: null },
    }) as Promise<Shop | null>;
  }

  findByDomain(customDomain: string) {
    return this.database.shops.findFirst({
      where: { customDomain, domainStatus: 'connected', deletedAt: null },
    }) as Promise<Shop | null>;
  }

  async changeStatus(
    id: string,
    expected: ShopStatus,
    status: ShopStatus,
    reason: string | null,
    actorId: string,
  ): Promise<boolean> {
    return this.database.$transaction(async (tx) => {
      const changed = await tx.shops.updateMany({
        where: { id, status: expected, deletedAt: null },
        data: {
          status,
          suspensionReason: reason,
          suspendedAt: status === ShopStatus.Suspended ? new Date() : null,
        },
      });
      if (!changed.count) return false;
      if (status === ShopStatus.Suspended)
        await tx.refresh_sessions.updateMany({
          where: { users: { shopId: id } },
          data: { revoked_at: new Date() },
        });
      await tx.audit_logs.create({
        data: {
          shop_id: id,
          actor_type: 'user',
          actor_id: actorId,
          action: status,
          entity_type: 'shop',
          entity_id: id,
          before: { status: expected },
          after: { status, reason },
        },
      });
      return true;
    });
  }
}
