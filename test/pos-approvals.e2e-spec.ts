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
import { databaseOptions } from '../src/core/database/database-options';

describe('POS owner exception HTTP', () => {
  let app: INestApplication;
  let db: DataSource;
  let token: string;
  let staffToken: string;
  let shopId: string;
  let productId: string;
  const server = () => app.getHttpServer() as Server;
  const auth = () => ({ Authorization: `Bearer ${token}` });

  beforeAll(async () => {
    db = await new DataSource(databaseOptions(process.env)).initialize();
    await db.runMigrations();
    const suffix = randomUUID().slice(0, 8);
    shopId = randomUUID();
    productId = randomUUID();
    const userId = randomUUID();
    const staffId = randomUUID();
    const staffRoleId = randomUUID();
    const categoryId = randomUUID();
    const slug = `pos-approval-${suffix}`;
    await db.query(
      "INSERT INTO shops(id,slug,name,owner_name,status,business_model_id) SELECT $1,$2,'POS Approval','Owner','approved',id FROM shop_models WHERE key='kiryana'",
      [shopId, slug],
    );
    await db.query(
      "INSERT INTO users(id,email,password_hash,role,shop_id) VALUES($1,$2,$3,'shopkeeper',$4)",
      [
        userId,
        `${slug}@fixture.invalid`,
        await hash('approval-fixture-password', 4),
        shopId,
      ],
    );
    await db.query(
      "INSERT INTO staff_accounts(id,shop_id,username,display_name,password_hash,created_by,must_change_password) VALUES($1,$2,'pos-review','POS Review',$3,$4,false)",
      [
        staffId,
        shopId,
        await hash('staff-approval-fixture-password', 4),
        userId,
      ],
    );
    await db.query(
      "INSERT INTO staff_roles(id,shop_id,role_key,name,permissions) VALUES($1,$2,'cashier_fixture','Cashier fixture',ARRAY['pos.use','payments.collect'])",
      [staffRoleId, shopId],
    );
    await db.query(
      'INSERT INTO staff_account_roles(staff_id,shop_id,role_id) VALUES($1,$2,$3)',
      [staffId, shopId, staffRoleId],
    );
    await db.query(
      "INSERT INTO categories(id,shop_id,name) VALUES($1,$2,'Approval')",
      [categoryId, shopId],
    );
    await db.query(
      "INSERT INTO products(id,shop_id,category_id,name,price_minor,prep_time_minutes) VALUES($1,$2,$3,'Below cost',1000,1)",
      [productId, shopId, categoryId],
    );
    await db.query(
      "INSERT INTO inventory_items(shop_id,product_id,barcode,plu,unit,kind,minimum,quick_quantities,online_enabled,pos_enabled,pos_price_minor,cost_mode) VALUES($1,$2,$3,'96001','piece','finished',1,'{1}',true,true,1000,'automatic')",
      [shopId, productId, `approval-${suffix}`],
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
        password: 'approval-fixture-password',
      })
      .expect(201);
    token = login.body.data.accessToken as string;
    const staffLogin = await request(server())
      .post('/api/v1/staff-auth/login')
      .send({
        shopSlug: slug,
        username: 'pos-review',
        password: 'staff-approval-fixture-password',
      })
      .expect(201);
    staffToken = staffLogin.body.data.accessToken as string;
  });

  afterAll(async () => {
    await app?.close();
    await db?.destroy();
  });

  it('blocks below-cost checkout without owner reason and audits the owner exception', async () => {
    await request(server())
      .post('/api/v1/inventory/movements')
      .set(auth())
      .send({
        productId,
        kind: 'opening',
        quantityDelta: 1,
        valueDeltaMinor: 2000,
        reference: randomUUID(),
      })
      .expect(201);
    const base = {
      lines: [{ productId, quantity: 1 }],
      tenders: [{ method: 'online', amountMinor: 1000 }],
    };
    await request(server())
      .post('/api/v1/pos/sales')
      .set(auth())
      .set('Idempotency-Key', randomUUID())
      .send(base)
      .expect(403);
    const approved = await request(server())
      .post('/api/v1/pos/sales')
      .set(auth())
      .set('Idempotency-Key', randomUUID())
      .send({
        ...base,
        belowCostApprovalReason: 'Owner approved one-time below-cost sale',
      })
      .expect(201);
    const saleId = approved.body.data.sale.id as string;
    const audit: Array<{ action: string; actor_id: string }> = await db.query(
      "SELECT action,actor_id FROM audit_logs WHERE shop_id=$1 AND entity_id=$2 AND action='below_cost_approved'",
      [shopId, saleId],
    );
    expect(audit).toHaveLength(1);
  });

  it('requires owner reason beyond the configured return window', async () => {
    const lateProduct = randomUUID();
    await db.query(
      `INSERT INTO products(id,shop_id,category_id,name,price_minor,prep_time_minutes)
       SELECT $1,shop_id,category_id,'Late return',1000,1 FROM products WHERE id=$2`,
      [lateProduct, productId],
    );
    await db.query(
      `INSERT INTO inventory_items(shop_id,product_id,barcode,plu,unit,kind,minimum,quick_quantities,online_enabled,pos_enabled,pos_price_minor,cost_mode)
       VALUES($1,$2,$3,'96002','piece','finished',1,'{1}',true,true,1000,'automatic')`,
      [shopId, lateProduct, `late-${lateProduct}`],
    );
    await request(server())
      .post('/api/v1/inventory/movements')
      .set(auth())
      .send({
        productId: lateProduct,
        kind: 'opening',
        quantityDelta: 2,
        valueDeltaMinor: 1000,
        reference: randomUUID(),
      })
      .expect(201);
    const sale = await request(server())
      .post('/api/v1/pos/sales')
      .set(auth())
      .set('Idempotency-Key', randomUUID())
      .send({
        lines: [{ productId: lateProduct, quantity: 1 }],
        tenders: [{ method: 'online', amountMinor: 1000 }],
      })
      .expect(201);
    const saleId = sale.body.data.sale.id as string;
    const detail = await request(server())
      .get(`/api/v1/pos/sales/${saleId}`)
      .set(auth())
      .expect(200);
    const lineId = detail.body.data.lines[0].id as string;
    expect(detail.body.data.sale.costMinor).not.toBeNull();
    expect(detail.body.data.lines[0].cost_minor).not.toBeNull();
    const staffDetail = await request(server())
      .get(`/api/v1/pos/sales/${saleId}`)
      .auth(staffToken, { type: 'bearer' })
      .expect(200);
    expect(staffDetail.body.data.sale).not.toHaveProperty('costMinor');
    expect(staffDetail.body.data.sale).not.toHaveProperty('approvalReason');
    expect(staffDetail.body.data.lines[0]).not.toHaveProperty('cost_minor');
    await request(server())
      .post(`/api/v1/pos/sales/${saleId}/returns`)
      .auth(staffToken, { type: 'bearer' })
      .send({ approvalReason: 'manager said okay' })
      .expect(403);
    await request(server())
      .post(`/api/v1/pos/sales/${saleId}/exchanges`)
      .auth(staffToken, { type: 'bearer' })
      .send({ approvalReason: 'manager said okay' })
      .expect(403);
    await db.query(
      "UPDATE sales SET created_at=now()-interval '9 days' WHERE id=$1",
      [saleId],
    );
    const body = {
      lines: [{ saleLineId: lineId, quantity: 1, restock: true }],
      reason: 'late return',
      refundMethod: 'online',
    };
    await request(server())
      .post(`/api/v1/pos/sales/${saleId}/returns`)
      .set(auth())
      .set('Idempotency-Key', randomUUID())
      .send(body)
      .expect(403);
    await request(server())
      .post(`/api/v1/pos/sales/${saleId}/returns`)
      .set(auth())
      .set('Idempotency-Key', randomUUID())
      .send({ ...body, approvalReason: 'Owner approved late return' })
      .expect(201);
  });
});
