/* eslint-disable @typescript-eslint/no-unsafe-member-access */
import { hash } from 'bcrypt';
import type { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { Server } from 'node:http';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/config/configure-app';
import { openTestDatabase, resetTestDatabase } from './reset-database';

describe('Dashboard statistics HTTP', () => {
  let app: INestApplication;
  let database: DataSource;
  let adminToken: string;
  let shopToken: string;
  const firstShop = '10000000-0000-4000-8000-000000000071';
  const secondShop = '10000000-0000-4000-8000-000000000072';

  beforeAll(async () => {
    app = await NestFactory.create(AppModule, {
      logger: false,
      abortOnError: false,
    });
    configureApp(app);
    await app.init();
    database = await openTestDatabase(true);
    await database.query(
      "INSERT INTO shops (id,slug,name,owner_name,status) VALUES ($1,'stats-one','Stats One','Owner','approved'),($2,'stats-two','Stats Two','Owner','approved')",
      [firstShop, secondShop],
    );
    const password = await hash('fixture-password', 4);
    await database.query(
      `INSERT INTO users (id,email,password_hash,role,shop_id) VALUES
       ('60000000-0000-4000-8000-000000000071','stats-admin@fixture.invalid',$1,'super_admin',NULL),
       ('60000000-0000-4000-8000-000000000072','stats-shop@fixture.invalid',$1,'shopkeeper',$2)`,
      [password, firstShop],
    );
    const logins = await Promise.all([
      request(app.getHttpServer() as Server)
        .post('/api/v1/auth/login')
        .send({
          email: 'stats-admin@fixture.invalid',
          password: 'fixture-password',
        }),
      request(app.getHttpServer() as Server)
        .post('/api/v1/auth/login')
        .send({
          email: 'stats-shop@fixture.invalid',
          password: 'fixture-password',
        }),
    ]);
    adminToken = logins[0].body.data.accessToken as string;
    shopToken = logins[1].body.data.accessToken as string;

    await database.query(
      `INSERT INTO customers (id,shop_id,name,phone_e164,deleted_at) VALUES
       ('70000000-0000-4000-8000-000000000071',$1,'Active One','+923001110071',NULL),
       ('70000000-0000-4000-8000-000000000072',$1,'Active Two','+923001110072',NULL),
       ('70000000-0000-4000-8000-000000000073',$1,'Deleted','+923001110073',now())`,
      [firstShop],
    );
    await database.query(
      `INSERT INTO orders
       (id,shop_id,order_number,customer_name,customer_phone,payment_method,payment_status,status,
        subtotal_minor,total_minor,estimated_minutes_auto,estimated_minutes_effective,completed_at,created_at,rejected_at,rejection_reason)
       VALUES
       ('80000000-0000-4000-8000-000000000071',$1,'FS-071','A','+923001110071','cod','unpaid','done',500,500,10,10,'2026-12-15T19:30:00Z','2026-12-15T18:30:00Z',NULL,NULL),
       ('80000000-0000-4000-8000-000000000072',$1,'FS-072','B','+923001110072','online','confirmed','done',800,800,20,20,'2026-12-16T18:30:00Z','2026-12-15T19:30:00Z',NULL,NULL),
       ('80000000-0000-4000-8000-000000000073',$1,'FS-073','C','+923001110073','cod','unpaid','rejected',900,900,15,15,NULL,'2026-12-16T09:00:00Z','2026-12-16T09:15:00Z','Cancelled'),
       ('80000000-0000-4000-8000-000000000074',$1,'FS-074','D','+923001110074','cod','unpaid','pending',300,300,5,5,NULL,'2026-12-16T10:00:00Z',NULL,NULL),
       ('80000000-0000-4000-8000-000000000075',$2,'FS-075','E','+923001110075','cod','unpaid','done',700,700,10,10,'2026-12-15T20:00:00Z','2026-12-15T20:00:00Z',NULL,NULL)`,
      [firstShop, secondShop],
    );
    await database.query(
      `INSERT INTO order_items (shop_id,order_id,product_id,name,unit_price_minor,quantity,prep_time_minutes,line_total_minor)
       VALUES
       ($1,'80000000-0000-4000-8000-000000000071',NULL,'Rice',250,2,10,500),
       ($1,'80000000-0000-4000-8000-000000000072',NULL,'Rice',800,1,20,800),
       ($1,'80000000-0000-4000-8000-000000000073',NULL,'Pasta',180,5,15,900),
       ($2,'80000000-0000-4000-8000-000000000075',NULL,'Pizza',700,1,10,700)`,
      [firstShop, secondShop],
    );
  });

  afterAll(async () => {
    await resetTestDatabase(database);
    await database.destroy();
    await app.close();
  });

  it('aggregates admin totals and completion value across Karachi calendar days', async () => {
    const response = await request(app.getHttpServer() as Server)
      .get('/api/v1/admin/stats/dashboard?from=2026-12-15&to=2026-12-16')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    expect(response.body.data.totals).toEqual({ orders: 5, customers: 2 });
    expect(
      response.body.data.completedOrderValueByCompletionTime,
    ).toMatchObject({ valueMinor: 2000, from: '2026-12-15', to: '2026-12-16' });
    expect(response.body.data.ordersOverTime).toEqual([
      { date: '2026-12-15', count: 1 },
      { date: '2026-12-16', count: 4 },
    ]);
    expect(response.body.data.shopsByStatus).toEqual([
      { status: 'approved', count: 2 },
    ]);
    expect(response.body.data.topShops[0]).toMatchObject({
      shopId: firstShop,
      completedOrderValueMinor: 1300,
    });
  });

  it('scopes shop statistics and completed product totals to its own tenant', async () => {
    const response = await request(app.getHttpServer() as Server)
      .get(
        '/api/v1/shop/stats/dashboard?from=2026-12-15&to=2026-12-16&interval=day',
      )
      .set('Authorization', `Bearer ${shopToken}`)
      .expect(200);
    expect(
      response.body.data.completedOrderValueByCompletionTime.valueMinor,
    ).toBe(1300);
    expect(response.body.data.ordersOverTime).toEqual([
      { bucket: '2026-12-15', count: 1 },
      { bucket: '2026-12-16', count: 3 },
    ]);
    expect(response.body.data.topProducts).toEqual([
      { name: 'Rice', quantity: 3, valueMinor: 1300 },
    ]);
    expect(response.body.data.recentOrders).toHaveLength(4);
  });

  it('restricts admin metrics and rejects reversed date ranges', async () => {
    await request(app.getHttpServer() as Server)
      .get('/api/v1/admin/stats/dashboard')
      .set('Authorization', `Bearer ${shopToken}`)
      .expect(403);
    await request(app.getHttpServer() as Server)
      .get('/api/v1/shop/stats/dashboard?from=2026-12-17&to=2026-12-16')
      .set('Authorization', `Bearer ${shopToken}`)
      .expect(400);
  });
});
