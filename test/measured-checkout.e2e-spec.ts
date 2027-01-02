/* eslint-disable @typescript-eslint/no-unsafe-member-access */
import { hash } from 'bcrypt';
import type { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Server } from 'node:http';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import { databaseOptions } from '../src/core/database/database-options';
import { configureApp } from '../src/config/configure-app';
import { CustomerService } from '../src/modules/customer/customer.service';
import { SchedulerService } from '../src/core/scheduler/scheduler.service';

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
  let storagePath: string;
  let previousStoragePath: string | undefined;
  const server = () => app.getHttpServer() as Server;
  const runReservationScheduler = () => {
    const scheduler = app.get(SchedulerService);
    const releaseExpired = Reflect.get(
      scheduler,
      'releaseExpired',
    ) as () => Promise<void>;
    return releaseExpired.call(scheduler);
  };

  beforeAll(async () => {
    db = await new DataSource(databaseOptions(process.env)).initialize();
    await db.runMigrations();
    previousStoragePath = process.env.STORAGE_PATH;
    storagePath = await mkdtemp(join(tmpdir(), 'measured-order-proof-'));
    process.env.STORAGE_PATH = storagePath;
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
    if (previousStoragePath === undefined) delete process.env.STORAGE_PATH;
    else process.env.STORAGE_PATH = previousStoragePath;
    if (storagePath) await rm(storagePath, { recursive: true, force: true });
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

  it('serializes last-unit checkout and expires pending reservations', async () => {
    const categoryId = randomUUID();
    const pieceId = randomUUID();
    await db.query(
      "INSERT INTO categories(id,shop_id,name) VALUES($1,$2,'Race')",
      [categoryId, shopId],
    );
    await db.query(
      "INSERT INTO products(id,shop_id,category_id,name,price_minor,prep_time_minutes) VALUES($1,$2,$3,'Last piece',100,1)",
      [pieceId, shopId, categoryId],
    );
    await db.query(
      "INSERT INTO inventory_items(shop_id,product_id,barcode,plu,unit,kind,minimum,quick_quantities,online_enabled,pos_enabled,pos_price_minor,cost_mode) VALUES($1,$2,$3,$4,'piece','finished',1,'{1}',true,true,100,'automatic')",
      [shopId, pieceId, `race-${pieceId}`, '54322'],
    );
    await request(server())
      .post('/api/v1/inventory/movements')
      .set('Authorization', `Bearer ${token}`)
      .send({
        productId: pieceId,
        kind: 'opening',
        quantityDelta: 1,
        valueDeltaMinor: 50,
        reference: `race-${randomUUID()}`,
      })
      .expect(201);
    const checkout = (phone: string) =>
      request(server())
        .post(`/api/v1/public/shops/${slug}/orders`)
        .set('Idempotency-Key', `race-${randomUUID()}`)
        .send({
          items: [{ productId: pieceId, quantity: 1 }],
          paymentMethod: 'cod',
          phone,
          name: 'Race Buyer',
        });
    const race = await Promise.all([
      checkout('03001234570'),
      checkout('03001234571'),
    ]);
    expect(race.map((response) => response.status).sort()).toEqual([201, 409]);
    const orderId = race.find((response) => response.status === 201)!.body.data
      .orderId as string;
    await db.query(
      "UPDATE online_stock SET expires_at=now()-interval '1 second' WHERE order_id=$1",
      [orderId],
    );
    await runReservationScheduler();
    const expired = await db.query<{ status: string }[]>(
      'SELECT status FROM orders WHERE id=$1',
      [orderId],
    );
    expect(expired[0].status).toBe('rejected');
    const inventory = await db.query<{ on_hand: number; reserved: number }[]>(
      'SELECT on_hand::int,reserved::int FROM inventory_items WHERE shop_id=$1 AND product_id=$2',
      [shopId, pieceId],
    );
    expect(inventory[0]).toEqual({ on_hand: 1, reserved: 0 });
  });

  it('restores all recipe ingredients, records split waste and audits rejection without revenue', async () => {
    const categoryId = randomUUID();
    const ingredientId = randomUUID();
    const secondIngredientId = randomUUID();
    const dishId = randomUUID();
    await db.query("UPDATE shops SET deduct_at='acceptance' WHERE id=$1", [
      shopId,
    ]);
    await db.query(
      "INSERT INTO categories(id,shop_id,name) VALUES($1,$2,'Recipe')",
      [categoryId, shopId],
    );
    await db.query(
      "INSERT INTO products(id,shop_id,category_id,name,price_minor,prep_time_minutes) VALUES($1,$3,$2,'Flour',0,0),($4,$3,$2,'Sugar',0,0),($5,$3,$2,'Bread',1000,1)",
      [ingredientId, categoryId, shopId, secondIngredientId, dishId],
    );
    await db.query(
      "INSERT INTO inventory_items(shop_id,product_id,barcode,plu,unit,kind,minimum,quick_quantities,online_enabled,pos_enabled,pos_price_minor,cost_mode) VALUES($1,$2,$3,$4,'piece','raw',1,'{}',false,false,0,'automatic'),($1,$5,$6,$7,'piece','raw',1,'{}',false,false,0,'automatic'),($1,$8,$9,$10,'piece','finished',1,'{1}',true,true,1000,'recipe')",
      [
        shopId,
        ingredientId,
        `raw-${ingredientId}`,
        '54323',
        secondIngredientId,
        `raw-${secondIngredientId}`,
        '54325',
        dishId,
        `dish-${dishId}`,
        '54324',
      ],
    );
    await db.query(
      'INSERT INTO inventory_recipes(shop_id,product_id,ingredient_id,quantity) VALUES($1,$2,$3,3),($1,$2,$4,2)',
      [shopId, dishId, ingredientId, secondIngredientId],
    );
    for (const [id, name] of [
      [ingredientId, 'flour'],
      [secondIngredientId, 'sugar'],
    ]) {
      await request(server())
        .post('/api/v1/inventory/movements')
        .set('Authorization', `Bearer ${token}`)
        .send({
          productId: id,
          kind: 'opening',
          quantityDelta: 10,
          valueDeltaMinor: 1000,
          reference: `recipe-${name}-${randomUUID()}`,
        })
        .expect(201);
    }
    const date = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Karachi',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());
    const reportedValue = async () => {
      const dashboard = await request(server())
        .get(
          `/api/v1/shop/stats/dashboard?from=${date}&to=${date}&interval=day`,
        )
        .set('Authorization', `Bearer ${token}`)
        .expect(200);
      return dashboard.body.data.completedOrderValueByCompletionTime
        .valueMinor as number;
    };
    const valueBeforeRejects = await reportedValue();
    const submitRejectedOrder = async (
      phone: string,
      rejectionReason: string,
      waste: Array<{
        productId: string;
        itemId: string;
        quantity: number;
      }> = [],
    ) => {
      const order = await request(server())
        .post(`/api/v1/public/shops/${slug}/orders`)
        .set('Idempotency-Key', `recipe-${randomUUID()}`)
        .send({
          items: [{ productId: dishId, quantity: 2 }],
          paymentMethod: 'cod',
          phone,
          name: 'Recipe Buyer',
        })
        .expect(201);
      const orderId = order.body.data.orderId as string;
      await request(server())
        .patch(`/api/v1/orders/${orderId}/status`)
        .set('Authorization', `Bearer ${token}`)
        .send({ status: 'in_progress' })
        .expect(200);
      await request(server())
        .patch(`/api/v1/orders/${orderId}/status`)
        .set('Authorization', `Bearer ${token}`)
        .send({ status: 'rejected', rejectionReason, waste })
        .expect(200);
      const audits = await db.query<
        { actor_id: string; reason: string | null }[]
      >(
        "SELECT actor_id,after->>'rejectionReason' AS reason FROM audit_logs WHERE shop_id=$1 AND entity_type='order' AND entity_id=$2 AND action='order.status_changed' AND after->>'status'='rejected'",
        [shopId, orderId],
      );
      expect(audits).toEqual([
        expect.objectContaining({ actor_id: userId, reason: rejectionReason }),
      ]);
      return orderId;
    };

    const partialOrderId = await submitRejectedOrder(
      '03001234572',
      'Customer cancelled; two flour portions wasted',
      [{ productId: dishId, itemId: ingredientId, quantity: 2 }],
    );
    const partialMovements = await db.query<
      {
        product_id: string;
        kind: string;
        quantity_delta: number;
        actor_id: string | null;
        reason: string | null;
      }[]
    >(
      'SELECT product_id,kind,quantity_delta::int,actor_id,reason FROM stock_movements WHERE shop_id=$1 AND reference LIKE $2 ORDER BY product_id,kind',
      [shopId, `${partialOrderId}/%`],
    );
    expect(partialMovements).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          product_id: ingredientId,
          kind: 'restoration',
          quantity_delta: 6,
        }),
        expect.objectContaining({
          product_id: ingredientId,
          kind: 'waste',
          quantity_delta: -2,
          actor_id: userId,
          reason: 'Customer cancelled; two flour portions wasted',
        }),
        expect.objectContaining({
          product_id: secondIngredientId,
          kind: 'restoration',
          quantity_delta: 4,
        }),
      ]),
    );

    const restoreAllOrderId = await submitRejectedOrder(
      '03001234582',
      'Customer cancelled before preparation',
    );
    const restoreAll = await db.query<
      { product_id: string; kind: string; quantity_delta: number }[]
    >(
      'SELECT product_id,kind,quantity_delta::int FROM stock_movements WHERE shop_id=$1 AND reference LIKE $2 ORDER BY product_id,kind',
      [shopId, `${restoreAllOrderId}/%`],
    );
    expect(restoreAll).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          product_id: ingredientId,
          kind: 'restoration',
          quantity_delta: 6,
        }),
        expect.objectContaining({
          product_id: secondIngredientId,
          kind: 'restoration',
          quantity_delta: 4,
        }),
      ]),
    );
    expect(restoreAll.some((movement) => movement.kind === 'waste')).toBe(
      false,
    );

    const wasteAllOrderId = await submitRejectedOrder(
      '03001234583',
      'Entire prepared batch discarded',
      [
        { productId: dishId, itemId: ingredientId, quantity: 6 },
        { productId: dishId, itemId: secondIngredientId, quantity: 4 },
      ],
    );
    const wasteAll = await db.query<
      {
        product_id: string;
        kind: string;
        quantity_delta: number;
        actor_id: string | null;
        reason: string | null;
      }[]
    >(
      'SELECT product_id,kind,quantity_delta::int,actor_id,reason FROM stock_movements WHERE shop_id=$1 AND reference LIKE $2 ORDER BY product_id,kind',
      [shopId, `${wasteAllOrderId}/%`],
    );
    expect(wasteAll).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          product_id: ingredientId,
          kind: 'waste',
          quantity_delta: -6,
          actor_id: userId,
          reason: 'Entire prepared batch discarded',
        }),
        expect.objectContaining({
          product_id: secondIngredientId,
          kind: 'waste',
          quantity_delta: -4,
          actor_id: userId,
          reason: 'Entire prepared batch discarded',
        }),
      ]),
    );
    await expect(reportedValue()).resolves.toBe(valueBeforeRejects);
  });

  it('alerts on overdue proof, protects confirmed payments, restarts missing timers and reviews replacement proof', async () => {
    const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0]);
    const upload = async (phone: string) => {
      const response = await request(server())
        .post(`/api/v1/public/shops/${slug}/payment-proofs`)
        .field('phone', phone)
        .attach('file', png, {
          filename: 'receipt.png',
          contentType: 'image/png',
        })
        .expect(201);
      return response.body.data.uploadId as string;
    };
    const submitOnline = async (phone: string) => {
      const paymentProofUploadId = await upload(phone);
      return request(server())
        .post(`/api/v1/public/shops/${slug}/orders`)
        .set('Idempotency-Key', `proof-${randomUUID()}`)
        .send({
          items: [{ productId, quantity: 100 }],
          paymentMethod: 'online',
          paymentProofUploadId,
          phone,
          name: 'Proof Buyer',
        })
        .expect(201);
    };
    const reviewOrder = await submitOnline('03001234573');
    const reviewId = reviewOrder.body.data.orderId as string;
    await db.query(
      "UPDATE online_stock SET expires_at=now()-interval '1 second' WHERE order_id=$1",
      [reviewId],
    );
    await runReservationScheduler();
    const review = await db.query<
      {
        state: string;
        review_alerted_at: Date | null;
        expires_at: Date | null;
      }[]
    >(
      'SELECT state,review_alerted_at,expires_at FROM online_stock WHERE order_id=$1',
      [reviewId],
    );
    expect(review[0]).toMatchObject({ state: 'held' });
    expect(review[0].review_alerted_at).not.toBeNull();
    expect(review[0].expires_at).toBeNull();

    const confirmedOrder = await submitOnline('03001234574');
    const confirmedId = confirmedOrder.body.data.orderId as string;
    await request(server())
      .patch(`/api/v1/orders/${confirmedId}/payment`)
      .set('Authorization', `Bearer ${token}`)
      .send({ action: 'confirm' })
      .expect(200);
    await db.query(
      "UPDATE online_stock SET expires_at=now()-interval '1 second' WHERE order_id=$1",
      [confirmedId],
    );
    await runReservationScheduler();
    const confirmed = await db.query<
      { state: string; review_alerted_at: Date | null }[]
    >('SELECT state,review_alerted_at FROM online_stock WHERE order_id=$1', [
      confirmedId,
    ]);
    expect(confirmed[0]).toEqual({ state: 'held', review_alerted_at: null });

    const missingOrder = await submitOnline('03001234575');
    const missingId = missingOrder.body.data.orderId as string;
    await request(server())
      .patch(`/api/v1/orders/${missingId}/payment`)
      .set('Authorization', `Bearer ${token}`)
      .send({ action: 'not_received' })
      .expect(200);
    const restarted = await db.query<{ expires_at: Date }[]>(
      'SELECT expires_at FROM online_stock WHERE order_id=$1',
      [missingId],
    );
    expect(restarted[0].expires_at.getTime()).toBeGreaterThan(Date.now());
    const replacementUpload = await upload('03001234575');
    await request(server())
      .post(`/api/v1/public/orders/${missingId}/payment-proofs`)
      .set(
        'X-Guest-Order-Token',
        missingOrder.body.data.guestAccessToken as string,
      )
      .send({ uploadId: replacementUpload })
      .expect(201);
    const latest = await db.query<{ payment_status: string }[]>(
      'SELECT payment_status FROM orders WHERE id=$1',
      [missingId],
    );
    expect(latest[0].payment_status).toBe('awaiting_confirmation');
    const proofReview = await db.query<{ review_status: string }[]>(
      'SELECT review_status FROM checkout_uploads WHERE order_id=$1 ORDER BY created_at DESC LIMIT 1',
      [missingId],
    );
    expect(proofReview[0].review_status).toBe('pending');
  });

  it('enforces configured kitchen payment policy before accepting online orders while preserving unconfigured behavior', async () => {
    await db.query(
      "UPDATE shops SET business_model_id=(SELECT id FROM shop_models WHERE key='fast_food') WHERE id=$1",
      [shopId],
    );
    await db.query(
      "INSERT INTO kitchen_payment_policies(shop_id,order_type,timing,advance_percent,updated_by) VALUES($1,'online','before_preparation',0,$2) ON CONFLICT(shop_id,order_type) DO UPDATE SET timing='before_preparation',advance_percent=0",
      [shopId, userId],
    );
    const unpaid = await request(server())
      .post(`/api/v1/public/shops/${slug}/orders`)
      .set('Idempotency-Key', `kitchen-pay-${randomUUID()}`)
      .send({
        items: [{ productId, quantity: 100 }],
        paymentMethod: 'cod',
        phone: '03001234576',
        name: 'Kitchen Buyer',
      })
      .expect(201);
    const id = unpaid.body.data.orderId as string;
    await request(server())
      .patch(`/api/v1/orders/${id}/status`)
      .set('Authorization', `Bearer ${token}`)
      .send({ status: 'in_progress' })
      .expect(409);
    await request(server())
      .patch(`/api/v1/orders/${id}/payment`)
      .set('Authorization', `Bearer ${token}`)
      .send({ action: 'confirm' })
      .expect(200);
    await request(server())
      .patch(`/api/v1/orders/${id}/status`)
      .set('Authorization', `Bearer ${token}`)
      .send({ status: 'in_progress' })
      .expect(200);
  });

  it('records idempotent partial payments, rejects overpayment, and exposes the remaining balance', async () => {
    const created = await request(server())
      .post(`/api/v1/public/shops/${slug}/orders`)
      .set('Idempotency-Key', `partial-ledger-${randomUUID()}`)
      .send({
        items: [{ productId, quantity: 100 }],
        paymentMethod: 'cod',
        phone: '03001234579',
        name: 'Partial Buyer',
      })
      .expect(201);
    const orderId = created.body.data.orderId as string;
    const auth = { Authorization: `Bearer ${token}` };
    const firstPayment = {
      action: 'confirm',
      amountMinor: 600,
      method: 'online',
      reference: 'advance-1',
      idempotencyKey: `pay-${randomUUID()}`,
    };
    const partial = await request(server())
      .post(`/api/v1/orders/${orderId}/payments`)
      .set(auth)
      .send(firstPayment)
      .expect(201);
    expect(partial.body.data).toMatchObject({
      paidMinor: 600,
      dueMinor: 1000,
      paymentStatus: 'unpaid',
    });
    const retry = await request(server())
      .post(`/api/v1/orders/${orderId}/payments`)
      .set(auth)
      .send(firstPayment)
      .expect(201);
    expect(retry.body.data.paidMinor).toBe(600);
    await db.query(
      "UPDATE online_stock SET expires_at=now()-interval '1 second' WHERE order_id=$1",
      [orderId],
    );
    await runReservationScheduler();
    const protectedHold = await db.query<
      { state: string; review_alerted_at: Date | null }[]
    >('SELECT state,review_alerted_at FROM online_stock WHERE order_id=$1', [
      orderId,
    ]);
    expect(protectedHold[0].state).toBe('held');
    expect(protectedHold[0].review_alerted_at).not.toBeNull();
    await request(server())
      .post(`/api/v1/orders/${orderId}/payments`)
      .set(auth)
      .send({
        ...firstPayment,
        amountMinor: 1001,
        idempotencyKey: `over-${randomUUID()}`,
      })
      .expect(409);
    const settled = await request(server())
      .post(`/api/v1/orders/${orderId}/payments`)
      .set(auth)
      .send({
        ...firstPayment,
        amountMinor: 1000,
        reference: 'balance-1',
        idempotencyKey: `pay-${randomUUID()}`,
      })
      .expect(201);
    expect(settled.body.data).toMatchObject({
      paidMinor: 1600,
      dueMinor: 0,
      paymentStatus: 'confirmed',
    });
    const detail = await request(server())
      .get(`/api/v1/orders/${orderId}`)
      .set(auth)
      .expect(200);
    expect(detail.body.data).toMatchObject({ paidMinor: 1600, dueMinor: 0 });
  });

  it('serializes competing payments and posts cash to its shift once', async () => {
    const registerId = randomUUID();
    const shiftId = randomUUID();
    await db.query(
      "INSERT INTO cash_registers(id,shop_id,name,created_by) VALUES($1,$2,'Payment QA register',$3)",
      [registerId, shopId, userId],
    );
    await db.query(
      'INSERT INTO cashier_shifts(id,shop_id,register_id,cashier_id,opening_cash_minor) VALUES($1,$2,$3,$4,0)',
      [shiftId, shopId, registerId, userId],
    );
    const created = await request(server())
      .post(`/api/v1/public/shops/${slug}/orders`)
      .set('Idempotency-Key', `cash-ledger-${randomUUID()}`)
      .send({
        items: [{ productId, quantity: 100 }],
        paymentMethod: 'cod',
        phone: '03001234580',
        name: 'Cash Buyer',
      })
      .expect(201);
    const orderId = created.body.data.orderId as string;
    const auth = { Authorization: `Bearer ${token}` };
    const competingPayment = {
      action: 'confirm',
      amountMinor: 600,
      method: 'online',
      reference: 'competing advance',
      idempotencyKey: `compete-${randomUUID()}`,
    };
    const results = await Promise.all([
      request(server())
        .post(`/api/v1/orders/${orderId}/payments`)
        .set(auth)
        .send(competingPayment),
      request(server())
        .post(`/api/v1/orders/${orderId}/payments`)
        .set(auth)
        .send({
          ...competingPayment,
          amountMinor: 1100,
          idempotencyKey: `compete-${randomUUID()}`,
        }),
    ]);
    expect(results.map((result) => result.status).sort()).toEqual([201, 409]);
    const cashOrder = await request(server())
      .post(`/api/v1/public/shops/${slug}/orders`)
      .set('Idempotency-Key', `cash-ledger-${randomUUID()}`)
      .send({
        items: [{ productId, quantity: 100 }],
        paymentMethod: 'cod',
        phone: '03001234581',
        name: 'Cash Buyer',
      })
      .expect(201);
    const cashOrderId = cashOrder.body.data.orderId as string;
    const payment = {
      action: 'confirm',
      amountMinor: 600,
      method: 'cash',
      reference: 'cash advance',
      idempotencyKey: `cash-${randomUUID()}`,
      shiftId,
    };
    await request(server())
      .post(`/api/v1/orders/${cashOrderId}/payments`)
      .set(auth)
      .send(payment)
      .expect(201);
    await request(server())
      .post(`/api/v1/orders/${cashOrderId}/payments`)
      .set(auth)
      .send(payment)
      .expect(201);
    const movements = await db.query<
      { count: string; shift_id: string; amount_minor: string }[]
    >(
      "SELECT count(*)::text,shift_id,amount_minor::text FROM cash_movements WHERE shop_id=$1 AND kind='sale' AND source_reference=$2 GROUP BY shift_id,amount_minor",
      [shopId, `order-payment:${payment.idempotencyKey}`],
    );
    expect(movements).toEqual([
      { count: '1', shift_id: shiftId, amount_minor: '600' },
    ]);
  });

  it('expires untracked COD orders and restarts untracked proof holds after missing payment', async () => {
    const category = await db.query<{ category_id: string }[]>(
      'SELECT category_id FROM products WHERE id=$1',
      [productId],
    );
    const untrackedId = randomUUID();
    await db.query(
      "INSERT INTO products(id,shop_id,category_id,name,price_minor,prep_time_minutes) VALUES($1,$2,$3,'Untracked',200,1)",
      [untrackedId, shopId, category[0].category_id],
    );
    await db.query(
      "INSERT INTO inventory_items(shop_id,product_id,barcode,plu,unit,kind,minimum,quick_quantities,online_enabled,pos_enabled,pos_price_minor,cost_mode) VALUES($1,$2,$3,$4,'piece','finished',1,'{1}',true,true,200,'unspecified')",
      [shopId, untrackedId, `untracked-${untrackedId}`, '54329'],
    );
    const cod = await request(server())
      .post(`/api/v1/public/shops/${slug}/orders`)
      .set('Idempotency-Key', `untracked-cod-${randomUUID()}`)
      .send({
        items: [{ productId: untrackedId, quantity: 1 }],
        paymentMethod: 'cod',
        phone: '03001234577',
        name: 'Untracked Buyer',
      })
      .expect(201);
    const codId = cod.body.data.orderId as string;
    const hold = await db.query<{ expires_at: Date | null }[]>(
      'SELECT expires_at FROM online_stock WHERE order_id=$1',
      [codId],
    );
    expect(hold[0].expires_at).not.toBeNull();
    await db.query(
      "UPDATE online_stock SET expires_at=now()-interval '1 second' WHERE order_id=$1",
      [codId],
    );
    await runReservationScheduler();
    const expiredCod = await db.query<{ status: string }[]>(
      'SELECT status FROM orders WHERE id=$1',
      [codId],
    );
    expect(expiredCod[0].status).toBe('rejected');

    const upload = await request(server())
      .post(`/api/v1/public/shops/${slug}/payment-proofs`)
      .field('phone', '03001234578')
      .attach('file', Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0]), {
        filename: 'proof.png',
        contentType: 'image/png',
      })
      .expect(201);
    const proofOrder = await request(server())
      .post(`/api/v1/public/shops/${slug}/orders`)
      .set('Idempotency-Key', `untracked-proof-${randomUUID()}`)
      .send({
        items: [{ productId: untrackedId, quantity: 1 }],
        paymentMethod: 'online',
        paymentProofUploadId: upload.body.data.uploadId as string,
        phone: '03001234578',
        name: 'Untracked Buyer',
      })
      .expect(201);
    const proofId = proofOrder.body.data.orderId as string;
    await request(server())
      .patch(`/api/v1/orders/${proofId}/payment`)
      .set('Authorization', `Bearer ${token}`)
      .send({ action: 'not_received' })
      .expect(200);
    const restarted = await db.query<{ expires_at: Date | null }[]>(
      'SELECT expires_at FROM online_stock WHERE order_id=$1',
      [proofId],
    );
    expect(restarted[0].expires_at?.getTime()).toBeGreaterThan(Date.now());
  });
});
