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

describe('Inventory launch HTTP contract', () => {
  let app: INestApplication;
  let database: DataSource;
  let shopAToken: string;
  let shopBToken: string;
  const shopA = randomUUID();
  const shopB = randomUUID();
  const ownerA = randomUUID();
  const ownerB = randomUUID();
  const categoryA = randomUUID();
  const categoryB = randomUUID();
  const productA = randomUUID();
  const productB = randomUUID();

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

    await database.query(
      `INSERT INTO shops(id,slug,name,owner_name,status)
       VALUES ($1,$2,'Inventory launch A','Fixture owner','approved'),
              ($3,$4,'Inventory launch B','Fixture owner','approved')`,
      [
        shopA,
        `inventory-a-${shopA.replaceAll('-', '')}`,
        shopB,
        `inventory-b-${shopB.replaceAll('-', '')}`,
      ],
    );
    await database.query(
      `INSERT INTO users(id,email,password_hash,role,shop_id)
       VALUES ($1,$2,'fixture','shopkeeper',$3),
              ($4,$5,'fixture','shopkeeper',$6)`,
      [
        ownerA,
        `inventory-a-${ownerA}@fixture.invalid`,
        shopA,
        ownerB,
        `inventory-b-${ownerB}@fixture.invalid`,
        shopB,
      ],
    );
    await database.query(
      `INSERT INTO categories(id,shop_id,name)
       VALUES ($1,$2,'Inventory A'),($3,$4,'Inventory B')`,
      [categoryA, shopA, categoryB, shopB],
    );
    await database.query(
      `INSERT INTO products(id,shop_id,category_id,name,price_minor,prep_time_minutes)
       VALUES ($1,$2,$3,'Bulk rice',160,0),($4,$5,$6,'Other rice',160,0)`,
      [productA, shopA, categoryA, productB, shopB, categoryB],
    );

    const auth = app.get(AuthRepository);
    const jwt = app.get(JwtService);
    const sessions = await Promise.all(
      [ownerA, ownerB].map((ownerId) =>
        auth.createSession(ownerId, randomUUID(), randomUUID()),
      ),
    );
    [shopAToken, shopBToken] = await Promise.all(
      sessions.map((session, index) =>
        jwt.signAsync({ sub: index === 0 ? ownerA : ownerB, sid: session.id }),
      ),
    );
  });

  afterAll(async () => {
    if (app) await app.close();
    if (database?.isInitialized) {
      await resetTestDatabase(database);
      await database.destroy();
    }
  });

  it('saves pack sizes and minimums, exposes stock, and applies manual availability overrides', async () => {
    const server = request(app.getHttpServer() as Server);
    await server
      .patch('/api/v1/shops/me/features')
      .auth(shopAToken, { type: 'bearer' })
      .send({ overrides: { inventory: true, onlineOrders: true } })
      .expect(200);
    const configured = await server
      .put(`/api/v1/inventory/items/${productA}`)
      .auth(shopAToken, { type: 'bearer' })
      .send({
        barcode: '',
        plu: '',
        unit: 'kg',
        kind: 'finished',
        minimum: 100,
        quickQuantities: [100, 500],
        lowStock: 1000,
        onlineEnabled: true,
        posEnabled: true,
        posPriceMinor: 160,
        costMode: 'automatic',
        manualCostMinor: null,
        pausedUntil: null,
        pausedIndefinitely: false,
        packs: [{ name: 'sack', units: 25000 }],
        ingredients: [],
      })
      .expect(200);

    const configuredEnvelope = configured.body as {
      data: {
        productId: string;
        minimum: number;
        quickQuantities: number[];
        packs: { name: string; units: number }[];
        onlineEnabled: boolean;
        posEnabled: boolean;
        barcode: string;
        plu: string;
      };
    };
    const configuredData = configuredEnvelope.data;
    expect(configuredData).toMatchObject({
      productId: productA,
      minimum: 100,
      quickQuantities: [100, 500],
      packs: [{ name: 'sack', units: 25000 }],
      onlineEnabled: true,
      posEnabled: true,
    });
    expect(configuredData.barcode).toMatch(/^IN/);
    expect(configuredData.plu).toMatch(/^\d+$/);

    await server
      .post('/api/v1/inventory/movements')
      .auth(shopAToken, { type: 'bearer' })
      .send({
        productId: productA,
        kind: 'opening',
        quantityDelta: 300,
        valueDeltaMinor: 480,
        reference: `launch-${randomUUID()}`,
      })
      .expect(201);

    await server
      .get('/api/v1/inventory/items?page=1&limit=20')
      .auth(shopAToken, { type: 'bearer' })
      .expect(200)
      .expect(({ body }) => {
        const envelope = body as {
          data: {
            data: Array<{
              productId: string;
              minimum: number;
              packs: { name: string; units: number }[];
              onHand: number;
            }>;
          };
        };
        const item = envelope.data.data.find(
          (row) => row.productId === productA,
        );
        expect(item).toMatchObject({
          minimum: 100,
          packs: [{ name: 'sack', units: 25000 }],
          onHand: 300,
        });
      });

    await server
      .patch(`/api/v1/products/${productA}`)
      .auth(shopAToken, { type: 'bearer' })
      .send({ isOutOfStock: true })
      .expect(200);
    const menu = await server
      .get(`/api/v1/menu/inventory-a-${shopA.replaceAll('-', '')}`)
      .expect(200);
    const menuEnvelope = menu.body as {
      data: { data: Array<{ id: string; isOutOfStock: boolean }> };
    };
    const menuData = menuEnvelope.data.data;
    expect(menuData.find((row) => row.id === productA)?.isOutOfStock).toBe(
      true,
    );

    await server
      .patch(`/api/v1/products/${productA}`)
      .auth(shopAToken, { type: 'bearer' })
      .send({ isOutOfStock: false })
      .expect(200);
  });

  it('isolates product inventory and honors the shop inventory feature toggle', async () => {
    const server = request(app.getHttpServer() as Server);
    await server
      .patch('/api/v1/shops/me/features')
      .auth(shopBToken, { type: 'bearer' })
      .send({ overrides: { inventory: true } })
      .expect(200);
    const payload = {
      unit: 'kg',
      kind: 'finished',
      minimum: 100,
      quickQuantities: [100],
      onlineEnabled: false,
      posEnabled: true,
      posPriceMinor: 160,
      costMode: 'automatic',
      pausedIndefinitely: false,
      packs: [],
      ingredients: [],
    };

    await server
      .put(`/api/v1/inventory/items/${productA}`)
      .auth(shopAToken, { type: 'bearer' })
      .send(payload)
      .expect(200);
    await server
      .put(`/api/v1/inventory/items/${productA}`)
      .auth(shopBToken, { type: 'bearer' })
      .send(payload)
      .expect(404);
    await server
      .get('/api/v1/inventory/items')
      .auth(shopBToken, { type: 'bearer' })
      .expect(200)
      .expect(({ body }) => {
        const envelope = body as { data: { data: unknown[] } };
        expect(envelope.data.data).toEqual([]);
      });

    await server
      .patch('/api/v1/shops/me/features')
      .auth(shopAToken, { type: 'bearer' })
      .send({ overrides: { inventory: true } })
      .expect(200);
    await server
      .get('/api/v1/inventory/items')
      .auth(shopAToken, { type: 'bearer' })
      .expect(200);
    await server
      .patch('/api/v1/shops/me/features')
      .auth(shopAToken, { type: 'bearer' })
      .send({ overrides: { inventory: false } })
      .expect(200);
    await server
      .get('/api/v1/inventory/items')
      .auth(shopAToken, { type: 'bearer' })
      .expect(403);
    await server
      .patch('/api/v1/shops/me/features')
      .auth(shopAToken, { type: 'bearer' })
      .send({ overrides: { inventory: true } })
      .expect(200);

    await server
      .put(`/api/v1/inventory/items/${productB}`)
      .auth(shopAToken, { type: 'bearer' })
      .send(payload)
      .expect(404);
  });
});
