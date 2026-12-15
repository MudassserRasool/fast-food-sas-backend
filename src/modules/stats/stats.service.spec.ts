import type { DataSource } from 'typeorm';
import { DashboardRangeDto } from './dto/dashboard-range.dto';
import { StatsService } from './stats.service';

describe('StatsService', () => {
  let database: jest.Mocked<DataSource>;
  let service: StatsService;

  beforeEach(() => {
    database = { query: jest.fn() } as unknown as jest.Mocked<DataSource>;
    service = new StatsService(database);
  });

  it('assembles platform counts, completion value, daily trends and top shops', async () => {
    database.query
      .mockResolvedValueOnce([{ status: 'approved', count: 2 }])
      .mockResolvedValueOnce([{ orders: 8, customers: 4 }])
      .mockResolvedValueOnce([{ value_minor: '12000' }])
      .mockResolvedValueOnce([{ date: '2026-12-16', count: 3 }])
      .mockResolvedValueOnce([
        {
          shop_id: 'shop',
          shop_name: 'Shop',
          order_count: 3,
          completed_order_value_minor: '12000',
        },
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
    expect(database.query.mock.calls[2][1]).toEqual([
      '2026-12-15',
      '2026-12-16',
    ]);
  });

  it('scopes every shop query and assembles order, value, and product metrics', async () => {
    database.query
      .mockResolvedValueOnce([{ status: 'pending', count: 2 }])
      .mockResolvedValueOnce([{ value_minor: '5000' }])
      .mockResolvedValueOnce([{ bucket: '2026-12-16', count: 2 }])
      .mockResolvedValueOnce([
        {
          id: 'order',
          order_number: 'FS-000001',
          customer_name: 'Customer',
          status: 'pending',
          payment_status: 'unpaid',
          total_minor: 5000,
          created_at: new Date(),
        },
      ])
      .mockResolvedValueOnce([
        { name: 'Rice', quantity: 2, value_minor: '5000' },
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
    expect(database.query.mock.calls[0][1]).toEqual(['shop-id']);
    expect(database.query.mock.calls[1][1]).toEqual([
      '2026-12-16',
      '2026-12-16',
      'shop-id',
    ]);
    expect(database.query.mock.calls[2][1]).toEqual([
      '2026-12-16',
      '2026-12-16',
      'shop-id',
      'day',
    ]);
  });

  it('defaults a missing date range to Karachi today and rejects a reversed range', async () => {
    database.query
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ value_minor: '0' }])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([]);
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
