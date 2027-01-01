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

describe('POS employee discount cap E2E', () => {
  let app: INestApplication;
  let db: DataSource;
  let server: Server;
  let ownerToken: string;
  let staffToken: string;

  const shopId = randomUUID();
  const ownerId = randomUUID();
  const staffId = randomUUID();
  const categoryId = randomUUID();
  const productId = randomUUID();
  const roleId = randomUUID();
  const slug = `discount-${shopId.slice(0, 8)}`;
  const password = randomUUID();
  const staffPassword = randomUUID();
  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

  beforeAll(async () => {
    db = await openTestDatabase(true);
    await db.query(
      "INSERT INTO shops(id,slug,name,owner_name,status,business_model_id) SELECT $1,$2,'Discount E2E','Owner','approved',id FROM shop_models WHERE key='kiryana'",
      [shopId, slug],
    );
    await db.query(
      "INSERT INTO users(id,email,password_hash,role,shop_id) VALUES($1,$2,$3,'shopkeeper',$4)",
      [ownerId, `${slug}@fixture.invalid`, await hash(password, 4), shopId],
    );
    await db.query(
      "INSERT INTO staff_accounts(id,shop_id,username,display_name,password_hash,must_change_password,location_exempt,created_by) VALUES($1,$2,'cashier','Discount cashier',$3,false,true,$4)",
      [staffId, shopId, await hash(staffPassword, 4), ownerId],
    );
    await db.query(
      "INSERT INTO staff_roles(id,shop_id,role_key,name,permissions) VALUES($1,$2,'discount-e2e','Discount E2E',ARRAY['pos.use','payments.collect'])",
      [roleId, shopId],
    );
    await db.query(
      'INSERT INTO staff_account_roles(staff_id,shop_id,role_id) VALUES($1,$2,$3)',
      [staffId, shopId, roleId],
    );
    await db.query(
      "INSERT INTO categories(id,shop_id,name) VALUES($1,$2,'Discount test')",
      [categoryId, shopId],
    );
    await db.query(
      "INSERT INTO products(id,shop_id,category_id,name,price_minor,prep_time_minutes) VALUES($1,$2,$3,'Discount item',10000,0)",
      [productId, shopId, categoryId],
    );
    await db.query(
      "INSERT INTO inventory_items(shop_id,product_id,barcode,plu,unit,kind,online_enabled,pos_enabled,pos_price_minor,cost_mode) VALUES($1,$2,$3,'77001','piece','finished',true,true,10000,'automatic')",
      [shopId, productId, `discount-${productId}`],
    );
    await db.query(
      "INSERT INTO stock_movements(shop_id,product_id,kind,quantity_delta,value_delta_minor,reference,actor_id) VALUES($1,$2,'opening',20,20000,'discount-e2e-opening',$3)",
      [shopId, productId, ownerId],
    );

    app = await NestFactory.create(AppModule, {
      logger: false,
      abortOnError: false,
    });
    configureApp(app);
    await app.init();
    server = app.getHttpServer() as Server;
    const ownerLogin = await request(server)
      .post('/api/v1/auth/login')
      .send({ email: `${slug}@fixture.invalid`, password })
      .expect(201);
    ownerToken = ownerLogin.body.data.accessToken as string;
    const staffLogin = await request(server)
      .post('/api/v1/staff-auth/login')
      .send({ shopSlug: slug, username: 'cashier', password: staffPassword })
      .expect(201);
    staffToken = staffLogin.body.data.accessToken as string;
    await request(server)
      .patch('/api/v1/pos/settings')
      .set(auth(ownerToken))
      .send({ returnWindowDays: 7, staffDiscountPercent: 10 })
      .expect(200);
  });

  afterAll(async () => {
    await app?.close();
    await db?.destroy();
  });

  it('requires discount permission and applies the cumulative cap to staff held checkout while allowing owner checkout', async () => {
    const denied = await request(server)
      .post('/api/v1/pos/held-bills')
      .set(auth(staffToken))
      .set('Idempotency-Key', `discount-denied-${randomUUID()}`)
      .send({
        lines: [
          {
            productId,
            quantity: 1,
            discount: { kind: 'amount', value: 500 },
          },
        ],
      })
      .expect(403);
    expect(denied.body.error.code).toBe('STAFF_PERMISSION_DENIED');
    expect(denied.body.error.details.permission).toBe('discount.apply');

    await db.query(
      "UPDATE staff_roles SET permissions=permissions||ARRAY['discount.apply'] WHERE shop_id=$1 AND id=$2",
      [shopId, roleId],
    );

    const underCap = await request(server)
      .post('/api/v1/pos/held-bills')
      .set(auth(staffToken))
      .set('Idempotency-Key', `discount-under-${randomUUID()}`)
      .send({
        lines: [
          {
            productId,
            quantity: 1,
            discount: { kind: 'amount', value: 500 },
          },
        ],
        discount: { kind: 'amount', value: 475 },
      })
      .expect(201);
    const underCapId = underCap.body.data.sale.id as string;
    await request(server)
      .post(`/api/v1/pos/held-bills/${underCapId}/checkout`)
      .set(auth(staffToken))
      .set('Idempotency-Key', `discount-under-checkout-${randomUUID()}`)
      .send({ tenders: [{ method: 'online', amountMinor: 9025 }] })
      .expect(201);

    const overCap = await request(server)
      .post('/api/v1/pos/held-bills')
      .set(auth(staffToken))
      .set('Idempotency-Key', `discount-over-${randomUUID()}`)
      .send({
        lines: [
          {
            productId,
            quantity: 1,
            discount: { kind: 'amount', value: 600 },
          },
        ],
        discount: { kind: 'amount', value: 500 },
      })
      .expect(201);
    const overCapId = overCap.body.data.sale.id as string;
    const staffCheckout = await request(server)
      .post(`/api/v1/pos/held-bills/${overCapId}/checkout`)
      .set(auth(staffToken))
      .set('Idempotency-Key', `discount-over-staff-${randomUUID()}`)
      .send({ tenders: [{ method: 'online', amountMinor: 8900 }] })
      .expect(403);
    expect(staffCheckout.body.error.code).toBe('DISCOUNT_OWNER_REQUIRED');
    expect(
      await db.query('SELECT status FROM sales WHERE shop_id=$1 AND id=$2', [
        shopId,
        overCapId,
      ]),
    ).toEqual([{ status: 'held' }]);

    await request(server)
      .post(`/api/v1/pos/held-bills/${overCapId}/checkout`)
      .set(auth(ownerToken))
      .set('Idempotency-Key', `discount-over-owner-${randomUUID()}`)
      .send({ tenders: [{ method: 'online', amountMinor: 8900 }] })
      .expect(201);
    expect(
      await db.query(
        'SELECT status,discount_minor::int FROM sales WHERE shop_id=$1 AND id=$2',
        [shopId, overCapId],
      ),
    ).toEqual([{ status: 'completed', discount_minor: 1100 }]);
    expect(
      await db.query(
        'SELECT discount_minor::int FROM sales WHERE shop_id=$1 AND id=$2',
        [shopId, underCapId],
      ),
    ).toEqual([{ discount_minor: 975 }]);
  });
});
