/* eslint-disable @typescript-eslint/no-unsafe-member-access */
import { hash } from 'bcrypt';
import type { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { Server } from 'node:http';
import { io, type Socket } from 'socket.io-client';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/config/configure-app';
import { resetTestDatabase } from './reset-database';

function connect(url: string, auth: Record<string, unknown>) {
  const socket = io(`${url}/realtime`, {
    auth,
    transports: ['websocket'],
    reconnection: false,
    autoConnect: false,
  });
  const connected = new Promise<void>((resolve, reject) => {
    socket.once('session.ready', () => resolve());
    socket.once('connect_error', reject);
    setTimeout(
      () => reject(new Error('Socket connection timed out')),
      3000,
    ).unref();
  });
  socket.connect();
  return { socket, connected };
}

function nextEvent<T>(socket: Socket, name: string) {
  return new Promise<T>((resolve) => socket.once(name, resolve));
}

describe('Realtime events HTTP/socket integration', () => {
  let app: INestApplication;
  let database: DataSource;
  let baseUrl: string;
  let shopToken: string;
  let otherShopToken: string;
  let shopSocket: Socket;
  let otherShopSocket: Socket;
  let guestSocket: Socket;
  const shopId = '10000000-0000-4000-8000-000000000031';
  const otherShopId = '10000000-0000-4000-8000-000000000032';
  const productId = '20000000-0000-4000-8000-000000000031';
  const otherProductId = '20000000-0000-4000-8000-000000000032';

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
      "INSERT INTO shops (id,slug,name,owner_name,status) VALUES ($1,'realtime-one','Realtime One','Owner','approved'),($2,'realtime-two','Realtime Two','Owner','approved')",
      [shopId, otherShopId],
    );
    const password = await hash('fixture-password', 4);
    await database.query(
      "INSERT INTO users (id,email,password_hash,role,shop_id) VALUES ('60000000-0000-4000-8000-000000000031','realtime-one@fixture.invalid',$1,'shopkeeper',$2),('60000000-0000-4000-8000-000000000032','realtime-two@fixture.invalid',$1,'shopkeeper',$3)",
      [password, shopId, otherShopId],
    );
    const logins = await Promise.all([
      request(app.getHttpServer() as Server)
        .post('/api/v1/auth/login')
        .send({
          email: 'realtime-one@fixture.invalid',
          password: 'fixture-password',
        }),
      request(app.getHttpServer() as Server)
        .post('/api/v1/auth/login')
        .send({
          email: 'realtime-two@fixture.invalid',
          password: 'fixture-password',
        }),
    ]);
    shopToken = logins[0].body.data.accessToken as string;
    otherShopToken = logins[1].body.data.accessToken as string;
    await database.query(
      "INSERT INTO categories (id,shop_id,name) VALUES ('30000000-0000-4000-8000-000000000031',$1,'Menu'),('30000000-0000-4000-8000-000000000032',$2,'Menu')",
      [shopId, otherShopId],
    );
    await database.query(
      "INSERT INTO products (id,shop_id,category_id,name,price_minor,prep_time_minutes) VALUES ($1,$2,'30000000-0000-4000-8000-000000000031','Rice',1000,10),($3,$4,'30000000-0000-4000-8000-000000000032','Soup',2000,15)",
      [productId, shopId, otherProductId, otherShopId],
    );
    await app.listen(0);
    const address = new URL(await app.getUrl());
    baseUrl = `http://127.0.0.1:${address.port}`;
    const first = connect(baseUrl, { token: shopToken });
    const second = connect(baseUrl, { token: otherShopToken });
    await Promise.all([first.connected, second.connected]);
    shopSocket = first.socket;
    otherShopSocket = second.socket;
  });

  afterAll(async () => {
    shopSocket?.disconnect();
    otherShopSocket?.disconnect();
    guestSocket?.disconnect();
    await resetTestDatabase(database);
    await app.close();
  });

  it('delivers order and OTP references only to the authorized shop and order holder', async () => {
    const orderCreated = nextEvent<{
      shopId: string;
      orderId: string;
      status: string;
      toneId: string | null;
      guestAccessToken?: string;
    }>(shopSocket, 'order.created');
    const otherShopEvent = jest.fn();
    otherShopSocket.on('order.created', otherShopEvent);
    const created = await request(app.getHttpServer() as Server)
      .post('/api/v1/public/shops/realtime-one/orders')
      .set('Idempotency-Key', 'realtime-order-0001')
      .send({
        items: [{ productId, quantity: 1 }],
        paymentMethod: 'cod',
        phone: '03001234579',
        name: 'Guest',
      })
      .expect(201);
    const orderEvent = await orderCreated;
    expect(orderEvent).toMatchObject({
      shopId,
      status: 'pending',
      toneId: null,
    });
    expect(orderEvent).not.toHaveProperty('guestAccessToken');
    const guestToken = created.body.data.guestAccessToken as string;
    const orderId = created.body.data.orderId as string;
    const updated = nextEvent<{ orderId: string; status: string }>(
      shopSocket,
      'order.updated',
    );
    const guest = connect(baseUrl, { orderId, guestOrderToken: guestToken });
    await guest.connected;
    guestSocket = guest.socket;
    const guestUpdate = nextEvent<{ orderId: string; status: string }>(
      guestSocket,
      'order.updated',
    );
    await request(app.getHttpServer() as Server)
      .patch(`/api/v1/orders/${orderId}/status`)
      .set('Authorization', `Bearer ${shopToken}`)
      .send({ status: 'in_progress' })
      .expect(200);
    await expect(updated).resolves.toMatchObject({
      orderId,
      status: 'in_progress',
    });
    await expect(guestUpdate).resolves.toMatchObject({
      orderId,
      status: 'in_progress',
    });
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(otherShopEvent).not.toHaveBeenCalled();

    const otpRequested = nextEvent<Record<string, unknown>>(
      shopSocket,
      'otp.requested',
    );
    await request(app.getHttpServer() as Server)
      .post('/api/v1/public/shops/realtime-one/otp/request')
      .send({ phone: '03001234580' })
      .expect(201);
    const otpEvent = await otpRequested;
    expect(otpEvent).toMatchObject({ shopId });
    expect(otpEvent).toHaveProperty('requestId');
    expect(otpEvent).not.toHaveProperty('code');
    expect(otpEvent).not.toHaveProperty('phone');
  });

  it('allows only the owning customer to watch an order and resubscribe after reconnecting', async () => {
    const server = app.getHttpServer() as Server;
    const login = async (phone: string) => {
      const issued = await request(server)
        .post('/api/v1/public/shops/realtime-one/otp/request')
        .send({ phone })
        .expect(201);
      const id = issued.body.data.requestId as string;
      const revealed = await request(server)
        .get(`/api/v1/shop/otp-requests/${id}/reveal`)
        .set('Authorization', `Bearer ${shopToken}`)
        .expect(200);
      const verified = await request(server)
        .post('/api/v1/public/shops/realtime-one/otp/verify')
        .send({ phone, code: revealed.body.data.code as string })
        .expect(201);
      return verified.body.data.accessToken as string;
    };
    const customerToken = await login('03001234581');
    const unrelatedToken = await login('03001234582');
    const created = await request(server)
      .post('/api/v1/public/shops/realtime-one/orders')
      .set('Authorization', `Bearer ${customerToken}`)
      .set('Idempotency-Key', 'realtime-customer-order-0001')
      .send({ items: [{ productId, quantity: 1 }], paymentMethod: 'cod' })
      .expect(201);
    const orderId = created.body.data.orderId as string;
    const first = connect(baseUrl, { token: customerToken });
    const unrelated = connect(baseUrl, { token: unrelatedToken });
    let reconnected: Socket | undefined;
    try {
      await Promise.all([first.connected, unrelated.connected]);
      await expect(
        first.socket.timeout(3000).emitWithAck('order.watch', { orderId }),
      ).resolves.toEqual({ joined: true });
      await expect(
        unrelated.socket.timeout(3000).emitWithAck('order.watch', { orderId }),
      ).resolves.toEqual({ joined: false });
      await request(server)
        .get(`/api/v1/public/orders/${orderId}/status`)
        .set('Authorization', `Bearer ${unrelatedToken}`)
        .expect(404);

      first.socket.disconnect();
      await request(server)
        .patch(`/api/v1/orders/${orderId}/status`)
        .set('Authorization', `Bearer ${shopToken}`)
        .send({ status: 'in_progress' })
        .expect(200);

      const restored = connect(baseUrl, { token: customerToken });
      reconnected = restored.socket;
      await restored.connected;
      await expect(
        reconnected.timeout(3000).emitWithAck('order.watch', { orderId }),
      ).resolves.toEqual({ joined: true });
      const current = await request(server)
        .get(`/api/v1/public/orders/${orderId}/status`)
        .set('Authorization', `Bearer ${customerToken}`)
        .expect(200);
      expect(current.body.data).toMatchObject({
        id: orderId,
        status: 'in_progress',
      });

      const update = nextEvent<{ orderId: string; status: string }>(
        reconnected,
        'order.updated',
      );
      const unrelatedUpdate = jest.fn();
      unrelated.socket.on('order.updated', unrelatedUpdate);
      await request(server)
        .patch(`/api/v1/orders/${orderId}/status`)
        .set('Authorization', `Bearer ${shopToken}`)
        .send({ status: 'done' })
        .expect(200);
      await expect(update).resolves.toMatchObject({ orderId, status: 'done' });
      expect(unrelatedUpdate).not.toHaveBeenCalled();
    } finally {
      first.socket.disconnect();
      unrelated.socket.disconnect();
      reconnected?.disconnect();
    }
  });

  it('disconnects the shopkeeper socket after logout and verifies state through HTTP again', async () => {
    const disconnected = nextEvent<string>(shopSocket, 'disconnect');
    await request(app.getHttpServer() as Server)
      .post('/api/v1/auth/logout')
      .set('Authorization', `Bearer ${shopToken}`)
      .expect(201);
    await expect(disconnected).resolves.toBeDefined();
    await request(app.getHttpServer() as Server)
      .get('/api/v1/shops/public/realtime-one')
      .expect(200);
  });
});
