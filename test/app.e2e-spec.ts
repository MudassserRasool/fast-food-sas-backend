import { openTestDatabase } from './reset-database';
import type { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import request from 'supertest';
import { PrismaClient } from '@prisma/client';
import { configureApp } from '../src/config/configure-app';
import { AppModule } from '../src/app.module';
import type { Server } from 'node:http';

describe('Foundation HTTP', () => {
  let app: INestApplication;
  beforeAll(async () => {
    app = await NestFactory.create(AppModule, {
      logger: false,
      abortOnError: false,
    });
    configureApp(app);
    await app.init();
    const database = await openTestDatabase();
    await database.destroy();
  });

  afterAll(async () => {
    await app?.close();
  });

  it('reports readiness', async () => {
    await request(app.getHttpServer() as Server)
      .get('/api/v1/health')
      .expect(200, {
        success: true,
        data: { status: 'ready' },
      });
  });

  it('reports liveness independently and includes security headers', async () => {
    const response = await request(app.getHttpServer() as Server)
      .get('/api/v1/health/live')
      .expect(200);
    expect((response.body as { data: { status: string } }).data).toEqual({
      status: 'ok',
    });
    expect(response.headers['x-content-type-options']).toBe('nosniff');
    expect(response.headers['x-frame-options']).toBeDefined();
    expect(response.headers['x-request-id']).toBeDefined();
  });

  it('exposes OpenAPI as unwrapped JSON', async () => {
    await request(app.getHttpServer() as Server)
      .get('/api/docs-json')
      .expect(200)
      .expect((res) => {
        expect(res.body).toHaveProperty('paths./api/v1/health');
        expect(res.body).toHaveProperty('paths./api/v1/health/live');
        expect(res.body).toHaveProperty('components.securitySchemes.bearer');
        const contract = res.body as {
          paths: Record<string, { post?: { security?: unknown } }>;
        };
        expect(contract.paths['/api/v1/products'].post?.security).toEqual([
          { bearer: [] },
        ]);
      });
  });

  it('does not expose the generated order controller', async () => {
    await request(app.getHttpServer() as Server)
      .get('/api/v1/order')
      .expect(404);
  });

  it('returns a request ID when PostgreSQL cannot answer', async () => {
    const query = jest
      .spyOn(app.get(PrismaClient).foundation, 'findFirst')
      .mockRejectedValueOnce(new Error('connection lost'));
    try {
      await request(app.getHttpServer() as Server)
        .get('/api/v1/health')
        .expect(503)
        .expect((res) => {
          expect(res.body).toEqual({
            success: false,
            data: null,
            error: {
              code: 'SERVICE_UNAVAILABLE',
              message: 'Database is unavailable',
              requestId: res.headers['x-request-id'],
            },
          });
        });
    } finally {
      query.mockRestore();
    }
  });
});
