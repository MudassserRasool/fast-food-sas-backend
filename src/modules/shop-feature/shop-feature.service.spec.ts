/* eslint-disable @typescript-eslint/require-await, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-argument, @typescript-eslint/unbound-method */
import { ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { PrismaClient } from '@prisma/client';
import { FeatureGuard } from '../../common/guards/feature.guard';
import { Role } from '../../common/constants/access';
import type { PanelIdentity } from '../auth/auth.service';
import { ShopFeatureService } from './shop-feature.service';
import { ProductService } from '../product/product.service';
import { OrderService } from '../order/order.service';

const panel = (
  shopId: string | null,
  role = Role.Shopkeeper,
): PanelIdentity => ({
  userId: 'actor-1',
  sessionId: 'session-1',
  role,
  shopId,
});

describe('ShopFeatureService', () => {
  it('inherits live model defaults and lets a shop override one feature', async () => {
    let defaults = { onlineOrders: true, pos: true, inventory: true };
    const overrides = [{ featureKey: 'pos', enabled: false }];
    const database = {
      shops: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'shop-a',
          businessModelId: 'model-a',
          status: 'approved',
        }),
      },
      shop_models: {
        findUnique: jest.fn().mockImplementation(async () => ({
          id: 'model-a',
          key: 'fast_food',
          name: 'Fast Food',
          features: defaults,
        })),
      },
      shop_feature_overrides: {
        findMany: jest
          .fn()
          .mockImplementation(async ({ where }) =>
            where.shopId === 'shop-a' ? overrides : [],
          ),
      },
    };
    const service = new ShopFeatureService(database as unknown as PrismaClient);

    const first = await service.getShopFeatures('shop-a');
    expect(first.features).toMatchObject({
      onlineOrders: true,
      pos: false,
      inventory: true,
    });
    expect(first.sources.pos).toBe('shop_override');
    expect(first.sources.inventory).toBe('business_model');

    defaults = { onlineOrders: false, pos: true, inventory: false };
    const afterModelEdit = await service.getShopFeatures('shop-a');
    expect(afterModelEdit.features).toMatchObject({
      onlineOrders: false,
      pos: false,
      inventory: false,
    });
    expect(afterModelEdit.sources.onlineOrders).toBe('off');
    expect(afterModelEdit.sources.pos).toBe('shop_override');
  });

  it('keeps shops isolated and preserves existing online access for unassigned shops', async () => {
    const database = {
      shops: {
        findFirst: jest.fn().mockImplementation(async ({ where }) => ({
          id: where.id,
          businessModelId: where.id === 'shop-a' ? 'model-a' : null,
          status: 'approved',
        })),
      },
      shop_models: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'model-a',
          key: 'kiryana',
          name: 'Kiryana',
          features: { pos: true },
        }),
      },
      shop_feature_overrides: {
        findMany: jest
          .fn()
          .mockImplementation(async ({ where }) =>
            where.shopId === 'shop-a'
              ? [{ featureKey: 'inventory', enabled: true }]
              : [],
          ),
      },
    };
    const service = new ShopFeatureService(database as unknown as PrismaClient);
    const shopA = await service.getShopFeatures('shop-a');
    const shopB = await service.getShopFeatures('shop-b');

    expect(shopA.features).toMatchObject({
      pos: true,
      inventory: true,
      onlineOrders: false,
    });
    expect(shopB.features).toMatchObject({
      onlineOrders: true,
      pos: false,
      inventory: false,
    });
    expect(shopB.sources.onlineOrders).toBe('legacy_default');
    expect(shopA.overrides).toEqual({ inventory: true });
  });

  it('requires known boolean overrides and writes audited owner changes', async () => {
    const overrideRows = new Map<
      string,
      { id: string; featureKey: string; enabled: boolean }
    >();
    const audits: unknown[] = [];
    const shops = { findFirst: jest.fn().mockResolvedValue({ id: 'shop-a' }) };
    const database = {
      shops,
      shop_models: { findUnique: jest.fn().mockResolvedValue(null) },
      shop_feature_overrides: {
        findMany: jest
          .fn()
          .mockImplementation(async () => [...overrideRows.values()]),
      },
      $transaction: jest.fn(async (callback: (tx: unknown) => unknown) =>
        callback({
          shop_feature_overrides: {
            findUnique: jest
              .fn()
              .mockImplementation(
                async ({ where }) =>
                  overrideRows.get(where.shopId_featureKey.featureKey) ?? null,
              ),
            upsert: jest
              .fn()
              .mockImplementation(async ({ where, create, update }) => {
                const key = where.shopId_featureKey.featureKey;
                const existing = overrideRows.get(key);
                const saved = {
                  id: existing?.id ?? `override-${key}`,
                  featureKey: key,
                  enabled: existing ? update.enabled : create.enabled,
                };
                overrideRows.set(key, saved);
                return saved;
              }),
            delete: jest.fn().mockImplementation(async ({ where }) => {
              for (const [key, row] of overrideRows)
                if (row.id === where.id) overrideRows.delete(key);
            }),
          },
          audit_logs: {
            create: jest
              .fn()
              .mockImplementation(async ({ data }) => audits.push(data)),
          },
        }),
      ),
    };
    const service = new ShopFeatureService(database as unknown as PrismaClient);

    await expect(
      service.updateOverrides('shop-a', { unknown: true }, 'owner-1'),
    ).rejects.toThrow('Unknown shop feature');
    await service.updateOverrides('shop-a', { pos: true }, 'owner-1');
    expect(overrideRows.get('pos')?.enabled).toBe(true);
    expect(audits).toHaveLength(1);
    expect(audits[0]).toEqual(
      expect.objectContaining({
        actor_id: 'owner-1',
        action: 'feature_override_set',
        shop_id: 'shop-a',
      }),
    );

    await service.updateOverrides('shop-a', { pos: null }, 'owner-1');
    expect(overrideRows.has('pos')).toBe(false);
    expect(audits).toHaveLength(2);
    expect(audits[1]).toEqual(
      expect.objectContaining({ action: 'feature_override_reset' }),
    );
  });
});

describe('FeatureGuard', () => {
  function context(user?: PanelIdentity) {
    return {
      getHandler: () => ({}),
      getClass: () => ({}),
      switchToHttp: () => ({ getRequest: () => ({ user }) }),
    } as never;
  }

  it('allows super admins and denies a shopkeeper when the effective feature is off', async () => {
    const reflector = {
      getAllAndOverride: jest.fn().mockReturnValue('pos'),
    } as unknown as Reflector;
    const features = {
      isEnabled: jest.fn().mockResolvedValue(false),
    } as unknown as ShopFeatureService;
    const guard = new FeatureGuard(reflector, features);

    await expect(
      guard.canActivate(context(panel(null, Role.SuperAdmin))),
    ).resolves.toBe(true);
    await expect(
      guard.canActivate(context(panel('shop-a'))),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(features.isEnabled).toHaveBeenCalledWith('shop-a', 'pos');
  });

  it('blocks public menu and checkout traffic when online orders are disabled', async () => {
    const features = {
      isEnabled: jest.fn().mockResolvedValue(false),
    } as unknown as ShopFeatureService;
    const products = new ProductService(
      {} as never,
      {} as never,
      {
        publicBySlug: jest
          .fn()
          .mockResolvedValue({ id: 'shop-a', state: 'open' }),
      } as never,
      {} as never,
      features,
    );
    await expect(products.publicMenu('shop-a', {} as never)).rejects.toThrow(
      'Online ordering is not enabled',
    );

    const orderRepository = {
      transaction: jest.fn(
        (callback: (context: { manager: object }) => unknown) =>
          callback({ manager: {} }),
      ),
      shopBySlug: jest
        .fn()
        .mockResolvedValue({ id: 'shop-a', status: 'approved' }),
    };
    const orders = new OrderService(
      orderRepository as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      { get: jest.fn().mockReturnValue(undefined) } as never,
      {} as never,
      features,
    );
    await expect(
      orders.checkout('shop-a', 'key-123456', {} as never),
    ).rejects.toThrow('Online ordering is not enabled');
  });
});
