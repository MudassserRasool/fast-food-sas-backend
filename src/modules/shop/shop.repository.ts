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
import { randomBytes } from 'node:crypto';
import { certificateRequestEligible } from './domain-verifier';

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

  async registerDomain(shopId: string, hostname: string) {
    try {
      return await this.database.$transaction(
        async (tx) => {
          const shop = await tx.shops.findFirst({
            where: { id: shopId, deletedAt: null },
          });
          if (!shop) throw new NotFoundException('Shop not found');
          await tx.shop_domains.updateMany({
            where: {
              shop_id: shopId,
              state: { in: ['pending', 'certificate_pending'] },
            },
            data: {
              state: 'revoked',
              last_error: 'Superseded by a newer domain request',
            },
          });
          return tx.shop_domains.create({
            data: {
              shop_id: shopId,
              hostname,
              state: 'pending',
              ownership_token: randomBytes(24).toString('hex'),
            },
          });
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      );
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      )
        throw new ConflictException('This hostname is already registered');
      throw error;
    }
  }

  listDomains(shopId: string) {
    return this.database.shop_domains.findMany({
      where: { shop_id: shopId },
      orderBy: { created_at: 'desc' },
      select: {
        id: true,
        hostname: true,
        state: true,
        ownership_token: true,
        created_at: true,
        updated_at: true,
        last_checked_at: true,
        verified_at: true,
        last_error: true,
        check_attempts: true,
      },
    });
  }

  async retryDomain(shopId: string, domainId: string) {
    const changed = await this.database.shop_domains.updateMany({
      where: {
        id: domainId,
        shop_id: shopId,
        state: 'pending',
        check_attempts: { lt: 10 },
      },
      data: { last_error: null, last_checked_at: null },
    });
    if (!changed.count)
      throw new NotFoundException(
        'Pending domain request not found or retry limit reached',
      );
    return this.database.shop_domains.findFirst({
      where: { id: domainId, shop_id: shopId },
    });
  }

  async cancelDomain(shopId: string, domainId: string) {
    return this.database.$transaction(
      async (tx) => {
        const domain = await tx.shop_domains.findFirst({
          where: { id: domainId, shop_id: shopId },
        });
        if (!domain || domain.state === 'revoked')
          throw new NotFoundException('Domain request not found');
        const changed = await tx.shop_domains.updateMany({
          where: { id: domainId, shop_id: shopId, state: domain.state },
          data: {
            state: 'revoked',
            last_checked_at: new Date(),
            last_error: 'Removed by super admin',
          },
        });
        if (!changed.count)
          throw new NotFoundException('Domain request changed before removal');
        await tx.shops.updateMany({
          where: { id: shopId, customDomain: domain.hostname },
          data: { customDomain: null, domainStatus: 'not_set' },
        });
        return tx.shop_domains.findFirst({
          where: { id: domainId, shop_id: shopId },
        });
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
  }

  async removeCurrentDomain(shopId: string, hostname: string) {
    return this.database.$transaction(
      async (tx) => {
        const domain = await tx.shop_domains.findUnique({
          where: { hostname },
        });
        if (domain?.shop_id === shopId && domain.state !== 'revoked') {
          await tx.shop_domains.updateMany({
            where: { id: domain.id, shop_id: shopId, state: domain.state },
            data: {
              state: 'revoked',
              last_checked_at: new Date(),
              last_error: 'Removed by super admin',
            },
          });
        }
        await tx.shops.updateMany({
          where: { id: shopId, customDomain: hostname },
          data: { customDomain: null, domainStatus: 'not_set' },
        });
        return domain;
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
  }

  getPendingDomain(shopId: string, domainId: string) {
    return this.database.shop_domains.findFirst({
      where: {
        id: domainId,
        shop_id: shopId,
        state: { in: ['pending', 'certificate_pending'] },
      },
    });
  }

  async recordDomainCheck(
    shopId: string,
    domainId: string,
    error: string | null,
  ) {
    const changed = await this.database.shop_domains.updateMany({
      where: {
        id: domainId,
        shop_id: shopId,
        state: 'pending',
        check_attempts: { lt: 10 },
      },
      data: {
        last_checked_at: new Date(),
        last_error: error,
        check_attempts: { increment: 1 },
      },
    });
    if (!changed.count)
      throw new NotFoundException(
        'Pending domain request not found or retry limit reached',
      );
    return this.database.shop_domains.findFirst({
      where: { id: domainId, shop_id: shopId },
    });
  }

  async activateDomain(shopId: string, domainId: string) {
    return this.database.$transaction(
      async (tx) => {
        const domain = await tx.shop_domains.findFirst({
          where: {
            id: domainId,
            shop_id: shopId,
            state: 'certificate_pending',
          },
        });
        if (!domain)
          throw new NotFoundException(
            'Certificate-ready domain request is no longer current',
          );
        await tx.shop_domains.updateMany({
          where: { shop_id: shopId, state: 'active' },
          data: { state: 'redirect' },
        });
        await tx.shop_domains.update({
          where: { id: domainId },
          data: {
            state: 'active',
            verified_at: new Date(),
            last_checked_at: new Date(),
            last_error: null,
            check_attempts: { increment: 1 },
          },
        });
        await tx.shops.update({
          where: { id: shopId },
          data: { customDomain: domain.hostname, domainStatus: 'connected' },
        });
        return tx.shop_domains.findFirst({ where: { id: domainId } });
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
  }

  async markCertificatePending(
    id: string,
    expectedState: 'pending' | 'certificate_pending',
  ) {
    return this.database.shop_domains.updateMany({
      where: { id, state: expectedState, check_attempts: { lt: 10 } },
      data: {
        state: 'certificate_pending',
        routing_verified_at: new Date(),
        last_checked_at: new Date(),
        last_error: null,
        check_attempts: { increment: 1 },
      },
    });
  }

  async certificateApproved(hostname: string) {
    const domain = await this.database.shop_domains.findUnique({
      where: { hostname },
    });
    return !!domain && certificateRequestEligible(domain);
  }

  scheduledDomains() {
    return this.database.shop_domains.findMany({
      where: {
        state: { in: ['pending', 'certificate_pending', 'active', 'redirect'] },
      },
      orderBy: { created_at: 'asc' },
      take: 50,
    });
  }

  async recheckDomain(id: string, expectedState: string, error: string | null) {
    const current = await this.database.shop_domains.findFirst({
      where: { id, state: expectedState },
    });
    if (!current) return null;
    if (expectedState === 'pending' && !error)
      return this.markCertificatePending(id, 'pending');
    if (expectedState === 'certificate_pending' && !error)
      return this.activateDomain(current.shop_id, id);
    const exhausted =
      ['pending', 'certificate_pending'].includes(expectedState) &&
      current.check_attempts + 1 >= 10;
    const revoke =
      !!error &&
      expectedState !== 'pending' &&
      current.consecutive_failures + 1 >= 3;
    const state = revoke ? 'revoked' : exhausted ? 'failed' : expectedState;
    const changed = await this.database.shop_domains.updateMany({
      where: {
        id,
        state: expectedState,
        check_attempts: current.check_attempts,
        consecutive_failures: current.consecutive_failures,
      },
      data: {
        state,
        last_checked_at: new Date(),
        last_error: error,
        ...(['pending', 'certificate_pending'].includes(expectedState)
          ? { check_attempts: { increment: 1 } }
          : {}),
        ...(!['pending', 'certificate_pending'].includes(expectedState)
          ? {
              consecutive_failures: error ? { increment: 1 } : 0,
              ...(!error ? { verified_at: new Date() } : {}),
            }
          : {}),
      },
    });
    if (!changed.count) return null;
    if (state === 'revoked' && expectedState === 'active')
      await this.database.shops.updateMany({
        where: { id: current.shop_id, customDomain: current.hostname },
        data: { domainStatus: 'not_set' },
      });
    return this.database.shop_domains.findFirst({ where: { id } });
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

  async publicBusinessModelKey(businessModelId: string | null) {
    if (!businessModelId) return null;
    const model = await this.database.shop_models.findFirst({
      where: { id: businessModelId },
      select: { key: true },
    });
    return model?.key ?? null;
  }

  async resolveDomain(customDomain: string) {
    const record = await this.database.shop_domains.findUnique({
      where: { hostname: customDomain },
    });
    if (!record)
      return { state: 'unknown' as const, shop: null, primaryHostname: null };
    if (record.state === 'active') {
      const shop = await this.findById(record.shop_id);
      return {
        state: 'active' as const,
        shop,
        primaryHostname: record.hostname,
      };
    }
    if (record.state === 'redirect') {
      if (
        !record.verified_at ||
        Date.now() - record.verified_at.getTime() > 24 * 60 * 60 * 1000
      )
        return { state: 'revoked' as const, shop: null, primaryHostname: null };
      const primary = await this.database.shop_domains.findFirst({
        where: { shop_id: record.shop_id, state: 'active' },
        orderBy: { verified_at: 'desc' },
      });
      const shop = await this.findById(record.shop_id);
      return {
        state: 'redirect' as const,
        shop,
        primaryHostname: primary?.hostname ?? null,
      };
    }
    return {
      state: record.state as 'pending' | 'revoked' | 'failed',
      shop: null,
      primaryHostname: null,
    };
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
