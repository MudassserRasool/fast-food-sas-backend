import {
  StorageService,
  StorageVisibility,
} from '../../core/storage/storage.service';
import { ConflictException } from '@nestjs/common';
import { DomainStatus } from '../../common/constants/shop-state';
import { ToneService } from '../tone/tone.service';
import { ShopService } from './shop.service';
import { ShopRepository } from './shop.repository';
import { PlatformSettingsService } from '../platform-settings/platform-settings.service';
import { Shop } from './entities/shop.entity';
import { ShopStatus } from '../../common/constants/access';
import { SuspensionMode } from '../../common/constants/shop-state';

describe('ShopService', () => {
  let repository: jest.Mocked<ShopRepository>;
  let settings: jest.Mocked<PlatformSettingsService>;
  let service: ShopService;
  let shop: Shop;
  let storage: jest.Mocked<StorageService>;
  const requestShopReload = jest.fn();

  beforeEach(() => {
    requestShopReload.mockClear();
    shop = {
      id: 'shop',
      slug: 'shop',
      name: 'Shop',
      status: ShopStatus.Approved,
      suspensionModeOverride: null,
    } as Shop;
    repository = {
      findById: jest.fn().mockResolvedValue(shop),
      findBySlug: jest.fn().mockResolvedValue(shop),
      findByDomain: jest.fn().mockResolvedValue(shop),
      resolveDomain: jest.fn().mockResolvedValue({
        state: 'active',
        shop,
        primaryHostname: 'shop.example.com',
      }),
      changeStatus: jest.fn().mockResolvedValue(true),
      replaceLogo: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      registerDomain: jest.fn().mockResolvedValue({ state: 'pending' }),
      listDomains: jest.fn().mockResolvedValue([
        {
          id: 'domain',
          hostname: 'menu.example.test',
          state: 'pending',
          ownership_token: 'token',
        },
      ]),
      list: jest.fn(),
    } as unknown as jest.Mocked<ShopRepository>;
    settings = {
      get: jest
        .fn()
        .mockResolvedValue({ defaultSuspensionMode: SuspensionMode.Offline }),
    } as unknown as jest.Mocked<PlatformSettingsService>;
    storage = {
      write: jest.fn().mockResolvedValue('public/shop/logo/new.png'),
      read: jest.fn(),
      remove: jest.fn().mockResolvedValue(undefined),
    };
    service = new ShopService(
      repository,
      settings,
      {
        get: jest.fn(),
      } as unknown as ToneService,
      {
        publish: jest.fn(),
        disconnectShop: jest.fn(),
        requestShopReload,
      } as never,
      storage,
    );
  });

  it('rejects a logo with an invalid image signature', async () => {
    await expect(
      service.uploadLogo('shop', Buffer.from('invalid'), 'image/png'),
    ).rejects.toThrow('Choose a PNG or JPEG logo up to 5 MB');
    expect(storage.write.mock.calls).toHaveLength(0);
  });

  it('replaces the shop logo before removing the previous file', async () => {
    const bytes = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
    repository.replaceLogo.mockResolvedValue('public/shop/logo/old.png');
    await service.uploadLogo('shop', bytes, 'image/png');

    expect(storage.write.mock.calls).toContainEqual([
      {
        ownerId: 'shop',
        resourceId: 'logo',
        bytes,
        extension: 'png',
        visibility: StorageVisibility.Public,
      },
    ]);
    expect(repository.replaceLogo.mock.calls).toContainEqual([
      'shop',
      'public/shop/logo/new.png',
    ]);
    expect(storage.remove.mock.calls).toContainEqual([
      'public/shop/logo/old.png',
    ]);
  });

  it('removes the new file if the logo update fails', async () => {
    const bytes = Buffer.from([255, 216, 255]);
    repository.replaceLogo.mockRejectedValue(new Error('Update failed'));
    await expect(
      service.uploadLogo('shop', bytes, 'image/jpeg'),
    ).rejects.toThrow('Update failed');
    expect(storage.remove.mock.calls).toContainEqual([
      'public/shop/logo/new.png',
    ]);
  });

  it('returns a shop by ID', async () => {
    expect(await service.get('shop')).toBe(shop);
  });

  it('rejects an unknown shop', async () => {
    repository.findById.mockResolvedValue(null);
    await expect(service.get('missing')).rejects.toThrow();
  });

  it('requests a reload for the selected shop', async () => {
    await expect(service.requestReload('shop')).resolves.toEqual({
      requested: true,
    });
    expect(requestShopReload).toHaveBeenCalledWith('shop');
  });

  it('does not broadcast when the selected shop is missing', async () => {
    repository.findById.mockResolvedValue(null);
    await expect(service.requestReload('missing')).rejects.toMatchObject({
      status: 404,
    });
    expect(requestShopReload).not.toHaveBeenCalled();
  });

  it('returns public state without a suspension reason', async () => {
    shop.suspensionReason = 'Private';
    expect(await service.publicBySlug('shop')).toMatchObject({ state: 'open' });
    expect(await service.publicBySlug('shop')).not.toHaveProperty(
      'suspensionReason',
    );
  });

  it('rejects an unknown public shop', async () => {
    repository.findBySlug.mockResolvedValue(null);
    await expect(service.publicBySlug('missing')).rejects.toThrow();
  });

  it('normalizes a connected domain', async () => {
    await service.publicByDomain('SHOP.EXAMPLE.COM.');
    expect(repository.resolveDomain.mock.calls).toContainEqual([
      'shop.example.com',
    ]);
  });

  it('returns direct redirect resolution for a formerly active domain', async () => {
    repository.resolveDomain.mockResolvedValue({
      state: 'redirect',
      shop,
      primaryHostname: 'new.example.com',
    } as never);
    await expect(service.publicByDomain('old.example.com')).resolves.toEqual({
      state: 'redirect',
      primaryHostname: 'new.example.com',
    });
  });

  it.each(['https://example.com', 'example.com:3000', 'localhost', ''])(
    'rejects domain %s',
    (hostname) => {
      expect(() => service.normalizeDomain(hostname)).toThrow();
    },
  );

  it('suspends an approved shop with a trimmed reason', async () => {
    await service.transition('shop', 'suspend', ' Review ', 'admin');
    expect(repository.changeStatus.mock.calls).toContainEqual([
      'shop',
      ShopStatus.Approved,
      ShopStatus.Suspended,
      'Review',
      'admin',
    ]);
  });

  it('requires a suspension reason', async () => {
    await expect(
      service.transition('shop', 'suspend', ' ', 'admin'),
    ).rejects.toThrow();
  });

  it('approves a pending shop', async () => {
    shop.status = ShopStatus.Pending;
    await expect(
      service.transition('shop', 'approve', undefined, 'admin'),
    ).resolves.toBe(shop);
  });

  it('reactivates a suspended shop', async () => {
    shop.status = ShopStatus.Suspended;
    await expect(
      service.transition('shop', 'reactivate', undefined, 'admin'),
    ).resolves.toBe(shop);
  });

  it('rejects an invalid transition', async () => {
    await expect(
      service.transition('shop', 'approve', undefined, 'admin'),
    ).rejects.toThrow();
  });

  it('detects a concurrent transition', async () => {
    repository.changeStatus.mockResolvedValue(false);
    await expect(
      service.transition('shop', 'suspend', 'Review', 'admin'),
    ).rejects.toThrow();
  });

  it('normalizes phone fields during onboarding', async () => {
    await service.create(
      {
        slug: 'new-shop',
        name: 'Shop',
        ownerName: 'Owner',
        email: 'a@fixture.invalid',
        phone: '03001234567',
        whatsappNumber: '03001234567',
      },
      'admin',
    );
    expect(repository.create.mock.calls[0][0]).toMatchObject({
      phone: '+923001234567',
    });
  });

  it('normalizes edited phones and domain', async () => {
    await service.update('shop', {
      phone: '03001234567',
      whatsappNumber: '03001234567',
      customDomain: 'SHOP.EXAMPLE.COM',
    });
    expect(repository.update.mock.calls[0][1]).toMatchObject({
      phone: '+923001234567',
      whatsappNumber: '+923001234567',
    });
    expect(repository.registerDomain.mock.calls).toContainEqual([
      'shop',
      'shop.example.com',
    ]);
  });

  it('does not allow API callers to manually connect a domain', async () => {
    await expect(
      service.update('shop', { domainStatus: DomainStatus.Connected }),
    ).rejects.toThrow('Domains become connected only after ownership');
    expect(repository.update.mock.calls).toHaveLength(0);
  });

  it('registers a changed hostname as a pending domain record', async () => {
    await service.update('shop', {
      customDomain: 'new.example.com',
      domainStatus: DomainStatus.Pending,
    });
    expect(repository.registerDomain.mock.calls).toContainEqual([
      'shop',
      'new.example.com',
    ]);
    expect(repository.update.mock.calls).toContainEqual(['shop', {}]);
  });

  it('propagates duplicate hostname conflicts from durable registration', async () => {
    repository.registerDomain.mockRejectedValue(
      new ConflictException('This hostname is already registered'),
    );
    await expect(
      service.update('shop', { customDomain: 'new.example.com' }),
    ).rejects.toThrow('already registered');
    expect(repository.update.mock.calls).toHaveLength(0);
  });

  it('preserves a connected hostname when unrelated shop settings change', async () => {
    shop.customDomain = 'shop.example.com';
    shop.domainStatus = DomainStatus.Connected;
    await service.update('shop', { name: 'Updated name' });
    expect(repository.update.mock.calls).toContainEqual([
      'shop',
      { name: 'Updated name' },
    ]);
  });

  it('returns the configured exact DNS routing target with domain instructions', async () => {
    const previous = process.env.STOREFRONT_PUBLIC_HOST;
    process.env.STOREFRONT_PUBLIC_HOST = 'Food.Example.Test.';
    try {
      await expect(service.domainRequests('shop')).resolves.toEqual([
        expect.objectContaining({
          hostname: 'menu.example.test',
          routing_target: 'food.example.test',
        }),
      ]);
    } finally {
      if (previous === undefined) delete process.env.STOREFRONT_PUBLIC_HOST;
      else process.env.STOREFRONT_PUBLIC_HOST = previous;
    }
  });

  it('returns generic metadata for an offline shop', async () => {
    shop.status = ShopStatus.Suspended;
    expect(await service.publicBySlug('shop')).toMatchObject({
      state: 'offline',
      message: 'This storefront is currently unavailable',
    });
    expect(await service.publicBySlug('shop')).not.toHaveProperty(
      'paymentInstructions',
    );
  });

  it('delegates pagination', async () => {
    await service.list(2, 10);
    expect(repository.list.mock.calls).toContainEqual([2, 10, undefined]);
  });
});
