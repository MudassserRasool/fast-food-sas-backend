import { openTestDatabase, resetTestDatabase } from './reset-database';
import { AuthRepository } from '../src/modules/auth/auth.repository';
import { JwtService } from '@nestjs/jwt';
import type { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { Server } from 'node:http';
import { hash } from 'bcrypt';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { configureApp } from '../src/config/configure-app';
import { AppModule } from '../src/app.module';

describe('Panel authentication HTTP', () => {
  let app: INestApplication;
  let database: DataSource;
  let accessToken: string;
  let adminAccessToken: string;
  let refreshToken: string;

  beforeAll(async () => {
    app = await NestFactory.create(AppModule, {
      logger: false,
      abortOnError: false,
    });
    configureApp(app);
    await app.init();
    database = await openTestDatabase(true);
    await database.query(
      "INSERT INTO shops (id,slug,name,owner_name,status) VALUES ('10000000-0000-4000-8000-000000000001','auth-a','A','A','approved'),('10000000-0000-4000-8000-000000000002','auth-b','B','B','approved')",
    );
    await database.query(
      "INSERT INTO users (email,password_hash,role,shop_id) VALUES ('auth@fixture.invalid',$1,'shopkeeper','10000000-0000-4000-8000-000000000001')",
      [await hash('fixture-password', 4)],
    );
    await database.query(
      "INSERT INTO users (email,password_hash,role,shop_id) VALUES ('admin@fixture.invalid',$1,'super_admin',NULL)",
      [await hash('fixture-password', 4)],
    );
  });

  afterAll(async () => {
    await resetTestDatabase(database);
    await database.destroy();
    await app.close();
  });

  it('logs in with valid credentials', async () => {
    const result = await request(app.getHttpServer() as Server)
      .post('/api/v1/auth/login')
      .send({ email: 'auth@fixture.invalid', password: 'fixture-password' })
      .expect(201);
    const body = result.body as {
      data: { accessToken: string; refreshToken: string };
    };
    accessToken = body.data.accessToken;
    refreshToken = body.data.refreshToken;
    expect(accessToken).toBeTruthy();
  });

  it('reads the authenticated shop profile', async () => {
    await request(app.getHttpServer() as Server)
      .get('/api/v1/auth/shop/profile')
      .auth(accessToken, { type: 'bearer' })
      .expect(200);
  });

  it('allows only an admin to set the storefront theme and preserves it during branding edits', async () => {
    const server = request(app.getHttpServer() as Server);
    const adminLogin = await server
      .post('/api/v1/auth/login')
      .send({ email: 'admin@fixture.invalid', password: 'fixture-password' })
      .expect(201);
    adminAccessToken = (adminLogin.body as { data: { accessToken: string } })
      .data.accessToken;

    await server
      .patch('/api/v1/shops/me')
      .auth(accessToken, { type: 'bearer' })
      .send({ storeTheme: 'pansari' })
      .expect(400);

    await server
      .patch('/api/v1/shops/10000000-0000-4000-8000-000000000001')
      .auth(adminAccessToken, { type: 'bearer' })
      .send({ storeTheme: 'pansari' })
      .expect(200)
      .expect(({ body }) =>
        expect((body as { data: { storeTheme: string } }).data.storeTheme).toBe(
          'pansari',
        ),
      );

    const expectedStyle = {
      data: { storeTheme: 'pansari', accentColor: '#15803d' },
    };
    await server
      .patch('/api/v1/shops/me')
      .auth(accessToken, { type: 'bearer' })
      .send({ accentColor: '#15803d', address: 'Fixture address' })
      .expect(200)
      .expect(({ body }) => expect(body).toMatchObject(expectedStyle));
    await server
      .get('/api/v1/shops/me')
      .auth(accessToken, { type: 'bearer' })
      .expect(200)
      .expect(({ body }) => expect(body).toMatchObject(expectedStyle));
    await server
      .get('/api/v1/shops/public/auth-a')
      .expect(200)
      .expect(({ body }) => expect(body).toMatchObject(expectedStyle));
    await server
      .get('/api/v1/shops/public/auth-b')
      .expect(200)
      .expect(({ body }) =>
        expect((body as { data: { storeTheme: string } }).data.storeTheme).toBe(
          'restaurant',
        ),
      );
    for (const storeTheme of ['unknown-theme', null]) {
      await server
        .patch('/api/v1/shops/10000000-0000-4000-8000-000000000001')
        .auth(adminAccessToken, { type: 'bearer' })
        .send({ storeTheme })
        .expect(400);
    }
  });

  it('rejects another shop supplied in a query', async () => {
    await request(app.getHttpServer() as Server)
      .get(
        '/api/v1/auth/shop/profile?shopId=10000000-0000-4000-8000-000000000002',
      )
      .auth(accessToken, { type: 'bearer' })
      .expect(403);
  });

  it('denies a shopkeeper access to the admin endpoint', async () => {
    await request(app.getHttpServer() as Server)
      .get('/api/v1/auth/admin/session')
      .auth(accessToken, { type: 'bearer' })
      .expect(403);
  });

  it('rejects a write naming a different shop', async () => {
    await request(app.getHttpServer() as Server)
      .patch('/api/v1/auth/shop/profile')
      .auth(accessToken, { type: 'bearer' })
      .send({ name: 'Changed', shopId: '10000000-0000-4000-8000-000000000002' })
      .expect(403);
  });

  it('revokes an existing session when the shop is suspended', async () => {
    await database.query(
      "UPDATE shops SET status = 'suspended', suspension_reason = 'Fixture reason' WHERE slug = 'auth-a'",
    );
    await request(app.getHttpServer() as Server)
      .get('/api/v1/auth/shop/profile')
      .auth(accessToken, { type: 'bearer' })
      .expect(403);
    await database.query(
      "UPDATE shops SET status = 'approved' WHERE slug = 'auth-a'",
    );
    await request(app.getHttpServer() as Server)
      .get('/api/v1/auth/shop/profile')
      .auth(accessToken, { type: 'bearer' })
      .expect(401);
    const result = await request(app.getHttpServer() as Server)
      .post('/api/v1/auth/login')
      .send({ email: 'auth@fixture.invalid', password: 'fixture-password' })
      .expect(201);
    const body = result.body as {
      data: { accessToken: string; refreshToken: string };
    };
    accessToken = body.data.accessToken;
    refreshToken = body.data.refreshToken;
  });

  it('rejects an expired access token', async () => {
    const token = await app
      .get(JwtService)
      .signAsync({ sub: 'user', sid: 'session' }, { expiresIn: -1 });
    await request(app.getHttpServer() as Server)
      .get('/api/v1/auth/shop/profile')
      .auth(token, { type: 'bearer' })
      .expect(401);
  });

  it('revokes a refresh family when the same token is rotated concurrently', async () => {
    const repository = app.get(AuthRepository);
    const rows: { id: string }[] = await database.query(
      "SELECT id FROM users WHERE email = 'auth@fixture.invalid'",
    );
    const family = '70000000-0000-4000-8000-000000000001';
    await repository.createSession(
      rows[0].id,
      family,
      'concurrent-token-hash',
      new Date(Date.now() + 60000),
    );
    const results = await Promise.all([
      repository.rotate('concurrent-token-hash', 'next-one'),
      repository.rotate('concurrent-token-hash', 'next-two'),
    ]);
    expect(results.filter((result) => result.replay)).toHaveLength(1);
    const sessions: { revoked_at: Date | null }[] = await database.query(
      'SELECT revoked_at FROM refresh_sessions WHERE family_id = $1',
      [family],
    );
    expect(sessions.every((session) => session.revoked_at !== null)).toBe(true);
  });

  it('rejects an expired reset and consumes a valid reset only once', async () => {
    const repository = app.get(AuthRepository);
    const rows: { id: string }[] = await database.query(
      "SELECT id FROM users WHERE email = 'auth@fixture.invalid'",
    );
    await repository.createPasswordReset(rows[0].id, 'expired-reset');
    await database.query(
      "UPDATE password_resets SET expires_at = now() - interval '1 second' WHERE token_hash = 'expired-reset'",
    );
    expect(
      await repository.consumePasswordReset('expired-reset', 'unused'),
    ).toBe(false);
    await repository.createPasswordReset(rows[0].id, 'valid-reset');
    expect(
      await repository.consumePasswordReset(
        'valid-reset',
        await hash('fixture-password', 4),
      ),
    ).toBe(true);
    expect(await repository.consumePasswordReset('valid-reset', 'unused')).toBe(
      false,
    );
    const result = await request(app.getHttpServer() as Server)
      .post('/api/v1/auth/login')
      .send({ email: 'auth@fixture.invalid', password: 'fixture-password' })
      .expect(201);
    const body = result.body as {
      data: { accessToken: string; refreshToken: string };
    };
    accessToken = body.data.accessToken;
    refreshToken = body.data.refreshToken;
  });

  it('revokes the session family after refresh replay', async () => {
    await request(app.getHttpServer() as Server)
      .post('/api/v1/auth/refresh')
      .send({ refreshToken })
      .expect(201);
    await request(app.getHttpServer() as Server)
      .post('/api/v1/auth/refresh')
      .send({ refreshToken })
      .expect(401);
    await request(app.getHttpServer() as Server)
      .get('/api/v1/auth/shop/profile')
      .auth(accessToken, { type: 'bearer' })
      .expect(401);
  });
  it('throttles repeated password reset requests', async () => {
    for (let attempt = 0; attempt < 5; attempt++) {
      await request(app.getHttpServer() as Server)
        .post('/api/v1/auth/password-reset/request')
        .send({ email: 'unknown@fixture.invalid' })
        .expect(201);
    }
    await request(app.getHttpServer() as Server)
      .post('/api/v1/auth/password-reset/request')
      .send({ email: 'unknown@fixture.invalid' })
      .expect(429);
  });
});
