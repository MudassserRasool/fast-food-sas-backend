/* eslint-disable @typescript-eslint/unbound-method */
import type { ConfigService } from '@nestjs/config';
import type { DataSource } from 'typeorm';
import type { OrderService } from '../../modules/order/order.service';
import { SchedulerService } from './scheduler.service';

describe('SchedulerService', () => {
  afterEach(() => jest.useRealTimers());

  it('schedules abandoned upload cleanup and leaves stock reset disabled by default', () => {
    jest.useFakeTimers();
    const database = { query: jest.fn() } as unknown as jest.Mocked<DataSource>;
    const orders = {
      cleanupAbandonedUploads: jest.fn().mockResolvedValue(0),
    } as unknown as jest.Mocked<OrderService>;
    const scheduler = new SchedulerService(
      { get: jest.fn().mockReturnValue('false') } as unknown as ConfigService,
      database,
      orders,
    );
    scheduler.onModuleInit();
    jest.advanceTimersByTime(60 * 60 * 1000);
    expect(orders.cleanupAbandonedUploads).toHaveBeenCalledTimes(1);
    expect(database.query).not.toHaveBeenCalled();
    scheduler.onModuleDestroy();
  });

  it('runs the opt-in out-of-stock reset once per Karachi calendar day', async () => {
    const database = {
      query: jest.fn().mockResolvedValue([]),
    } as unknown as jest.Mocked<DataSource>;
    const orders = {
      cleanupAbandonedUploads: jest.fn(),
    } as unknown as jest.Mocked<OrderService>;
    const scheduler = new SchedulerService(
      { get: jest.fn().mockReturnValue('true') } as unknown as ConfigService,
      database,
      orders,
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
    expect(database.query).toHaveBeenCalledTimes(1);
    expect(database.query).toHaveBeenCalledWith(
      expect.stringContaining('is_out_of_stock=false'),
    );
  });
});
