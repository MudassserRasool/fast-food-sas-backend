import { Injectable, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { CustomerRepository } from './customer.repository';
import type { TransactionContext } from '../../core/database/transaction-context';
import type { CustomerOrderRecord } from './customer.repository';
import { RealtimeService } from '../../core/realtime/realtime.service';

export interface CustomerIdentity {
  customerId: string;
  sessionId: string;
  shopId: string;
}

@Injectable()
export class CustomerService {
  constructor(
    private readonly repository: CustomerRepository,
    private readonly jwt: JwtService,
    private readonly realtime: RealtimeService,
  ) {}

  async list(shopId: string, page: number, limit: number, search?: string) {
    const [data, total] = await this.repository.list(
      shopId,
      page,
      limit,
      search,
    );
    return { data, meta: { page, limit, total } };
  }

  async verifiedSession(
    shopId: string,
    phone: string,
    name: string,
    context: TransactionContext,
  ) {
    const customerId = await this.repository.verifiedCustomer(
      shopId,
      phone,
      name,
      context,
    );
    const session = await this.repository.createSession(
      shopId,
      customerId,
      context,
    );
    return { customerId, sessionId: session.id, shopId };
  }

  recordOrderCustomer(
    shopId: string,
    phone: string,
    name: string,
    context: TransactionContext,
  ) {
    return this.repository.recordOrderCustomer(shopId, phone, name, context);
  }

  customerForOrder(
    shopId: string,
    customerId: string,
    context: TransactionContext,
  ): Promise<CustomerOrderRecord | undefined> {
    return this.repository.customerForOrder(shopId, customerId, context);
  }

  async token(identity: CustomerIdentity) {
    return {
      accessToken: await this.jwt.signAsync(
        {
          sub: identity.customerId,
          sid: identity.sessionId,
          shopId: identity.shopId,
        },
        { audience: 'food-saas-customer', expiresIn: 86400 },
      ),
      expiresIn: 86400,
    };
  }

  async authenticate(
    customerId: string,
    sessionId: string,
    shopId: string,
  ): Promise<CustomerIdentity> {
    const session = await this.repository.session(sessionId);
    if (
      !session ||
      session.customer_id !== customerId ||
      session.shop_id !== shopId ||
      session.revoked_at ||
      session.expires_at <= new Date()
    ) {
      throw new UnauthorizedException('Customer session expired');
    }
    const customer = await this.repository.find(shopId, customerId);
    if (!customer) throw new UnauthorizedException('Customer session expired');
    return { customerId, sessionId, shopId };
  }

  me(identity: CustomerIdentity) {
    return this.repository.find(identity.shopId, identity.customerId);
  }

  cart(identity: CustomerIdentity) {
    return this.repository.cart(identity.shopId, identity.customerId);
  }

  saveCart(identity: CustomerIdentity, items: unknown[]) {
    return this.repository.saveCart(
      identity.shopId,
      identity.customerId,
      items,
    );
  }

  async logout(identity: CustomerIdentity) {
    await this.repository.revoke(identity.shopId, identity.sessionId);
    this.realtime.disconnectCustomerSession(identity.sessionId);
    return { loggedOut: true };
  }
}
