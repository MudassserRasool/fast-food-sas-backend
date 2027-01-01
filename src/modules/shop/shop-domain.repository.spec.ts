import { ShopRepository } from './shop.repository';

describe('shop domain persistence policy', () => {
  function repository(current: Record<string, unknown>) {
    const database = {
      shop_domains: {
        findFirst: jest.fn().mockResolvedValue(current),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      shops: { updateMany: jest.fn() },
      $transaction: jest.fn(
        (callback: (tx: unknown) => Promise<unknown>): Promise<unknown> =>
          callback(database),
      ),
    } as never;
    return {
      subject: new ShopRepository(database),
      database: database as {
        shop_domains: { findFirst: jest.Mock; updateMany: jest.Mock };
        shops: { updateMany: jest.Mock };
      },
    };
  }

  it('keeps a redirect eligible after the first transient failure', async () => {
    const { subject, database } = repository({
      id: 'domain',
      shop_id: 'shop',
      state: 'redirect',
      check_attempts: 2,
      consecutive_failures: 0,
    });
    await subject.recheckDomain('domain', 'redirect', 'DNS timeout');
    expect(database.shop_domains.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          state: 'redirect',
          consecutive_failures: { increment: 1 },
        }) as unknown,
      }),
    );
  });

  it('revokes a redirect after the bounded third consecutive failure', async () => {
    const { subject, database } = repository({
      id: 'domain',
      shop_id: 'shop',
      state: 'redirect',
      check_attempts: 2,
      consecutive_failures: 2,
    });
    await subject.recheckDomain('domain', 'redirect', 'DNS timeout');
    expect(database.shop_domains.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ state: 'revoked' }) as unknown,
      }),
    );
  });

  it('resets transient failures and refreshes verification time on success', async () => {
    const { subject, database } = repository({
      id: 'domain',
      shop_id: 'shop',
      state: 'active',
      check_attempts: 2,
      consecutive_failures: 2,
    });
    await subject.recheckDomain('domain', 'active', null);
    expect(database.shop_domains.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          consecutive_failures: 0,
          verified_at: expect.any(Date) as unknown,
        }) as unknown,
      }),
    );
  });

  it('revokes a domain record and clears only the matching current hostname on removal', async () => {
    const domain = {
      id: 'domain',
      shop_id: 'shop',
      hostname: 'menu.example.test',
      state: 'active',
    };
    const database = {
      shop_domains: {
        findFirst: jest.fn().mockResolvedValue(domain),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      shops: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
      $transaction: jest.fn(
        (callback: (tx: unknown) => Promise<unknown>): Promise<unknown> =>
          callback(database),
      ),
    };
    const subject = new ShopRepository(
      database as unknown as ConstructorParameters<typeof ShopRepository>[0],
    );
    await subject.cancelDomain('shop', 'domain');
    expect(database.shop_domains.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'domain', shop_id: 'shop', state: 'active' },
        data: expect.objectContaining({ state: 'revoked' }) as unknown,
      }),
    );
    expect(database.shops.updateMany).toHaveBeenCalledWith({
      where: { id: 'shop', customDomain: 'menu.example.test' },
      data: { customDomain: null, domainStatus: 'not_set' },
    });
  });
});
