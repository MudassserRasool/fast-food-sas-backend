import { hash } from 'bcrypt';
import { resetTestDatabase } from './reset-database';
import { ToneRepository } from '../src/modules/tone/tone.repository';
import type { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { Server } from 'node:http';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/config/configure-app';
import { ShopService } from '../src/modules/shop/shop.service';

describe('Shop state HTTP', () => {
  let app: INestApplication;
  let database: DataSource;
  const id = '10000000-0000-4000-8000-000000000001';

  beforeAll(async () => {
    app = await NestFactory.create(AppModule, {
      logger: false,
      abortOnError: false,
    });
    configureApp(app);
    await app.init();
    database = app.get(DataSource);
    await database.runMigrations();
    await database.query(
      "INSERT INTO shops (id,slug,name,owner_name,status,custom_domain,domain_status) VALUES ($1,'state-shop','State Shop','Owner','approved','shop.fixture.invalid','connected')",
      [id],
    );
    await database.query(
      "INSERT INTO platform_settings (default_suspension_mode) VALUES ('block_checkout')",
    );
  });

  afterAll(async () => {
    await resetTestDatabase(database);
    await app.close();
  });

  it('scopes shop detail to administrators and publishes the saved theme', async () => {
    const server = app.getHttpServer() as Server;
    const password = 'fixture-password';
    await database.query(
      "INSERT INTO users (email,password_hash,role,shop_id,status) VALUES ('admin-detail@fixture.invalid',$1,'super_admin',NULL,'active'),('owner-detail@fixture.invalid',$1,'shopkeeper',$2,'active')",
      [await hash(password, 4), id],
    );
    const signIn = async (email: string) => {
      const result = await request(server)
        .post('/api/v1/auth/login')
        .send({ email, password })
        .expect(201);
      return (result.body as { data: { accessToken: string } }).data
        .accessToken;
    };
    const owner = await signIn('owner-detail@fixture.invalid');
    const admin = await signIn('admin-detail@fixture.invalid');

    const input = {
      slug: 'onboarded-shop',
      name: 'Onboarded shop',
      ownerName: 'Fixture owner',
      phone: '+12025550177',
      whatsappNumber: '+12025550178',
      email: 'onboarding-contact@fixture.invalid',
      shopkeeperEmail: 'New-Owner@fixture.invalid',
    };
    await request(server)
      .post('/api/v1/shops')
      .set('Authorization', `Bearer ${owner}`)
      .send(input)
      .expect(403);
    const created = await request(server)
      .post('/api/v1/shops')
      .set('Authorization', `Bearer ${admin}`)
      .send(input)
      .expect(201);
    const createdShop = (created.body as { data: { id: string } }).data;
    expect(createdShop).not.toHaveProperty('passwordHash');
    const accounts: { shop_id: string; role: string; status: string }[] =
      await database.query(
        'SELECT shop_id,role,status FROM users WHERE email=$1',
        ['new-owner@fixture.invalid'],
      );
    expect(accounts).toEqual([
      { shop_id: createdShop.id, role: 'shopkeeper', status: 'active' },
    ]);

    await request(server)
      .post('/api/v1/shops')
      .set('Authorization', `Bearer ${admin}`)
      .send({ ...input, slug: 'duplicate-owner-shop' })
      .expect(409);
    const orphans: unknown[] = await database.query(
      'SELECT id FROM shops WHERE slug=$1',
      ['duplicate-owner-shop'],
    );
    expect(orphans).toHaveLength(0);

    await request(server).get(`/api/v1/shops/${id}`).expect(401);
    await request(server)
      .get(`/api/v1/shops/${id}`)
      .set('Authorization', `Bearer ${owner}`)
      .expect(403);
    const response = await request(server)
      .get(`/api/v1/shops/${id}`)
      .set('Authorization', `Bearer ${admin}`)
      .expect(200);
    expect(response.body).toMatchObject({
      data: { id, counts: { orders: '0', customers: '0' } },
    });

    await request(server)
      .patch('/api/v1/shops/me')
      .set('Authorization', `Bearer ${owner}`)
      .send({ storeTheme: 'grocery' })
      .expect(200);
    const storefront = await request(server)
      .get('/api/v1/shops/public/state-shop')
      .expect(200);
    expect(storefront.body).toMatchObject({ data: { storeTheme: 'grocery' } });
  });

  it.each([
    ['approved', null, 'block_checkout', 'open'],
    ['pending', null, 'block_checkout', 'pending'],
    ['suspended', null, 'block_checkout', 'block_checkout'],
    ['suspended', null, 'hide_products', 'hide_products'],
    ['suspended', null, 'offline', 'offline'],
    ['suspended', 'hide_products', 'offline', 'hide_products'],
  ])(
    'resolves status %s with override %s and default %s',
    async (status, override, platformDefault, expected) => {
      await database.query(
        'UPDATE shops SET status = $1, suspension_mode_override = $2, suspension_reason = $3 WHERE id = $4',
        [status, override, 'Private reason', id],
      );
      await database.query(
        'UPDATE platform_settings SET default_suspension_mode = $1',
        [platformDefault],
      );
      const result = await request(app.getHttpServer() as Server)
        .get('/api/v1/shops/public/state-shop')
        .expect(200);
      const body = result.body as {
        data: { state: string; suspensionReason?: string };
      };
      expect(body.data.state).toBe(expected);
      expect(body.data).not.toHaveProperty('suspensionReason');
    },
  );

  it('normalizes a connected hostname', async () => {
    await request(app.getHttpServer() as Server)
      .get('/api/v1/shops/public/domain')
      .query({ hostname: 'SHOP.FIXTURE.INVALID.' })
      .expect(200);
  });

  it('allows a connected custom shop origin even while the shop is suspended', async () => {
    await database.query(
      "UPDATE shops SET status='suspended',domain_status='connected' WHERE id=$1",
      [id],
    );
    await request(app.getHttpServer() as Server)
      .get('/api/v1/health/live')
      .set('Origin', 'https://shop.fixture.invalid')
      .expect(200)
      .expect('Access-Control-Allow-Origin', 'https://shop.fixture.invalid');
    await request(app.getHttpServer() as Server)
      .options('/api/v1/shop/customers')
      .set('Origin', 'https://shop.fixture.invalid')
      .set('Access-Control-Request-Method', 'GET')
      .set('Access-Control-Request-Headers', 'authorization')
      .expect(204)
      .expect('Access-Control-Allow-Origin', 'https://shop.fixture.invalid');
    await request(app.getHttpServer() as Server)
      .get('/api/v1/health/live')
      .set('Origin', 'https://not-connected.fixture.invalid')
      .expect(200)
      .expect((response) => {
        expect(response.headers['access-control-allow-origin']).toBeUndefined();
      });
  });

  it('rejects a hostname that is not connected', async () => {
    await database.query(
      "UPDATE shops SET domain_status = 'pending' WHERE id = $1",
      [id],
    );
    await request(app.getHttpServer() as Server)
      .get('/api/v1/shops/public/domain')
      .query({ hostname: 'shop.fixture.invalid' })
      .expect(404);
  });

  it('writes an audit entry for suspension and reactivation', async () => {
    await database.query("UPDATE shops SET status = 'approved' WHERE id = $1", [
      id,
    ]);
    const shops = app.get(ShopService);
    await shops.transition(id, 'suspend', 'Review required', id);
    await shops.transition(id, 'reactivate', undefined, id);
    const entries: unknown[] = await database.query(
      'SELECT id FROM audit_logs WHERE entity_id = $1',
      [id],
    );
    expect(entries).toHaveLength(2);
  });
  it('requires and applies a replacement for a tone in use', async () => {
    const repository = app.get(ToneRepository);
    const oldTone = await repository.create('Old tone', 'public/tones/old.wav');
    const replacement = await repository.create(
      'Replacement tone',
      'public/tones/replacement.wav',
    );
    await database.query(
      'UPDATE shops SET notification_tone_id = $1 WHERE id = $2',
      [oldTone.id, id],
    );
    expect(await repository.deleteWithReplacement(oldTone.id)).toBe(false);
    expect(
      await repository.deleteWithReplacement(oldTone.id, replacement.id),
    ).toBe(true);
    const rows: { notification_tone_id: string }[] = await database.query(
      'SELECT notification_tone_id FROM shops WHERE id = $1',
      [id],
    );
    expect(rows[0].notification_tone_id).toBe(replacement.id);
  });
});
