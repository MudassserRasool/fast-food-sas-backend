import type { EntityManager } from 'typeorm';

export interface TransactionContext {
  manager: EntityManager;
}
