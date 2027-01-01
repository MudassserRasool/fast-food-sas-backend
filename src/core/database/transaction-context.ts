import { PrismaClient, Prisma } from '@prisma/client';

export interface TransactionContext {
  manager: Prisma.TransactionClient;
  afterCommit?(callback: () => void | Promise<void>): void;
}

export async function runWithTransaction<T>(
  database: PrismaClient,
  work: (context: TransactionContext) => Promise<T>,
): Promise<T> {
  const { result, callbacks } = await serializable(
    database,
    async (manager) => {
      const callbacks: (() => void | Promise<void>)[] = [];
      const result = await work({
        manager,
        afterCommit: (callback) => callbacks.push(callback),
      });
      return { result, callbacks };
    },
  );
  for (const callback of callbacks) {
    try {
      await callback();
    } catch {
      // Realtime is best effort after commit; HTTP writes remain committed.
    }
  }
  return result;
}

// Only retry database work. External effects belong in afterCommit.
export async function serializable<T>(
  database: PrismaClient,
  work: (tx: Prisma.TransactionClient) => Promise<T>,
): Promise<T> {
  return retryWriteConflict(() =>
    database.$transaction(work, { isolationLevel: 'Serializable' }),
  );
}

export async function retryWriteConflict<T>(
  work: () => Promise<T>,
): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await work();
    } catch (error) {
      if (
        !(error instanceof Prisma.PrismaClientKnownRequestError) ||
        // Prisma wraps PostgreSQL failures from raw ledger SQL as P2010.
        (error.code !== 'P2034' &&
          !(
            error.code === 'P2010' &&
            (error.meta?.code === '40001' || error.meta?.code === '40P01')
          )) ||
        attempt >= 9
      )
        throw error;
      await new Promise((resolve) =>
        setTimeout(resolve, Math.random() * Math.min(1000, 25 * 2 ** attempt)),
      );
    }
  }
}
