import type { PrismaClient } from '@prisma/client';
import { DashboardRangeDto } from './dto/dashboard-range.dto';
import { StatsService } from './stats.service';

describe('StatsService', () => {
  let service: StatsService;
  const orders = {
    findMany: jest.fn(),
    count: jest.fn(),
    aggregate: jest.fn(),
    groupBy: jest.fn(),
  };
  const shops = { findMany: jest.fn(), groupBy: jest.fn() };
  const customers = { count: jest.fn() };
  const order_items = { groupBy: jest.fn() };
  const row = { created_at: new Date('2026-12-15T19:00:00Z') };
  beforeEach(() => {
    jest.resetAllMocks();
    orders.findMany.mockResolvedValue([]);
    orders.groupBy.mockResolvedValue([]);
    orders.aggregate.mockResolvedValue({ _sum: { total_minor: null } });
    shops.findMany.mockResolvedValue([]);
    shops.groupBy.mockResolvedValue([]);
    service = new StatsService({
      orders,
      shops,
      customers,
      order_items,
    } as unknown as PrismaClient);
  });

  it('assembles platform counts, completion value, daily trends and top shops', async () => {
    shops.groupBy.mockResolvedValue([{ status: 'approved', _count: 2 }]);
    orders.count.mockResolvedValue(8);
    customers.count.mockResolvedValue(4);
    orders.aggregate.mockResolvedValue({ _sum: { total_minor: 12000 } });
    orders.findMany.mockResolvedValue([row, row, row]);
    shops.findMany.mockResolvedValue([
      { id: 'shop', name: 'Shop', _count: { orders: 3 } },
    ]);
    orders.groupBy.mockResolvedValue([
      { shop_id: 'shop', _sum: { total_minor: 12000 } },
    ]);
    const range = new DashboardRangeDto();
    range.from = '2026-12-15';
    range.to = '2026-12-16';
    const result = await service.adminDashboard(range);
    expect(result).toMatchObject({
      range: {
        from: '2026-12-15',
        to: '2026-12-16',
        timezone: 'Asia/Karachi',
      },
      totals: { orders: 8, customers: 4 },
      completedOrderValueByCompletionTime: { valueMinor: 12000 },
      ordersOverTime: [{ date: '2026-12-16', count: 3 }],
      topShops: [{ shopId: 'shop', completedOrderValueMinor: 12000 }],
    });
    expect(orders.aggregate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          status: 'done',
          completed_at: {
            gte: new Date('2026-12-14T19:00:00Z'),
            lt: new Date('2026-12-16T19:00:00Z'),
          },
        },
      }),
    );
  });
  it('scopes every shop query and assembles order, value, and product metrics', async () => {
    orders.groupBy.mockResolvedValue([{ status: 'pending', _count: 2 }]);
    orders.aggregate.mockResolvedValue({ _sum: { total_minor: 5000 } });
    orders.findMany
      .mockResolvedValueOnce([row, row])
      .mockResolvedValueOnce([
        { id: 'order', order_number: 'FS-000001', total_minor: 5000 },
      ]);
    order_items.groupBy.mockResolvedValue([
      { name: 'Rice', _sum: { quantity: 2, line_total_minor: 5000 } },
    ]);
    const range = new DashboardRangeDto();
    range.from = '2026-12-16';
    range.to = '2026-12-16';
    range.interval = 'day';
    const result = await service.shopDashboard('shop-id', range);
    expect(result).toMatchObject({
      todayOrdersByStatus: [{ status: 'pending', count: 2 }],
      completedOrderValueByCompletionTime: { valueMinor: 5000 },
      ordersOverTime: [{ bucket: '2026-12-16', count: 2 }],
      recentOrders: [
        { id: 'order', orderNumber: 'FS-000001', totalMinor: 5000 },
      ],
      topProducts: [{ name: 'Rice', quantity: 2, valueMinor: 5000 }],
    });
    for (const method of [
      orders.groupBy,
      orders.aggregate,
      orders.findMany,
      order_items.groupBy,
    ]) {
      for (const [args] of method.mock.calls)
        expect(args).toMatchObject({ where: { shop_id: 'shop-id' } });
    }
  });

  it('defaults a missing date range to Karachi today and rejects a reversed range', async () => {
    const result = await service.adminDashboard(new DashboardRangeDto());
    expect(result.range.from).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(result.range.from).toBe(result.range.to);
    const reversed = new DashboardRangeDto();
    reversed.from = '2026-12-17';
    reversed.to = '2026-12-16';
    await expect(service.shopDashboard('shop', reversed)).rejects.toMatchObject(
      { status: 400 },
    );
  });
});
