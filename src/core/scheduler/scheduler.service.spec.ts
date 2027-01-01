/* eslint-disable @typescript-eslint/unbound-method */
import type { ConfigService } from '@nestjs/config';
import type { PrismaClient } from '@prisma/client';
import type { OrderService } from '../../modules/order/order.service';
import { SchedulerService } from './scheduler.service';

describe('SchedulerService', () => {
  afterEach(() => jest.useRealTimers());

  it('schedules abandoned upload cleanup and leaves stock reset disabled by default', () => {
    jest.useFakeTimers();
    const database = {
      products: { updateMany: jest.fn() },
    } as unknown as jest.Mocked<PrismaClient>;
    const orders = {
      expireReservation: jest.fn().mockResolvedValue(false),
      cleanupAbandonedUploads: jest.fn().mockResolvedValue(0),
    } as unknown as jest.Mocked<OrderService>;
    const scheduler = new SchedulerService(
      { get: jest.fn().mockReturnValue('false') } as unknown as ConfigService,
      database,
      orders,
      { scheduledDomains: jest.fn().mockResolvedValue([]) } as never,
    );
    scheduler.onModuleInit();
    jest.advanceTimersByTime(60 * 60 * 1000);
    expect(orders.cleanupAbandonedUploads).toHaveBeenCalledTimes(1);
    expect(database.products.updateMany).not.toHaveBeenCalled();
    scheduler.onModuleDestroy();
  });

  it('runs the opt-in out-of-stock reset once per Karachi calendar day', async () => {
    const database = {
      products: { updateMany: jest.fn() },
    } as unknown as jest.Mocked<PrismaClient>;
    const orders = {
      cleanupAbandonedUploads: jest.fn(),
    } as unknown as jest.Mocked<OrderService>;
    const scheduler = new SchedulerService(
      { get: jest.fn().mockReturnValue('true') } as unknown as ConfigService,
      database,
      orders,
      { scheduledDomains: jest.fn().mockResolvedValue([]) } as never,
    );
    await (
      scheduler as unknown as {
        resetOutOfStockForNewKarachiDay: () => Promise<void>;
      }
    ).resetOutOfStockForNewKarachiDay();
    await (
      scheduler as unknown as {
        resetOutOfStockForNewKarachiDay: () => Promise<void>;
      }
    ).resetOutOfStockForNewKarachiDay();
    expect(database.products.updateMany).toHaveBeenCalledTimes(1);
    expect(database.products.updateMany).toHaveBeenCalledWith({
      where: { isOutOfStock: true, deletedAt: null },
      data: { isOutOfStock: false },
    });
  });
});
