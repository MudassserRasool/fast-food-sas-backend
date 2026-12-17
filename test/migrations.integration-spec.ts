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
      await database.runMigrations();
      expect(await runner.hasTable('foundation')).toBe(true);
      const indexes = (await runner.query(
        `SELECT indexname FROM pg_indexes WHERE schemaname = current_schema() AND tablename = 'orders'`,
      )) as { indexname: string }[];
      expect(indexes.map(({ indexname }) => indexname)).toEqual(
        expect.arrayContaining(['orders_shop_created', 'orders_created']),
      );
      await database.undoLastMigration(); // Storefront theme
      expect(await runner.hasColumn('shops', 'store_theme')).toBe(false);
      await runner.query(
        "INSERT INTO shops (slug, name, owner_name) VALUES ('existing-shop', 'Existing Shop', 'Owner')",
      );
      await database.runMigrations();
      const themes = (await runner.query(
        "SELECT store_theme FROM shops WHERE slug = 'existing-shop'",
      )) as { store_theme: string }[];
      expect(themes).toEqual([{ store_theme: 'restaurant' }]);
      await database.undoLastMigration(); // Storefront theme
      await database.undoLastMigration(); // Shopkeeper password setup
      await database.undoLastMigration(); // Order performance indexes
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
      const indexesAfterReapply = (await runner.query(
        `SELECT indexname FROM pg_indexes WHERE schemaname = current_schema() AND tablename = 'orders'`,
      )) as { indexname: string }[];
      expect(indexesAfterReapply.map(({ indexname }) => indexname)).toEqual(
        expect.arrayContaining(['orders_shop_created', 'orders_created']),
      );
      for (let i = 0; i < database.migrations.length; i++) {
        await database.undoLastMigration();
      }
      expect(await runner.hasTable('foundation')).toBe(false);
    } finally {
      await runner.release();
      await database.destroy();
    }
  });
});
