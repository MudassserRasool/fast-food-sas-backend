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

describe('Shop staff operational permissions', () => {
  let app: INestApplication, db: DataSource, server: Server, token: string;
  const shop = randomUUID(),
    other = randomUUID(),
    staff = randomUUID(),
    owner = randomUUID(),
    product = randomUUID(),
    category = randomUUID(),
    role = randomUUID();
  const slug = 'ops-' + shop.slice(0, 12);
  const password = randomUUID();
  const read = () =>
    request(server)
      .get('/api/v1/inventory/items')
      .auth(token, { type: 'bearer' });
  beforeAll(async () => {
    db = await new DataSource(databaseOptions(process.env)).initialize();
    await db.runMigrations();
    await db.query(
      "INSERT INTO shops(id,slug,name,owner_name,status,business_model_id) SELECT $1,$2,'Staff Test','Owner','approved',id FROM shop_models WHERE key='kiryana'",
      [shop, slug],
    );
    await db.query(
      "INSERT INTO shops(id,slug,name,owner_name,status) VALUES ($1,$2,'Other','Owner','approved')",
      [other, slug + '-other'],
    );
    const hashed = await hash(password, 4);
    await db.query(
      "INSERT INTO users(id,email,password_hash,role,shop_id) VALUES($1,$2,$3,'shopkeeper',$4)",
      [owner, slug + '@fixture.invalid', hashed, shop],
    );
    await db.query(
      "INSERT INTO staff_accounts(id,shop_id,username,display_name,password_hash,created_by) VALUES($1,$2,'teststaff','Staff',$3,$4)",
      [staff, shop, hashed, owner],
    );
    await db.query(
      "INSERT INTO staff_roles(id,shop_id,role_key,name,permissions) VALUES($1,$2,'manager_fixture','Manager fixture',ARRAY['inventory.view','inventory.adjust','pos.use','payments.collect'])",
      [role, shop],
    );
    await db.query(
      'INSERT INTO staff_account_roles(staff_id,shop_id,role_id) VALUES($1,$2,$3)',
      [staff, shop, role],
    );
    await db.query(
      "INSERT INTO categories(id,shop_id,name) VALUES($1,$2,'Test')",
      [category, shop],
    );
    await db.query(
      "INSERT INTO products(id,shop_id,category_id,name,price_minor,prep_time_minutes) VALUES ($1,$2,$3,'Rice',16000,5)",
      [product, shop, category],
    );
    await db.query(
      "INSERT INTO inventory_items(shop_id,product_id,barcode,plu,unit,kind,online_enabled,pos_enabled,pos_price_minor,cost_mode) VALUES($1,$2,'rice','10','kg','finished',true,true,16000,'automatic')",
      [shop, product],
    );
    app = await NestFactory.create(AppModule, {
      logger: false,
      abortOnError: false,
    });
    configureApp(app);
    await app.init();
    server = app.getHttpServer() as Server;
    const login = await request(server)
      .post('/api/v1/staff-auth/login')
      .send({ shopSlug: slug, username: 'teststaff', password })
      .expect(201);
    token = login.body.data.accessToken as string;
  });
  afterAll(async () => {
    await app?.close();
    await db?.destroy();
  });
  beforeEach(async () => {
    await db.query(
      'UPDATE staff_accounts SET must_change_password=false WHERE id=$1',
      [staff],
    );
  });
  it('requires a password change before acting and keeps settings owner-only', async () => {
    await db.query(
      'UPDATE staff_accounts SET must_change_password=true WHERE id=$1',
      [staff],
    );
    await read().expect(403);
    await request(server)
      .patch('/api/v1/pos/settings')
      .auth(token, { type: 'bearer' })
      .send({})
      .expect(403);
  });
  it('checks shop, discount and owner-only access before dispatch', async () => {
    await read().expect(200);
    await read().query({ shopId: other }).expect(403);
    await request(server)
      .patch('/api/v1/orders/' + randomUUID() + '/payment')
      .auth(token, { type: 'bearer' })
      .send({ action: 'confirm' })
      .expect(403);
    await request(server)
      .patch('/api/v1/orders/' + randomUUID() + '/payment')
      .auth(token, { type: 'bearer' })
      .send({ action: 'not_received' })
      .expect(404);
    await request(server)
      .post('/api/v1/pos/sales')
      .auth(token, { type: 'bearer' })
      .send({
        lines: [
          { productId: product, quantity: 1000, discount: { amountMinor: 1 } },
        ],
      })
      .expect(403);
    await request(server)
      .patch('/api/v1/pos/settings')
      .auth(token, { type: 'bearer' })
      .send({})
      .expect(403);
  });
  it('attributes movement and audit to the employee, refusing cross-shop attribution', async () => {
    const receipt = await request(server)
      .post('/api/v1/inventory/movements')
      .auth(token, { type: 'bearer' })
      .send({
        productId: product,
        quantityDelta: 1000,
        valueDeltaMinor: 10000,
        kind: 'opening',
        reference: randomUUID(),
      })
      .expect(201);
    expect(receipt.body.data.actorId).toBe(staff);
    const audit = (id: string) =>
      db.query(
        "INSERT INTO audit_logs(shop_id,actor_type,actor_id,action,entity_type,entity_id) VALUES($1,'user',$2,'test','product',$3) RETURNING actor_type",
        [id, staff, product],
      );
    expect(await audit(shop)).toEqual([{ actor_type: 'staff' }]);
    await expect(audit(other)).rejects.toThrow('Staff audit tenant mismatch');
  });
  it('rechecks permissions, feature access and revocation on the same token', async () => {
    await db.query(
      "INSERT INTO staff_permission_overrides(staff_id,shop_id,permission,effect) VALUES($1,$2,'inventory.view','deny')",
      [staff, shop],
    );
    await read().expect(403);
    await db.query('DELETE FROM staff_permission_overrides WHERE staff_id=$1', [
      staff,
    ]);
    await read().expect(200);
    await db.query('UPDATE shops SET business_model_id=NULL WHERE id=$1', [
      shop,
    ]);
    await read().expect(403);
    await db.query(
      'UPDATE staff_sessions SET revoked_at=now() WHERE staff_id=$1',
      [staff],
    );
    await read().expect(401);
  });
});
