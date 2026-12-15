import type { EntityManager } from 'typeorm';

export interface TransactionContext {
  manager: EntityManager;
  afterCommit?(callback: () => void | Promise<void>): void;
}

export async function runWithTransaction<T>(
  database: import('typeorm').DataSource,
  work: (context: TransactionContext) => Promise<T>,
): Promise<T> {
  const callbacks: (() => void | Promise<void>)[] = [];
  const result = await database.transaction((manager) =>
    work({ manager, afterCommit: (callback) => callbacks.push(callback) }),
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
