/* eslint-disable @typescript-eslint/no-unsafe-member-access */
import { hash } from 'bcrypt';
import type { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { Server } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Readable } from 'node:stream';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/config/configure-app';
import { resetTestDatabase } from './reset-database';

function parsePdf(
  response: Readable,
  callback: (error: Error | null, body?: Buffer) => void,
) {
  const chunks: Buffer[] = [];
  response.on('data', (chunk: Buffer) => chunks.push(Buffer.from(chunk)));
  response.on('end', () => callback(null, Buffer.concat(chunks)));
  response.on('error', callback);
}

describe('Orders HTTP', () => {
  let app: INestApplication;
  let database: DataSource;
  let firstShopToken: string;
  let secondShopToken: string;
  let storagePath: string;
  let previousStoragePath: string | undefined;
  const firstShop = '10000000-0000-4000-8000-000000000021';
  const secondShop = '10000000-0000-4000-8000-000000000022';
  const firstProduct = '20000000-0000-4000-8000-000000000021';
  const secondProduct = '20000000-0000-4000-8000-000000000022';

  beforeAll(async () => {
    previousStoragePath = process.env.STORAGE_PATH;
    storagePath = await mkdtemp(join(tmpdir(), 'food-saas-order-proof-'));
    process.env.STORAGE_PATH = storagePath;
    app = await NestFactory.create(AppModule, {
      logger: false,
      abortOnError: false,
    });
    configureApp(app);
    await app.init();
    database = app.get(DataSource);
    await database.runMigrations();
    await database.query(
      "INSERT INTO shops (id,slug,name,owner_name,status,whatsapp_number) VALUES ($1,'orders-one','Orders One','Owner','approved','+923001234567'),($2,'orders-two','Orders Two','Owner','approved','+923009876543')",
      [firstShop, secondShop],
    );
    const password = await hash('fixture-password', 4);
    await database.query(
      "INSERT INTO users (id,email,password_hash,role,shop_id) VALUES ('60000000-0000-4000-8000-000000000021','orders-one@fixture.invalid',$1,'shopkeeper',$2),('60000000-0000-4000-8000-000000000022','orders-two@fixture.invalid',$1,'shopkeeper',$3)",
      [password, firstShop, secondShop],
    );
    const logins = await Promise.all([
      request(app.getHttpServer() as Server)
        .post('/api/v1/auth/login')
        .send({
          email: 'orders-one@fixture.invalid',
          password: 'fixture-password',
        }),
      request(app.getHttpServer() as Server)
        .post('/api/v1/auth/login')
        .send({
          email: 'orders-two@fixture.invalid',
          password: 'fixture-password',
        }),
    ]);
    firstShopToken = logins[0].body.data.accessToken as string;
    secondShopToken = logins[1].body.data.accessToken as string;
    const categories = [
      '30000000-0000-4000-8000-000000000021',
      '30000000-0000-4000-8000-000000000022',
    ];
    await database.query(
      "INSERT INTO categories (id,shop_id,name) VALUES ($1,$2,'Food'),($3,$4,'Food')",
      [categories[0], firstShop, categories[1], secondShop],
    );
    await database.query(
      "INSERT INTO products (id,shop_id,category_id,name,price_minor,prep_time_minutes) VALUES ($1,$2,$3,'Biryani',12500,20),($4,$5,$6,'Nihari',25000,35)",
      [
        firstProduct,
        firstShop,
        categories[0],
        secondProduct,
        secondShop,
        categories[1],
      ],
    );
  });

  afterAll(async () => {
    await resetTestDatabase(database);
    await app.close();
    if (previousStoragePath === undefined) delete process.env.STORAGE_PATH;
    else process.env.STORAGE_PATH = previousStoragePath;
    await rm(storagePath, { recursive: true, force: true });
  });

  it('creates a guest order once under concurrent retry, then reads and completes its lifecycle', async () => {
    const payload = {
      items: [{ productId: firstProduct, quantity: 2 }],
      paymentMethod: 'cod',
      phone: '03001234567',
      name: 'Amina',
    };
    const submit = () =>
      request(app.getHttpServer() as Server)
        .post('/api/v1/public/shops/orders-one/orders')
        .set('Idempotency-Key', 'orders-lifecycle-0001')
        .send(payload)
        .expect(201);
    const results = await Promise.all([submit(), submit()]);
    expect(results[0].body.data).toEqual(results[1].body.data);
    const result = results[0].body.data as {
      orderId: string;
      guestAccessToken: string;
      totalMinor: number;
      estimatedMinutes: number;
    };
    expect(result).toMatchObject({ totalMinor: 25000, estimatedMinutes: 20 });
    const count: { count: number }[] = await database.query(
      'SELECT count(*)::int AS count FROM orders WHERE shop_id=$1',
      [firstShop],
    );
    expect(count[0].count).toBe(1);
    const ownership: { customer_id: string | null }[] = await database.query(
      'SELECT customer_id FROM orders WHERE id=$1',
      [result.orderId],
    );
    expect(ownership[0].customer_id).toBeNull();

    await request(app.getHttpServer() as Server)
      .get(`/api/v1/public/orders/${result.orderId}/status`)
      .set('X-Guest-Order-Token', result.guestAccessToken)
      .expect(200);
    await request(app.getHttpServer() as Server)
      .patch(`/api/v1/orders/${result.orderId}/status`)
      .set('Authorization', `Bearer ${firstShopToken}`)
      .send({ status: 'in_progress' })
      .expect(200);
    await request(app.getHttpServer() as Server)
      .patch(`/api/v1/orders/${result.orderId}/payment`)
      .set('Authorization', `Bearer ${firstShopToken}`)
      .send({ action: 'confirm' })
      .expect(200);
    await request(app.getHttpServer() as Server)
      .patch(`/api/v1/orders/${result.orderId}/status`)
      .set('Authorization', `Bearer ${firstShopToken}`)
      .send({ status: 'done' })
      .expect(200);
    await request(app.getHttpServer() as Server)
      .patch(`/api/v1/orders/${result.orderId}/status`)
      .set('Authorization', `Bearer ${firstShopToken}`)
      .send({ status: 'in_progress' })
      .expect(409);
    const audits: { action: string }[] = await database.query(
      'SELECT action FROM audit_logs WHERE entity_id=$1 ORDER BY created_at,id',
      [result.orderId],
    );
    expect(audits.map(({ action }) => action)).toEqual([
      'order.created',
      'order.status_changed',
      'payment.confirmed',
      'order.status_changed',
    ]);
  });

  it('handles a concurrent checkout burst with independent idempotency keys', async () => {
    const startedAt = Date.now();
    const results = await Promise.all(
      Array.from({ length: 8 }, (_, index) =>
        request(app.getHttpServer() as Server)
          .post('/api/v1/public/shops/orders-one/orders')
          .set(
            'Idempotency-Key',
            `orders-load-${String(index).padStart(4, '0')}`,
          )
          .send({
            items: [{ productId: firstProduct, quantity: 1 }],
            paymentMethod: 'cod',
            phone: `0300123458${index}`,
            name: `Load Customer ${index}`,
          })
          .expect(201),
      ),
    );
    const orderIds = results.map(
      (result) => (result.body.data as { orderId: string }).orderId,
    );
    expect(new Set(orderIds).size).toBe(8);
    expect(Date.now() - startedAt).toBeLessThan(30_000);
  });

  it('generates, regenerates, reissues, and revokes a real revision-matched PDF receipt', async () => {
    const order = await request(app.getHttpServer() as Server)
      .post('/api/v1/public/shops/orders-one/orders')
      .set('Idempotency-Key', 'receipt-lifecycle-0001')
      .send({
        items: [{ productId: firstProduct, quantity: 1 }],
        paymentMethod: 'cod',
        phone: '03001234001',
        name: 'Receipt Customer',
      })
      .expect(201);
    const orderId = order.body.data.orderId as string;

    const generated = await request(app.getHttpServer() as Server)
      .post(`/api/v1/orders/${orderId}/receipt`)
      .set('Authorization', `Bearer ${firstShopToken}`)
      .expect(201);
    const firstToken = (generated.body.data.shareUrl as string)
      .split('/')
      .pop();
    expect(firstToken).toBeDefined();
    expect(generated.body.data.orderRevision).toBe(1);
    expect(typeof generated.body.data.shareTokenHash).toBe('undefined');
    const receipt = await request(app.getHttpServer() as Server)
      .get(`/api/v1/public/receipts/${firstToken}`)
      .buffer()
      .parse(parsePdf)
      .expect(200)
      .expect('Content-Type', /application\/pdf/);
    expect(
      Buffer.from(receipt.body as Uint8Array)
        .subarray(0, 5)
        .toString(),
    ).toBe('%PDF-');

    await request(app.getHttpServer() as Server)
      .get(`/api/v1/orders/${orderId}/receipt`)
      .set('Authorization', `Bearer ${secondShopToken}`)
      .expect(404);
    await request(app.getHttpServer() as Server)
      .patch(`/api/v1/orders/${orderId}/status`)
      .set('Authorization', `Bearer ${firstShopToken}`)
      .send({ status: 'in_progress' })
      .expect(200);
    const regenerate = () =>
      request(app.getHttpServer() as Server)
        .post(`/api/v1/orders/${orderId}/receipt/regenerate`)
        .set('Authorization', `Bearer ${firstShopToken}`)
        .expect(201);
    const regenerated = await Promise.all([regenerate(), regenerate()]);
    for (const result of regenerated) {
      expect(result.body.data.orderRevision).toBe(2);
      expect(result.body.data.shareUrl).toBeNull();
    }
    await request(app.getHttpServer() as Server)
      .get(`/api/v1/public/receipts/${firstToken}`)
      .expect(200);

    const reissued = await request(app.getHttpServer() as Server)
      .post(`/api/v1/orders/${orderId}/receipt/reissue`)
      .set('Authorization', `Bearer ${firstShopToken}`)
      .expect(201);
    const secondToken = (reissued.body.data.shareUrl as string)
      .split('/')
      .pop();
    expect(secondToken).not.toBe(firstToken);
    await request(app.getHttpServer() as Server)
      .get(`/api/v1/public/receipts/${firstToken}`)
      .expect(404);
    await database.query(
      "UPDATE receipts SET expires_at=now()-interval '1 second' WHERE order_id=$1",
      [orderId],
    );
    await request(app.getHttpServer() as Server)
      .get(`/api/v1/public/receipts/${secondToken}`)
      .expect(404);
    const renewed = await request(app.getHttpServer() as Server)
      .post(`/api/v1/orders/${orderId}/receipt/regenerate`)
      .set('Authorization', `Bearer ${firstShopToken}`)
      .expect(201);
    const thirdToken = (renewed.body.data.shareUrl as string).split('/').pop();
    expect(thirdToken).not.toBe(secondToken);
    await request(app.getHttpServer() as Server)
      .delete(`/api/v1/orders/${orderId}/receipt`)
      .set('Authorization', `Bearer ${firstShopToken}`)
      .expect(200);
    await request(app.getHttpServer() as Server)
      .get(`/api/v1/public/receipts/${thirdToken}`)
      .expect(404);
  });

  it('rejects blocked customers, suspended shops, out-of-stock items and cross-shop products', async () => {
    await database.query(
      "INSERT INTO blocked_numbers (shop_id,phone_e164,reason,blocked_by_user_id) VALUES ($1,'+923001234568','Chargeback abuse','60000000-0000-4000-8000-000000000021')",
      [firstShop],
    );
    const checkout = (productId: string, phone = '03001234568') =>
      request(app.getHttpServer() as Server)
        .post('/api/v1/public/shops/orders-one/orders')
        .set('Idempotency-Key', `orders-fail-${Date.now()}-${Math.random()}`)
        .send({
          items: [{ productId, quantity: 1 }],
          paymentMethod: 'cod',
          phone,
          name: 'Amina',
        });
    const blockedResponse = await checkout(firstProduct);
    expect(blockedResponse.status).toBe(403);
    expect(blockedResponse.body.error.code).toBe('CUSTOMER_BLOCKED');
    expect(blockedResponse.body.error.message).toBe('Chargeback abuse');
    const crossShopProduct = await checkout(secondProduct, '03001234569');
    expect(crossShopProduct.status).toBe(409);
    expect(crossShopProduct.body.error.code).toBe('CONFLICT');
    await database.query(
      'UPDATE products SET is_out_of_stock=true WHERE id=$1',
      [firstProduct],
    );
    expect((await checkout(firstProduct, '03001234570')).status).toBe(409);
    await database.query(
      'UPDATE products SET is_out_of_stock=false WHERE id=$1',
      [firstProduct],
    );
    await database.query("UPDATE shops SET status='suspended' WHERE id=$1", [
      firstShop,
    ]);
    expect((await checkout(firstProduct, '03001234571')).status).toBe(403);
    await database.query("UPDATE shops SET status='approved' WHERE id=$1", [
      firstShop,
    ]);
  });

  it('denies cross-shop order reads and requires rejection reasons', async () => {
    const created = await request(app.getHttpServer() as Server)
      .post('/api/v1/public/shops/orders-one/orders')
      .set('Idempotency-Key', 'orders-cross-shop-0001')
      .send({
        items: [{ productId: firstProduct, quantity: 1 }],
        paymentMethod: 'cod',
        phone: '03001234572',
        name: 'Amina',
      })
      .expect(201);
    const id = created.body.data.orderId as string;
    await request(app.getHttpServer() as Server)
      .get(`/api/v1/orders/${id}`)
      .set('Authorization', `Bearer ${secondShopToken}`)
      .expect(404);
    await request(app.getHttpServer() as Server)
      .patch(`/api/v1/orders/${id}/status`)
      .set('Authorization', `Bearer ${firstShopToken}`)
      .send({ status: 'rejected', rejectionReason: '  ' })
      .expect(400);
    await request(app.getHttpServer() as Server)
      .patch(`/api/v1/orders/${id}/status`)
      .set('Authorization', `Bearer ${firstShopToken}`)
      .send({ status: 'rejected', rejectionReason: 'Outside service area' })
      .expect(200);
  });

  it('serializes checkout against shop suspension and stock changes', async () => {
    const suspending = database.createQueryRunner();
    await suspending.connect();
    await suspending.startTransaction();
    await suspending.query("UPDATE shops SET status='suspended' WHERE id=$1", [
      firstShop,
    ]);
    const duringSuspension = request(app.getHttpServer() as Server)
      .post('/api/v1/public/shops/orders-one/orders')
      .set('Idempotency-Key', 'orders-suspension-race-01')
      .send({
        items: [{ productId: firstProduct, quantity: 1 }],
        paymentMethod: 'cod',
        phone: '03001234573',
        name: 'Amina',
      });
    await new Promise((resolve) => setTimeout(resolve, 50));
    await suspending.commitTransaction();
    await suspending.release();
    expect((await duringSuspension).status).toBe(403);
    await database.query("UPDATE shops SET status='approved' WHERE id=$1", [
      firstShop,
    ]);

    const stocking = database.createQueryRunner();
    await stocking.connect();
    await stocking.startTransaction();
    await stocking.query(
      'UPDATE products SET is_out_of_stock=true WHERE id=$1',
      [firstProduct],
    );
    const duringStockChange = request(app.getHttpServer() as Server)
      .post('/api/v1/public/shops/orders-one/orders')
      .set('Idempotency-Key', 'orders-stock-race-0001')
      .send({
        items: [{ productId: firstProduct, quantity: 1 }],
        paymentMethod: 'cod',
        phone: '03001234574',
        name: 'Amina',
      });
    await new Promise((resolve) => setTimeout(resolve, 50));
    await stocking.commitTransaction();
    await stocking.release();
    expect((await duringStockChange).status).toBe(409);
    await database.query(
      'UPDATE products SET is_out_of_stock=false WHERE id=$1',
      [firstProduct],
    );
  });

  it('claims online proofs, serves their scoped links, and replaces rejected proofs', async () => {
    const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0]);
    const upload = async () => {
      const result = await request(app.getHttpServer() as Server)
        .post('/api/v1/public/shops/orders-one/payment-proofs')
        .field('phone', '03001234575')
        .attach('file', png, {
          filename: 'receipt.png',
          contentType: 'image/png',
        })
        .expect(201);
      return result.body.data.uploadId as string;
    };
    const uploadId = await upload();
    const created = await request(app.getHttpServer() as Server)
      .post('/api/v1/public/shops/orders-one/orders')
      .set('Idempotency-Key', 'orders-online-flow-0001')
      .send({
        items: [{ productId: firstProduct, quantity: 1 }],
        paymentMethod: 'online',
        paymentProofUploadId: uploadId,
        phone: '03001234575',
        name: 'Amina',
      })
      .expect(201);
    const { orderId, guestAccessToken, paymentProofUrl } = created.body
      .data as {
      orderId: string;
      guestAccessToken: string;
      paymentProofUrl: string;
    };
    expect(created.body.data.paymentStatus).toBe('awaiting_confirmation');
    const proof = await request(app.getHttpServer() as Server)
      .get(new URL(paymentProofUrl).pathname)
      .expect(200);
    expect(proof.headers['content-type']).toContain('image/png');

    await request(app.getHttpServer() as Server)
      .patch(`/api/v1/orders/${orderId}/payment`)
      .set('Authorization', `Bearer ${firstShopToken}`)
      .send({ action: 'not_received' })
      .expect(200);
    const replacementId = await upload();
    await request(app.getHttpServer() as Server)
      .post(`/api/v1/public/orders/${orderId}/payment-proofs`)
      .set('X-Guest-Order-Token', guestAccessToken)
      .send({ uploadId: replacementId })
      .expect(201);
    await request(app.getHttpServer() as Server)
      .patch(`/api/v1/orders/${orderId}/payment`)
      .set('Authorization', `Bearer ${firstShopToken}`)
      .send({ action: 'confirm' })
      .expect(200);
    const status = await request(app.getHttpServer() as Server)
      .get(`/api/v1/public/orders/${orderId}/status`)
      .set('X-Guest-Order-Token', guestAccessToken)
      .expect(200);
    expect(status.body.data.paymentStatus).toBe('confirmed');
  });
});
