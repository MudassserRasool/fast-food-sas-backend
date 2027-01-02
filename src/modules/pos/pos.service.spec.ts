import type { Prisma } from '@prisma/client';
import { PosService } from './pos.service';

describe('POS held bills', () => {
  it('keeps expired bill contents and reserves again with a fresh movement generation', async () => {
    const tx = {
      $executeRaw: jest.fn().mockResolvedValue(1),
    } as unknown as Prisma.TransactionClient;
    const sale = {
      id: 'sale',
      shop_id: 'shop',
      sale_number: 1n,
      channel: 'pos' as const,
      source_order_id: null,
      customer_id: null,
      customer_name: null,
      customer_phone: null,
      status: 'held',
      subtotal_minor: 100n,
      discount_minor: 0n,
      total_minor: 100n,
      paid_minor: 0n,
      outstanding_minor: 0n,
      cost_minor: null,
      approval_reason: null,
      held_until: null,
      reservation_active: false,
      reservation_generation: 3,
      created_at: new Date(),
      updated_at: new Date(),
    };
    const repository = {
      transaction: jest.fn(
        (work: (manager: Prisma.TransactionClient) => Promise<unknown>) =>
          work(tx),
      ),
      sale: jest.fn().mockResolvedValue(sale),
      detail: jest.fn().mockResolvedValue({
        sale: { id: 'sale', status: 'held', reservationActive: true },
        lines: [],
      }),
    };
    const stock = { post: jest.fn() };
    const service = new PosService(
      {} as never,
      repository as never,
      stock,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
    const internals = service as unknown as {
      releaseExpiredReservations: jest.Mock;
      loadSaleLines: jest.Mock;
      postStock: jest.Mock;
    };
    internals.releaseExpiredReservations = jest
      .fn()
      .mockResolvedValue(undefined);
    internals.loadSaleLines = jest
      .fn()
      .mockResolvedValue([{ id: 'line', productId: 'product' }]);
    internals.postStock = jest.fn().mockResolvedValue(undefined);

    await service.resumeHeldBill('shop', 'actor', 'sale');

    expect(internals.postStock).toHaveBeenCalledWith(
      tx,
      'shop',
      'actor',
      'sale',
      [{ id: 'line', productId: 'product' }],
      'reserve',
      4,
    );
    expect(tx.$executeRaw).toHaveBeenCalledTimes(1);
    expect(repository.detail).toHaveBeenCalledWith('shop', 'sale');
  });

  it('does not delete or expire a held bill when its reservation is released', async () => {
    const tx = {
      $queryRaw: jest
        .fn()
        .mockResolvedValue([{ id: 'sale', reservation_generation: 2 }]),
      $executeRaw: jest.fn().mockResolvedValue(1),
    } as unknown as Prisma.TransactionClient;
    const repository = {
      transaction: jest.fn(
        (work: (manager: Prisma.TransactionClient) => Promise<unknown>) =>
          work(tx),
      ),
      list: jest.fn().mockResolvedValue({
        data: [{ id: 'sale', status: 'held', reservationActive: false }],
        meta: { total: 1 },
      }),
    };
    const service = new PosService(
      {} as never,
      repository as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
    const internals = service as unknown as {
      loadSaleLines: jest.Mock;
      postStock: jest.Mock;
    };
    internals.loadSaleLines = jest.fn().mockResolvedValue([{ id: 'line' }]);
    internals.postStock = jest.fn().mockResolvedValue(undefined);

    const result = await service.listHeldBills('shop');

    expect(result.data[0].status).toBe('held');
    expect(internals.postStock).toHaveBeenCalledWith(
      tx,
      'shop',
      null,
      'sale',
      [{ id: 'line' }],
      'release',
      2,
    );
    expect(tx.$executeRaw).toHaveBeenCalledTimes(1);
    expect(repository.list).toHaveBeenCalledWith('shop', 1, 50, true);
  });
});
