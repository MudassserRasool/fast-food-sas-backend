/* eslint-disable @typescript-eslint/unbound-method */
import { createHmac } from 'node:crypto';
import type { ConfigService } from '@nestjs/config';
import type { DataSource } from 'typeorm';
import type { Server, Socket } from 'socket.io';
import { RealtimeGateway } from './realtime.gateway';

const secret = 'fixture-only-jwt-secret-with-more-than-32-characters';
const shopId = '10000000-0000-4000-8000-000000000001';

function token(
  audience = 'food-saas-panel',
  payload: Record<string, unknown> = {},
) {
  const header = Buffer.from(
    JSON.stringify({ alg: 'HS256', typ: 'JWT' }),
  ).toString('base64url');
  const claims = Buffer.from(
    JSON.stringify({
      iss: 'food-saas',
      aud: audience,
      sub: 'user',
      sid: 'session',
      exp: Math.floor(Date.now() / 1000) + 60,
      ...payload,
    }),
  ).toString('base64url');
  const signature = createHmac('sha256', secret)
    .update(`${header}.${claims}`)
    .digest('base64url');
  return `${header}.${claims}.${signature}`;
}

function socket(id: string, auth: Record<string, unknown>) {
  return {
    id,
    handshake: { auth, headers: {} },
    data: {} as Record<string, unknown>,
    join: jest.fn(),
    disconnect: jest.fn(),
  } as unknown as Socket;
}

describe('RealtimeGateway', () => {
  let database: jest.Mocked<DataSource>;
  let gateway: RealtimeGateway;
  let emitted: jest.Mock;
  let server: Server;

  beforeEach(() => {
    database = { query: jest.fn() } as unknown as jest.Mocked<DataSource>;
    gateway = new RealtimeGateway(
      {
        getOrThrow: jest.fn().mockReturnValue(secret),
      } as unknown as ConfigService,
      database,
    );
    emitted = jest.fn();
    server = {
      to: jest.fn().mockReturnValue({ emit: emitted }),
      in: jest.fn().mockReturnValue({ disconnectSockets: jest.fn() }),
    } as unknown as Server;
    gateway.server = server;
  });

  it('broadcasts reload only to the selected shop room', () => {
    gateway.requestShopReload(shopId);

    expect(server.to).toHaveBeenCalledTimes(1);
    expect(server.to).toHaveBeenCalledWith(`shop:${shopId}`);
    expect(emitted).toHaveBeenCalledTimes(1);
    expect(emitted).toHaveBeenCalledWith('shop.reload_requested', { shopId });
  });

  it('authenticates panel sessions using the stored tenant and joins only that shop room', async () => {
    database.query.mockResolvedValueOnce([
      {
        user_id: 'user',
        session_id: 'session',
        role: 'shopkeeper',
        shop_id: shopId,
        shop_status: 'approved',
      },
    ]);
    const client = socket('panel-1', { token: token() });
    await gateway.handleConnection(client);
    expect(client.join as jest.Mock).toHaveBeenCalledWith(`shop:${shopId}`);
    expect((client.data as Record<string, unknown>).identity).toMatchObject({
      kind: 'panel',
      shopId,
      principalId: 'user',
    });
  });

  it('rejects expired, invalid and revoked panel credentials', async () => {
    const invalid = socket('bad-token', { token: 'not-a-jwt' });
    await gateway.handleConnection(invalid);
    expect(invalid.disconnect as jest.Mock).toHaveBeenCalledWith(true);
    database.query.mockResolvedValueOnce([]);
    const revoked = socket('revoked', { token: token() });
    await gateway.handleConnection(revoked);
    expect(revoked.disconnect as jest.Mock).toHaveBeenCalledWith(true);
    const expired = socket('expired', {
      token: token('food-saas-panel', { exp: 1 }),
    });
    await gateway.handleConnection(expired);
    expect(expired.disconnect as jest.Mock).toHaveBeenCalledWith(true);
  });

  it('authenticates shop-scoped customer sessions and authorizes only owned order watches', async () => {
    database.query.mockResolvedValueOnce([
      {
        customer_id: 'customer',
        session_id: 'customer-session',
        shop_id: shopId,
      },
    ]);
    const client = socket('customer-1', {
      token: token('food-saas-customer', {
        sub: 'customer',
        sid: 'customer-session',
        shopId,
      }),
    });
    await gateway.handleConnection(client);
    expect(client.join as jest.Mock).not.toHaveBeenCalledWith(`shop:${shopId}`);
    database.query.mockResolvedValueOnce([{ id: 'order' }]);
    await expect(
      gateway.watchOrder(client, { orderId: 'order' }),
    ).resolves.toEqual({ joined: true });
    expect(client.join as jest.Mock).toHaveBeenCalledWith('order:order');
    database.query.mockResolvedValueOnce([]);
    await expect(
      gateway.watchOrder(client, { orderId: 'other-shop-order' }),
    ).resolves.toEqual({ joined: false });
  });

  it('authenticates a guest order credential into only its order room', async () => {
    database.query.mockResolvedValueOnce([{ id: 'order', shop_id: shopId }]);
    const client = socket('guest-1', {
      orderId: 'order',
      guestOrderToken: 'opaque-guest-token',
    });
    await gateway.handleConnection(client);
    expect(client.join as jest.Mock).toHaveBeenCalledWith('order:order');
    expect((client.data as Record<string, unknown>).identity).toMatchObject({
      kind: 'guest',
      orderId: 'order',
    });
    await expect(
      gateway.watchOrder(client, { orderId: 'order' }),
    ).resolves.toEqual({ joined: true });
    await expect(
      gateway.watchOrder(client, { orderId: 'another-order' }),
    ).resolves.toEqual({ joined: false });
  });

  it('publishes scoped payloads, notifies platform admins of state changes, and disconnects revoked principals', () => {
    gateway.publish('order.created', {
      shopId,
      orderId: 'order',
      status: 'pending',
      revision: 1,
      toneId: 'tone',
    });
    expect(server.to as jest.Mock).toHaveBeenNthCalledWith(1, `shop:${shopId}`);
    expect(emitted).toHaveBeenCalledWith(
      'order.created',
      expect.objectContaining({ orderId: 'order', toneId: 'tone' }),
    );
    gateway.publish('shop.state_changed', {
      shopId,
      state: 'offline',
      toneId: null,
    });
    expect(server.to as jest.Mock).toHaveBeenCalledWith('platform:admins');
    gateway.disconnectUser('user');
    gateway.disconnectCustomerSession('customer-session');
    gateway.disconnectShop(shopId);
    gateway.disconnectGuestOrder('order');
    expect(server.in as jest.Mock).toHaveBeenCalledWith('order:order');
  });

  it('limits each authenticated principal to five simultaneous sockets', async () => {
    database.query.mockResolvedValue({
      user_id: 'user',
      session_id: 'session',
      role: 'shopkeeper',
      shop_id: shopId,
      shop_status: 'approved',
    });
    const sockets = Array.from({ length: 6 }, (_, index) =>
      socket(`socket-${index}`, { token: token() }),
    );
    await Promise.all(
      sockets.map((client) => gateway.handleConnection(client)),
    );
    expect(sockets[5].disconnect as jest.Mock).toHaveBeenCalledWith(true);
  });
});
