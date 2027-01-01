import { Prisma, PrismaClient } from '@prisma/client';
import { retryWriteConflict, runWithTransaction } from './transaction-context';

describe('Prisma transactions', () => {
  it('publishes only the committed attempt after a write conflict', async () => {
    let attempt = 0;
    const publish = jest.fn();
    const database = {
      $transaction: async (
        work: (tx: Prisma.TransactionClient) => Promise<unknown>,
      ) => {
        const result = await work({} as Prisma.TransactionClient);
        if (attempt === 1)
          throw new Prisma.PrismaClientKnownRequestError('write conflict', {
            code: 'P2034',
            clientVersion: Prisma.prismaVersion.client,
          });
        return result;
      },
    } as unknown as PrismaClient;
    const value = await runWithTransaction(database, (context) => {
      const current = ++attempt;
      context.afterCommit?.(() => {
        publish(current);
      });
      return Promise.resolve(current);
    });
    expect(value).toBe(2);
    expect(publish.mock.calls).toEqual([[2]]);
  });
  it('does not retry application errors or publish on rollback', async () => {
    const publish = jest.fn();
    const transaction = jest.fn(
      (work: (tx: Prisma.TransactionClient) => Promise<unknown>) =>
        work({} as Prisma.TransactionClient),
    );
    await expect(
      runWithTransaction(
        { $transaction: transaction } as unknown as PrismaClient,
        (context) => {
          context.afterCommit?.(publish);
          throw new Error('invalid order');
        },
      ),
    ).rejects.toThrow('invalid order');
    expect(transaction).toHaveBeenCalledTimes(1);
    expect(publish).not.toHaveBeenCalled();
  });
});

it.each(['40001', '40P01'])(
  'retries a rolled-back raw query transaction with SQLSTATE %s',
  async (code) => {
    const work = jest
      .fn()
      .mockRejectedValueOnce(
        new Prisma.PrismaClientKnownRequestError('raw conflict', {
          code: 'P2010',
          meta: { code },
          clientVersion: Prisma.prismaVersion.client,
        }),
      )
      .mockResolvedValueOnce('committed');
    await expect(retryWriteConflict(work)).resolves.toBe('committed');
    expect(work).toHaveBeenCalledTimes(2);
  },
);

it('does not retry raw constraint failures', async () => {
  const failure = new Prisma.PrismaClientKnownRequestError('constraint', {
    code: 'P2010',
    meta: { code: '23505' },
    clientVersion: Prisma.prismaVersion.client,
  });
  const work = jest.fn().mockRejectedValue(failure);
  await expect(retryWriteConflict(work)).rejects.toBe(failure);
  expect(work).toHaveBeenCalledTimes(1);
});
