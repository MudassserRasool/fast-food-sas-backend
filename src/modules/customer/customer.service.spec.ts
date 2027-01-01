/* eslint-disable @typescript-eslint/unbound-method, @typescript-eslint/no-unnecessary-type-assertion */
import { UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { CustomerRepository } from './customer.repository';
import { CustomerService } from './customer.service';

describe('CustomerService', () => {
  const repository = {
    list: jest.fn(),
    find: jest.fn(),
    verifiedCustomer: jest.fn(),
    createSession: jest.fn(),
    session: jest.fn(),
    revoke: jest.fn(),
    cart: jest.fn(),
    saveCart: jest.fn(),
  } as unknown as jest.Mocked<CustomerRepository>;
  const jwt = {
    signAsync: jest.fn().mockResolvedValue('token'),
  } as unknown as JwtService;
  const service = new CustomerService(repository, jwt, {
    disconnectCustomerSession: jest.fn(),
  } as never);
  const future = new Date(Date.now() + 60_000);

  beforeEach(() => jest.clearAllMocks());

  it('lists within a shop with pagination metadata', async () => {
    repository.list.mockResolvedValue([[{ id: 'one' }], 1] as never);
    await expect(service.list('shop', 1, 25, 'ali')).resolves.toEqual({
      data: [{ id: 'one' }],
      meta: { page: 1, limit: 25, total: 1 },
    });
  });

  it('creates customer and 24-hour session after verified phone possession', async () => {
    const context = { manager: {} } as never;
    repository.verifiedCustomer.mockResolvedValue('customer');
    repository.createSession.mockResolvedValue({ id: 'session' } as never);
    await expect(
      service.verifiedSession('shop', '+923001234567', 'Ali', context),
    ).resolves.toEqual({
      customerId: 'customer',
      sessionId: 'session',
      shopId: 'shop',
    });
    expect(repository.verifiedCustomer).toHaveBeenCalledWith(
      'shop',
      '+923001234567',
      'Ali',
      context,
    );
  });

  it('issues a customer-only audience token with a 24-hour lifetime', async () => {
    await service.token({
      customerId: 'customer',
      sessionId: 'session',
      shopId: 'shop',
    });
    expect(jwt.signAsync).toHaveBeenCalledWith(
      { sub: 'customer', sid: 'session', shopId: 'shop' },
      { audience: 'food-saas-customer', expiresIn: 86400 },
    );
  });

  it('reads and writes carts using both authenticated customer and shop identity', async () => {
    const items = [{ productId: 'p1', quantity: 2 }];
    repository.cart.mockResolvedValue(items as never);
    repository.saveCart.mockResolvedValue({ items } as never);
    const identity = {
      customerId: 'customer-a',
      sessionId: 's',
      shopId: 'shop-a',
    };
    await expect(service.cart(identity)).resolves.toBe(items);
    await expect(service.saveCart(identity, items)).resolves.toEqual({ items });
    expect(repository.cart).toHaveBeenCalledWith('shop-a', 'customer-a');
    expect(repository.saveCart).toHaveBeenCalledWith(
      'shop-a',
      'customer-a',
      items,
    );
  });

  it.each([
    [undefined, 'customer', 'shop'],
    [
      {
        id: 'session',
        customer_id: 'other',
        shop_id: 'shop',
        expires_at: future,
      },
      'customer',
      'shop',
    ],
    [
      {
        id: 'session',
        customer_id: 'customer',
        shop_id: 'other',
        expires_at: future,
      },
      'customer',
      'shop',
    ],
    [
      {
        id: 'session',
        customer_id: 'customer',
        shop_id: 'shop',
        revoked_at: new Date(),
        expires_at: future,
      },
      'customer',
      'shop',
    ],
    [
      {
        id: 'session',
        customer_id: 'customer',
        shop_id: 'shop',
        expires_at: new Date(0),
      },
      'customer',
      'shop',
    ],
  ])(
    'rejects an expired, revoked, or mismatched session',
    async (session, customerId, shopId) => {
      repository.session.mockResolvedValue(session as never);
      await expect(
        service.authenticate(customerId, 'session', shopId),
      ).rejects.toBeInstanceOf(UnauthorizedException);
    },
  );

  it('rejects a deleted customer and accepts an active session', async () => {
    repository.session.mockResolvedValue({
      id: 'session',
      customer_id: 'customer',
      shop_id: 'shop',
      expires_at: future,
      revoked_at: null,
    } as never);
    repository.find.mockResolvedValue(null);
    await expect(
      service.authenticate('customer', 'session', 'shop'),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    repository.find.mockResolvedValue({ id: 'customer' } as never);
    await expect(
      service.authenticate('customer', 'session', 'shop'),
    ).resolves.toEqual({
      customerId: 'customer',
      sessionId: 'session',
      shopId: 'shop',
    });
  });

  it('reads own profile and revokes only its own session on logout', async () => {
    const identity = {
      customerId: 'customer',
      sessionId: 'session',
      shopId: 'shop',
    };
    repository.find.mockResolvedValue({ id: 'customer' } as never);
    await service.me(identity);
    await expect(service.logout(identity)).resolves.toEqual({
      loggedOut: true,
    });
    expect(repository.revoke).toHaveBeenCalledWith('shop', 'session');
  });
});
