/* eslint-disable @typescript-eslint/no-unsafe-member-access */
import { hash } from 'bcrypt';
import type { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { createHash, randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import { databaseOptions } from '../src/core/database/database-options';
import { configureApp } from '../src/config/configure-app';

const launchDatabaseUrl =
  process.env.LAUNCH_E2E_DATABASE_URL ?? process.env.DATABASE_URL;
if (!launchDatabaseUrl) {
  throw new Error(
    'Set TEST_DATABASE_URL through the normal e2e setup or provide LAUNCH_E2E_DATABASE_URL for a dedicated manual run.',
  );
}
const parsedDatabaseUrl = new URL(launchDatabaseUrl);
if (
  parsedDatabaseUrl.protocol !== 'postgres:' &&
  parsedDatabaseUrl.protocol !== 'postgresql:'
) {
  throw new Error('LAUNCH_E2E_DATABASE_URL must be a PostgreSQL URL.');
}
if (
  process.env.LAUNCH_E2E_DATABASE_URL &&
  parsedDatabaseUrl.pathname === '/food_test'
) {
  throw new Error(
    'Launch regressions cannot use food_test because its existing suites reset that database.',
  );
}
process.env.DATABASE_URL = launchDatabaseUrl;

describe('Shop launch order HTTP regressions', () => {
  let app: INestApplication;
  let database: DataSource;
  let firstShopId: string;
  let secondShopId: string;
  let firstProductId: string;
  let secondProductId: string;
  let firstShopToken: string;
  let secondShopToken: string;
  let firstSlug: string;
  let secondSlug: string;

  beforeAll(async () => {
    database = await new DataSource(databaseOptions(process.env)).initialize();
    await database.runMigrations();

    const suffix = randomUUID().replaceAll('-', '').slice(0, 12);
    firstShopId = randomUUID();
    secondShopId = randomUUID();
    firstProductId = randomUUID();
    secondProductId = randomUUID();
    firstSlug = `launch-one-${suffix}`;
    secondSlug = `launch-two-${suffix}`;
    const firstCategoryId = randomUUID();
    const secondCategoryId = randomUUID();
    const firstUserId = randomUUID();
    const secondUserId = randomUUID();
    const firstEmail = `${firstSlug}@fixture.invalid`;
    const secondEmail = `${secondSlug}@fixture.invalid`;

    await database.query(
      "INSERT INTO shops (id,slug,name,owner_name,status) VALUES ($1,$2,'Launch Shop One','Owner','approved'),($3,$4,'Launch Shop Two','Owner','approved')",
      [firstShopId, firstSlug, secondShopId, secondSlug],
    );
    const password = await hash('launch-fixture-password', 4);
    await database.query(
      "INSERT INTO users (id,email,password_hash,role,shop_id) VALUES ($1,$2,$3,'shopkeeper',$4),($5,$6,$3,'shopkeeper',$7)",
      [
        firstUserId,
        firstEmail,
        password,
        firstShopId,
        secondUserId,
        secondEmail,
        secondShopId,
      ],
    );
    await database.query(
      "INSERT INTO categories (id,shop_id,name) VALUES ($1,$2,'Launch catalog'),($3,$4,'Launch catalog')",
      [firstCategoryId, firstShopId, secondCategoryId, secondShopId],
    );
    await database.query(
      "INSERT INTO products (id,shop_id,category_id,name,price_minor,prep_time_minutes) VALUES ($1,$2,$3,'Shop One item',12500,10),($4,$5,$6,'Shop Two item',2900,15)",
      [
        firstProductId,
        firstShopId,
        firstCategoryId,
        secondProductId,
        secondShopId,
        secondCategoryId,
      ],
    );

    app = await NestFactory.create(AppModule, {
      logger: false,
      abortOnError: false,
    });
    configureApp(app);
    await app.init();
    const server = app.getHttpServer() as Server;
    const [firstLogin, secondLogin] = await Promise.all([
      request(server).post('/api/v1/auth/login').send({
        email: firstEmail,
        password: 'launch-fixture-password',
      }),
      request(server).post('/api/v1/auth/login').send({
        email: secondEmail,
        password: 'launch-fixture-password',
      }),
    ]);
    expect(firstLogin.status).toBe(201);
    expect(secondLogin.status).toBe(201);
    firstShopToken = firstLogin.body.data.accessToken as string;
    secondShopToken = secondLogin.body.data.accessToken as string;
  });

  afterAll(async () => {
    await app?.close();
    await database?.destroy();
  });

  it('keeps product checkout, order reads, and transitions inside the owning shop', async () => {
    const server = app.getHttpServer() as Server;
    await request(server)
      .post(`/api/v1/public/shops/${firstSlug}/orders`)
      .set('Idempotency-Key', `launch-cross-shop-${randomUUID()}`)
      .send({
        items: [{ productId: secondProductId, quantity: 1 }],
        paymentMethod: 'cod',
        phone: '03001234567',
        name: 'Launch Regression',
      })
      .expect(409);

    const order = await request(server)
      .post(`/api/v1/public/shops/${firstSlug}/orders`)
      .set('Idempotency-Key', `launch-owned-order-${randomUUID()}`)
      .send({
        items: [{ productId: firstProductId, quantity: 2 }],
        paymentMethod: 'cod',
        phone: '03001234568',
        name: 'Launch Regression',
      })
      .expect(201);
    const orderId = order.body.data.orderId as string;

    await request(server)
      .get(`/api/v1/orders/${orderId}`)
      .set('Authorization', `Bearer ${secondShopToken}`)
      .expect(404);
    await request(server)
      .patch(`/api/v1/orders/${orderId}/status`)
      .set('Authorization', `Bearer ${secondShopToken}`)
      .send({ status: 'in_progress' })
      .expect(404);
    await request(server)
      .get(`/api/v1/orders/${orderId}`)
      .set('Authorization', `Bearer ${firstShopToken}`)
      .expect(200);
  });

  it('preserves the PKR minor-unit total and creates one order for concurrent same-key retries', async () => {
    const server = app.getHttpServer() as Server;
    const key = `launch-idempotency-${randomUUID()}`;
    const payload = {
      items: [{ productId: firstProductId, quantity: 3 }],
      paymentMethod: 'cod',
      phone: '03001234569',
      name: 'Launch Regression',
    };
    const submit = () =>
      request(server)
        .post(`/api/v1/public/shops/${firstSlug}/orders`)
        .set('Idempotency-Key', key)
        .send(payload)
        .expect(201);
    const [first, retry] = await Promise.all([submit(), submit()]);
    expect(first.body.data).toEqual(retry.body.data);
    expect(first.body.data.totalMinor).toBe(37500);

    const keyHash = createHash('sha256')
      .update(firstShopId)
      .update(':')
      .update(key)
      .digest('hex');
    const linkedOrders: { count: number; total_minor: number }[] =
      await database.query(
        'SELECT count(DISTINCT o.id)::int AS count, sum(DISTINCT o.total_minor)::int AS total_minor FROM idempotency_records i JOIN orders o ON o.id=i.order_id AND o.shop_id=i.shop_id WHERE i.shop_id=$1 AND i.key_hash=$2',
        [firstShopId, keyHash],
      );
    expect(linkedOrders[0]).toEqual({ count: 1, total_minor: 37500 });
    const secondShopOrders: { count: number }[] = await database.query(
      'SELECT count(*)::int AS count FROM idempotency_records WHERE shop_id=$1 AND key_hash=$2',
      [secondShopId, keyHash],
    );
    expect(secondShopOrders[0].count).toBe(0);
  });

  it.each(['fast_food', 'kiryana'])(
    'routes accepted %s orders to enabled kitchen only and cancels on rejection',
    async (model) => {
      const server = app.getHttpServer() as Server;
      await database.query(
        'UPDATE shops SET business_model_id=(SELECT id FROM shop_models WHERE key=$1) WHERE id=$2',
        [model, firstShopId],
      );
      const order = await request(server)
        .post('/api/v1/public/shops/' + firstSlug + '/orders')
        .set('Idempotency-Key', randomUUID())
        .send({
          items: [{ productId: firstProductId, quantity: 1 }],
          paymentMethod: 'cod',
          phone: '03001234568',
          name: 'Kitchen check',
        })
        .expect(201);
      const id = order.body.data.orderId as string;
      const transition = (status: string) =>
        request(server)
          .patch('/api/v1/orders/' + id + '/status')
          .auth(firstShopToken, { type: 'bearer' })
          .send({
            status,
            rejectionReason:
              status === 'rejected' ? 'Customer cancelled' : undefined,
          });
      const tickets = () =>
        database.query(
          "SELECT status FROM kitchen_tickets WHERE source_type='online' AND shop_id=$1 AND source_id=$2",
          [firstShopId, id],
        );
      await transition('in_progress').expect(200);
      expect(await tickets()).toEqual(
        model === 'fast_food' ? [{ status: 'new' }] : [],
      );
      await transition('rejected').expect(200);
      expect(await tickets()).toEqual(
        model === 'fast_food' ? [{ status: 'cancelled' }] : [],
      );
    },
  );
});
