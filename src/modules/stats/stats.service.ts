import { BadRequestException, Injectable } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { DashboardRangeDto } from './dto/dashboard-range.dto';

interface DashboardRange {
  from: string;
  to: string;
  interval: 'hour' | 'day';
}

function bounds({ from, to }: Pick<DashboardRange, 'from' | 'to'>) {
  const gte = new Date(from + 'T00:00:00+05:00');
  const lt = new Date(to + 'T00:00:00+05:00');
  lt.setUTCDate(lt.getUTCDate() + 1);
  return { gte, lt };
}

@Injectable()
export class StatsService {
  constructor(private readonly database: PrismaClient) {}

  private async trend(range: DashboardRange, shop_id?: string) {
    const counts = new Map<string, number>();
    const hourly = shop_id && range.interval === 'hour';
    let cursor: string | undefined;
    for (;;) {
      const rows: { id: string; created_at: Date }[] =
        await this.database.orders.findMany({
          where: {
            shop_id,
            created_at: bounds(range),
            id: cursor ? { gt: cursor } : undefined,
          },
          select: { id: true, created_at: true },
          orderBy: { id: 'asc' },
          take: 5000,
        });
      for (const row of rows) {
        const local = new Date(
          row.created_at.getTime() + 5 * 3600000,
        ).toISOString();
        const key = hourly ? local.slice(0, 13) + ':00' : local.slice(0, 10);
        counts.set(key, (counts.get(key) ?? 0) + 1);
      }
      if (rows.length < 5000) break;
      cursor = rows[rows.length - 1].id;
    }
    return Array.from(counts, ([bucket, count]) => ({ bucket, count })).sort(
      (a, b) => a.bucket.localeCompare(b.bucket),
    );
  }

  private async completed(range: DashboardRange, shop_id?: string) {
    const result = await this.database.orders.aggregate({
      where: { shop_id, status: 'done', completed_at: bounds(range) },
      _sum: { total_minor: true },
    });
    return {
      valueMinor: result._sum.total_minor ?? 0,
      from: range.from,
      to: range.to,
    };
  }

  async adminDashboard(input: DashboardRangeDto) {
    const range = this.range(input);
    const [
      statuses,
      orders,
      customers,
      completedOrderValueByCompletionTime,
      trend,
      shops,
      values,
    ] = await Promise.all([
      this.database.shops.groupBy({
        by: ['status'],
        where: { deletedAt: null },
        _count: true,
        orderBy: { status: 'asc' },
      }),
      this.database.orders.count(),
      this.database.customers.count({ where: { deletedAt: null } }),
      this.completed(range),
      this.trend(range),
      this.database.shops.findMany({
        where: { deletedAt: null },
        select: { id: true, name: true, _count: { select: { orders: true } } },
      }),
      this.database.orders.groupBy({
        by: ['shop_id'],
        where: { status: 'done' },
        _sum: { total_minor: true },
      }),
    ]);
    const totals = new Map(
      values.map((row) => [row.shop_id, row._sum.total_minor ?? 0]),
    );
    const topShops = shops
      .map((shop) => ({
        shopId: shop.id,
        shopName: shop.name,
        orderCount: shop._count.orders,
        completedOrderValueMinor: totals.get(shop.id) ?? 0,
      }))
      .sort(
        (a, b) =>
          b.orderCount - a.orderCount ||
          b.completedOrderValueMinor - a.completedOrderValueMinor ||
          a.shopName.localeCompare(b.shopName),
      )
      .slice(0, 10);
    return {
      range: this.rangeView(range),
      shopsByStatus: statuses.map(({ status, _count }) => ({
        status,
        count: _count,
      })),
      totals: { orders, customers },
      completedOrderValueByCompletionTime,
      ordersOverTime: trend.map(({ bucket, count }) => ({
        date: bucket,
        count,
      })),
      topShops,
    };
  }

  async shopDashboard(shopId: string, input: DashboardRangeDto) {
    const range = this.range(input);
    const shop = { shop_id: shopId };
    const [
      statuses,
      completedOrderValueByCompletionTime,
      ordersOverTime,
      recentOrders,
      topProducts,
    ] = await Promise.all([
      this.database.orders.groupBy({
        by: ['status'],
        where: {
          ...shop,
          created_at: bounds(this.range(new DashboardRangeDto())),
        },
        _count: true,
        orderBy: { status: 'asc' },
      }),
      this.completed(range, shopId),
      this.trend(range, shopId),
      this.database.orders.findMany({
        where: shop,
        orderBy: [{ created_at: 'desc' }, { id: 'desc' }],
        take: 10,
        select: {
          id: true,
          order_number: true,
          customer_name: true,
          status: true,
          payment_status: true,
          total_minor: true,
          created_at: true,
        },
      }),
      this.database.order_items.groupBy({
        by: ['name'],
        where: {
          ...shop,
          orders: { status: 'done', completed_at: bounds(range) },
        },
        _sum: { quantity: true, line_total_minor: true },
        orderBy: [
          { _sum: { quantity: 'desc' } },
          { _sum: { line_total_minor: 'desc' } },
          { name: 'asc' },
        ],
        take: 10,
      }),
    ]);
    return {
      range: this.rangeView(range),
      todayOrdersByStatus: statuses.map(({ status, _count }) => ({
        status,
        count: _count,
      })),
      completedOrderValueByCompletionTime,
      ordersOverTime,
      recentOrders: recentOrders.map((order) => ({
        id: order.id,
        orderNumber: order.order_number,
        customerName: order.customer_name,
        status: order.status,
        paymentStatus: order.payment_status,
        totalMinor: order.total_minor,
        createdAt: order.created_at,
      })),
      topProducts: topProducts.map((product) => ({
        name: product.name,
        quantity: product._sum.quantity ?? 0,
        valueMinor: product._sum.line_total_minor ?? 0,
      })),
    };
  }

  private range(input: DashboardRangeDto): DashboardRange {
    const today = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Karachi',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());
    const from = input.from ?? input.to ?? today;
    const to = input.to ?? input.from ?? today;
    if (from > to)
      throw new BadRequestException('from must be on or before to');
    return { from, to, interval: input.interval ?? 'hour' };
  }

  private rangeView(range: DashboardRange) {
    return { from: range.from, to: range.to, timezone: 'Asia/Karachi' };
  }
}
