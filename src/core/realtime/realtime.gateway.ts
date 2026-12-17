import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  OnGatewayConnection,
  OnGatewayDisconnect,
  SubscribeMessage,
  WebSocketGateway,
  WebSocketServer,
} from '@nestjs/websockets';
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import type { Server, Socket } from 'socket.io';
import { DataSource } from 'typeorm';

export type RealtimeEventName =
  | 'order.created'
  | 'order.updated'
  | 'order.payment_updated'
  | 'otp.requested'
  | 'shop.state_changed';

export interface RealtimePayload {
  shopId: string;
  toneId: string | null;
  orderId?: string;
  requestId?: string;
  status?: string;
  paymentStatus?: string;
  revision?: number;
  state?: string;
}

interface SocketIdentity {
  kind: 'panel' | 'customer' | 'guest';
  principalId: string;
  sessionId: string | null;
  shopId: string | null;
  role: string | null;
  orderId: string | null;
}

interface JwtPayload {
  sub?: unknown;
  sid?: unknown;
  shopId?: unknown;
  iss?: unknown;
  aud?: unknown;
  exp?: unknown;
  nbf?: unknown;
}

const MAX_CONNECTIONS_PER_PRINCIPAL = 5;

@Injectable()
@WebSocketGateway({ namespace: '/realtime' })
export class RealtimeGateway
  implements OnGatewayConnection, OnGatewayDisconnect
{
  @WebSocketServer()
  server!: Server;

  private readonly secret: string;
  private readonly principalSockets = new Map<string, Set<string>>();

  constructor(
    private readonly config: ConfigService,
    private readonly database: DataSource,
  ) {
    this.secret = config.getOrThrow<string>('JWT_SECRET');
  }

  async handleConnection(client: Socket) {
    try {
      const identity = await this.authenticate(client);
      const principalId =
        identity.kind === 'customer'
          ? identity.sessionId
          : identity.principalId;
      const principalKey = `${identity.kind}:${principalId}`;
      const connections = this.principalSockets.get(principalKey) ?? new Set();
      if (connections.size >= MAX_CONNECTIONS_PER_PRINCIPAL) {
        client.disconnect(true);
        return;
      }
      connections.add(client.id);
      this.principalSockets.set(principalKey, connections);
      const socketData = client.data as Record<string, unknown>;
      socketData.identity = identity;
      socketData.principalKey = principalKey;
      if (identity.kind === 'guest' && identity.orderId) {
        await client.join(this.orderRoom(identity.orderId));
      } else if (identity.role === 'super_admin') {
        await client.join('platform:admins');
      } else if (identity.kind === 'panel' && identity.shopId) {
        await client.join(this.shopRoom(identity.shopId));
      }
    } catch {
      client.disconnect(true);
    }
  }

  handleDisconnect(client: Socket) {
    const key = (client.data as Record<string, unknown>).principalKey as
      string | undefined;
    if (!key) return;
    const connections = this.principalSockets.get(key);
    connections?.delete(client.id);
    if (connections?.size === 0) this.principalSockets.delete(key);
  }

  @SubscribeMessage('order.watch')
  async watchOrder(client: Socket, input: { orderId?: unknown }) {
    const identity = (client.data as Record<string, unknown>).identity as
      SocketIdentity | undefined;
    if (!identity || typeof input?.orderId !== 'string')
      return { joined: false };
    if (identity.kind === 'guest')
      return { joined: identity.orderId === input.orderId };
    if (!identity.shopId) return { joined: false };
    const rows = await this.database.query<{ id: string }[]>(
      identity.kind === 'customer'
        ? 'SELECT id FROM orders WHERE id=$1 AND shop_id=$2 AND customer_id=$3'
        : 'SELECT id FROM orders WHERE id=$1 AND shop_id=$2',
      identity.kind === 'customer'
        ? [input.orderId, identity.shopId, identity.principalId]
        : [input.orderId, identity.shopId],
    );
    if (!rows[0]) return { joined: false };
    if (identity.kind === 'customer')
      await client.join(this.orderRoom(input.orderId));
    return { joined: true };
  }

  publish(event: RealtimeEventName, payload: RealtimePayload) {
    if (!this.server) return;
    const safe = { ...payload };
    this.server.to(this.shopRoom(payload.shopId)).emit(event, safe);
    if (payload.orderId)
      this.server.to(this.orderRoom(payload.orderId)).emit(event, safe);
    if (event === 'shop.state_changed')
      this.server.to('platform:admins').emit(event, safe);
  }

  disconnectUser(userId: string) {
    this.disconnectPrincipal(`panel:${userId}`);
  }

  disconnectCustomerSession(sessionId: string) {
    this.disconnectPrincipal(`customer:${sessionId}`);
  }

  requestShopReload(shopId: string) {
    this.server
      ?.to(this.shopRoom(shopId))
      .emit('shop.reload_requested', { shopId });
  }

  disconnectShop(shopId: string) {
    this.server?.in(this.shopRoom(shopId)).disconnectSockets(true);
  }

  disconnectGuestOrder(orderId: string) {
    this.server?.in(this.orderRoom(orderId)).disconnectSockets(true);
  }

  private disconnectPrincipal(key: string) {
    const connections = this.principalSockets.get(key);
    if (!connections) return;
    for (const socketId of connections)
      this.server?.in(socketId).disconnectSockets(true);
    this.principalSockets.delete(key);
  }

  private async authenticate(client: Socket): Promise<SocketIdentity> {
    const auth = client.handshake.auth as Record<string, unknown>;
    const guestToken = auth.guestOrderToken;
    const guestOrderId = auth.orderId;
    if (typeof guestToken === 'string' && typeof guestOrderId === 'string') {
      const tokenHash = createHash('sha256').update(guestToken).digest('hex');
      const rows = await this.database.query<{ id: string; shop_id: string }[]>(
        'SELECT id,shop_id FROM orders WHERE id=$1 AND guest_token_hash=$2 AND guest_token_revoked_at IS NULL AND guest_token_expires_at>now()',
        [guestOrderId, tokenHash],
      );
      if (rows[0])
        return {
          kind: 'guest',
          principalId: rows[0].id,
          sessionId: null,
          shopId: rows[0].shop_id,
          role: null,
          orderId: rows[0].id,
        };
      throw new Error('Invalid guest credential');
    }

    const token = this.tokenFromHandshake(client, auth);
    const claims = this.verifyJwt(token);
    if (claims.aud === 'food-saas-panel') return this.authenticatePanel(claims);
    if (claims.aud === 'food-saas-customer')
      return this.authenticateCustomer(claims);
    throw new Error('Unsupported socket token');
  }

  private async authenticatePanel(claims: JwtPayload): Promise<SocketIdentity> {
    if (typeof claims.sub !== 'string' || typeof claims.sid !== 'string')
      throw new Error('Invalid panel session');
    const rows = await this.database.query<
      {
        user_id: string;
        session_id: string;
        role: string;
        shop_id: string | null;
        shop_status: string | null;
      }[]
    >(
      `SELECT u.id AS user_id,rs.id AS session_id,u.role,u.shop_id,s.status AS shop_status
       FROM refresh_sessions rs JOIN users u ON u.id=rs.user_id
       LEFT JOIN shops s ON s.id=u.shop_id
       WHERE rs.id=$1 AND rs.user_id=$2 AND rs.revoked_at IS NULL AND rs.expires_at>now() AND u.status='active'`,
      [claims.sid, claims.sub],
    );
    const row = rows[0];
    if (!row || (row.role === 'shopkeeper' && row.shop_status !== 'approved'))
      throw new Error('Panel session is revoked or unavailable');
    return {
      kind: 'panel',
      principalId: row.user_id,
      sessionId: row.session_id,
      shopId: row.shop_id,
      role: row.role,
      orderId: null,
    };
  }

  private async authenticateCustomer(
    claims: JwtPayload,
  ): Promise<SocketIdentity> {
    if (
      typeof claims.sub !== 'string' ||
      typeof claims.sid !== 'string' ||
      typeof claims.shopId !== 'string'
    )
      throw new Error('Invalid customer session');
    const rows = await this.database.query<
      { customer_id: string; session_id: string; shop_id: string }[]
    >(
      `SELECT cs.customer_id,cs.id AS session_id,cs.shop_id
       FROM customer_sessions cs JOIN customers c ON c.id=cs.customer_id AND c.shop_id=cs.shop_id
       WHERE cs.id=$1 AND cs.customer_id=$2 AND cs.shop_id=$3 AND cs.revoked_at IS NULL
         AND cs.expires_at>now() AND c.deleted_at IS NULL`,
      [claims.sid, claims.sub, claims.shopId],
    );
    const row = rows[0];
    if (!row) throw new Error('Customer session is revoked or unavailable');
    return {
      kind: 'customer',
      principalId: row.customer_id,
      sessionId: row.session_id,
      shopId: row.shop_id,
      role: 'customer',
      orderId: null,
    };
  }

  private tokenFromHandshake(client: Socket, auth: Record<string, unknown>) {
    if (typeof auth.token === 'string') return auth.token;
    const authorization = client.handshake.headers.authorization;
    if (
      typeof authorization === 'string' &&
      authorization.startsWith('Bearer ')
    )
      return authorization.slice(7);
    throw new Error('Socket bearer token is required');
  }

  private verifyJwt(token: string): JwtPayload {
    const parts = token.split('.');
    if (parts.length !== 3) throw new Error('Invalid socket token');
    const header = JSON.parse(
      Buffer.from(parts[0], 'base64url').toString(),
    ) as { alg?: string };
    if (header.alg !== 'HS256')
      throw new Error('Unsupported socket token algorithm');
    const expected = createHmac('sha256', this.secret)
      .update(`${parts[0]}.${parts[1]}`)
      .digest();
    const actual = Buffer.from(parts[2], 'base64url');
    if (expected.length !== actual.length || !timingSafeEqual(expected, actual))
      throw new Error('Invalid socket token signature');
    const claims = JSON.parse(
      Buffer.from(parts[1], 'base64url').toString(),
    ) as JwtPayload;
    if (
      claims.iss !== 'food-saas' ||
      typeof claims.exp !== 'number' ||
      claims.exp * 1000 <= Date.now()
    )
      throw new Error('Socket token expired or invalid');
    if (typeof claims.nbf === 'number' && claims.nbf * 1000 > Date.now())
      throw new Error('Socket token is not active');
    return claims;
  }

  private shopRoom(shopId: string) {
    return `shop:${shopId}`;
  }

  private orderRoom(orderId: string) {
    return `order:${orderId}`;
  }
}
