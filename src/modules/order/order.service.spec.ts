/* eslint-disable @typescript-eslint/unbound-method, @typescript-eslint/require-await, @typescript-eslint/no-unsafe-assignment */
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { BlockedNumberService } from '../blocked-number/blocked-number.service';
import { CustomerService } from '../customer/customer.service';
import { ShareLinkService } from '../../core/storage/share-link.service';
import { StorageService } from '../../core/storage/storage.service';
import { orderView } from './order-view';
import { OrderRepository } from './order.repository';
import { OrderService, resolvePublicApiUrl } from './order.service';
import { OrderStatus, PaymentMethod, PaymentStatus } from './order.constants';
import type { TransactionContext } from '../../core/database/transaction-context';

describe('OrderService', () => {
  type OrderRead = 'orderById' | 'getOrder';
  type RepositoryFixture = Omit<OrderRepository, OrderRead> & {
    [K in OrderRead]: (
      ...args: Parameters<OrderRepository[K]>
    ) => Promise<Partial<import('@prisma/client').orders> | null>;
  };
  let repository: jest.Mocked<RepositoryFixture>;
  let customers: jest.Mocked<CustomerService>;
  let blocked: jest.Mocked<BlockedNumberService>;
  let service: OrderService;
  let savedResult: string | null;
  const shopId = '10000000-0000-4000-8000-000000000001';
  const productId = '20000000-0000-4000-8000-000000000001';

  it('uses the Render service URL as the public API base when configured', () => {
    expect(
      resolvePublicApiUrl(undefined, 'https://food-saas-api.onrender.com'),
    ).toBe('https://food-saas-api.onrender.com/api/v1');
  });

  it('keeps an explicitly configured API path and the local fallback', () => {
    expect(
      resolvePublicApiUrl('https://api.example.com/api/v1/', undefined),
    ).toBe('https://api.example.com/api/v1');
    expect(resolvePublicApiUrl()).toBe('http://localhost:3001/api/v1');
  });

  beforeEach(() => {
    savedResult = null;
    repository = {
      transaction: jest.fn(
        (work: (context: TransactionContext) => Promise<unknown>) =>
          work({ manager: {} as never }),
      ),
      shopBySlug: jest.fn().mockResolvedValue({
        id: shopId,
        status: 'approved',
        whatsapp_number: '+923001234567',
      }),
      reserveIdempotency: jest.fn(async (_shop, _key, fingerprint) => ({
        request_fingerprint: fingerprint,
        result_ciphertext: savedResult,
      })),
      products: jest.fn().mockResolvedValue([
        {
          id: productId,
          name: 'Biryani',
          description: null,
          price_minor: 12500,
          prep_time_minutes: 20,
        },
      ]),
      nextOrderNumber: jest.fn().mockResolvedValue('FS-000001'),
      nextPickupToken: jest.fn().mockResolvedValue({
        token: 'P270102-0001',
        businessDate: '2027-01-02',
        number: 1,
      }),
      createOrder: jest
        .fn()
        .mockResolvedValue({ id: '30000000-0000-4000-8000-000000000001' }),
      createOrderItem: jest.fn(),
      audit: jest.fn(),
      saveIdempotencyResult: jest.fn(
        async (_shop, _key, _order, ciphertext) => {
          savedResult = ciphertext;
        },
      ),
      orderById: jest.fn(),
      getOrder: jest.fn(),
      orderItems: jest.fn().mockResolvedValue([]),
      orderProofs: jest.fn().mockResolvedValue([]),
      paymentBalance: jest.fn().mockResolvedValue(0),
      shopOrders: jest.fn().mockResolvedValue({ data: [], total: 0 }),
      customerOrders: jest.fn().mockResolvedValue({ data: [], total: 0 }),
      updateOrder: jest.fn(),
      setProofReview: jest.fn(),
      uploadForClaim: jest.fn(),
      attachUpload: jest.fn(),
      claimUpload: jest.fn(),
      revokeGuestToken: jest.fn(),
      cleanupUploads: jest.fn().mockResolvedValue([]),
      createUpload: jest
        .fn()
        .mockResolvedValue({ id: 'upload', expires_at: new Date() }),
      toneForShop: jest.fn().mockResolvedValue(null),
    } as unknown as jest.Mocked<RepositoryFixture>;
    customers = {
      recordOrderCustomer: jest.fn(),
    } as unknown as jest.Mocked<CustomerService>;
    blocked = {
      assertNotBlocked: jest.fn(),
    } as unknown as jest.Mocked<BlockedNumberService>;
    service = new OrderService(
      repository as unknown as OrderRepository,
      customers,
      blocked,
      { remove: jest.fn() } as unknown as StorageService,
      {
        issue: jest.fn().mockReturnValue('signed'),
        resolve: jest.fn().mockReturnValue('private/file.png'),
      } as unknown as ShareLinkService,
      {
        get: jest.fn().mockReturnValue('http://localhost:3001/api/v1'),
        getOrThrow: jest
          .fn()
          .mockReturnValue('0123456789abcdef0123456789abcdef'),
      } as unknown as ConfigService,
      { publish: jest.fn(), disconnectGuestOrder: jest.fn() } as never,
    );
  });

  it('builds a guest order from current product data and replays its guest credential', async () => {
    const checkout = {
      items: [{ productId, quantity: 2 }],
      paymentMethod: PaymentMethod.CashOnDelivery,
      phone: '03001234567',
      name: ' Amina ',
    };
    const first = await service.checkout('shop', 'retry-key-123', checkout);
    const replay = await service.checkout('shop', 'retry-key-123', checkout);

    expect(first).toMatchObject({
      orderNumber: 'FS-000001',
      status: OrderStatus.Pending,
      paymentStatus: PaymentStatus.Unpaid,
      subtotalMinor: 25000,
      estimatedMinutes: 20,
    });
    expect(first.whatsappUrl).toContain(
      encodeURIComponent('Payment method: Cash on delivery'),
    );
    expect(first.guestAccessToken).toEqual(expect.any(String));
    expect(replay).toEqual(first);
    expect(repository.createOrder).toHaveBeenCalledTimes(1);
    expect(repository.createOrderItem).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'Biryani',
        unitPriceMinor: 12500,
        quantity: 2,
        lineTotalMinor: 25000,
      }),
      expect.anything(),
    );
    expect(repository.createOrder).toHaveBeenCalledWith(
      expect.objectContaining({ fulfillmentMode: 'delivery', address: null }),
      expect.anything(),
    );
    expect(customers.recordOrderCustomer).toHaveBeenCalledWith(
      shopId,
      '+923001234567',
      'Amina',
      expect.anything(),
    );
  });

  it('canonicalizes Fast Food takeaway checkout without a delivery address', async () => {
    repository.shopBySlug.mockResolvedValueOnce({
      id: shopId,
      status: 'approved',
      whatsapp_number: null,
      notification_tone_id: null,
      business_model_key: 'fast_food',
    });
    const result = await service.checkout('shop', 'pickup-key-123', {
      items: [{ productId, quantity: 1 }],
      paymentMethod: PaymentMethod.CashOnDelivery,
      fulfillmentMode: 'takeaway',
      phone: '03001234567',
      name: 'Amina',
      address: 'Delivery only address',
    });
    expect(repository.createOrder).toHaveBeenCalledWith(
      expect.objectContaining({ fulfillmentMode: 'takeaway', address: null }),
      expect.anything(),
    );
    expect(result).toMatchObject({
      fulfillmentMode: 'takeaway',
      pickupToken: null,
      pickupBusinessDate: null,
      pickupStatus: null,
    });
  });

  it('rejects a missing product even if the lookup returns the expected row count', async () => {
    await expect(
      service.checkout('shop', 'retry-key-123', {
        items: [
          { productId: '20000000-0000-4000-8000-000000000002', quantity: 1 },
        ],
        paymentMethod: PaymentMethod.CashOnDelivery,
        phone: '03001234567',
        name: 'Amina',
      }),
    ).rejects.toThrow('A product is unavailable');
    expect(repository.createOrder).not.toHaveBeenCalled();
  });

  it('rejects reuse of an idempotency key for a different normalized checkout', async () => {
    repository.reserveIdempotency.mockImplementation(async () => ({
      request_fingerprint: 'different',
      result_ciphertext: null,
    }));
    await expect(
      service.checkout('shop', 'retry-key-123', {
        items: [{ productId, quantity: 1 }],
        paymentMethod: PaymentMethod.CashOnDelivery,
        phone: '+923001234567',
        name: 'Amina',
      }),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(repository.createOrder).not.toHaveBeenCalled();
  });

  it('rejects an empty idempotency key and a product total above the configured cap', async () => {
    await expect(
      service.checkout('shop', '', {
        items: [{ productId, quantity: 1 }],
        paymentMethod: PaymentMethod.CashOnDelivery,
        phone: '03001234567',
        name: 'Amina',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    repository.products.mockResolvedValue([
      {
        id: productId,
        name: 'Biryani',
        description: null,
        price_minor: 10_000_000,
        prep_time_minutes: 5,
      },
      {
        id: '20000000-0000-4000-8000-000000000002',
        name: 'Nihari',
        description: null,
        price_minor: 10_000_000,
        prep_time_minutes: 10,
      },
    ]);
    await expect(
      service.checkout('shop', 'retry-key-123', {
        items: [
          { productId, quantity: 99 },
          { productId: '20000000-0000-4000-8000-000000000002', quantity: 99 },
        ],
        paymentMethod: PaymentMethod.CashOnDelivery,
        phone: '03001234567',
        name: 'Amina',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejects products that are not owned by this shop', async () => {
    repository.products.mockResolvedValue([]);
    await expect(
      service.checkout('shop', 'retry-key-123', {
        items: [{ productId, quantity: 1 }],
        paymentMethod: PaymentMethod.CashOnDelivery,
        phone: '03001234567',
        name: 'Amina',
      }),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('does not expose orders to a different customer in the same shop', async () => {
    repository.orderById.mockResolvedValue({
      id: productId,
      shop_id: shopId,
      customer_id: 'other-customer',
    });
    await expect(
      service.customerOrderById(
        { shopId, customerId: 'customer', sessionId: 'session' },
        productId,
      ),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('rejects unavailable shops and invalid checkout proofs', async () => {
    repository.shopBySlug.mockResolvedValueOnce(undefined as never);
    await expect(
      service.checkout('missing', 'retry-key-123', {
        items: [{ productId, quantity: 1 }],
        paymentMethod: PaymentMethod.CashOnDelivery,
        phone: '03001234567',
        name: 'Amina',
      }),
    ).rejects.toBeInstanceOf(NotFoundException);
    repository.shopBySlug.mockResolvedValueOnce({
      id: shopId,
      status: 'suspended',
      whatsapp_number: null,
      notification_tone_id: null,
      business_model_key: null,
    });
    await expect(
      service.checkout('shop', 'retry-key-123', {
        items: [{ productId, quantity: 1 }],
        paymentMethod: PaymentMethod.CashOnDelivery,
        phone: '03001234567',
        name: 'Amina',
      }),
    ).rejects.toThrow('This storefront is currently unavailable');
    repository.shopBySlug.mockResolvedValue({
      id: shopId,
      status: 'approved',
      whatsapp_number: null,
      notification_tone_id: null,
      business_model_key: null,
    });
    await expect(
      service.checkout('shop', 'retry-key-123', {
        items: [{ productId, quantity: 1 }],
        paymentMethod: PaymentMethod.Online,
        phone: '03001234567',
        name: 'Amina',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejects duplicate product lines and an unowned proof upload', async () => {
    await expect(
      service.checkout('shop', 'retry-key-123', {
        items: [
          { productId, quantity: 1 },
          { productId, quantity: 1 },
        ],
        paymentMethod: PaymentMethod.CashOnDelivery,
        phone: '03001234567',
        name: 'Amina',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    repository.uploadForClaim.mockResolvedValue(undefined);
    await expect(
      service.checkout('shop', 'retry-key-124', {
        items: [{ productId, quantity: 1 }],
        paymentMethod: PaymentMethod.Online,
        paymentProofUploadId: productId,
        phone: '03001234567',
        name: 'Amina',
      }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('reads shop orders with Pakistan day boundaries and paginates customer history', async () => {
    await service.listOrders(shopId, {
      page: 1,
      limit: 20,
      from: '2026-12-15',
      to: '2026-12-15',
    });
    expect(repository.shopOrders).toHaveBeenCalledWith(
      expect.objectContaining({
        from: new Date('2026-12-14T19:00:00.000Z'),
        to: new Date('2026-12-15T19:00:00.000Z'),
      }),
    );
    await expect(
      service.listOrders(shopId, { page: 1, limit: 20, from: 'not-a-date' }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(
      await service.customerOrders(
        { shopId, customerId: 'customer', sessionId: 'session' },
        2,
        10,
      ),
    ).toMatchObject({ meta: { page: 2, limit: 10, total: 0 } });
  });

  it('uses the same public summary for both lists and order details', async () => {
    const row = {
      id: 'order',
      shop_id: shopId,
      order_number: 'FS-1',
      customer_id: 'customer',
      customer_name: 'Ali',
      customer_phone: '123',
      address: null,
      notes: 'Gate',
      fulfillment_mode: 'delivery',
      pickup_token: null,
      pickup_business_date: null,
      pickup_number: null,
      pickup_status: null,
      payment_method: 'cod',
      payment_status: 'unpaid',
      status: 'pending',
      rejection_reason: null,
      subtotal_minor: 200,
      total_minor: 250,
      estimated_minutes_auto: 15,
      estimated_minutes_effective: 25,
      estimated_overridden: true,
      revision: 3,
      accepted_at: null,
      completed_at: null,
      rejected_at: null,
      created_at: new Date(),
      updated_at: new Date(),
      guest_token_hash: 'internal',
      guest_token_expires_at: null,
      guest_token_revoked_at: null,
    };
    const summary = {
      id: 'order',
      shopId,
      orderNumber: 'FS-1',
      customerId: 'customer',
      customerName: 'Ali',
      customerPhone: '123',
      address: null,
      notes: 'Gate',
      fulfillmentMode: 'delivery',
      pickupToken: null,
      pickupBusinessDate: null,
      pickupStatus: null,
      paymentMethod: 'cod',
      paymentStatus: 'unpaid',
      status: 'pending',
      rejectionReason: null,
      subtotalMinor: 200,
      totalMinor: 250,
      estimatedMinutesAuto: 15,
      estimatedMinutesEffective: 25,
      estimatedOverridden: true,
      revision: 3,
      acceptedAt: null,
      completedAt: null,
      rejectedAt: null,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
    const result = { data: [row], total: 11 };
    repository.shopOrders.mockResolvedValue(result);
    repository.customerOrders.mockResolvedValue(result);
    const page = { page: 2, limit: 10 };
    const expected = { data: [summary], meta: { ...page, total: 11 } };
    expect(await service.listOrders(shopId, page)).toStrictEqual(expected);
    expect(
      await service.customerOrders(
        { shopId, customerId: 'customer', sessionId: 'session' },
        2,
        10,
      ),
    ).toStrictEqual(expected);
    repository.getOrder.mockResolvedValue(row);
    expect(await service.getShopOrder(shopId, 'order')).toStrictEqual({
      ...summary,
      paidMinor: 0,
      dueMinor: 250,
      items: [],
      paymentProofs: [],
    });
  });

  it('returns tenant-scoped order details and hides missing IDs', async () => {
    repository.getOrder.mockResolvedValue({
      id: 'order',
      shop_id: shopId,
      status: OrderStatus.Pending,
      subtotal_minor: 1,
      total_minor: 1,
    });
    expect(await service.getShopOrder(shopId, 'order')).toMatchObject({
      items: [],
      paymentProofs: [],
    });
    repository.getOrder.mockResolvedValue(null);
    await expect(
      service.getShopOrder(shopId, 'missing'),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('applies valid order transitions and audits the status changes', async () => {
    repository.getOrder
      .mockResolvedValueOnce({
        id: 'order',
        shop_id: shopId,
        status: OrderStatus.Pending,
        payment_method: PaymentMethod.Online,
        payment_status: PaymentStatus.AwaitingConfirmation,
      })
      .mockResolvedValueOnce({
        id: 'order',
        shop_id: shopId,
        status: OrderStatus.InProgress,
        payment_method: PaymentMethod.Online,
        payment_status: PaymentStatus.AwaitingConfirmation,
        subtotal_minor: 1,
        total_minor: 1,
      });
    const result = await service.transitionOrder(
      shopId,
      'order',
      OrderStatus.InProgress,
      undefined,
      'user',
    );
    expect(repository.updateOrder).toHaveBeenCalledWith(
      shopId,
      'order',
      expect.objectContaining({
        status: OrderStatus.InProgress,
        accepted_at: expect.any(Date),
      }),
      expect.anything(),
    );
    expect(repository.audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'order.status_changed',
        before: { status: OrderStatus.Pending },
        after: expect.objectContaining({ status: OrderStatus.InProgress }),
      }),
      expect.anything(),
    );
    expect(result.paymentUnconfirmed).toBe(true);
  });

  it('requires a rejection reason and rejects terminal transitions', async () => {
    repository.getOrder.mockResolvedValueOnce({
      id: 'order',
      shop_id: shopId,
      status: OrderStatus.Pending,
    });
    await expect(
      service.transitionOrder(
        shopId,
        'order',
        OrderStatus.Rejected,
        ' ',
        'user',
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    repository.getOrder.mockResolvedValueOnce({
      id: 'order',
      shop_id: shopId,
      status: OrderStatus.Done,
    });
    await expect(
      service.transitionOrder(
        shopId,
        'order',
        OrderStatus.InProgress,
        undefined,
        'user',
      ),
    ).rejects.toBeInstanceOf(ConflictException);
    repository.getOrder.mockResolvedValueOnce(null);
    await expect(
      service.transitionOrder(
        shopId,
        'order',
        OrderStatus.Done,
        undefined,
        'user',
      ),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('allows a reasoned rejection from pending and increments revision', async () => {
    repository.getOrder
      .mockResolvedValueOnce({
        id: 'order',
        shop_id: shopId,
        status: OrderStatus.Pending,
      })
      .mockResolvedValueOnce({
        id: 'order',
        shop_id: shopId,
        status: OrderStatus.Rejected,
        subtotal_minor: 1,
        total_minor: 1,
      });
    await service.transitionOrder(
      shopId,
      'order',
      OrderStatus.Rejected,
      'Out of area',
      'user',
    );
    expect(repository.updateOrder).toHaveBeenCalledWith(
      shopId,
      'order',
      expect.objectContaining({
        status: OrderStatus.Rejected,
        rejected_at: expect.any(Date),
        rejection_reason: 'Out of area',
      }),
      expect.anything(),
    );
  });

  it('overrides and resets an order estimate', async () => {
    repository.getOrder.mockResolvedValueOnce({
      id: 'order',
      shop_id: shopId,
      status: OrderStatus.Pending,
      estimated_minutes_auto: 25,
      estimated_minutes_effective: 20,
      estimated_overridden: false,
    });
    repository.getOrder.mockResolvedValueOnce({
      id: 'order',
      shop_id: shopId,
      status: OrderStatus.Pending,
      estimated_minutes_auto: 25,
      estimated_minutes_effective: 35,
      estimated_overridden: true,
      subtotal_minor: 1,
      total_minor: 1,
    });
    await service.setEstimate(shopId, 'order', 35, 'user');
    expect(repository.updateOrder).toHaveBeenCalledWith(
      shopId,
      'order',
      { estimated_minutes_effective: 35, estimated_overridden: true },
      expect.anything(),
    );
    repository.getOrder.mockResolvedValueOnce({
      id: 'order',
      shop_id: shopId,
      status: OrderStatus.Done,
    });
    await expect(
      service.setEstimate(shopId, 'order', 15, 'user'),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('confirms payment and moves an unreceived proof back to awaiting confirmation', async () => {
    repository.getOrder
      .mockResolvedValueOnce({
        id: 'order',
        shop_id: shopId,
        payment_status: PaymentStatus.Unpaid,
      })
      .mockResolvedValueOnce({
        id: 'order',
        shop_id: shopId,
        payment_status: PaymentStatus.Confirmed,
        subtotal_minor: 1,
        total_minor: 1,
      });
    await service.transitionPayment(shopId, 'order', 'confirm', 'user');
    expect(repository.setProofReview).toHaveBeenCalledWith(
      shopId,
      'order',
      'accepted',
      expect.anything(),
    );
    repository.getOrder
      .mockResolvedValueOnce({
        id: 'order',
        shop_id: shopId,
        payment_status: PaymentStatus.AwaitingConfirmation,
      })
      .mockResolvedValueOnce({
        id: 'order',
        shop_id: shopId,
        payment_status: PaymentStatus.NotReceived,
        subtotal_minor: 1,
        total_minor: 1,
      });
    await service.transitionPayment(shopId, 'order', 'not_received', 'user');
    expect(repository.setProofReview).toHaveBeenCalledWith(
      shopId,
      'order',
      'not_received',
      expect.anything(),
    );
  });

  it('rejects forbidden payment changes and missing payment orders', async () => {
    repository.getOrder.mockResolvedValueOnce({
      id: 'order',
      shop_id: shopId,
      payment_status: PaymentStatus.Confirmed,
    });
    await expect(
      service.transitionPayment(shopId, 'order', 'confirm', 'user'),
    ).rejects.toBeInstanceOf(ConflictException);
    repository.getOrder.mockResolvedValueOnce(null);
    await expect(
      service.transitionPayment(shopId, 'order', 'not_received', 'user'),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('revokes guest access once and rejects missing or revoked access', async () => {
    repository.getOrder.mockResolvedValueOnce({
      id: 'order',
      shop_id: shopId,
      guest_token_hash: 'hash',
      guest_token_revoked_at: null,
    });
    await expect(
      service.revokeGuestAccess(shopId, 'order', 'user'),
    ).resolves.toEqual({ revoked: true });
    repository.getOrder.mockResolvedValueOnce({
      id: 'order',
      shop_id: shopId,
      guest_token_hash: 'hash',
      guest_token_revoked_at: new Date(),
    });
    await expect(
      service.revokeGuestAccess(shopId, 'order', 'user'),
    ).rejects.toBeInstanceOf(ConflictException);
    repository.getOrder.mockResolvedValueOnce(null);
    await expect(
      service.revokeGuestAccess(shopId, 'order', 'user'),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('validates guest status credentials and serves signed proof bytes', async () => {
    repository.orderById.mockResolvedValueOnce(null);
    await expect(
      service.guestStatus('missing', 'token'),
    ).rejects.toBeInstanceOf(NotFoundException);
    repository.orderById.mockResolvedValueOnce({
      id: 'order',
      shop_id: shopId,
      guest_token_hash: 'bad',
      guest_token_expires_at: new Date(Date.now() + 60_000),
      guest_token_revoked_at: null,
    });
    await expect(service.guestStatus('order', 'token')).rejects.toBeInstanceOf(
      NotFoundException,
    );
    const data = Buffer.from('secret');
    (service as unknown as { storage: StorageService }).storage.read = jest
      .fn()
      .mockResolvedValue(data);
    await expect(service.paymentProof('token')).resolves.toBe(data);
  });

  it('cleans abandoned proof files and ignores storage deletion errors', async () => {
    repository.cleanupUploads.mockResolvedValue([
      { file_path: 'private/a.png' },
      { file_path: 'private/b.jpg' },
    ] as never);
    const storage = (service as unknown as { storage: StorageService }).storage;
    storage.remove = jest
      .fn()
      .mockRejectedValue(new Error('temporary disk failure'));
    await expect(service.cleanupAbandonedUploads()).resolves.toBe(2);
    expect(storage.remove).toHaveBeenCalledTimes(2);
  });

  it('stores valid private proof images and removes them when persistence fails', async () => {
    const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0]);
    const storage = (service as unknown as { storage: StorageService }).storage;
    storage.write = jest.fn().mockResolvedValue('private/shop/proof.png');
    storage.remove = jest.fn().mockResolvedValue(undefined);
    const input = { buffer: png, mimetype: 'image/png', size: png.length };
    await expect(
      service.uploadProof('shop', '03001234567', 'Amina', input),
    ).resolves.toMatchObject({ uploadId: 'upload' });
    expect(repository.createUpload).toHaveBeenCalledWith(
      expect.objectContaining({
        phone: '+923001234567',
        filePath: 'private/shop/proof.png',
      }),
      expect.anything(),
    );
    repository.createUpload.mockRejectedValueOnce(
      new Error('database unavailable'),
    );
    await expect(
      service.uploadProof('shop', '03001234567', 'Amina', input),
    ).rejects.toThrow('database unavailable');
    expect(storage.remove).toHaveBeenCalledWith('private/shop/proof.png');
  });

  it('rejects invalid proof MIME, corrupt image bytes and oversized files', async () => {
    await expect(
      service.uploadProof('shop', '03001234567', undefined, undefined),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.uploadProof('shop', '03001234567', undefined, {
        buffer: Buffer.from('not an image'),
        mimetype: 'image/png',
        size: 12,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.uploadProof('shop', '03001234567', undefined, {
        buffer: Buffer.from('x'),
        mimetype: 'image/png',
        size: 6 * 1024 * 1024,
      }),
    ).rejects.toThrow('5 MB');
  });

  it('checks customer session identity when checking out', async () => {
    customers.customerForOrder = jest.fn().mockResolvedValue({
      id: 'customer',
      shop_id: shopId,
      name: 'Amina',
      phone_e164: '+923001234567',
    }) as never;
    const identity = { customerId: 'customer', sessionId: 'session', shopId };
    const result = await service.checkout(
      'shop',
      'retry-customer-123',
      {
        items: [{ productId, quantity: 1 }],
        paymentMethod: PaymentMethod.CashOnDelivery,
      },
      identity,
    );
    expect(repository.createOrder).toHaveBeenCalledWith(
      expect.objectContaining({
        customerId: 'customer',
        customerPhone: '+923001234567',
        customerName: 'Amina',
        guestTokenHash: null,
      }),
      expect.anything(),
    );
    expect(result.guestAccessToken).toBeNull();
    customers.customerForOrder = jest
      .fn()
      .mockResolvedValue(undefined) as never;
    await expect(
      service.checkout(
        'shop',
        'retry-customer-124',
        {
          items: [{ productId, quantity: 1 }],
          paymentMethod: PaymentMethod.CashOnDelivery,
        },
        identity,
      ),
    ).rejects.toThrow('Customer session expired');
  });

  it('claims online payment proof and creates the awaiting-confirmation order state', async () => {
    repository.uploadForClaim.mockResolvedValue({
      id: 'upload',
      shop_id: shopId,
      phone_e164: '+923001234567',
      customer_id: null,
      order_id: null,
      file_path: 'private/proof.png',
      status: 'ready',
      expires_at: new Date(Date.now() + 60000),
      review_status: 'pending',
    });
    const result = await service.checkout('shop', 'retry-online-123', {
      items: [{ productId, quantity: 1 }],
      paymentMethod: PaymentMethod.Online,
      paymentProofUploadId: 'upload',
      phone: '03001234567',
      name: 'Amina',
    });
    expect(result.paymentStatus).toBe(PaymentStatus.AwaitingConfirmation);
    expect(repository.claimUpload).toHaveBeenCalledWith(
      'upload',
      expect.any(String),
      expect.anything(),
    );
    expect(result.paymentProofUrl).toContain('/public/payment-proofs/');
    expect(result.whatsappUrl).toContain(
      encodeURIComponent('Payment method: Online payment'),
    );
    expect(result.whatsappUrl).toContain(encodeURIComponent('Payment proof:'));
  });

  it('rejects a proof on cash checkout and mismatched proof ownership', async () => {
    await expect(
      service.checkout('shop', 'retry-proof-cod-123', {
        items: [{ productId, quantity: 1 }],
        paymentMethod: PaymentMethod.CashOnDelivery,
        paymentProofUploadId: 'upload',
        phone: '03001234567',
        name: 'Amina',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    repository.uploadForClaim.mockResolvedValue({
      id: 'upload',
      shop_id: shopId,
      phone_e164: '+923001234568',
      customer_id: null,
      order_id: null,
      file_path: 'private/proof.png',
      status: 'ready',
      expires_at: new Date(Date.now() + 60000),
      review_status: 'pending',
    });
    await expect(
      service.checkout('shop', 'retry-proof-online-123', {
        items: [{ productId, quantity: 1 }],
        paymentMethod: PaymentMethod.Online,
        paymentProofUploadId: 'upload',
        phone: '03001234567',
        name: 'Amina',
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('rejects cross-shop customer identities for checkout and proof upload', async () => {
    const identity = {
      customerId: 'customer',
      sessionId: 'session',
      shopId: 'other-shop',
    };
    await expect(
      service.checkout(
        'shop',
        'retry-wrong-customer-123',
        {
          items: [{ productId, quantity: 1 }],
          paymentMethod: PaymentMethod.CashOnDelivery,
        },
        identity,
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
    const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
    const storage = (service as unknown as { storage: StorageService }).storage;
    storage.write = jest.fn().mockResolvedValue('private/shop/proof.png');
    storage.remove = jest.fn().mockResolvedValue(undefined);
    await expect(
      service.uploadProof(
        'shop',
        '03001234567',
        undefined,
        { buffer: png, mimetype: 'image/png', size: png.length },
        identity,
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('rejects proof uploads when the customer phone differs from the account', async () => {
    const identity = { customerId: 'customer', sessionId: 'session', shopId };
    customers.customerForOrder = jest.fn().mockResolvedValue({
      id: 'customer',
      shop_id: shopId,
      name: 'Amina',
      phone_e164: '+923001111111',
    }) as never;
    const storage = (service as unknown as { storage: StorageService }).storage;
    storage.write = jest.fn().mockResolvedValue('private/shop/proof.png');
    storage.remove = jest.fn().mockResolvedValue(undefined);
    const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
    await expect(
      service.uploadProof(
        'shop',
        '03001234567',
        undefined,
        { buffer: png, mimetype: 'image/png', size: png.length },
        identity,
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(storage.remove).toHaveBeenCalledWith('private/shop/proof.png');
  });

  it('validates the replacement proof phone and claimed upload state', async () => {
    const order = {
      id: 'order',
      shop_id: shopId,
      customer_id: null,
      customer_phone: '+923001234567',
      payment_status: PaymentStatus.NotReceived,
      guest_token_hash: 'token-hash',
      guest_token_expires_at: new Date(Date.now() + 60000),
      guest_token_revoked_at: null,
    };
    repository.orderById.mockResolvedValue(order);
    repository.getOrder.mockResolvedValue(order);
    (service as unknown as { hashToken(value: string): string }).hashToken =
      () => 'token-hash';
    repository.uploadForClaim.mockResolvedValue(undefined);
    await expect(
      service.attachReplacementProof(
        'order',
        'upload',
        undefined,
        'guest-token',
      ),
    ).rejects.toBeInstanceOf(NotFoundException);
    repository.uploadForClaim.mockResolvedValue({
      id: 'upload',
      shop_id: shopId,
      phone_e164: '+923001234568',
      customer_id: null,
      order_id: null,
      file_path: 'private/proof.png',
      status: 'ready',
      expires_at: new Date(Date.now() + 60000),
      review_status: 'pending',
    });
    await expect(
      service.attachReplacementProof(
        'order',
        'upload',
        undefined,
        'guest-token',
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('formats details, payment links, date limits and image formats', () => {
    const internals = service as unknown as {
      imageExtension: (bytes: Buffer, mime: string) => string;
      dayBoundary: (date: string, end: boolean) => Date;
    };
    expect(
      internals.imageExtension(Buffer.from([255, 216, 255]), 'image/jpeg'),
    ).toBe('jpg');
    expect(internals.dayBoundary('2026-12-15', true)).toEqual(
      new Date('2026-12-15T19:00:00.000Z'),
    );
    repository.orderItems.mockResolvedValue([
      {
        id: 'item',
        product_id: null,
        name: 'Biryani',
        unit_price_minor: 100,
        quantity: 2,
        prep_time_minutes: 15,
        line_total_minor: 200,
      },
    ]);
    repository.orderProofs.mockResolvedValue([
      {
        id: 'proof',
        file_path: 'private/proof.png',
        review_status: 'pending',
        created_at: new Date(),
      },
    ]);
    expect(
      orderView({ subtotal_minor: '200', total_minor: '200' }),
    ).toMatchObject({
      subtotalMinor: 200,
      totalMinor: 200,
    });
    repository.getOrder.mockResolvedValue({ id: 'order', shop_id: shopId });
    return expect(service.getShopOrder(shopId, 'order')).resolves.toMatchObject(
      {
        items: [{ quantity: 2 }],
        paymentProofs: [{ status: 'pending' }],
      },
    );
  });

  it('attaches a replacement proof only after not_received and preserves order ownership', async () => {
    const order = {
      id: 'order',
      shop_id: shopId,
      customer_id: null,
      customer_phone: '+923001234567',
      payment_status: PaymentStatus.NotReceived,
      guest_token_hash: 'token-hash',
      guest_token_expires_at: new Date(Date.now() + 60000),
      guest_token_revoked_at: null,
      subtotal_minor: 1,
      total_minor: 1,
    };
    repository.orderById.mockResolvedValue(order);
    repository.getOrder.mockResolvedValue(order);
    repository.uploadForClaim.mockResolvedValue({
      id: 'upload',
      shop_id: shopId,
      phone_e164: '+923001234567',
      customer_id: null,
      order_id: null,
      file_path: 'private/proof.png',
      status: 'ready',
      expires_at: new Date(Date.now() + 60000),
      review_status: 'pending',
    });
    const token = 'guest-token';
    (service as unknown as { hashToken(value: string): string }).hashToken =
      () => 'token-hash';
    await service.attachReplacementProof('order', 'upload', undefined, token);
    expect(repository.attachUpload).toHaveBeenCalledWith(
      'upload',
      'order',
      expect.anything(),
    );
    repository.getOrder.mockResolvedValueOnce({
      ...order,
      payment_status: PaymentStatus.Confirmed,
    });
    await expect(
      service.attachReplacementProof('order', 'upload', undefined, token),
    ).rejects.toBeInstanceOf(ConflictException);
  });
});
