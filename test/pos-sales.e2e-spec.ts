/* eslint-disable @typescript-eslint/no-unsafe-member-access */
import { hash } from 'bcrypt';
import type { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/config/configure-app';
import { openTestDatabase } from './reset-database';

describe('POS sales HTTP regression', () => {
  let app: INestApplication;
  let db: DataSource;
  let token: string;
  let shopId: string;
  let productId: string;
  let userId: string;
  let slug: string;
  const server = () => app.getHttpServer() as Server;
  const auth = () => ({ Authorization: `Bearer ${token}` });

  beforeAll(async () => {
    db = await openTestDatabase(true);
    const suffix = randomUUID().slice(0, 8);
    shopId = randomUUID();
    productId = randomUUID();
    userId = randomUUID();
    slug = `pos-e2e-${suffix}`;
    const categoryId = randomUUID();
    await db.query(
      "INSERT INTO shops(id,slug,name,owner_name,status,business_model_id) SELECT $1,$2,'POS E2E','Owner','approved',id FROM shop_models WHERE key='kiryana'",
      [shopId, slug],
    );
    await db.query(
      "INSERT INTO users(id,email,password_hash,role,shop_id) VALUES($1,$2,$3,'shopkeeper',$4)",
      [
        userId,
        `${slug}@fixture.invalid`,
        await hash('pos-fixture-password', 4),
        shopId,
      ],
    );
    await db.query(
      "INSERT INTO categories(id,shop_id,name) VALUES($1,$2,'POS')",
      [categoryId, shopId],
    );
    await db.query(
      "INSERT INTO products(id,shop_id,category_id,name,price_minor,prep_time_minutes) VALUES($1,$2,$3,'POS item',1000,1)",
      [productId, shopId, categoryId],
    );
    await db.query(
      "INSERT INTO inventory_items(shop_id,product_id,barcode,plu,unit,kind,minimum,quick_quantities,online_enabled,pos_enabled,pos_price_minor,cost_mode) VALUES($1,$2,$3,'90001','piece','finished',1,'{1}',true,true,1000,'automatic')",
      [shopId, productId, `pos-${suffix}`],
    );
    app = await NestFactory.create(AppModule, {
      logger: false,
      abortOnError: false,
    });
    configureApp(app);
    await app.init();
    const login = await request(server())
      .post('/api/v1/auth/login')
      .send({
        email: `${slug}@fixture.invalid`,
        password: 'pos-fixture-password',
      })
      .expect(201);
    token = login.body.data.accessToken as string;
    await request(server())
      .post('/api/v1/inventory/movements')
      .set(auth())
      .send({
        productId,
        kind: 'opening',
        quantityDelta: 5,
        valueDeltaMinor: 2500,
        reference: `pos-stock-${randomUUID()}`,
      })
      .expect(201);
  });

  afterAll(async () => {
    await app?.close();
    await db?.destroy();
  });

  it('holds, releases, checks out once on duplicate retry, and preserves sale snapshots', async () => {
    const held = await request(server())
      .post('/api/v1/pos/held-bills')
      .set(auth())
      .set('Idempotency-Key', `hold-${randomUUID()}`)
      .send({ lines: [{ productId, quantity: 2 }] })
      .expect(201);
    const saleId = held.body.data.sale.id as string;
    const reserved = await db.query<Array<{ reserved: number }>>(
      'SELECT reserved::int FROM inventory_items WHERE shop_id=$1 AND product_id=$2',
      [shopId, productId],
    );
    expect(reserved[0].reserved).toBe(2);
    await request(server())
      .post(`/api/v1/pos/held-bills/${saleId}/resume`)
      .set(auth())
      .expect(201);
    const key = `checkout-${randomUUID()}`;
    const body = { tenders: [{ method: 'online', amountMinor: 2000 }] };
    const first = await request(server())
      .post(`/api/v1/pos/held-bills/${saleId}/checkout`)
      .set(auth())
      .set('Idempotency-Key', key)
      .send(body)
      .expect((response) => {
        if (response.status !== 201)
          throw new Error(JSON.stringify(response.body));
      });
    const retry = await request(server())
      .post(`/api/v1/pos/held-bills/${saleId}/checkout`)
      .set(auth())
      .set('Idempotency-Key', key)
      .send(body)
      .expect(201);
    expect(retry.body.data.sale.id).toBe(first.body.data.sale.id);
    const stock = await db.query<Array<{ on_hand: number; reserved: number }>>(
      'SELECT on_hand::int,reserved::int FROM inventory_items WHERE shop_id=$1 AND product_id=$2',
      [shopId, productId],
    );
    expect(stock[0]).toEqual({ on_hand: 3, reserved: 0 });
    const lines = await db.query<Array<{ id: string }>>(
      'SELECT id,product_id,product_name,quantity::int,total_minor::int FROM sale_lines WHERE shop_id=$1 AND sale_id=$2',
      [shopId, saleId],
    );
    expect(lines[0]).toMatchObject({
      product_id: productId,
      product_name: 'POS item',
      quantity: 2,
      total_minor: 2000,
    });
    const returnKey = randomUUID();
    const submitReturn = () =>
      request(server())
        .post(`/api/v1/pos/sales/${saleId}/returns`)
        .set(auth())
        .set('Idempotency-Key', returnKey)
        .send({
          lines: [{ saleLineId: lines[0].id, quantity: 1, restock: true }],
          reason: 'partial regression return',
          refundMethod: 'online',
        })
        .expect(201);
    const returned = await submitReturn();
    const repeated = await submitReturn();
    expect(repeated.body.data.id).toEqual(returned.body.data.id);
    expect(returned.body.data.cashRefundMinor).toBe(1000);
    const afterReturn = await db.query<Array<{ on_hand: number }>>(
      'SELECT on_hand::int FROM inventory_items WHERE shop_id=$1 AND product_id=$2',
      [shopId, productId],
    );
    expect(afterReturn[0].on_hand).toBe(4);
  });

  it('accepts POS credit against an offline Khata profile and records a partial return', async () => {
    const customer = await request(server())
      .post('/api/v1/shop/khata/customers')
      .set(auth())
      .send({
        name: 'Walk-in debtor',
        phone: '+923001112233',
        creditLimitMinor: 10000,
      })
      .expect(201);
    const customerId = customer.body.data.id as string;
    const sold = await request(server())
      .post('/api/v1/pos/sales')
      .set(auth())
      .set('Idempotency-Key', `credit-${randomUUID()}`)
      .send({
        khataCustomerId: customerId,
        lines: [{ productId, quantity: 2 }],
        tenders: [{ method: 'online', amountMinor: 500 }],
      })
      .expect(201);
    const saleId = sold.body.data.sale.id as string;
    const details = await request(server())
      .get(`/api/v1/pos/sales/${saleId}`)
      .set(auth())
      .expect(200);
    const line = details.body.data.lines[0] as { id: string };
    expect(details.body.data.sale.khataCustomerId).toBe(customerId);
    const account = await request(server())
      .get(`/api/v1/shop/khata/customers/${customerId}`)
      .set(auth())
      .expect(200);
    expect(account.body.data.invoices).toEqual([
      expect.objectContaining({
        reference: saleId,
        isPosSale: true,
        dueMinor: 1500,
      }),
    ]);
    await request(server())
      .post(`/api/v1/pos/sales/${saleId}/returns`)
      .set(auth())
      .set('Idempotency-Key', `credit-return-${randomUUID()}`)
      .send({
        lines: [{ saleLineId: line.id, quantity: 1, restock: true }],
        reason: 'partial credit return',
        refundMethod: 'credit',
      })
      .expect(201);
    const balances: unknown = await db.query(
      `SELECT s.outstanding_minor::int AS debt, s.paid_minor::int AS paid,
        c.balance_minor::int AS balance, c.outstanding_minor::int AS outstanding,
        c.advance_minor::int AS advance, r.total_minor::int AS returned
       FROM sales s JOIN khata_customers c ON c.shop_id=s.shop_id AND c.id=s.khata_customer_id
       JOIN sale_returns r ON r.shop_id=s.shop_id AND r.sale_id=s.id
       WHERE s.shop_id=$1 AND s.id=$2`,
      [shopId, saleId],
    );
    expect(balances).toEqual([
      {
        debt: 500,
        paid: 500,
        balance: 500,
        outstanding: 500,
        advance: 0,
        returned: 1000,
      },
    ]);
  });

  it('allows only one channel to claim the last item during simultaneous checkout', async () => {
    const last = randomUUID();
    await db.query(
      `INSERT INTO products(id,shop_id,category_id,name,price_minor,prep_time_minutes)
      SELECT $1,shop_id,category_id,'Last bottle',1000,1 FROM products WHERE id=$2`,
      [last, productId],
    );
    await db.query(
      `INSERT INTO inventory_items(shop_id,product_id,barcode,plu,unit,kind,minimum,quick_quantities,online_enabled,pos_enabled,pos_price_minor,cost_mode)
      VALUES($1,$2,$3,'90002','piece','finished',1,'{1}',true,true,1000,'automatic')`,
      [shopId, last, last],
    );
    await request(server())
      .post('/api/v1/inventory/movements')
      .set(auth())
      .send({
        productId: last,
        kind: 'opening',
        quantityDelta: 1,
        valueDeltaMinor: 500,
        reference: randomUUID(),
      })
      .expect(201);
    const item = { productId: last, quantity: 1 };
    const [web, pos] = await Promise.all([
      request(server())
        .post(`/api/v1/public/shops/${slug}/orders`)
        .set('Idempotency-Key', randomUUID())
        .send({
          items: [item],
          paymentMethod: 'cod',
          phone: '03001234569',
          name: 'Local race fixture',
        }),
      request(server())
        .post('/api/v1/pos/sales')
        .set(auth())
        .set('Idempotency-Key', randomUUID())
        .send({
          lines: [item],
          tenders: [{ method: 'online', amountMinor: 1000 }],
        }),
    ]);
    expect([web.status, pos.status].sort()).toEqual([201, 409]);
    const inventory: unknown = await db.query(
      'SELECT on_hand::int,reserved::int FROM inventory_items WHERE shop_id=$1 AND product_id=$2',
      [shopId, last],
    );
    expect(inventory).toEqual(
      web.status === 201
        ? [{ on_hand: 1, reserved: 1 }]
        : [{ on_hand: 0, reserved: 0 }],
    );
  });
});
