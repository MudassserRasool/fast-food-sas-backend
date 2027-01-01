import { PrismaClient } from '@prisma/client';
import { DashboardRangeDto } from './dto/dashboard-range.dto';
import { StatsService } from './stats.service';

function setup() {
  const database = {
    orders: {
      findMany: jest.fn().mockResolvedValue([]),
      count: jest.fn().mockResolvedValue(0),
      aggregate: jest.fn().mockResolvedValue({ _sum: { total_minor: null } }),
      groupBy: jest.fn().mockResolvedValue([]),
    },
    shops: {
      findMany: jest.fn().mockResolvedValue([]),
      groupBy: jest.fn().mockResolvedValue([]),
    },
    customers: { count: jest.fn().mockResolvedValue(0) },
    order_items: { groupBy: jest.fn().mockResolvedValue([]) },
  };
  return {
    database,
    service: new StatsService(database as unknown as PrismaClient),
  };
}

describe('StatsService launch branches', () => {
  it('continues trend pagination and sorts equal-count shops by value then name', async () => {
    const { database, service } = setup();
    const firstPage = Array.from({ length: 5000 }, (_, index) => ({
      id: `order-${String(index).padStart(4, '0')}`,
      created_at: new Date('2026-12-15T19:00:00.000Z'),
    }));
    database.orders.findMany
      .mockResolvedValueOnce(firstPage)
      .mockResolvedValueOnce([]);
    database.shops.findMany.mockResolvedValue([
      { id: 'z', name: 'Zeta', _count: { orders: 5 } },
      { id: 'a', name: 'Alpha', _count: { orders: 5 } },
      { id: 'm', name: 'Mu', _count: { orders: 4 } },
      { id: 'x', name: 'Xi', _count: { orders: 4 } },
    ]);
    database.orders.groupBy.mockResolvedValue([
      { shop_id: 'z', _sum: { total_minor: 100 } },
      { shop_id: 'a', _sum: { total_minor: 200 } },
      { shop_id: 'm', _sum: { total_minor: null } },
    ]);

    const input = new DashboardRangeDto();
    input.from = '2026-12-15';
    input.to = '2026-12-15';
    const result = await service.adminDashboard(input);

    expect(database.orders.findMany).toHaveBeenCalledTimes(2);
    expect(database.orders.findMany.mock.calls[1]).toMatchObject([
      { where: { id: { gt: 'order-4999' } } },
    ]);
    expect(result.ordersOverTime).toEqual([
      { date: '2026-12-16', count: 5000 },
    ]);
    expect(result.completedOrderValueByCompletionTime.valueMinor).toBe(0);
    expect(result.topShops).toEqual([
      {
        shopId: 'a',
        shopName: 'Alpha',
        orderCount: 5,
        completedOrderValueMinor: 200,
      },
      {
        shopId: 'z',
        shopName: 'Zeta',
        orderCount: 5,
        completedOrderValueMinor: 100,
      },
      {
        shopId: 'm',
        shopName: 'Mu',
        orderCount: 4,
        completedOrderValueMinor: 0,
      },
      {
        shopId: 'x',
        shopName: 'Xi',
        orderCount: 4,
        completedOrderValueMinor: 0,
      },
    ]);
  });

  it('uses hourly buckets and zero defaults for incomplete product aggregates', async () => {
    const { database, service } = setup();
    database.orders.findMany
      .mockResolvedValueOnce([
        { id: '1', created_at: new Date('2026-12-15T19:12:00.000Z') },
        { id: '2', created_at: new Date('2026-12-15T19:47:00.000Z') },
        { id: '3', created_at: new Date('2026-12-15T20:01:00.000Z') },
      ])
      .mockResolvedValueOnce([]);
    database.order_items.groupBy.mockResolvedValue([
      { name: 'Uncounted', _sum: { quantity: null, line_total_minor: null } },
      { name: 'Partial', _sum: { quantity: 3, line_total_minor: null } },
    ]);

    const input = new DashboardRangeDto();
    input.to = '2026-12-15';
    const result = await service.shopDashboard('shop-1', input);

    expect(result.range).toEqual({
      from: '2026-12-15',
      to: '2026-12-15',
      timezone: 'Asia/Karachi',
    });
    expect(result.ordersOverTime).toEqual([
      { bucket: '2026-12-16T00:00', count: 2 },
      { bucket: '2026-12-16T01:00', count: 1 },
    ]);
    expect(result.completedOrderValueByCompletionTime.valueMinor).toBe(0);
    expect(result.topProducts).toEqual([
      { name: 'Uncounted', quantity: 0, valueMinor: 0 },
      { name: 'Partial', quantity: 3, valueMinor: 0 },
    ]);
  });

  it('mirrors a one-sided date range to the missing endpoint', async () => {
    const { service } = setup();
    const fromOnly = new DashboardRangeDto();
    fromOnly.from = '2026-12-10';
    const toOnly = new DashboardRangeDto();
    toOnly.to = '2026-12-11';

    await expect(service.adminDashboard(fromOnly)).resolves.toMatchObject({
      range: {
        from: '2026-12-10',
        to: '2026-12-10',
      },
    });
    await expect(service.adminDashboard(toOnly)).resolves.toMatchObject({
      range: {
        from: '2026-12-11',
        to: '2026-12-11',
      },
    });
  });
});
