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

describe('Cross-channel recipe stock HTTP acceptance', () => {
  let app: INestApplication;
  let db: DataSource;
  let token: string;
  let shopId: string;
  let ownerId: string;
  let ingredientId: string;
  let onlineRecipeId: string;
  let posRecipeId: string;
  let slug: string;
  const server = () => app.getHttpServer() as Server;
  const auth = () => ({ Authorization: `Bearer ${token}` });

  beforeAll(async () => {
    db = await openTestDatabase(true);
    const suffix = randomUUID().slice(0, 8);
    shopId = randomUUID();
    ownerId = randomUUID();
    ingredientId = randomUUID();
    onlineRecipeId = randomUUID();
    posRecipeId = randomUUID();
    slug = `recipe-race-${suffix}`;
    const categoryId = randomUUID();
    await db.query(
      "INSERT INTO shops(id,slug,name,owner_name,status,business_model_id) SELECT $1,$2,'Recipe Race','Owner','approved',id FROM shop_models WHERE key='kiryana'",
      [shopId, slug],
    );
    await db.query(
      "INSERT INTO users(id,email,password_hash,role,shop_id) VALUES($1,$2,$3,'shopkeeper',$4)",
      [
        ownerId,
        `${slug}@fixture.invalid`,
        await hash('recipe-race-password', 4),
        shopId,
      ],
    );
    await db.query(
      "INSERT INTO categories(id,shop_id,name) VALUES($1,$2,'Recipes')",
      [categoryId, shopId],
    );
    await db.query(
      `INSERT INTO products(id,shop_id,category_id,name,price_minor,prep_time_minutes)
       VALUES($1,$2,$3,'Shared ingredient',100,1),($4,$2,$3,'Online recipe',1000,1),($5,$2,$3,'POS recipe',1000,1)`,
      [ingredientId, shopId, categoryId, onlineRecipeId, posRecipeId],
    );
    await db.query(
      `INSERT INTO inventory_items(shop_id,product_id,barcode,plu,unit,kind,minimum,quick_quantities,
        online_enabled,pos_enabled,pos_price_minor,cost_mode)
       VALUES($1,$2,$3,'94301','piece','raw',1,'{1}',false,false,100,'automatic'),
             ($1,$4,$5,'94302','piece','finished',1,'{1}',true,false,1000,'recipe'),
             ($1,$6,$7,'94303','piece','finished',1,'{1}',false,true,1000,'recipe')`,
      [
        shopId,
        ingredientId,
        `ingredient-${suffix}`,
        onlineRecipeId,
        `online-recipe-${suffix}`,
        posRecipeId,
        `pos-recipe-${suffix}`,
      ],
    );
    await db.query(
      `INSERT INTO inventory_recipes(shop_id,product_id,ingredient_id,quantity)
       VALUES($1,$2,$3,1),($1,$4,$3,1)`,
      [shopId, onlineRecipeId, ingredientId, posRecipeId],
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
        password: 'recipe-race-password',
      })
      .expect(201);
    token = login.body.data.accessToken as string;
  });

  afterAll(async () => {
    await app?.close();
    await db?.destroy();
  });

  it('allows one recipe channel to consume the last shared ingredient and preserves both cost snapshots after restock', async () => {
    await request(server())
      .post('/api/v1/inventory/movements')
      .set(auth())
      .send({
        productId: ingredientId,
        kind: 'opening',
        quantityDelta: 1,
        valueDeltaMinor: 100,
        reference: `recipe-race-opening-${randomUUID()}`,
      })
      .expect(201);

    const onlineAttempt = request(server())
      .post(`/api/v1/public/shops/${slug}/orders`)
      .set('Idempotency-Key', `online-race-${randomUUID()}`)
      .send({
        items: [{ productId: onlineRecipeId, quantity: 1 }],
        paymentMethod: 'cod',
        phone: '03001234567',
        name: 'Recipe race buyer',
      });
    const posAttempt = request(server())
      .post('/api/v1/pos/sales')
      .set(auth())
      .set('Idempotency-Key', `pos-race-${randomUUID()}`)
      .send({
        lines: [{ productId: posRecipeId, quantity: 1 }],
        tenders: [{ method: 'online', amountMinor: 1000 }],
      });
    const [online, pos] = await Promise.all([onlineAttempt, posAttempt]);
    const onlineWon = online.status === 201;
    const posWon = pos.status === 201;
    expect(Number(onlineWon) + Number(posWon)).toBe(1);
    expect([400, 409]).toContain(onlineWon ? pos.status : online.status);

    let firstSnapshotMinor: number;
    let winnerOrderId: string | null = null;
    let winnerSaleId: string | null = null;
    if (onlineWon) {
      winnerOrderId = online.body.data.orderId as string;
      await request(server())
        .patch(`/api/v1/orders/${winnerOrderId}/status`)
        .set(auth())
        .send({ status: 'in_progress' })
        .expect(200);
      await request(server())
        .patch(`/api/v1/orders/${winnerOrderId}/status`)
        .set(auth())
        .send({ status: 'done' })
        .expect(200);
      const [snapshot] = await db.query<Array<{ cost_minor: number }>>(
        'SELECT cost_minor::int FROM online_stock_parts WHERE shop_id=$1 AND order_id=$2',
        [shopId, winnerOrderId],
      );
      firstSnapshotMinor = snapshot.cost_minor;
    } else {
      winnerSaleId = pos.body.data.sale.id as string;
      const [snapshot] = await db.query<Array<{ cost_minor: number }>>(
        'SELECT cost_minor::int FROM sale_lines WHERE shop_id=$1 AND sale_id=$2',
        [shopId, winnerSaleId],
      );
      firstSnapshotMinor = snapshot.cost_minor;
    }
    expect(firstSnapshotMinor).toBe(100);
    expect(
      await db.query(
        'SELECT on_hand::int,reserved::int,pending_return::int,value_minor::int FROM inventory_items WHERE shop_id=$1 AND product_id=$2',
        [shopId, ingredientId],
      ),
    ).toEqual([{ on_hand: 0, reserved: 0, pending_return: 0, value_minor: 0 }]);

    await request(server())
      .post('/api/v1/inventory/movements')
      .set(auth())
      .send({
        productId: ingredientId,
        kind: 'purchase',
        quantityDelta: 1,
        valueDeltaMinor: 300,
        reference: `recipe-race-higher-cost-${randomUUID()}`,
      })
      .expect(201);

    let secondSnapshotMinor: number;
    if (onlineWon) {
      const next = await request(server())
        .post('/api/v1/pos/sales')
        .set(auth())
        .set('Idempotency-Key', `pos-after-restock-${randomUUID()}`)
        .send({
          lines: [{ productId: posRecipeId, quantity: 1 }],
          tenders: [{ method: 'online', amountMinor: 1000 }],
        })
        .expect((response) => {
          if (response.status !== 201)
            throw new Error(JSON.stringify(response.body));
        });
      const [snapshot] = await db.query<Array<{ cost_minor: number }>>(
        'SELECT cost_minor::int FROM sale_lines WHERE shop_id=$1 AND sale_id=$2',
        [shopId, next.body.data.sale.id],
      );
      secondSnapshotMinor = snapshot.cost_minor;
    } else {
      const next = await request(server())
        .post(`/api/v1/public/shops/${slug}/orders`)
        .set('Idempotency-Key', `online-after-restock-${randomUUID()}`)
        .send({
          items: [{ productId: onlineRecipeId, quantity: 1 }],
          paymentMethod: 'cod',
          phone: '03001234567',
          name: 'Recipe race buyer',
        })
        .expect(201);
      const orderId = next.body.data.orderId as string;
      await request(server())
        .patch(`/api/v1/orders/${orderId}/status`)
        .set(auth())
        .send({ status: 'in_progress' })
        .expect(200);
      await request(server())
        .patch(`/api/v1/orders/${orderId}/status`)
        .set(auth())
        .send({ status: 'done' })
        .expect(200);
      const [snapshot] = await db.query<Array<{ cost_minor: number }>>(
        'SELECT cost_minor::int FROM online_stock_parts WHERE shop_id=$1 AND order_id=$2',
        [shopId, orderId],
      );
      secondSnapshotMinor = snapshot.cost_minor;
    }
    expect(secondSnapshotMinor).toBe(300);

    if (winnerSaleId) {
      const [historical] = await db.query<Array<{ cost_minor: number }>>(
        'SELECT cost_minor::int FROM sale_lines WHERE shop_id=$1 AND sale_id=$2',
        [shopId, winnerSaleId],
      );
      expect(historical.cost_minor).toBe(100);
    }
    if (winnerOrderId) {
      const [historical] = await db.query<Array<{ cost_minor: number }>>(
        'SELECT cost_minor::int FROM online_stock_parts WHERE shop_id=$1 AND order_id=$2',
        [shopId, winnerOrderId],
      );
      expect(historical.cost_minor).toBe(100);
    }
    expect(
      await db.query(
        `SELECT i.on_hand::int AS on_hand,i.reserved::int AS reserved,i.pending_return::int AS pending_return,
          i.value_minor::int AS value_minor,SUM(m.quantity_delta)::int AS ledger_units,
          SUM(m.reserved_delta)::int AS ledger_reserved,SUM(m.pending_delta)::int AS ledger_pending,
          SUM(m.value_delta_minor)::int AS ledger_value,
          COUNT(*) FILTER (WHERE m.kind='sale')::int AS sale_movements
         FROM inventory_items i JOIN stock_movements m USING(shop_id,product_id)
         WHERE i.shop_id=$1 AND i.product_id=$2 GROUP BY i.shop_id,i.product_id`,
        [shopId, ingredientId],
      ),
    ).toEqual([
      {
        on_hand: 0,
        reserved: 0,
        pending_return: 0,
        value_minor: 0,
        ledger_units: 0,
        ledger_reserved: 0,
        ledger_pending: 0,
        ledger_value: 0,
        sale_movements: 2,
      },
    ]);
  });
});
