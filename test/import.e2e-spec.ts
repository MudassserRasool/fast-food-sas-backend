import { ProductService } from '../src/modules/product/product.service';
import { StorageService } from '../src/core/storage/storage.service';
import type { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import type { Server } from 'node:http';
import request from 'supertest';
import { DataSource } from 'typeorm';
import AdmZip from 'adm-zip';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/config/configure-app';
import { AuthRepository } from '../src/modules/auth/auth.repository';
import { resetTestDatabase } from './reset-database';
import { IMPORT_COLUMNS } from '../src/modules/product-import/import-parser';

describe('Product import HTTP', () => {
  let app: INestApplication;
  let database: DataSource;
  let token: string;
  let batchId: string;
  let storagePath: string;
  const shopId = '10000000-0000-4000-8000-000000000001';
  const userId = '20000000-0000-4000-8000-000000000001';

  beforeAll(async () => {
    storagePath = await mkdtemp(join(tmpdir(), 'food-import-'));
    process.env.STORAGE_PATH = storagePath;
    app = await NestFactory.create(AppModule, {
      logger: false,
      abortOnError: false,
    });
    configureApp(app);
    await app.init();
    database = app.get(DataSource);
    await resetTestDatabase(database);
    await database.runMigrations();
    await database.query(
      "INSERT INTO shops (id,slug,name,owner_name,status) VALUES ($1,'import-shop','Import','Owner','approved')",
      [shopId],
    );
    await database.query(
      "INSERT INTO users (id,email,password_hash,role,shop_id) VALUES ($1,'import@fixture.invalid','disabled','shopkeeper',$2)",
      [userId, shopId],
    );
    const session = await app
      .get(AuthRepository)
      .createSession(
        userId,
        userId,
        'import-refresh',
        new Date(Date.now() + 60000),
      );
    token = await app
      .get(JwtService)
      .signAsync({ sub: userId, sid: session.id });
  });

  afterAll(async () => {
    await resetTestDatabase(database);
    await app.close();
    await rm(storagePath, { recursive: true, force: true });
    delete process.env.STORAGE_PATH;
  });

  it('validates and commits a CSV and ZIP with an exact missing-image warning', async () => {
    const created = await request(app.getHttpServer() as Server)
      .post('/api/v1/product-import')
      .auth(token, { type: 'bearer' })
      .expect(201);
    batchId = (created.body as { data: { id: string } }).data.id;
    const csv = Buffer.from(
      IMPORT_COLUMNS.join(',') +
        '\n,Burger,Fresh burger,350,Meals,20,false,burger.png,missing.png,,,',
    );
    const zip = new AdmZip();
    zip.addFile(
      'burger.png',
      Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0]),
    );
    for (const [kind, bytes] of [
      ['csv', csv],
      ['zip', zip.toBuffer()],
    ] as const) {
      await request(app.getHttpServer() as Server)
        .post('/api/v1/product-import/' + batchId + '/files/' + kind)
        .auth(token, { type: 'bearer' })
        .attach('file', bytes, 'products.' + kind)
        .expect(201);
    }
    const validated = await request(app.getHttpServer() as Server)
      .post('/api/v1/product-import/' + batchId + '/validate')
      .auth(token, { type: 'bearer' })
      .expect(201);
    const report = validated.body as {
      data: { rows: { warnings: string[] }[]; valid: number };
    };
    expect(report.data.valid).toBe(1);
    expect(report.data.rows[0].warnings).toEqual([
      'Missing image: missing.png',
    ]);
    const first = await request(app.getHttpServer() as Server)
      .post('/api/v1/product-import/' + batchId + '/commit')
      .auth(token, { type: 'bearer' })
      .expect(201);
    const repeated = await request(app.getHttpServer() as Server)
      .post('/api/v1/product-import/' + batchId + '/commit')
      .auth(token, { type: 'bearer' })
      .expect(201);
    expect(repeated.body).toEqual(first.body);
    const products: { price_minor: number }[] = await database.query(
      'SELECT price_minor FROM products WHERE shop_id = $1',
      [shopId],
    );
    expect(products).toEqual([{ price_minor: 35000 }]);
  });
  it('rolls back catalog writes and removes images after a commit failure', async () => {
    const created = await request(app.getHttpServer() as Server)
      .post('/api/v1/product-import')
      .auth(token, { type: 'bearer' })
      .expect(201);
    const id = (created.body as { data: { id: string } }).data.id;
    const csv = Buffer.from(
      IMPORT_COLUMNS.join(',') +
        '\n,First,First,100,New category,10,false,first.png,,,,\n,Second,Second,200,New category,10,false,,,,,',
    );
    const zip = new AdmZip();
    zip.addFile('first.png', Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0]));
    for (const [kind, bytes] of [
      ['csv', csv],
      ['zip', zip.toBuffer()],
    ] as const) {
      await request(app.getHttpServer() as Server)
        .post('/api/v1/product-import/' + id + '/files/' + kind)
        .auth(token, { type: 'bearer' })
        .attach('file', bytes, 'products.' + kind)
        .expect(201);
    }
    await request(app.getHttpServer() as Server)
      .post('/api/v1/product-import/' + id + '/validate')
      .auth(token, { type: 'bearer' })
      .expect(201);
    const products = app.get(ProductService);
    const original = products.importProduct.bind(products);
    const importer = jest
      .spyOn(products, 'importProduct')
      .mockImplementationOnce(original)
      .mockRejectedValueOnce(new Error('Fixture failure'));
    const cleanup = jest.spyOn(app.get(StorageService), 'remove');
    try {
      await request(app.getHttpServer() as Server)
        .post('/api/v1/product-import/' + id + '/commit')
        .auth(token, { type: 'bearer' })
        .expect(500);
      expect(
        await database.query(
          "SELECT name FROM products WHERE name IN ('First','Second')",
        ),
      ).toEqual([]);
      expect(
        await database.query(
          "SELECT name FROM categories WHERE name = 'New category'",
        ),
      ).toEqual([]);
      expect(cleanup).toHaveBeenCalled();
    } finally {
      importer.mockRestore();
      cleanup.mockRestore();
    }
  });

  it('rejects an expired batch', async () => {
    await database.query(
      "UPDATE import_batches SET expires_at = now() - interval '1 second' WHERE id = $1",
      [batchId],
    );
    await request(app.getHttpServer() as Server)
      .get('/api/v1/product-import/' + batchId)
      .auth(token, { type: 'bearer' })
      .expect(409);
  });
});
