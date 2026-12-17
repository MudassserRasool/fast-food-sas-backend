/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment */
import { hash } from 'bcrypt';
import type { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { Server } from 'node:http';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/config/configure-app';
import { openTestDatabase, resetTestDatabase } from './reset-database';

describe('Customer OTP HTTP', () => {
  let app: INestApplication;
  let database: DataSource;
  let panelToken: string;
  const shopId = '10000000-0000-4000-8000-000000000006';
  const userId = '60000000-0000-4000-8000-000000000006';

  beforeAll(async () => {
    app = await NestFactory.create(AppModule, {
      logger: false,
      abortOnError: false,
    });
    configureApp(app);
    await app.init();
    database = await openTestDatabase();
    await database.query(
      "INSERT INTO shops (id,slug,name,owner_name,status) VALUES ($1,'otp-shop','OTP shop','Owner','approved')",
      [shopId],
    );
    await database.query(
      "INSERT INTO users (id,email,password_hash,role,shop_id) VALUES ($1,'otp-shop@fixture.invalid',$2,'shopkeeper',$3)",
      [userId, await hash('fixture-password', 4), shopId],
    );
    const login = await request(app.getHttpServer() as Server)
      .post('/api/v1/auth/login')
      .send({ email: 'otp-shop@fixture.invalid', password: 'fixture-password' })
      .expect(201);
    panelToken = login.body.data.accessToken as string;
  });

  afterAll(async () => {
    await resetTestDatabase(database);
    await database.destroy();
    await app.close();
  });

  it('issues, reveals, consumes a manual code and revokes the customer session', async () => {
    const issued = await request(app.getHttpServer() as Server)
      .post('/api/v1/public/shops/otp-shop/otp/request')
      .send({ phone: '03001234567' })
      .expect(201);
    const requestId = issued.body.data.requestId as string;
    expect(issued.body.data).toMatchObject({
      expiresIn: 300,
      delivery: 'manual',
    });

    const pending = await request(app.getHttpServer() as Server)
      .get('/api/v1/shop/otp-requests')
      .set('Authorization', `Bearer ${panelToken}`)
      .expect(200);
    expect(pending.body.data.data[0]).toMatchObject({
      id: requestId,
      method: 'manual',
    });
    expect(pending.body.data.data[0]).not.toHaveProperty('code');

    const revealed = await request(app.getHttpServer() as Server)
      .get(`/api/v1/shop/otp-requests/${requestId}/reveal`)
      .set('Authorization', `Bearer ${panelToken}`)
      .expect(200);
    expect(revealed.body.data.code).toMatch(/^\d{6}$/);
    const verificationAttempts = await Promise.all(
      Array.from({ length: 2 }, () =>
        request(app.getHttpServer() as Server)
          .post('/api/v1/public/shops/otp-shop/otp/verify')
          .send({
            phone: '+923001234567',
            code: revealed.body.data.code,
            name: 'Customer One',
          }),
      ),
    );
    expect(verificationAttempts.map(({ status }) => status).sort()).toEqual([
      201, 400,
    ]);
    const verified = verificationAttempts.find(({ status }) => status === 201)!;
    const customerToken = verified.body.data.accessToken as string;

    const profile = await request(app.getHttpServer() as Server)
      .get('/api/v1/customers/me')
      .set('Authorization', `Bearer ${customerToken}`)
      .expect(200);
    expect(profile.body.data).toMatchObject({ shopId, name: 'Customer One' });
    await request(app.getHttpServer() as Server)
      .get('/api/v1/shop/customers')
      .set('Authorization', `Bearer ${panelToken}`)
      .expect(200);
    await request(app.getHttpServer() as Server)
      .get('/api/v1/customers/me')
      .set('Authorization', `Bearer ${panelToken}`)
      .expect(401);
    await request(app.getHttpServer() as Server)
      .post('/api/v1/customers/logout')
      .set('Authorization', `Bearer ${customerToken}`)
      .expect(201);
    await request(app.getHttpServer() as Server)
      .get('/api/v1/customers/me')
      .set('Authorization', `Bearer ${customerToken}`)
      .expect(401);

    const pendingIssue = await request(app.getHttpServer() as Server)
      .post('/api/v1/public/shops/otp-shop/otp/request')
      .send({ phone: '03001234570' })
      .expect(201);
    const pendingId = pendingIssue.body.data.requestId as string;
    const pendingReveal = await request(app.getHttpServer() as Server)
      .get(`/api/v1/shop/otp-requests/${pendingId}/reveal`)
      .set('Authorization', `Bearer ${panelToken}`)
      .expect(200);
    await database.query("UPDATE shops SET status='suspended' WHERE id=$1", [
      shopId,
    ]);
    await request(app.getHttpServer() as Server)
      .post('/api/v1/public/shops/otp-shop/otp/verify')
      .send({ phone: '03001234570', code: pendingReveal.body.data.code })
      .expect(403);
    await database.query("UPDATE shops SET status='approved' WHERE id=$1", [
      shopId,
    ]);
  });

  it('refuses blocked phones at issue and verify with the saved reason', async () => {
    const issuePhone = '03001234568';
    await request(app.getHttpServer() as Server)
      .post('/api/v1/blocked-numbers')
      .set('Authorization', `Bearer ${panelToken}`)
      .send({ phone: issuePhone, reason: 'Repeated abuse' })
      .expect(201);
    const blockedIssue = await request(app.getHttpServer() as Server)
      .post('/api/v1/public/shops/otp-shop/otp/request')
      .send({ phone: issuePhone })
      .expect(403);
    expect(blockedIssue.body.error).toMatchObject({
      code: 'CUSTOMER_BLOCKED',
      message: 'Repeated abuse',
      details: { reason: 'Repeated abuse' },
    });

    const verifyPhone = '03001234569';
    const issued = await request(app.getHttpServer() as Server)
      .post('/api/v1/public/shops/otp-shop/otp/request')
      .send({ phone: verifyPhone })
      .expect(201);
    const otpId = issued.body.data.requestId as string;
    const revealed = await request(app.getHttpServer() as Server)
      .get(`/api/v1/shop/otp-requests/${otpId}/reveal`)
      .set('Authorization', `Bearer ${panelToken}`)
      .expect(200);
    await request(app.getHttpServer() as Server)
      .post('/api/v1/blocked-numbers')
      .set('Authorization', `Bearer ${panelToken}`)
      .send({ phone: verifyPhone, reason: 'Chargeback fraud' })
      .expect(201);
    const blockedVerify = await request(app.getHttpServer() as Server)
      .post('/api/v1/public/shops/otp-shop/otp/verify')
      .send({ phone: verifyPhone, code: revealed.body.data.code })
      .expect(403);
    expect(blockedVerify.body.error).toMatchObject({
      code: 'CUSTOMER_BLOCKED',
      message: 'Chargeback fraud',
      details: { reason: 'Chargeback fraud' },
    });
  });

  it('rejects login attempts for a non-approved shop and isolates customer sessions by tenant', async () => {
    await database.query("UPDATE shops SET status='pending' WHERE id=$1", [
      shopId,
    ]);
    await request(app.getHttpServer() as Server)
      .post('/api/v1/public/shops/otp-shop/otp/request')
      .send({ phone: '03001234570' })
      .expect(403);
    await database.query("UPDATE shops SET status='approved' WHERE id=$1", [
      shopId,
    ]);

    await request(app.getHttpServer() as Server)
      .get('/api/v1/shop/customers?shopId=10000000-0000-4000-8000-000000000007')
      .set('Authorization', `Bearer ${panelToken}`)
      .expect(403);
  });
});
