import type { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import type { Server } from 'node:http';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/config/configure-app';
import { AuthRepository } from '../src/modules/auth/auth.repository';
import { resetTestDatabase } from './reset-database';
import { StorageService } from '../src/core/storage/storage.service';

describe('Menu HTTP', () => {
  let app: INestApplication;
  let database: DataSource;
  let token: string;
  let categoryId: string;
  let productId: string;
  const shopA = '10000000-0000-4000-8000-000000000001';
  const shopB = '10000000-0000-4000-8000-000000000002';
  const userId = '20000000-0000-4000-8000-000000000001';

  beforeAll(async () => {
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
      "INSERT INTO shops (id,slug,name,owner_name,status) VALUES ($1,'menu-a','A','A','approved'),($2,'menu-b','B','B','approved')",
      [shopA, shopB],
    );
    await database.query(
      "INSERT INTO users (id,email,password_hash,role,shop_id) VALUES ($1,'menu@fixture.invalid','disabled','shopkeeper',$2)",
      [userId, shopA],
    );
    const session = await app
      .get(AuthRepository)
      .createSession(
        userId,
        userId,
        'fixture-menu-refresh',
        new Date(Date.now() + 60000),
      );
    token = await app
      .get(JwtService)
      .signAsync({ sub: userId, sid: session.id });
    jest
      .spyOn(app.get(StorageService), 'write')
      .mockResolvedValue('public/shop/product/image.png');
    jest
      .spyOn(app.get(StorageService), 'read')
      .mockResolvedValue(Buffer.from('image'));
    jest.spyOn(app.get(StorageService), 'remove').mockResolvedValue(undefined);
  });

  afterAll(async () => {
    await resetTestDatabase(database);
    await app.close();
  });

  it('creates a category and product in the authenticated shop', async () => {
    const category = await request(app.getHttpServer() as Server)
      .post('/api/v1/categories')
      .auth(token, { type: 'bearer' })
      .send({ name: 'Burgers' })
      .expect(201);
    categoryId = (category.body as { data: { id: string } }).data.id;
    const product = await request(app.getHttpServer() as Server)
      .post('/api/v1/products')
      .auth(token, { type: 'bearer' })
      .send({
        categoryId,
        name: 'Burger',
        priceMinor: 35000,
        prepTimeMinutes: 20,
      })
      .expect(201);
    productId = (product.body as { data: { id: string } }).data.id;
  });

  it('denies reads and writes against another shop category and product IDs', async () => {
    const categories: { id: string }[] = await database.query(
      "INSERT INTO categories (shop_id,name) VALUES ($1,'Other menu') RETURNING id",
      [shopB],
    );
    const products: { id: string }[] = await database.query(
      "INSERT INTO products (shop_id,category_id,name,price_minor,prep_time_minutes) VALUES ($1,$2,'Other product',100,10) RETURNING id",
      [shopB, categories[0].id],
    );
    for (const [resource, id] of [
      ['categories', categories[0].id],
      ['products', products[0].id],
    ]) {
      await request(app.getHttpServer() as Server)
        .get('/api/v1/' + resource + '/' + id)
        .auth(token, { type: 'bearer' })
        .expect(404);
      await request(app.getHttpServer() as Server)
        .patch('/api/v1/' + resource + '/' + id)
        .auth(token, { type: 'bearer' })
        .send({ name: 'Changed' })
        .expect(404);
    }
  });

  it('keeps out-of-stock products visible in the public menu', async () => {
    await request(app.getHttpServer() as Server)
      .patch('/api/v1/products/' + productId)
      .auth(token, { type: 'bearer' })
      .send({ isOutOfStock: true })
      .expect(200);
    const result = await request(app.getHttpServer() as Server)
      .get('/api/v1/menu/menu-a')
      .expect(200);
    const body = result.body as { data: { data: { isOutOfStock: boolean }[] } };
    expect(body.data.data[0].isOutOfStock).toBe(true);
  });

  it('uploads up to five images and rejects a sixth', async () => {
    const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0]);
    for (let index = 0; index < 5; index++) {
      await request(app.getHttpServer() as Server)
        .post('/api/v1/products/' + productId + '/images')
        .auth(token, { type: 'bearer' })
        .attach('file', png, {
          filename: 'image.png',
          contentType: 'image/png',
        })
        .expect(201);
    }
    await request(app.getHttpServer() as Server)
      .post('/api/v1/products/' + productId + '/images')
      .auth(token, { type: 'bearer' })
      .attach('file', png, { filename: 'image.png', contentType: 'image/png' })
      .expect(400);
  });

  it('reorders images, changes the main image and deletes an image', async () => {
    const images: { id: string }[] = await database.query(
      'SELECT id FROM product_images WHERE product_id = $1 ORDER BY position',
      [productId],
    );
    const ids = images.map((image) => image.id).reverse();
    await request(app.getHttpServer() as Server)
      .patch('/api/v1/products/' + productId + '/images')
      .auth(token, { type: 'bearer' })
      .send({ ids, mainId: ids[0] })
      .expect(200);
    const reordered: { id: string; is_main: boolean }[] = await database.query(
      'SELECT id,is_main FROM product_images WHERE product_id = $1 ORDER BY position',
      [productId],
    );
    expect(reordered[0]).toEqual({ id: ids[0], is_main: true });
    await request(app.getHttpServer() as Server)
      .delete('/api/v1/products/' + productId + '/images/' + ids[0])
      .auth(token, { type: 'bearer' })
      .expect(200);
    const remaining: { count: string }[] = await database.query(
      'SELECT count(*) FROM product_images WHERE product_id = $1 AND is_main',
      [productId],
    );
    expect(remaining[0].count).toBe('1');
  });

  it('excludes inactive products from the public menu', async () => {
    await request(app.getHttpServer() as Server)
      .patch('/api/v1/products/' + productId)
      .auth(token, { type: 'bearer' })
      .send({ isActive: false })
      .expect(200);
    const result = await request(app.getHttpServer() as Server)
      .get('/api/v1/menu/menu-a')
      .expect(200);
    expect((result.body as { data: { data: unknown[] } }).data.data).toEqual(
      [],
    );
    await request(app.getHttpServer() as Server)
      .patch('/api/v1/products/' + productId)
      .auth(token, { type: 'bearer' })
      .send({ isActive: true })
      .expect(200);
  });

  it('hides public menus and images when products are hidden', async () => {
    await database.query(
      "UPDATE shops SET status = 'suspended', suspension_mode_override = 'hide_products' WHERE id = $1",
      [shopA],
    );
    await request(app.getHttpServer() as Server)
      .get('/api/v1/menu/menu-a')
      .expect(403);
    const images: { id: string }[] = await database.query(
      'SELECT id FROM product_images WHERE product_id = $1',
      [productId],
    );
    await request(app.getHttpServer() as Server)
      .get(
        '/api/v1/menu/menu-a/products/' + productId + '/images/' + images[0].id,
      )
      .expect(403);
  });
  it.each([
    ['block_checkout', 200, 200],
    ['hide_products', 403, 403],
    ['offline', 403, 403],
  ])(
    'serves menus and images according to %s policy',
    async (mode, menuStatus, imageStatus) => {
      await database.query(
        "UPDATE shops SET status = 'suspended', suspension_mode_override = $1 WHERE id = $2",
        [mode, shopA],
      );
      const images: { id: string }[] = await database.query(
        'SELECT id FROM product_images WHERE product_id = $1',
        [productId],
      );
      await request(app.getHttpServer() as Server)
        .get('/api/v1/menu/menu-a')
        .expect(menuStatus);
      await request(app.getHttpServer() as Server)
        .get(
          '/api/v1/menu/menu-a/products/' +
            productId +
            '/images/' +
            images[0].id,
        )
        .expect(imageStatus);
    },
  );

  it('does not expose disk storage through a static route', async () => {
    await request(app.getHttpServer() as Server)
      .get('/storage/private/proof.png')
      .expect(404);
  });
});
