/* eslint-disable @typescript-eslint/no-unsafe-member-access */
import { hash } from 'bcrypt';
import type { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import type { Server } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/config/configure-app';
import { AuthRepository } from '../src/modules/auth/auth.repository';
import { resetTestDatabase } from './reset-database';

describe('Tenant isolation regression matrix', () => {
  let app: INestApplication;
  let database: DataSource;
  let shopAToken: string;
  let shopBToken: string;
  let customerAToken: string;
  let customerBToken: string;
  let storagePath: string;
  let previousStoragePath: string | undefined;
  const shopA = '10000000-0000-4000-8000-000000000081';
  const shopB = '10000000-0000-4000-8000-000000000082';
  const userA = '20000000-0000-4000-8000-000000000081';
  const userB = '20000000-0000-4000-8000-000000000082';
  const categoryA = '30000000-0000-4000-8000-000000000081';
  const categoryB = '30000000-0000-4000-8000-000000000082';
  const productA = '40000000-0000-4000-8000-000000000081';
  const productB = '40000000-0000-4000-8000-000000000082';
  const customerA = '50000000-0000-4000-8000-000000000081';
  const customerB = '50000000-0000-4000-8000-000000000082';

  beforeAll(async () => {
    previousStoragePath = process.env.STORAGE_PATH;
    storagePath = await mkdtemp(join(tmpdir(), 'food-tenant-matrix-'));
    process.env.STORAGE_PATH = storagePath;
    app = await NestFactory.create(AppModule, {
      logger: false,
      abortOnError: false,
    });
    configureApp(app);
    await app.init();
    database = app.get(DataSource);
    await resetTestDatabase(database);
    await database.runMigrations();
    await database.query(
      `INSERT INTO shops (id,slug,name,owner_name,status)
       VALUES ($1,'tenant-matrix-a','Tenant A','Owner A','approved'),
              ($2,'tenant-matrix-b','Tenant B','Owner B','approved')`,
      [shopA, shopB],
    );
    const passwordHash = await hash('tenant-fixture-password', 4);
    await database.query(
      `INSERT INTO users (id,email,password_hash,role,shop_id)
       VALUES ($1,'tenant-a@fixture.invalid',$3,'shopkeeper',$2),
              ($4,'tenant-b@fixture.invalid',$3,'shopkeeper',$5)`,
      [userA, shopA, passwordHash, userB, shopB],
    );
    const authRepository = app.get(AuthRepository);
    const jwt = app.get(JwtService);
    const sessions = await Promise.all(
      [
        [userA, 'tenant-a-refresh'],
        [userB, 'tenant-b-refresh'],
      ].map(([userId, refreshToken]) =>
        authRepository.createSession(
          userId,
          userId,
          refreshToken,
          new Date(Date.now() + 60 * 60 * 1000),
        ),
      ),
    );
    [shopAToken, shopBToken] = await Promise.all(
      sessions.map((session, index) =>
        jwt.signAsync({ sub: index === 0 ? userA : userB, sid: session.id }),
      ),
    );
    await database.query(
      `INSERT INTO categories (id,shop_id,name)
       VALUES ($1,$2,'Tenant A category'),($3,$4,'Tenant B category')`,
      [categoryA, shopA, categoryB, shopB],
    );
    await database.query(
      `INSERT INTO products (id,shop_id,category_id,name,price_minor,prep_time_minutes)
       VALUES ($1,$2,$3,'Tenant A product',12500,20),
              ($4,$5,$6,'Tenant B product',25000,35)`,
      [productA, shopA, categoryA, productB, shopB, categoryB],
    );
    await database.query(
      `INSERT INTO customers (id,shop_id,name,phone_e164)
       VALUES ($1,$2,'Tenant A customer','+923001000001'),
              ($3,$4,'Tenant B customer','+923001000002')`,
      [customerA, shopA, customerB, shopB],
    );
    await database.query(
      `INSERT INTO blocked_numbers (shop_id,phone_e164,reason,blocked_by_user_id)
       VALUES ($1,'+923001000003','Tenant A reason',$2)`,
      [shopA, userA],
    );
  });

  afterAll(async () => {
    await resetTestDatabase(database);
    await app.close();
    if (previousStoragePath === undefined) delete process.env.STORAGE_PATH;
    else process.env.STORAGE_PATH = previousStoragePath;
    await rm(storagePath, { recursive: true, force: true });
  });

  it('keeps panel profiles, categories, products and images within their shop', async () => {
    const server = app.getHttpServer() as Server;
    const profile = await request(server)
      .get('/api/v1/auth/shop/profile')
      .auth(shopBToken, { type: 'bearer' })
      .expect(200);
    expect(profile.body.data.email).toBe('tenant-b@fixture.invalid');
    await request(server)
      .patch('/api/v1/auth/shop/profile')
      .auth(shopBToken, { type: 'bearer' })
      .send({ name: 'Tenant B operator' })
      .expect(200);
    await request(server)
      .patch('/api/v1/auth/shop/profile')
      .auth(shopBToken, { type: 'bearer' })
      .send({ name: 'Tenant B operator', shopId: shopA })
      .expect(403);
    const ownShop = await request(server)
      .get('/api/v1/shops/me')
      .auth(shopBToken, { type: 'bearer' })
      .expect(200);
    expect(ownShop.body.data.id).toBe(shopB);
    await request(server)
      .patch('/api/v1/shops/me')
      .auth(shopBToken, { type: 'bearer' })
      .send({ name: 'Tenant B changed' })
      .expect(200);
    await request(server)
      .patch('/api/v1/shops/me')
      .auth(shopBToken, { type: 'bearer' })
      .send({ name: 'Tenant B changed', shopId: shopA })
      .expect(403);

    const categories = await request(server)
      .get('/api/v1/categories')
      .auth(shopBToken, { type: 'bearer' })
      .expect(200);
    expect(JSON.stringify(categories.body.data)).not.toContain(categoryA);
    await request(server)
      .post('/api/v1/categories')
      .auth(shopBToken, { type: 'bearer' })
      .send({ name: 'Foreign category', shopId: shopA })
      .expect(403);
    await request(server)
      .get(`/api/v1/categories/${categoryA}`)
      .auth(shopBToken, { type: 'bearer' })
      .expect(404);
    await request(server)
      .patch(`/api/v1/categories/${categoryA}`)
      .auth(shopBToken, { type: 'bearer' })
      .send({ name: 'Foreign edit' })
      .expect(404);
    await request(server)
      .delete(`/api/v1/categories/${categoryA}`)
      .auth(shopBToken, { type: 'bearer' })
      .expect(404);

    const products = await request(server)
      .get('/api/v1/products')
      .auth(shopBToken, { type: 'bearer' })
      .expect(200);
    expect(JSON.stringify(products.body.data)).not.toContain(productA);
    await request(server)
      .post('/api/v1/products')
      .auth(shopBToken, { type: 'bearer' })
      .send({
        categoryId: categoryB,
        name: 'Foreign product',
        priceMinor: 100,
        prepTimeMinutes: 5,
        shopId: shopA,
      })
      .expect(403);
    await request(server)
      .get(`/api/v1/products/${productA}`)
      .auth(shopBToken, { type: 'bearer' })
      .expect(404);
    await request(server)
      .patch(`/api/v1/products/${productA}`)
      .auth(shopBToken, { type: 'bearer' })
      .send({ name: 'Foreign edit' })
      .expect(404);
    await request(server)
      .delete(`/api/v1/products/${productA}`)
      .auth(shopBToken, { type: 'bearer' })
      .expect(404);

    const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0]);
    const image = await request(server)
      .post(`/api/v1/products/${productA}/images`)
      .auth(shopAToken, { type: 'bearer' })
      .attach('file', png, { filename: 'a.png', contentType: 'image/png' })
      .expect(201);
    const imageId = image.body.data.id as string;
    await request(server)
      .post(`/api/v1/products/${productA}/images`)
      .auth(shopBToken, { type: 'bearer' })
      .attach('file', png, {
        filename: 'foreign.png',
        contentType: 'image/png',
      })
      .expect(404);
    await request(server)
      .patch(`/api/v1/products/${productA}/images`)
      .auth(shopBToken, { type: 'bearer' })
      .send({ ids: [imageId], mainId: imageId })
      .expect(404);
    await request(server)
      .delete(`/api/v1/products/${productA}/images/${imageId}`)
      .auth(shopBToken, { type: 'bearer' })
      .expect(404);
    await request(server)
      .get(`/api/v1/menu/tenant-b/products/${productA}/images/${imageId}`)
      .expect(404);
  });

  it('keeps imports, blocked numbers, customer lists and OTP reveals scoped', async () => {
    const server = app.getHttpServer() as Server;
    const batch = await request(server)
      .post('/api/v1/product-import')
      .auth(shopAToken, { type: 'bearer' })
      .expect(201);
    const batchId = batch.body.data.id as string;
    await request(server)
      .get(`/api/v1/product-import/${batchId}`)
      .auth(shopBToken, { type: 'bearer' })
      .expect(404);
    await request(server)
      .post(`/api/v1/product-import/${batchId}/files/csv`)
      .auth(shopBToken, { type: 'bearer' })
      .attach('file', Buffer.from('name,price\nBurger,100'), 'foreign.csv')
      .expect(404);
    await request(server)
      .post(`/api/v1/product-import/${batchId}/files/zip`)
      .auth(shopBToken, { type: 'bearer' })
      .attach('file', Buffer.from('foreign archive'), 'foreign.zip')
      .expect(404);
    await request(server)
      .post(`/api/v1/product-import/${batchId}/validate`)
      .auth(shopBToken, { type: 'bearer' })
      .expect(404);
    await request(server)
      .post(`/api/v1/product-import/${batchId}/commit`)
      .auth(shopBToken, { type: 'bearer' })
      .expect(404);

    const blocked = await request(server)
      .get('/api/v1/blocked-numbers')
      .auth(shopBToken, { type: 'bearer' })
      .expect(200);
    expect(JSON.stringify(blocked.body.data)).not.toContain('+923001000003');
    await request(server)
      .post('/api/v1/blocked-numbers')
      .auth(shopBToken, { type: 'bearer' })
      .send({
        phone: '+923001000009',
        reason: 'Invalid tenant claim',
        shopId: shopA,
      })
      .expect(403);
    await request(server)
      .delete('/api/v1/blocked-numbers/%2B923001000003')
      .auth(shopBToken, { type: 'bearer' })
      .expect(200);
    const foreignBlock: { count: number }[] = await database.query(
      `SELECT count(*)::int AS count FROM blocked_numbers
       WHERE shop_id=$1 AND phone_e164='+923001000003'`,
      [shopA],
    );
    expect(foreignBlock[0].count).toBe(1);

    const customers = await request(server)
      .get('/api/v1/shop/customers')
      .auth(shopBToken, { type: 'bearer' })
      .expect(200);
    expect(JSON.stringify(customers.body.data)).not.toContain(customerA);
    expect(JSON.stringify(customers.body.data)).toContain(customerB);

    const issued = await request(server)
      .post('/api/v1/public/shops/tenant-matrix-a/otp/request')
      .send({ phone: '03001000004' })
      .expect(201);
    const otpRequestId = issued.body.data.requestId as string;
    const pending = await request(server)
      .get('/api/v1/shop/otp-requests')
      .auth(shopBToken, { type: 'bearer' })
      .expect(200);
    expect(JSON.stringify(pending.body.data)).not.toContain(otpRequestId);
    await request(server)
      .get(`/api/v1/shop/otp-requests/${otpRequestId}/reveal`)
      .auth(shopBToken, { type: 'bearer' })
      .expect(404);
    const issuedForB = await request(server)
      .post('/api/v1/public/shops/tenant-matrix-b/otp/request')
      .send({ phone: '03001000006' })
      .expect(201);
    const otpRequestB = issuedForB.body.data.requestId as string;
    const codeForA = await request(server)
      .get(`/api/v1/shop/otp-requests/${otpRequestId}/reveal`)
      .auth(shopAToken, { type: 'bearer' })
      .expect(200);
    const codeForB = await request(server)
      .get(`/api/v1/shop/otp-requests/${otpRequestB}/reveal`)
      .auth(shopBToken, { type: 'bearer' })
      .expect(200);
    const otpCodeA = String(codeForA.body.data.code);
    const otpCodeB = String(codeForB.body.data.code);
    await request(server)
      .post('/api/v1/public/shops/tenant-matrix-b/otp/verify')
      .send({ phone: '03001000004', code: otpCodeA })
      .expect(400);
    const customerASession = await request(server)
      .post('/api/v1/public/shops/tenant-matrix-a/otp/verify')
      .send({ phone: '03001000004', code: otpCodeA })
      .expect(201);
    customerAToken = customerASession.body.data.accessToken as string;
    const customerBSession = await request(server)
      .post('/api/v1/public/shops/tenant-matrix-b/otp/verify')
      .send({ phone: '03001000006', code: otpCodeB })
      .expect(201);
    customerBToken = customerBSession.body.data.accessToken as string;
    const customerProfile = await request(server)
      .get(`/api/v1/customers/me?shopId=${shopA}`)
      .auth(customerBToken, { type: 'bearer' })
      .expect(200);
    expect(customerProfile.body.data.phoneE164).toBe('+923001000006');
  });

  it('denies shopkeepers access to platform-wide management endpoints', async () => {
    const server = app.getHttpServer() as Server;
    const restricted = [
      request(server).get('/api/v1/auth/admin/session'),
      request(server).get('/api/v1/admin/settings'),
      request(server)
        .patch('/api/v1/admin/settings')
        .send({ twilioReady: true }),
      request(server).post('/api/v1/shops').send({ name: 'Unauthorized' }),
      request(server).get('/api/v1/shops'),
      request(server)
        .patch(`/api/v1/shops/${shopA}`)
        .send({ name: 'Unauthorized' }),
      request(server)
        .post(`/api/v1/shops/${shopA}/status`)
        .send({ action: 'suspend', reason: 'Unauthorized' }),
      request(server).get('/api/v1/admin/stats/dashboard'),
      request(server).post('/api/v1/tones').send({ name: 'Unauthorized' }),
      request(server)
        .patch('/api/v1/tones/60000000-0000-4000-8000-000000000081')
        .send({ name: 'Unauthorized' }),
      request(server).delete(
        '/api/v1/tones/60000000-0000-4000-8000-000000000081',
      ),
    ];
    for (const operation of restricted) {
      await operation.auth(shopBToken, { type: 'bearer' }).expect(403);
    }
  });

  it('keeps checkout orders, lifecycle operations and receipts within their shop', async () => {
    const server = app.getHttpServer() as Server;
    await request(server)
      .post('/api/v1/public/shops/tenant-matrix-a/orders')
      .auth(customerBToken, { type: 'bearer' })
      .set('Idempotency-Key', 'tenant-matrix-wrong-customer-001')
      .send({
        items: [{ productId: productA, quantity: 1 }],
        paymentMethod: 'cod',
      })
      .expect(403);
    const created = await request(server)
      .post('/api/v1/public/shops/tenant-matrix-a/orders')
      .auth(customerAToken, { type: 'bearer' })
      .set('Idempotency-Key', 'tenant-matrix-order-0001')
      .send({
        items: [{ productId: productA, quantity: 1 }],
        paymentMethod: 'cod',
      })
      .expect(201);
    const orderId = created.body.data.orderId as string;
    const ownShopOrder = await request(server)
      .post('/api/v1/public/shops/tenant-matrix-b/orders')
      .auth(customerBToken, { type: 'bearer' })
      .set('Idempotency-Key', 'tenant-matrix-order-0002')
      .send({
        items: [{ productId: productB, quantity: 1 }],
        paymentMethod: 'cod',
      })
      .expect(201);
    const ownShopOrderId = ownShopOrder.body.data.orderId as string;
    await request(server)
      .patch(`/api/v1/orders/${orderId}/status`)
      .auth(shopAToken, { type: 'bearer' })
      .send({ status: 'in_progress' })
      .expect(200);
    await request(server)
      .patch(`/api/v1/orders/${orderId}/status`)
      .auth(shopAToken, { type: 'bearer' })
      .send({ status: 'done' })
      .expect(200);

    const orders = await request(server)
      .get('/api/v1/orders')
      .auth(shopBToken, { type: 'bearer' })
      .expect(200);
    expect(JSON.stringify(orders.body.data)).not.toContain(orderId);
    const foreignOperations = [
      request(server).get(`/api/v1/orders/${orderId}`),
      request(server)
        .patch(`/api/v1/orders/${orderId}/status`)
        .send({ status: 'in_progress' }),
      request(server)
        .patch(`/api/v1/orders/${orderId}/estimate`)
        .send({ minutes: 30 }),
      request(server).post(`/api/v1/orders/${orderId}/estimate/reset`),
      request(server)
        .patch(`/api/v1/orders/${orderId}/payment`)
        .send({ action: 'confirm' }),
      request(server).post(`/api/v1/orders/${orderId}/guest-access/revoke`),
    ];
    for (const operation of foreignOperations) {
      await operation.auth(shopBToken, { type: 'bearer' }).expect(404);
    }

    await request(server)
      .post(`/api/v1/orders/${orderId}/receipt`)
      .auth(shopAToken, { type: 'bearer' })
      .expect(201);
    const foreignReceiptOperations = [
      ['generate', request(server).post(`/api/v1/orders/${orderId}/receipt`)],
      ['metadata', request(server).get(`/api/v1/orders/${orderId}/receipt`)],
      [
        'regenerate',
        request(server).post(`/api/v1/orders/${orderId}/receipt/regenerate`),
      ],
      [
        'reissue',
        request(server).post(`/api/v1/orders/${orderId}/receipt/reissue`),
      ],
      ['revoke', request(server).delete(`/api/v1/orders/${orderId}/receipt`)],
    ] as const;
    for (const [operationName, operation] of foreignReceiptOperations) {
      const response = await operation.auth(shopBToken, { type: 'bearer' });
      if (operationName === 'revoke' && response.status === 200) {
        const ownedReceipt: { revoked_at: Date | null }[] =
          await database.query(
            'SELECT revoked_at FROM receipts WHERE shop_id=$1 AND order_id=$2',
            [shopA, orderId],
          );
        expect(ownedReceipt[0].revoked_at).toBeNull();
      } else {
        expect(response.status).toBe(404);
      }
    }

    await request(server)
      .get(`/api/v1/customers/me/orders?shopId=${shopA}`)
      .auth(customerBToken, { type: 'bearer' })
      .expect(400);
    const customerHistory = await request(server)
      .get('/api/v1/customers/me/orders')
      .auth(customerBToken, { type: 'bearer' })
      .expect(200);
    expect(JSON.stringify(customerHistory.body.data)).toContain(ownShopOrderId);
    expect(JSON.stringify(customerHistory.body.data)).not.toContain(orderId);

    const dashboard = await request(server)
      .get('/api/v1/shop/stats/dashboard')
      .auth(shopBToken, { type: 'bearer' })
      .expect(200);
    expect(JSON.stringify(dashboard.body.data)).not.toContain(orderId);
  });
});
