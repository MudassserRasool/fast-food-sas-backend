import { resetTestDatabase } from './reset-database';
import { DataSource } from 'typeorm';
import { databaseOptions } from '../src/core/database/database-options';
import { testDatabaseUrl } from './test-database';

describe('Database migrations', () => {
  it('applies, rolls back, and reapplies the core schema', async () => {
    const database = await new DataSource(
      databaseOptions({ DATABASE_URL: testDatabaseUrl() }),
    ).initialize();
    await resetTestDatabase(database);
    const runner = database.createQueryRunner();
    try {
      const applied = await database.runMigrations();
      expect(await runner.hasTable('foundation')).toBe(true);
      const indexes = (await runner.query(
        `SELECT indexname FROM pg_indexes WHERE schemaname = current_schema() AND tablename = 'orders'`,
      )) as { indexname: string }[];
      expect(indexes.map(({ indexname }) => indexname)).toEqual(
        expect.arrayContaining(['orders_shop_created', 'orders_created']),
      );
      expect(await runner.hasColumn('shops', 'store_theme')).toBe(true);
      await database.undoLastMigration();
      expect(await runner.hasColumn('shops', 'store_theme')).toBe(false);
      await database.undoLastMigration();
      const indexesAfterRollback = (await runner.query(
        `SELECT indexname FROM pg_indexes WHERE schemaname = current_schema() AND tablename = 'orders'`,
      )) as { indexname: string }[];
      const rolledBackIndexNames = indexesAfterRollback.map(
        ({ indexname }) => indexname,
      );
      expect(rolledBackIndexNames).not.toContain('orders_shop_created');
      expect(rolledBackIndexNames).not.toContain('orders_created');
      await database.runMigrations();
      expect(await runner.hasTable('orders')).toBe(true);
      expect(await runner.hasColumn('shops', 'store_theme')).toBe(true);
      const indexesAfterReapply = (await runner.query(
        `SELECT indexname FROM pg_indexes WHERE schemaname = current_schema() AND tablename = 'orders'`,
      )) as { indexname: string }[];
      expect(indexesAfterReapply.map(({ indexname }) => indexname)).toEqual(
        expect.arrayContaining(['orders_shop_created', 'orders_created']),
      );
      for (let migration = 0; migration < applied.length; migration += 1) {
        await database.undoLastMigration();
      }
      expect(await runner.hasTable('foundation')).toBe(false);
    } finally {
      await runner.release();
      await database.destroy();
    }
  });
});
