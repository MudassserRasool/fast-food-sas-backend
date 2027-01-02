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
    await request(server())
      .post(`/api/v1/pos/sales/${saleId}/returns`)
      .set(auth())
      .set('Idempotency-Key', `over-return-${randomUUID()}`)
      .send({
        lines: [{ saleLineId: line.id, quantity: 2, restock: true }],
        reason: 'quantity cap',
        refundMethod: 'online',
      })
      .expect(409);
    const secondReturn = await request(server())
      .post(`/api/v1/pos/sales/${saleId}/returns`)
      .set(auth())
      .set('Idempotency-Key', `paid-return-${randomUUID()}`)
      .send({
        lines: [{ saleLineId: line.id, quantity: 1, restock: true }],
        reason: 'remaining paid portion',
        refundMethod: 'online',
      })
      .expect(201);
    expect(secondReturn.body.data.cashRefundMinor).toBe(500);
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
        debt: 0,
        paid: 0,
        balance: 0,
        outstanding: 0,
        advance: 0,
        returned: 1000,
      },
      {
        debt: 0,
        paid: 0,
        balance: 0,
        outstanding: 0,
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

  it('deducts recipe ingredient stock and snapshots its cost on checkout', async () => {
    const ingredient = randomUUID();
    const prepared = randomUUID();
    await db.query(
      `INSERT INTO products(id,shop_id,category_id,name,price_minor,prep_time_minutes)
      SELECT $1,shop_id,category_id,'Recipe ingredient',100,1 FROM products WHERE id=$2`,
      [ingredient, productId],
    );
    await db.query(
      `INSERT INTO products(id,shop_id,category_id,name,price_minor,prep_time_minutes)
      SELECT $1,shop_id,category_id,'Prepared item',1000,1 FROM products WHERE id=$2`,
      [prepared, productId],
    );
    await db.query(
      `INSERT INTO inventory_items(shop_id,product_id,barcode,plu,unit,kind,minimum,quick_quantities,online_enabled,pos_enabled,pos_price_minor,cost_mode)
      VALUES($1,$2,$4,'92001','piece','raw',1,'{1}',false,false,100,'automatic'),($1,$3,$5,'92002','piece','finished',1,'{1}',true,true,1000,'recipe')`,
      [shopId, ingredient, prepared, `i-${ingredient}`, `p-${prepared}`],
    );
    await db.query(
      'INSERT INTO inventory_recipes(shop_id,product_id,ingredient_id,quantity) VALUES($1,$2,$3,2)',
      [shopId, prepared, ingredient],
    );
    await request(server())
      .post('/api/v1/inventory/movements')
      .set(auth())
      .send({
        productId: ingredient,
        kind: 'opening',
        quantityDelta: 10,
        valueDeltaMinor: 1000,
        reference: randomUUID(),
      })
      .expect(201);
    const sold = await request(server())
      .post('/api/v1/pos/sales')
      .set(auth())
      .set('Idempotency-Key', randomUUID())
      .send({
        lines: [{ productId: prepared, quantity: 2 }],
        tenders: [{ method: 'online', amountMinor: 2000 }],
      })
      .expect(201);
    const stock: Array<{ on_hand: number }> = await db.query(
      'SELECT on_hand::int FROM inventory_items WHERE shop_id=$1 AND product_id=$2',
      [shopId, ingredient],
    );
    expect(stock[0].on_hand).toBe(6);
    const saleId = sold.body.data.sale.id as string;
    const costs: Array<{ cost_minor: number }> = await db.query(
      'SELECT cost_minor::int FROM sale_lines WHERE shop_id=$1 AND sale_id=$2',
      [shopId, saleId],
    );
    expect(costs[0].cost_minor).toBe(400);
  });

  it('accepts owner shortage reason only when shared shortage policy is enabled', async () => {
    const short = randomUUID();
    await db.query(
      `INSERT INTO products(id,shop_id,category_id,name,price_minor,prep_time_minutes)
      SELECT $1,shop_id,category_id,'Short item',1000,1 FROM products WHERE id=$2`,
      [short, productId],
    );
    await db.query(
      `INSERT INTO inventory_items(shop_id,product_id,barcode,plu,unit,kind,minimum,quick_quantities,online_enabled,pos_enabled,pos_price_minor,cost_mode)
      VALUES($1,$2,$3,'92003','piece','finished',1,'{1}',true,true,1000,'automatic')`,
      [shopId, short, `s-${short}`],
    );
    await request(server())
      .post('/api/v1/inventory/movements')
      .set(auth())
      .send({
        productId: short,
        kind: 'opening',
        quantityDelta: 1,
        valueDeltaMinor: 500,
        reference: randomUUID(),
      })
      .expect(201);
    await db.query('UPDATE shops SET allow_shortage=true WHERE id=$1', [
      shopId,
    ]);
    await request(server())
      .post('/api/v1/pos/sales')
      .set(auth())
      .set('Idempotency-Key', randomUUID())
      .send({
        lines: [{ productId: short, quantity: 2 }],
        tenders: [{ method: 'online', amountMinor: 2000 }],
        shortageReason: 'owner approved documented shortage',
      })
      .expect(201);
    const movement: Array<{ quantity_delta: number; reason: string }> =
      await db.query(
        "SELECT quantity_delta::int,reason FROM stock_movements WHERE shop_id=$1 AND product_id=$2 AND kind='sale'",
        [shopId, short],
      );
    expect(movement[0]).toMatchObject({
      quantity_delta: -2,
      reason: 'owner approved documented shortage',
    });
  });

  it('routes non-restock returns to waste and posts cash refund to the open shift', async () => {
    const registerId = randomUUID();
    const shiftId = randomUUID();
    await db.query(
      "INSERT INTO cash_registers(id,shop_id,name,created_by) VALUES($1,$2,'POS test register',$3)",
      [registerId, shopId, userId],
    );
    await db.query(
      'INSERT INTO cashier_shifts(id,shop_id,register_id,cashier_id,opening_cash_minor) VALUES($1,$2,$3,$4,5000)',
      [shiftId, shopId, registerId, userId],
    );
    const sale = await request(server())
      .post('/api/v1/pos/sales')
      .set(auth())
      .set('Idempotency-Key', randomUUID())
      .send({
        lines: [{ productId, quantity: 1 }],
        tenders: [{ method: 'cash', amountMinor: 1000 }],
      })
      .expect(201);
    const saleId = sale.body.data.sale.id as string;
    const detail = await request(server())
      .get(`/api/v1/pos/sales/${saleId}`)
      .set(auth())
      .expect(200);
    const lineId = detail.body.data.lines[0].id as string;
    await request(server())
      .post(`/api/v1/pos/sales/${saleId}/returns`)
      .set(auth())
      .set('Idempotency-Key', randomUUID())
      .send({
        lines: [
          {
            saleLineId: lineId,
            quantity: 1,
            restock: false,
            reason: 'damaged item',
          },
        ],
        reason: 'damaged item',
        refundMethod: 'cash',
      })
      .expect(201);
    const movement: Array<{
      kind: string;
      amount_minor: number;
      shift_id: string;
    }> = await db.query(
      "SELECT kind,amount_minor::int,shift_id FROM cash_movements WHERE shop_id=$1 AND kind='refund'",
      [shopId],
    );
    expect(movement[0]).toMatchObject({
      kind: 'refund',
      amount_minor: -1000,
      shift_id: shiftId,
    });
    const stockEvents: Array<{ kind: string }> = await db.query(
      'SELECT kind FROM stock_movements WHERE shop_id=$1 AND product_id=$2 AND reference LIKE $3',
      [shopId, productId, `%${saleId}%`],
    );
    expect(stockEvents.map((event) => event.kind)).toEqual(['sale']);
  });

  it('claims a returned last unit once and moves it from sellable to supplier pending stock', async () => {
    const claimedProduct = randomUUID();
    const supplierId = randomUUID();
    await db.query(
      `INSERT INTO products(id,shop_id,category_id,name,price_minor,prep_time_minutes)
      SELECT $1,shop_id,category_id,'Claimed last unit',1000,1 FROM products WHERE id=$2`,
      [claimedProduct, productId],
    );
    await db.query(
      `INSERT INTO inventory_items(shop_id,product_id,barcode,plu,unit,kind,minimum,quick_quantities,online_enabled,pos_enabled,pos_price_minor,cost_mode)
      VALUES($1,$2,$3,'93001','piece','finished',1,'{1}',true,true,1000,'automatic')`,
      [shopId, claimedProduct, `claim-${claimedProduct}`],
    );
    await db.query(
      "INSERT INTO suppliers(id,shop_id,name,created_by) VALUES($1,$2,'Claim supplier',$3)",
      [supplierId, shopId, userId],
    );
    await request(server())
      .post('/api/v1/inventory/movements')
      .set(auth())
      .send({
        productId: claimedProduct,
        kind: 'opening',
        quantityDelta: 1,
        valueDeltaMinor: 500,
        reference: randomUUID(),
      })
      .expect(201);
    const sale = await request(server())
      .post('/api/v1/pos/sales')
      .set(auth())
      .set('Idempotency-Key', randomUUID())
      .send({
        lines: [{ productId: claimedProduct, quantity: 1 }],
        tenders: [{ method: 'online', amountMinor: 1000 }],
      })
      .expect(201);
    const saleId = sale.body.data.sale.id as string;
    const detail = await request(server())
      .get(`/api/v1/pos/sales/${saleId}`)
      .set(auth())
      .expect(200);
    const lineId = detail.body.data.lines[0].id as string;
    const key = randomUUID();
    const payload = {
      lines: [
        {
          saleLineId: lineId,
          quantity: 1,
          restock: false,
          disposition: 'supplier_claim',
          supplierId,
          reason: 'Supplier defect',
        },
      ],
      reason: 'Supplier defect',
      refundMethod: 'online',
    };
    const first = await request(server())
      .post(`/api/v1/pos/sales/${saleId}/returns`)
      .set(auth())
      .set('Idempotency-Key', key)
      .send(payload)
      .expect(201);
    const retry = await request(server())
      .post(`/api/v1/pos/sales/${saleId}/returns`)
      .set(auth())
      .set('Idempotency-Key', key)
      .send(payload)
      .expect(201);
    expect(retry.body.data.id).toBe(first.body.data.id);
    const stock: Array<{ on_hand: number; pending_return: number }> =
      await db.query(
        'SELECT on_hand::int,pending_return::int FROM inventory_items WHERE shop_id=$1 AND product_id=$2',
        [shopId, claimedProduct],
      );
    expect(stock[0]).toEqual({ on_hand: 1, pending_return: 1 });
    expect(stock[0].on_hand - stock[0].pending_return).toBe(0);
    const claims: Array<{ quantity: number }> = await db.query(
      'SELECT requested_quantity::int AS quantity FROM supplier_return_lines WHERE shop_id=$1 AND sale_return_line_id=(SELECT id FROM sale_return_lines WHERE shop_id=$1 AND sale_id=$2)',
      [shopId, saleId],
    );
    expect(claims).toEqual([{ quantity: 1 }]);
    const returns: Array<{ count: number }> = await db.query(
      'SELECT count(*)::int AS count FROM sale_returns WHERE shop_id=$1 AND sale_id=$2',
      [shopId, saleId],
    );
    expect(returns[0].count).toBe(1);
  });

  it('expires only the reservation, retains the held bill, and rechecks stock on resume', async () => {
    const heldProduct = randomUUID();
    await db.query(
      `INSERT INTO products(id,shop_id,category_id,name,price_minor,prep_time_minutes)
      SELECT $1,shop_id,category_id,'Held expiry item',1000,1 FROM products WHERE id=$2`,
      [heldProduct, productId],
    );
    await db.query(
      `INSERT INTO inventory_items(shop_id,product_id,barcode,plu,unit,kind,minimum,quick_quantities,online_enabled,pos_enabled,pos_price_minor,cost_mode)
      VALUES($1,$2,$3,'94001','piece','finished',1,'{1}',true,true,1000,'automatic')`,
      [shopId, heldProduct, `held-${heldProduct}`],
    );
    await request(server())
      .post('/api/v1/inventory/movements')
      .set(auth())
      .send({
        productId: heldProduct,
        kind: 'opening',
        quantityDelta: 1,
        valueDeltaMinor: 500,
        reference: randomUUID(),
      })
      .expect(201);
    const defaultSettings = await request(server())
      .get('/api/v1/pos/settings')
      .set(auth())
      .expect(200);
    expect(defaultSettings.body.data.holdMinutes).toBe(15);
    await db.query('UPDATE shops SET hold_minutes=2 WHERE id=$1', [shopId]);
    const configured = await request(server())
      .get('/api/v1/pos/settings')
      .set(auth())
      .expect(200);
    expect(configured.body.data.holdMinutes).toBe(2);
    const held = await request(server())
      .post('/api/v1/pos/held-bills')
      .set(auth())
      .set('Idempotency-Key', randomUUID())
      .send({ lines: [{ productId: heldProduct, quantity: 1 }] })
      .expect(201);
    const saleId = held.body.data.sale.id as string;
    await db.query(
      "UPDATE sales SET held_until=now()-interval '1 second' WHERE shop_id=$1 AND id=$2",
      [shopId, saleId],
    );
    const list = await request(server())
      .get('/api/v1/pos/held-bills')
      .set(auth())
      .expect(200);
    const heldRows = list.body.data.data as Array<{ id: string }>;
    expect(heldRows.some((row) => row.id === saleId)).toBe(true);
    const saved: Array<{ status: string; reservation_active: boolean }> =
      await db.query(
        'SELECT status,reservation_active FROM sales WHERE shop_id=$1 AND id=$2',
        [shopId, saleId],
      );
    expect(saved[0]).toEqual({ status: 'held', reservation_active: false });
    await request(server())
      .post('/api/v1/pos/sales')
      .set(auth())
      .set('Idempotency-Key', randomUUID())
      .send({
        lines: [{ productId: heldProduct, quantity: 1 }],
        tenders: [{ method: 'online', amountMinor: 1000 }],
      })
      .expect(201);
    await request(server())
      .post(`/api/v1/pos/held-bills/${saleId}/resume`)
      .set(auth())
      .expect(409);
    const retained: Array<{ status: string }> = await db.query(
      'SELECT status FROM sales WHERE shop_id=$1 AND id=$2',
      [shopId, saleId],
    );
    expect(retained[0].status).toBe('held');
  });

  it('exchanges an item with a price difference once on duplicate retry', async () => {
    const originalProductId = randomUUID();
    const replacementId = randomUUID();
    await db.query(
      `INSERT INTO products(id,shop_id,category_id,name,price_minor,prep_time_minutes)
      SELECT $1,shop_id,category_id,'Exchange original',1000,1 FROM products WHERE id=$2`,
      [originalProductId, productId],
    );
    await db.query(
      `INSERT INTO inventory_items(shop_id,product_id,barcode,plu,unit,kind,minimum,quick_quantities,online_enabled,pos_enabled,pos_price_minor,cost_mode)
      VALUES($1,$2,$3,'95000','piece','finished',1,'{1}',true,true,1000,'automatic')`,
      [shopId, originalProductId, `original-${originalProductId}`],
    );
    await db.query(
      `INSERT INTO products(id,shop_id,category_id,name,price_minor,prep_time_minutes)
      SELECT $1,shop_id,category_id,'Exchange replacement',1500,1 FROM products WHERE id=$2`,
      [replacementId, productId],
    );
    await db.query(
      `INSERT INTO inventory_items(shop_id,product_id,barcode,plu,unit,kind,minimum,quick_quantities,online_enabled,pos_enabled,pos_price_minor,cost_mode)
      VALUES($1,$2,$3,'95001','piece','finished',1,'{1}',true,true,1500,'automatic')`,
      [shopId, replacementId, `exchange-${replacementId}`],
    );
    await request(server())
      .post('/api/v1/inventory/movements')
      .set(auth())
      .send({
        productId: originalProductId,
        kind: 'opening',
        quantityDelta: 1,
        valueDeltaMinor: 500,
        reference: randomUUID(),
      })
      .expect(201);
    await request(server())
      .post('/api/v1/inventory/movements')
      .set(auth())
      .send({
        productId: replacementId,
        kind: 'opening',
        quantityDelta: 2,
        valueDeltaMinor: 1000,
        reference: randomUUID(),
      })
      .expect(201);
    const original = await request(server())
      .post('/api/v1/pos/sales')
      .set(auth())
      .set('Idempotency-Key', randomUUID())
      .send({
        lines: [{ productId: originalProductId, quantity: 1 }],
        tenders: [{ method: 'online', amountMinor: 1000 }],
      })
      .expect(201);
    const originalId = original.body.data.sale.id as string;
    const detail = await request(server())
      .get(`/api/v1/pos/sales/${originalId}`)
      .set(auth())
      .expect(200);
    const returnLineId = detail.body.data.lines[0].id as string;
    const exchangeKey = randomUUID();
    const exchange = () =>
      request(server())
        .post(`/api/v1/pos/sales/${originalId}/exchanges`)
        .set(auth())
        .set('Idempotency-Key', exchangeKey)
        .send({
          lines: [{ saleLineId: returnLineId, quantity: 1, restock: true }],
          replacementLines: [{ productId: replacementId, quantity: 1 }],
          tenders: [{ method: 'online', amountMinor: 500 }],
          reason: 'price difference exchange',
        });
    const first = await exchange().expect(201);
    const retry = await exchange().expect(201);
    expect(retry.body.data.replacementSaleId).toBe(
      first.body.data.replacementSaleId,
    );
    const replacementTenders: Array<{ amount_minor: number }> = await db.query(
      "SELECT amount_minor::int FROM sale_tenders WHERE shop_id=$1 AND sale_id=$2 AND kind='payment'",
      [shopId, first.body.data.replacementSaleId],
    );
    expect(replacementTenders).toEqual([{ amount_minor: 500 }]);
    const returnRows: Array<{ count: number }> = await db.query(
      'SELECT count(*)::int AS count FROM sale_returns WHERE shop_id=$1 AND sale_id=$2',
      [shopId, originalId],
    );
    expect(returnRows[0].count).toBe(1);
  });
});
