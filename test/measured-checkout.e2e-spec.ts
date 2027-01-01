/* eslint-disable @typescript-eslint/no-unsafe-member-access */
import { hash } from 'bcrypt';
import type { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import { databaseOptions } from '../src/core/database/database-options';
import { configureApp } from '../src/config/configure-app';
import { CustomerService } from '../src/modules/customer/customer.service';

describe('Measured online checkout HTTP', () => {
  let app: INestApplication;
  let db: DataSource;
  let token: string;
  let shopId: string;
  let productId: string;
  let slug: string;
  let userId: string;
  let customerId: string;
  let customerToken: string;
  const server = () => app.getHttpServer() as Server;

  beforeAll(async () => {
    db = await new DataSource(databaseOptions(process.env)).initialize();
    await db.runMigrations();
    const suffix = randomUUID().slice(0, 8);
    shopId = randomUUID();
    productId = randomUUID();
    userId = randomUUID();
    slug = `measure-${suffix}`;
    customerId = randomUUID();
    const categoryId = randomUUID();
    await db.query(
      "INSERT INTO shops(id,slug,name,owner_name,status,business_model_id) SELECT $1,$2,'Measured Shop','Owner','approved',id FROM shop_models WHERE key='kiryana'",
      [shopId, slug],
    );
    await db.query(
      "INSERT INTO users(id,email,password_hash,role,shop_id) VALUES($1,$2,$3,'shopkeeper',$4)",
      [
        userId,
        `${slug}@fixture.invalid`,
        await hash('measured-fixture-password', 4),
        shopId,
      ],
    );
    await db.query(
      "INSERT INTO categories(id,shop_id,name) VALUES($1,$2,'Measured')",
      [categoryId, shopId],
    );
    await db.query(
      "INSERT INTO products(id,shop_id,category_id,name,price_minor,prep_time_minutes) VALUES($1,$2,$3,'Rice',16000,1)",
      [productId, shopId, categoryId],
    );
    await db.query(
      "INSERT INTO inventory_items(shop_id,product_id,barcode,plu,unit,kind,minimum,quick_quantities,online_enabled,pos_enabled,pos_price_minor,cost_mode) VALUES($1,$2,'measure-barcode','54321','kg','finished',100,'{250,500,1000}',true,true,16000,'automatic')",
      [shopId, productId],
    );
    const customerSessionId = randomUUID();
    await db.query(
      "INSERT INTO customers(id,shop_id,name,phone_e164) VALUES($1,$2,'Cart Buyer','+923001234567')",
      [customerId, shopId],
    );
    await db.query(
      "INSERT INTO customer_sessions(id,shop_id,customer_id,expires_at) VALUES($1,$2,$3,now()+interval '1 day')",
      [customerSessionId, shopId, customerId],
    );
    app = await NestFactory.create(AppModule, {
      logger: false,
      abortOnError: false,
    });
    configureApp(app);
    await app.init();
    const jwt = await app
      .get(CustomerService)
      .token({ customerId, sessionId: customerSessionId, shopId });
    customerToken = jwt.accessToken;
    const login = await request(server())
      .post('/api/v1/auth/login')
      .send({
        email: `${slug}@fixture.invalid`,
        password: 'measured-fixture-password',
      })
      .expect(201);
    token = login.body.data.accessToken as string;
  });

  afterAll(async () => {
    await app?.close();
    await db?.destroy();
  });

  it('accepts budget pricing, enforces measured minimum/availability, reserves and reports only completed value', async () => {
    const auth = { Authorization: `Bearer ${token}` };
    await request(server())
      .post('/api/v1/inventory/movements')
      .set(auth)
      .send({
        productId,
        kind: 'opening',
        quantityDelta: 10000,
        valueDeltaMinor: 160000,
        reference: `stock-${randomUUID()}`,
      })
      .expect(201);
    await request(server())
      .post('/api/v1/customers/me/cart')
      .set('Authorization', `Bearer ${customerToken}`)
      .send({
        items: [
          {
            productId,
            quantity: 312,
            amountMinor: 5000,
            unit: 'kg',
            minimum: 100,
            name: 'Stale item name',
            unitPrice: 1,
          },
        ],
      })
      .expect(201);
    const saved = await request(server())
      .get('/api/v1/customers/me/cart')
      .set('Authorization', `Bearer ${customerToken}`)
      .expect(200);
    expect(saved.body.data[0]).toMatchObject({
      productId,
      quantity: 312,
      amountMinor: 5000,
      unit: 'kg',
      name: 'Rice',
      unitPrice: 160,
    });
    await request(server())
      .post(`/api/v1/public/shops/${slug}/orders`)
      .set('Idempotency-Key', `below-min-${randomUUID()}`)
      .send({
        items: [{ productId, quantity: 99 }],
        paymentMethod: 'cod',
        phone: '03001234567',
        name: 'Measured Buyer',
      })
      .expect(400);

    const created = await request(server())
      .post(`/api/v1/public/shops/${slug}/orders`)
      .set('Idempotency-Key', `measured-${randomUUID()}`)
      .send({
        items: [{ productId, quantity: 312, amountMinor: 5000 }],
        paymentMethod: 'cod',
        phone: '03001234568',
        name: 'Measured Buyer',
      })
      .expect(201);
    expect(created.body.data.totalMinor).toBe(5000);
    const orderId = created.body.data.orderId as string;
    const reserved = await db.query<{ reserved: number }[]>(
      'SELECT reserved::int FROM inventory_items WHERE shop_id=$1 AND product_id=$2',
      [shopId, productId],
    );
    expect(reserved[0].reserved).toBe(312);
    await request(server())
      .patch(`/api/v1/orders/${orderId}/status`)
      .set(auth)
      .send({ status: 'in_progress' })
      .expect(200);
    await request(server())
      .patch(`/api/v1/orders/${orderId}/status`)
      .set(auth)
      .send({ status: 'done' })
      .expect(200);
    const fullWeight = await request(server())
      .post(`/api/v1/public/shops/${slug}/orders`)
      .set('Idempotency-Key', `five-kg-${randomUUID()}`)
      .send({
        items: [{ productId, quantity: 5000 }],
        paymentMethod: 'cod',
        phone: '03001234569',
        name: 'Measured Buyer',
      })
      .expect(201);
    expect(fullWeight.body.data.totalMinor).toBe(80000);
    await request(server())
      .patch(`/api/v1/orders/${fullWeight.body.data.orderId}/status`)
      .set(auth)
      .send({ status: 'in_progress' })
      .expect(200);
    await request(server())
      .patch(`/api/v1/orders/${fullWeight.body.data.orderId}/status`)
      .set(auth)
      .send({ status: 'done' })
      .expect(200);
    const row = await db.query<{ on_hand: number; reserved: number }[]>(
      'SELECT on_hand::int,reserved::int FROM inventory_items WHERE shop_id=$1 AND product_id=$2',
      [shopId, productId],
    );
    expect(row[0]).toEqual({ on_hand: 4688, reserved: 0 });
    const date = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Karachi',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());
    const stats = await request(server())
      .get(`/api/v1/shop/stats/dashboard?from=${date}&to=${date}&interval=day`)
      .set(auth)
      .expect(200);
    expect(stats.body.data.completedOrderValueByCompletionTime.valueMinor).toBe(
      85000,
    );
  });
});
