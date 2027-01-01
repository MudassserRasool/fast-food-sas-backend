/* eslint-disable @typescript-eslint/no-unsafe-member-access */
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import type { Server } from 'node:http';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/config/configure-app';
import { AuthRepository } from '../src/modules/auth/auth.repository';
import { openTestDatabase, resetTestDatabase } from './reset-database';

describe('Operating policy HTTP and migration behavior', () => {
  let app: INestApplication;
  let database: DataSource;
  let shopkeeperToken: string;
  let adminToken: string;
  const shopId = randomUUID();
  const otherShopId = randomUUID();
  const shopkeeperId = randomUUID();
  const adminId = randomUUID();
  const passwordHash = 'test-only-no-login-hash';

  beforeAll(async () => {
    process.env.JWT_SECRET =
      'fixture-only-jwt-secret-with-more-than-32-characters';
    process.env.FILE_SHARE_SECRET =
      'fixture-only-file-share-secret-more-than-32-characters';
    process.env.OTP_ENCRYPTION_KEY = '0123456789abcdef0123456789abcdef';
    process.env.IDEMPOTENCY_ENCRYPTION_KEY = 'abcdef0123456789abcdef0123456789';

    database = await openTestDatabase(true);

    app = await NestFactory.create(AppModule, {
      logger: false,
      abortOnError: false,
    });
    configureApp(app);
    await app.init();

    const models: Array<{ id: string }> = await database.query(
      "SELECT id FROM shop_models WHERE key='fast_food'",
    );
    const modelId = models[0].id;
    await database.query(
      `INSERT INTO shops (id,slug,name,owner_name,status,business_model_id)
       VALUES ($1,$2,'Operating policy shop','Fixture owner','approved',$3),
              ($4,$5,'Other policy shop','Fixture owner','approved',$3)`,
      [
        shopId,
        `policy-${shopId.replaceAll('-', '')}`,
        modelId,
        otherShopId,
        `policy-${otherShopId.replaceAll('-', '')}`,
      ],
    );
    await database.query(
      `INSERT INTO users (id,email,password_hash,role,shop_id)
       VALUES ($1,'policy-owner@fixture.invalid',$3,'shopkeeper',$2),
              ($4,'policy-admin@fixture.invalid',$3,'super_admin',NULL)`,
      [shopkeeperId, shopId, passwordHash, adminId],
    );

    const auth = app.get(AuthRepository);
    const jwt = app.get(JwtService);
    const sessions = await Promise.all([
      auth.createSession(shopkeeperId, randomUUID(), randomUUID()),
      auth.createSession(adminId, randomUUID(), randomUUID()),
    ]);
    [shopkeeperToken, adminToken] = await Promise.all([
      jwt.signAsync({ sub: shopkeeperId, sid: sessions[0].id }),
      jwt.signAsync({ sub: adminId, sid: sessions[1].id }),
    ]);
  });

  afterAll(async () => {
    if (app) await app.close();
    if (database?.isInitialized) {
      await resetTestDatabase(database);
      await database.destroy();
    }
  });

  it('ships the Fast Food and Kiryana migration defaults with nullable shop overrides', async () => {
    const models: Array<{ key: string; cutoff_minutes: number }> =
      await database.query(
        `SELECT key,cutoff_minutes FROM shop_models
         WHERE key IN ('fast_food','kiryana') ORDER BY key`,
      );
    expect(models).toEqual([
      { key: 'fast_food', cutoff_minutes: 240 },
      { key: 'kiryana', cutoff_minutes: 0 },
    ]);
    const shops: Array<{ cutoff_minutes: number | null }> =
      await database.query('SELECT cutoff_minutes FROM shops WHERE id=$1', [
        shopId,
      ]);
    expect(shops[0].cutoff_minutes).toBeNull();
  });

  it('inherits model policy and resolves a shop override, then resets to inheritance', async () => {
    const server = request(app.getHttpServer() as Server);
    const initial = await server
      .get('/api/v1/operating-policy/me')
      .auth(shopkeeperToken, { type: 'bearer' })
      .expect(200);
    expect(initial.body.data).toMatchObject({
      values: { cutoff_minutes: null },
      defaults: { cutoff_minutes: 240 },
    });

    await server
      .patch('/api/v1/operating-policy/me')
      .auth(shopkeeperToken, { type: 'bearer' })
      .send({ cutoff_minutes: 75 })
      .expect(200)
      .expect(({ body }) =>
        expect(body.data).toMatchObject({
          values: { cutoff_minutes: 75 },
          defaults: { cutoff_minutes: 240 },
        }),
      );

    await server
      .patch('/api/v1/operating-policy/me')
      .auth(shopkeeperToken, { type: 'bearer' })
      .send({ cutoff_minutes: null })
      .expect(200)
      .expect(({ body }) =>
        expect(body.data).toMatchObject({
          values: { cutoff_minutes: null },
          defaults: { cutoff_minutes: 240 },
        }),
      );
  });

  it('denies cross-role target access and validates policy values', async () => {
    const server = request(app.getHttpServer() as Server);
    const modelRows: Array<{ id: string }> = await database.query(
      "SELECT id FROM shop_models WHERE key='fast_food'",
    );
    await server
      .get(`/api/v1/operating-policy/model.${modelRows[0].id}`)
      .auth(shopkeeperToken, { type: 'bearer' })
      .expect(403);
    await server
      .get('/api/v1/operating-policy/me')
      .auth(adminToken, { type: 'bearer' })
      .expect(403);
    await server
      .get(`/api/v1/operating-policy/shop.${otherShopId}`)
      .auth(shopkeeperToken, { type: 'bearer' })
      .expect(403);
    for (const cutoff of [-1, 1440, 12.5, '75']) {
      await server
        .patch('/api/v1/operating-policy/me')
        .auth(shopkeeperToken, { type: 'bearer' })
        .send({ cutoff_minutes: cutoff })
        .expect(400);
    }
    await server
      .patch(`/api/v1/operating-policy/model.${modelRows[0].id}`)
      .auth(adminToken, { type: 'bearer' })
      .send({ cutoff_minutes: null })
      .expect(400);
  });

  it('audits shop policy changes and resets with before/after values', async () => {
    const server = request(app.getHttpServer() as Server);
    const models: Array<{ id: string }> = await database.query(
      "SELECT id FROM shop_models WHERE key='fast_food'",
    );
    const modelId = models[0].id;
    await server
      .patch(`/api/v1/operating-policy/model.${modelId}`)
      .auth(adminToken, { type: 'bearer' })
      .send({ cutoff_minutes: 300 })
      .expect(200);
    await server
      .patch(`/api/v1/operating-policy/model.${modelId}`)
      .auth(adminToken, { type: 'bearer' })
      .send({ cutoff_minutes: 240 })
      .expect(200);
    const modelEntries: Array<{
      before: { cutoff_minutes: number };
      after: { cutoff_minutes: number };
    }> = await database.query(
      `SELECT before,after FROM audit_logs
       WHERE action='operating_policy.updated' AND entity_type='shop_model' AND entity_id=$1
       ORDER BY created_at`,
      [modelId],
    );
    expect(modelEntries.slice(-2)).toMatchObject([
      { before: { cutoff_minutes: 240 }, after: { cutoff_minutes: 300 } },
      { before: { cutoff_minutes: 300 }, after: { cutoff_minutes: 240 } },
    ]);

    await server
      .patch('/api/v1/operating-policy/me')
      .auth(shopkeeperToken, { type: 'bearer' })
      .send({ cutoff_minutes: 90 })
      .expect(200);
    await server
      .patch('/api/v1/operating-policy/me')
      .auth(shopkeeperToken, { type: 'bearer' })
      .send({ cutoff_minutes: null })
      .expect(200);
    const entries: Array<{
      action: string;
      entity_type: string;
      entity_id: string;
      before: { cutoff_minutes: number | null };
      after: { cutoff_minutes: number | null };
    }> = await database.query(
      `SELECT action,entity_type,entity_id,before,after FROM audit_logs
       WHERE action='operating_policy.updated' AND entity_type='shop' AND entity_id=$1
       ORDER BY created_at`,
      [shopId],
    );
    expect(entries.slice(-2)).toMatchObject([
      {
        action: 'operating_policy.updated',
        entity_type: 'shop',
        entity_id: shopId,
        before: { cutoff_minutes: null },
        after: { cutoff_minutes: 90 },
      },
      {
        action: 'operating_policy.updated',
        entity_type: 'shop',
        entity_id: shopId,
        before: { cutoff_minutes: 90 },
        after: { cutoff_minutes: null },
      },
    ]);
  });
});
