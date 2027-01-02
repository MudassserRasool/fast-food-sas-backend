/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/unbound-method, @typescript-eslint/require-await */
import { ForbiddenException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { OrderService } from './order.service';
import { OrderStatus, PaymentMethod, PaymentStatus } from './order.constants';
import { OrderRepository } from './order.repository';
import { CustomerService } from '../customer/customer.service';
import { BlockedNumberService } from '../blocked-number/blocked-number.service';
import { StorageService } from '../../core/storage/storage.service';
import { ShareLinkService } from '../../core/storage/share-link.service';
import type { TransactionContext } from '../../core/database/transaction-context';

const shopId = '10000000-0000-4000-8000-000000000001';
const orderId = '30000000-0000-4000-8000-000000000001';
const productId = '20000000-0000-4000-8000-000000000001';

function fixture(
  options: {
    stock?: boolean;
    kitchen?: boolean;
    pos?: boolean;
    features?: { isEnabled?: jest.Mock; kitchenEnabled?: jest.Mock };
  } = {},
) {
  const callbacks: Array<() => void | Promise<void>> = [];
  const tx = {
    $queryRaw: jest.fn().mockResolvedValue([]),
    $executeRaw: jest.fn().mockResolvedValue(1),
  };
  const context = {
    manager: tx,
    afterCommit: (callback: () => void | Promise<void>) =>
      callbacks.push(callback),
  } as unknown as TransactionContext;
  const repository = {
    transaction: jest.fn(
      (work: (ctx: TransactionContext) => Promise<unknown>) => work(context),
    ),
    shopBySlug: jest.fn().mockResolvedValue({
      id: shopId,
      status: 'approved',
      whatsapp_number: null,
      notification_tone_id: 'tone',
    }),
    reserveIdempotency: jest.fn(
      async (_shop: string, _key: string, fingerprint: string) => ({
        request_fingerprint: fingerprint,
        result_ciphertext: null,
      }),
    ),
    products: jest.fn().mockResolvedValue([
      {
        id: productId,
        name: 'Biryani',
        description: null,
        price_minor: 1200,
        prep_time_minutes: 10,
      },
    ]),
    nextOrderNumber: jest.fn().mockResolvedValue('FS-000001'),
    createOrder: jest.fn().mockResolvedValue({ id: orderId }),
    createOrderItem: jest.fn(),
    audit: jest.fn(),
    saveIdempotencyResult: jest.fn(),
    updateOrder: jest.fn(),
    getOrder: jest.fn(),
    orderById: jest.fn(),
    orderItems: jest.fn().mockResolvedValue([]),
    orderProofs: jest.fn().mockResolvedValue([]),
    paymentBalance: jest.fn().mockResolvedValue(0),
    toneForShop: jest.fn().mockResolvedValue('tone'),
    shopOrders: jest.fn().mockResolvedValue({ data: [], total: 0 }),
    customerOrders: jest.fn().mockResolvedValue({ data: [], total: 0 }),
    setProofReview: jest.fn(),
    uploadForClaim: jest.fn(),
    attachUpload: jest.fn(),
    claimUpload: jest.fn(),
    revokeGuestToken: jest.fn(),
    cleanupUploads: jest.fn().mockResolvedValue([]),
    createUpload: jest
      .fn()
      .mockResolvedValue({ id: 'upload', expires_at: new Date() }),
  } as unknown as jest.Mocked<OrderRepository>;
  const customers = {
    recordOrderCustomer: jest.fn(),
    customerForOrder: jest.fn().mockResolvedValue({
      id: 'customer',
      shop_id: shopId,
      name: 'Amina',
      phone_e164: '+923001234567',
    }),
  } as unknown as jest.Mocked<CustomerService>;
  const blocked = {
    assertNotBlocked: jest.fn(),
  } as unknown as jest.Mocked<BlockedNumberService>;
  const storage = {
    write: jest.fn().mockResolvedValue('private/proof.png'),
    remove: jest.fn(),
  } as unknown as StorageService;
  const shareLinks = {
    issue: jest.fn().mockReturnValue('signed'),
    resolve: jest.fn(),
  } as unknown as ShareLinkService;
  const realtime = { publish: jest.fn(), disconnectGuestOrder: jest.fn() };
  const stock = options.stock
    ? {
        config: jest.fn().mockResolvedValue(
          new Map([
            [
              productId,
              {
                unit: 'piece',
                minimum: 1,
                available: 9,
                onlineEnabled: true,
                isPaused: false,
              },
            ],
          ]),
        ),
        reserve: jest.fn(),
        transition: jest.fn(),
        paymentChanged: jest.fn(),
        lines: jest
          .fn()
          .mockResolvedValue([
            { productId, unit: 'piece', costMinor: 500, costMode: 'manual' },
          ]),
        parts: jest.fn().mockResolvedValue([]),
      }
    : undefined;
  const kitchen = options.kitchen
    ? {
        paymentRequirement: jest.fn().mockResolvedValue({
          orderType: 'online',
          timing: 'after_service',
          advancePercent: 0,
          totalMinor: 1200,
          requiredAdvanceMinor: 0,
          configured: false,
        }),
        enqueueOnlineOrder: jest
          .fn()
          .mockResolvedValue({ ticketId: 'ticket', state: 'queued' }),
        cancelSourceItems: jest
          .fn()
          .mockResolvedValue({ cancelledItemCount: 1 }),
      }
    : undefined;
  const pos = options.pos ? { recordOnlineCompletion: jest.fn() } : undefined;
  const features = options.features;
  const service = new OrderService(
    repository,
    customers,
    blocked,
    storage,
    shareLinks,
    {
      get: jest.fn(),
      getOrThrow: jest.fn().mockReturnValue('0123456789abcdef0123456789abcdef'),
    } as unknown as ConfigService,
    realtime as never,
    features as never,
    stock as never,
    pos as never,
    kitchen as never,
  );
  return {
    service,
    repository,
    customers,
    stock,
    kitchen,
    pos,
    realtime,
    tx,
    flush: async () => {
      for (const callback of callbacks) await callback();
    },
  };
}

describe('OrderService launch integrations', () => {
  it('expires unpaid reservations, flags overdue payment review, and preserves confirmed orders', async () => {
    const unpaid = fixture({ stock: true });
    unpaid.tx.$queryRaw.mockResolvedValueOnce([
      {
        shopId,
        orderId,
        payment: PaymentStatus.Unpaid,
        revision: 4,
      },
    ]);
    await expect(unpaid.service.expireReservation()).resolves.toBe(true);
    expect(unpaid.stock!.transition).toHaveBeenCalledWith(
      unpaid.tx,
      shopId,
      orderId,
      OrderStatus.Rejected,
      null,
      [],
      'Stock reservation expired',
    );
    expect(unpaid.repository.updateOrder).toHaveBeenCalledWith(
      shopId,
      orderId,
      expect.objectContaining({ status: OrderStatus.Rejected }),
      expect.anything(),
    );
    await unpaid.flush();
    expect(unpaid.realtime.publish).toHaveBeenCalledWith(
      'order.updated',
      expect.objectContaining({ revision: 5 }),
    );

    const review = fixture({ stock: true });
    review.tx.$queryRaw.mockResolvedValueOnce([
      {
        shopId,
        orderId,
        payment: PaymentStatus.AwaitingConfirmation,
        revision: 3,
      },
    ]);
    await expect(review.service.expireReservation()).resolves.toBe(true);
    expect(review.stock!.transition).not.toHaveBeenCalled();
    expect(review.tx.$executeRaw).toHaveBeenCalled();
    await review.flush();
    expect(review.realtime.publish).toHaveBeenCalledWith(
      'order.review_overdue',
      expect.objectContaining({ revision: 3 }),
    );

    const partiallyPaid = fixture({ stock: true });
    partiallyPaid.tx.$queryRaw.mockResolvedValueOnce([
      {
        shopId,
        orderId,
        payment: PaymentStatus.Unpaid,
        recordedMinor: 600,
        revision: 6,
      },
    ]);
    await expect(partiallyPaid.service.expireReservation()).resolves.toBe(true);
    expect(partiallyPaid.stock!.transition).not.toHaveBeenCalled();
    expect(partiallyPaid.tx.$executeRaw).toHaveBeenCalled();
    expect(partiallyPaid.repository.audit).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'payment.review_overdue' }),
      expect.anything(),
    );

    const confirmed = fixture({ stock: true });
    confirmed.tx.$queryRaw.mockResolvedValueOnce([
      {
        shopId,
        orderId,
        payment: PaymentStatus.Confirmed,
        revision: 5,
      },
    ]);
    await expect(confirmed.service.expireReservation()).resolves.toBe(true);
    expect(confirmed.repository.audit).not.toHaveBeenCalled();
    expect(confirmed.realtime.publish).not.toHaveBeenCalled();
  });

  it('does nothing without stock or without an expired reservation', async () => {
    await expect(fixture().service.expireReservation()).resolves.toBe(false);
    const empty = fixture({ stock: true });
    await expect(empty.service.expireReservation()).resolves.toBe(false);
    expect(empty.repository.audit).not.toHaveBeenCalled();
  });

  it('accepts into kitchen and publishes its ticket after commit', async () => {
    const app = fixture({
      stock: true,
      kitchen: true,
      features: {
        kitchenEnabled: jest.fn().mockResolvedValue(true),
      },
    });
    app.repository.getOrder
      .mockResolvedValueOnce({
        id: orderId,
        shop_id: shopId,
        status: OrderStatus.Pending,
      } as never)
      .mockResolvedValueOnce({
        id: orderId,
        shop_id: shopId,
        status: OrderStatus.InProgress,
        payment_method: PaymentMethod.Online,
        payment_status: PaymentStatus.AwaitingConfirmation,
        revision: 2,
        subtotal_minor: 1200,
        total_minor: 1200,
      } as never);
    await app.service.transitionOrder(
      shopId,
      orderId,
      OrderStatus.InProgress,
      undefined,
      'staff',
    );
    expect(app.stock!.transition).toHaveBeenCalled();
    expect(app.kitchen!.enqueueOnlineOrder).toHaveBeenCalledWith(
      shopId,
      orderId,
      'staff',
      app.tx,
    );
    await app.flush();
    expect(app.realtime.publish).toHaveBeenCalledWith(
      'kitchen.ticket.updated',
      expect.objectContaining({ ticketId: 'ticket' }),
    );
  });

  it('cancels active kitchen items on rejection and completes the POS integration on done', async () => {
    const rejected = fixture({ stock: true, kitchen: true });
    rejected.repository.getOrder
      .mockResolvedValueOnce({
        id: orderId,
        shop_id: shopId,
        status: OrderStatus.InProgress,
      } as never)
      .mockResolvedValueOnce({
        id: orderId,
        shop_id: shopId,
        status: OrderStatus.Rejected,
        payment_method: PaymentMethod.CashOnDelivery,
        payment_status: PaymentStatus.Unpaid,
        revision: 3,
        subtotal_minor: 1200,
        total_minor: 1200,
      } as never);
    rejected.repository.orderItems.mockResolvedValueOnce([
      { id: 'line-1' },
    ] as never);
    await rejected.service.transitionOrder(
      shopId,
      orderId,
      OrderStatus.Rejected,
      'Customer cancelled',
      'staff',
    );
    expect(rejected.kitchen!.cancelSourceItems).toHaveBeenCalledWith(
      shopId,
      'online',
      orderId,
      ['line-1'],
      'Customer cancelled',
      'staff',
      rejected.tx,
    );
    await rejected.flush();
    expect(rejected.realtime.publish).toHaveBeenCalledWith(
      'kitchen.ticket.updated',
      expect.objectContaining({ state: 'cancelled' }),
    );

    const completed = fixture({ stock: true, pos: true });
    completed.repository.getOrder
      .mockResolvedValueOnce({
        id: orderId,
        shop_id: shopId,
        status: OrderStatus.InProgress,
      } as never)
      .mockResolvedValueOnce({
        id: orderId,
        shop_id: shopId,
        status: OrderStatus.Done,
        payment_method: PaymentMethod.Online,
        payment_status: PaymentStatus.Confirmed,
        revision: 4,
        subtotal_minor: 1200,
        total_minor: 1200,
      } as never);
    await completed.service.transitionOrder(
      shopId,
      orderId,
      OrderStatus.Done,
      undefined,
      'staff',
    );
    expect(completed.pos!.recordOnlineCompletion).toHaveBeenCalledWith(
      expect.objectContaining({
        shopId,
        orderId,
        actorId: 'staff',
        transaction: completed.tx,
        lines: [
          { productId, unit: 'piece', costMinor: 500, costMode: 'manual' },
        ],
      }),
    );
  });

  it('propagates payment confirmation into stock and proof review', async () => {
    const app = fixture({ stock: true });
    app.repository.getOrder
      .mockResolvedValueOnce({
        id: orderId,
        shop_id: shopId,
        payment_status: PaymentStatus.AwaitingConfirmation,
      } as never)
      .mockResolvedValueOnce({
        id: orderId,
        shop_id: shopId,
        status: OrderStatus.Pending,
        payment_method: PaymentMethod.Online,
        payment_status: PaymentStatus.Confirmed,
        revision: 2,
        subtotal_minor: 1200,
        total_minor: 1200,
      } as never);
    await app.service.transitionPayment(shopId, orderId, 'confirm', 'staff');
    expect(app.stock!.paymentChanged).toHaveBeenCalledWith(
      app.tx,
      shopId,
      orderId,
      true,
    );
    expect(app.repository.setProofReview).toHaveBeenCalledWith(
      shopId,
      orderId,
      'accepted',
      expect.anything(),
    );
    await app.flush();
    expect(app.realtime.publish).toHaveBeenCalledWith(
      'order.payment_updated',
      expect.objectContaining({ paymentStatus: PaymentStatus.Confirmed }),
    );
  });

  it('reserves stock on checkout and refuses checkout when online orders are disabled', async () => {
    const app = fixture({
      stock: true,
      features: {
        isEnabled: jest.fn().mockResolvedValue(true),
      },
    });
    await app.service.checkout('shop', 'launch-key-0001', {
      items: [{ productId, quantity: 1 }],
      paymentMethod: PaymentMethod.CashOnDelivery,
      phone: '03001234567',
      name: 'Amina',
    });
    expect(app.stock!.reserve).toHaveBeenCalledWith(
      app.tx,
      shopId,
      orderId,
      [
        expect.objectContaining({
          product: expect.objectContaining({ id: productId }),
          quantity: 1,
        }),
      ],
      new Map([
        [
          productId,
          {
            unit: 'piece',
            minimum: 1,
            available: 9,
            onlineEnabled: true,
            isPaused: false,
          },
        ],
      ]),
    );
    await app.flush();
    expect(app.realtime.publish).toHaveBeenCalledWith(
      'order.created',
      expect.objectContaining({ orderId }),
    );

    const disabled = fixture({
      features: { isEnabled: jest.fn().mockResolvedValue(false) },
    });
    await expect(
      disabled.service.checkout('shop', 'launch-key-0002', {
        items: [{ productId, quantity: 1 }],
        paymentMethod: PaymentMethod.CashOnDelivery,
        phone: '03001234567',
        name: 'Amina',
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(disabled.repository.reserveIdempotency).not.toHaveBeenCalled();
  });
});
