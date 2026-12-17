import { Injectable } from '@nestjs/common';
import type { RealtimeEventName, RealtimePayload } from './realtime.gateway';
import { RealtimeGateway } from './realtime.gateway';

@Injectable()
export class RealtimeService {
  constructor(private readonly gateway: RealtimeGateway) {}

  publish(event: RealtimeEventName, payload: RealtimePayload) {
    this.gateway.publish(event, payload);
  }

  disconnectUser(userId: string) {
    this.gateway.disconnectUser(userId);
  }

  disconnectCustomerSession(sessionId: string) {
    this.gateway.disconnectCustomerSession(sessionId);
  }

  requestShopReload(shopId: string) {
    this.gateway.requestShopReload(shopId);
  }

  disconnectShop(shopId: string) {
    this.gateway.disconnectShop(shopId);
  }

  disconnectGuestOrder(orderId: string) {
    this.gateway.disconnectGuestOrder(orderId);
  }
}
