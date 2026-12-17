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
      changeStatus: jest.fn().mockResolvedValue(true),
      create: jest.fn(),
      update: jest.fn(),
      list: jest.fn(),
    } as unknown as jest.Mocked<ShopRepository>;
    settings = {
      get: jest
        .fn()
        .mockResolvedValue({ defaultSuspensionMode: SuspensionMode.Offline }),
    } as unknown as jest.Mocked<PlatformSettingsService>;
    service = new ShopService(
      repository,
      settings,
      {
        get: jest.fn(),
      } as unknown as ToneService,
      { publish: jest.fn(), disconnectShop: jest.fn(), requestShopReload } as never,
    );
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
    expect(repository.findByDomain.mock.calls).toContainEqual([
      'shop.example.com',
    ]);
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
      customDomain: 'shop.example.com',
    });
  });

  it('rejects connecting a domain without a hostname', async () => {
    await expect(
      service.update('shop', { domainStatus: DomainStatus.Connected }),
    ).rejects.toThrow();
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
