import { NotFoundException } from '@nestjs/common';
import { StorageService } from '../../core/storage/storage.service';
import { ToneService } from '../tone/tone.service';
import { PlatformSettingsService } from '../platform-settings/platform-settings.service';
import { ShopStatus } from '../../common/constants/access';
import {
  PublicShopState,
  SuspensionMode,
} from '../../common/constants/shop-state';
import { Shop } from './entities/shop.entity';
import { ShopRepository } from './shop.repository';
import { ShopService } from './shop.service';
import { verifyDomainHttps, verifyDomainRouting } from './domain-verifier';

jest.mock('./domain-verifier', () => ({
  resolveRoutingTargetAddresses: jest
    .fn()
    .mockResolvedValue({ ipv4: [], ipv6: [] }),
  verifyDomainHttps: jest.fn().mockResolvedValue(undefined),
  verifyDomainRouting: jest.fn().mockResolvedValue(undefined),
}));

describe('ShopService launch domain and feature paths', () => {
  let repository: jest.Mocked<ShopRepository>;
  let storage: jest.Mocked<StorageService>;
  let toneGet: jest.Mock;
  let service: ShopService;
  let shop: Shop;

  beforeEach(() => {
    jest.clearAllMocks();
    shop = {
      id: 'shop-1',
      slug: 'shop-1',
      name: 'Shop',
      status: ShopStatus.Approved,
      suspensionModeOverride: null,
      customDomain: null,
      logoPath: null,
    } as Shop;
    repository = {
      findById: jest.fn().mockResolvedValue(shop),
      findBySlug: jest.fn().mockResolvedValue(shop),
      publicBusinessModelKey: jest.fn().mockResolvedValue('fast_food'),
      create: jest.fn().mockResolvedValue(shop),
      createWithShopkeeper: jest.fn().mockResolvedValue(shop),
      update: jest.fn().mockResolvedValue(shop),
      registerDomain: jest.fn().mockResolvedValue({ state: 'pending' }),
      getPendingDomain: jest.fn(),
      recordDomainCheck: jest.fn().mockResolvedValue({ state: 'pending' }),
      markCertificatePending: jest
        .fn()
        .mockResolvedValue({ state: 'certificate_pending' }),
      activateDomain: jest.fn().mockResolvedValue({ state: 'active' }),
      removeCurrentDomain: jest.fn().mockResolvedValue(undefined),
      cancelDomain: jest.fn().mockResolvedValue({ deleted: true }),
      certificateApproved: jest.fn().mockResolvedValue(true),
    } as unknown as jest.Mocked<ShopRepository>;
    toneGet = jest.fn().mockResolvedValue({ id: 'tone-1' });
    storage = {
      read: jest
        .fn()
        .mockResolvedValue(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])),
    } as unknown as jest.Mocked<StorageService>;
    service = new ShopService(
      repository,
      {
        get: jest
          .fn()
          .mockResolvedValue({ defaultSuspensionMode: SuspensionMode.Offline }),
      } as unknown as PlatformSettingsService,
      { get: toneGet } as unknown as ToneService,
      { requestShopReload: jest.fn() } as never,
      storage,
    );
  });

  it('creates an owner account with a normalized email and generated reset secret', async () => {
    await service.create(
      {
        slug: 'new-shop',
        name: 'New Shop',
        ownerName: 'Owner',
        email: 'owner@example.test',
        phone: '03001234567',
        whatsappNumber: '03001234567',
        shopkeeperEmail: ' OWNER@EXAMPLE.TEST ',
      },
      'admin-1',
    );

    expect(repository.createWithShopkeeper.mock.calls[0]).toEqual([
      expect.objectContaining({
        phone: '+923001234567',
        whatsappNumber: '+923001234567',
      }),
      expect.objectContaining({
        email: 'owner@example.test',
        passwordSetupAdminId: 'admin-1',
      }),
    ]);
    expect(
      (
        repository.createWithShopkeeper.mock.calls[0][1] as {
          passwordHash: string;
        }
      ).passwordHash,
    ).not.toBe('');
  });

  it('removes the current verified domain when the owner clears it', async () => {
    shop.customDomain = 'shop.example.test';
    await service.update('shop-1', { customDomain: '' });

    expect(repository.removeCurrentDomain.mock.calls).toContainEqual([
      'shop-1',
      'shop.example.test',
    ]);
    expect(repository.update.mock.calls).toContainEqual([
      'shop-1',
      {
        customDomain: null,
        domainStatus: 'not_set',
      },
    ]);
  });

  it('keeps the current verified domain when an owner submits the same hostname', async () => {
    shop.customDomain = 'shop.example.test';
    await service.update('shop-1', { customDomain: 'SHOP.EXAMPLE.TEST.' });

    expect(repository.registerDomain.mock.calls).toHaveLength(0);
    expect(repository.removeCurrentDomain.mock.calls).toHaveLength(0);
    expect(repository.update.mock.calls).toContainEqual([
      'shop-1',
      {
        customDomain: 'shop.example.test',
      },
    ]);
  });

  it('validates a notification tone before persisting shop settings', async () => {
    await service.update('shop-1', { notificationToneId: 'tone-1' });

    expect(toneGet).toHaveBeenCalledWith('tone-1');
    expect(repository.update.mock.calls).toContainEqual([
      'shop-1',
      {
        notificationToneId: 'tone-1',
      },
    ]);
  });

  it('retries DNS ownership and routing before marking a certificate pending', async () => {
    repository.getPendingDomain.mockResolvedValue({
      id: 'domain-1',
      hostname: 'menu.example.test',
      ownership_token: 'test-token',
      state: 'pending',
      check_attempts: 1,
    } as never);

    await service.retryDomain('shop-1', 'domain-1');

    expect(verifyDomainRouting).toHaveBeenCalledWith(
      'menu.example.test',
      'test-token',
      expect.any(String),
    );
    expect(repository.markCertificatePending.mock.calls).toContainEqual([
      'domain-1',
      'pending',
    ]);
  });

  it('activates a certificate-pending hostname after HTTPS succeeds', async () => {
    repository.getPendingDomain.mockResolvedValue({
      id: 'domain-1',
      hostname: 'menu.example.test',
      ownership_token: 'test-token',
      state: 'certificate_pending',
      check_attempts: 2,
    } as never);

    await service.retryDomain('shop-1', 'domain-1');

    expect(verifyDomainHttps).toHaveBeenCalledWith('menu.example.test');
    expect(repository.activateDomain.mock.calls).toContainEqual([
      'shop-1',
      'domain-1',
    ]);
  });

  it('records a failed retry and uses a fallback for non-Error failures', async () => {
    repository.getPendingDomain.mockResolvedValue({
      id: 'domain-1',
      hostname: 'menu.example.test',
      ownership_token: 'test-token',
      state: 'pending',
      check_attempts: 1,
    } as never);
    (verifyDomainRouting as jest.Mock).mockRejectedValueOnce(
      'resolver failure',
    );

    await service.retryDomain('shop-1', 'domain-1');

    expect(repository.recordDomainCheck.mock.calls).toContainEqual([
      'shop-1',
      'domain-1',
      'DNS ownership check failed',
    ]);
  });

  it('stops retrying missing or exhausted domain requests', async () => {
    repository.getPendingDomain.mockResolvedValue(null);
    await expect(
      service.retryDomain('shop-1', 'missing'),
    ).rejects.toBeInstanceOf(NotFoundException);
    repository.getPendingDomain.mockResolvedValue({
      check_attempts: 10,
    } as never);
    await expect(
      service.retryDomain('shop-1', 'domain-1'),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('returns certificate approval only for a verified hostname', async () => {
    await expect(
      service.certificateApproved('SHOP.EXAMPLE.TEST.'),
    ).resolves.toEqual({ approved: true });
    expect(repository.certificateApproved.mock.calls).toContainEqual([
      'shop.example.test',
    ]);
    repository.certificateApproved.mockResolvedValue(false);
    await expect(
      service.certificateApproved('shop.example.test'),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('cancels a pending domain through the repository', async () => {
    await expect(service.cancelDomain('shop-1', 'domain-1')).resolves.toEqual({
      deleted: true,
    });
    expect(repository.cancelDomain.mock.calls).toContainEqual([
      'shop-1',
      'domain-1',
    ]);
  });

  it('returns logo bytes with the stored image MIME type', async () => {
    shop.logoPath = 'public/shop/logo/logo.png';
    await expect(service.readLogo('shop-1')).resolves.toEqual({
      bytes: Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
      mime: 'image/png',
    });
  });

  it('returns not found for a missing logo path or file', async () => {
    await expect(service.readLogo('shop-1')).rejects.toBeInstanceOf(
      NotFoundException,
    );
    shop.logoPath = 'public/shop/logo/missing.png';
    storage.read.mockRejectedValue(
      Object.assign(new Error('missing'), { code: 'ENOENT' }),
    );
    await expect(service.readLogo('shop-1')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('preserves non-ENOENT storage failures while reading logos', async () => {
    shop.logoPath = 'public/shop/logo/logo.jpg';
    storage.read.mockRejectedValue(new Error('storage unavailable'));
    await expect(service.readLogo('shop-1')).rejects.toThrow(
      'storage unavailable',
    );
  });

  it('uses generic public copy for the hide-products suspension mode', async () => {
    shop.status = ShopStatus.Suspended;
    shop.suspensionModeOverride = SuspensionMode.HideProducts;
    await expect(service.publicBySlug('shop-1')).resolves.toMatchObject({
      state: PublicShopState.HideProducts,
      message: 'This storefront is currently unavailable',
    });
  });

  it('projects only the public business model key for storefront checkout eligibility', async () => {
    await expect(service.publicBySlug('shop-1')).resolves.toMatchObject({
      businessModelKey: 'fast_food',
    });
    expect(
      jest.mocked(repository.publicBusinessModelKey).mock.calls[0],
    ).toEqual([null]);
  });
});
