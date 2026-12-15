import { BadRequestException, Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { DashboardRangeDto } from './dto/dashboard-range.dto';

interface DashboardRange {
  from: string;
  to: string;
  interval: 'hour' | 'day';
}

const RANGE_FILTER = (column: string) =>
  `${column} >= ($1::date::timestamp AT TIME ZONE 'Asia/Karachi')
  AND ${column} < (($2::date + 1)::timestamp AT TIME ZONE 'Asia/Karachi')`;

@Injectable()
export class StatsService {
  constructor(private readonly database: DataSource) {}

  async adminDashboard(input: DashboardRangeDto) {
    const range = this.range(input);
    const [shopStatuses, totals, completedValue, ordersOverTime, topShops] =
      await Promise.all([
        this.database.query<{ status: string; count: number }[]>(
          `SELECT status,count(*)::int AS count FROM shops WHERE deleted_at IS NULL GROUP BY status ORDER BY status`,
        ),
        this.database.query<{ orders: number; customers: number }[]>(
          `SELECT
             (SELECT count(*)::int FROM orders) AS orders,
             (SELECT count(*)::int FROM customers WHERE deleted_at IS NULL) AS customers`,
        ),
        this.database.query<{ value_minor: string }[]>(
          `SELECT COALESCE(sum(total_minor),0)::text AS value_minor FROM orders
           WHERE status='done' AND ${RANGE_FILTER('completed_at')}`,
          [range.from, range.to],
        ),
        this.database.query<{ date: string; count: number }[]>(
          `SELECT to_char(created_at AT TIME ZONE 'Asia/Karachi','YYYY-MM-DD') AS date,
                  count(*)::int AS count
           FROM orders WHERE ${RANGE_FILTER('created_at')}
           GROUP BY date ORDER BY date`,
          [range.from, range.to],
        ),
        this.database.query<
          {
            shop_id: string;
            shop_name: string;
            order_count: number;
            completed_order_value_minor: string;
          }[]
        >(
          `SELECT s.id AS shop_id,s.name AS shop_name,count(o.id)::int AS order_count,
                  COALESCE(sum(o.total_minor) FILTER (WHERE o.status='done'),0)::text AS completed_order_value_minor
           FROM shops s LEFT JOIN orders o ON o.shop_id=s.id
           WHERE s.deleted_at IS NULL
           GROUP BY s.id,s.name ORDER BY order_count DESC,
             COALESCE(sum(o.total_minor) FILTER (WHERE o.status='done'),0) DESC,s.name
           LIMIT 10`,
        ),
      ]);
    const value = Number(completedValue[0]?.value_minor ?? 0);
    return {
      range: this.rangeView(range),
      shopsByStatus: shopStatuses,
      totals: {
        orders: totals[0]?.orders ?? 0,
        customers: totals[0]?.customers ?? 0,
      },
      completedOrderValueByCompletionTime: {
        valueMinor: value,
        from: range.from,
        to: range.to,
      },
      ordersOverTime,
      topShops: topShops.map((shop) => ({
        shopId: shop.shop_id,
        shopName: shop.shop_name,
        orderCount: shop.order_count,
        completedOrderValueMinor: Number(shop.completed_order_value_minor),
      })),
    };
  }

  async shopDashboard(shopId: string, input: DashboardRangeDto) {
    const range = this.range(input);
    const [
      todayStatuses,
      completedValue,
      ordersOverTime,
      recentOrders,
      topProducts,
    ] = await Promise.all([
      this.database.query<{ status: string; count: number }[]>(
        `SELECT status,count(*)::int AS count FROM orders
           WHERE shop_id=$1 AND created_at >= (date_trunc('day',now() AT TIME ZONE 'Asia/Karachi') AT TIME ZONE 'Asia/Karachi')
             AND created_at < ((date_trunc('day',now() AT TIME ZONE 'Asia/Karachi') + interval '1 day') AT TIME ZONE 'Asia/Karachi')
           GROUP BY status ORDER BY status`,
        [shopId],
      ),
      this.database.query<{ value_minor: string }[]>(
        `SELECT COALESCE(sum(total_minor),0)::text AS value_minor FROM orders
           WHERE shop_id=$3 AND status='done' AND ${RANGE_FILTER('completed_at')}`,
        [range.from, range.to, shopId],
      ),
      this.database.query<{ bucket: string; count: number }[]>(
        `SELECT to_char(created_at AT TIME ZONE 'Asia/Karachi',
                    CASE WHEN $4='hour' THEN 'YYYY-MM-DD"T"HH24:00' ELSE 'YYYY-MM-DD' END) AS bucket,
                  count(*)::int AS count
           FROM orders WHERE shop_id=$3 AND ${RANGE_FILTER('created_at')}
           GROUP BY bucket ORDER BY bucket`,
        [range.from, range.to, shopId, range.interval],
      ),
      this.database.query<
        {
          id: string;
          order_number: string;
          customer_name: string;
          status: string;
          payment_status: string;
          total_minor: number;
          created_at: Date;
        }[]
      >(
        `SELECT id,order_number,customer_name,status,payment_status,total_minor,created_at
           FROM orders WHERE shop_id=$1 ORDER BY created_at DESC,id DESC LIMIT 10`,
        [shopId],
      ),
      this.database.query<
        { name: string; quantity: number; value_minor: string }[]
      >(
        `SELECT oi.name,sum(oi.quantity)::int AS quantity,sum(oi.line_total_minor)::text AS value_minor
           FROM order_items oi JOIN orders o ON o.id=oi.order_id AND o.shop_id=oi.shop_id
           WHERE oi.shop_id=$3 AND o.status='done' AND ${RANGE_FILTER('o.completed_at')}
           GROUP BY oi.name ORDER BY quantity DESC,sum(oi.line_total_minor) DESC,oi.name LIMIT 10`,
        [range.from, range.to, shopId],
      ),
    ]);
    return {
      range: this.rangeView(range),
      todayOrdersByStatus: todayStatuses,
      completedOrderValueByCompletionTime: {
        valueMinor: Number(completedValue[0]?.value_minor ?? 0),
        from: range.from,
        to: range.to,
      },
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
        quantity: product.quantity,
        valueMinor: Number(product.value_minor),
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
