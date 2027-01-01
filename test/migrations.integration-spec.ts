import { resetTestDatabase } from './reset-database';
import { DataSource } from 'typeorm';
import { databaseOptions } from '../src/core/database/database-options';
import { testDatabaseUrl } from './test-database';

const PANSARI_THEME_TIMESTAMP = 1765800011000;

async function rollbackNewerMigrations(
  database: DataSource,
  runner: ReturnType<DataSource['createQueryRunner']>,
) {
  while (true) {
    const rows = (await runner.query(
      'SELECT timestamp FROM migrations ORDER BY timestamp DESC LIMIT 1',
    )) as { timestamp: string | number }[];
    if (
      rows.length === 0 ||
      Number(rows[0].timestamp) <= PANSARI_THEME_TIMESTAMP
    )
      return;
    await database.undoLastMigration();
  }
}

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
      await runner.query(
        "INSERT INTO shops (slug, name, owner_name) VALUES ('existing-shop', 'Existing Shop', 'Owner'), ('theme-shop', 'Theme Shop', 'Owner')",
      );
      let themes = (await runner.query(
        "SELECT slug, store_theme FROM shops WHERE slug IN ('existing-shop', 'theme-shop') ORDER BY slug",
      )) as { slug: string; store_theme: string }[];
      expect(themes).toEqual([
        { slug: 'existing-shop', store_theme: 'restaurant' },
        { slug: 'theme-shop', store_theme: 'restaurant' },
      ]);
      await runner.query(
        "UPDATE shops SET store_theme = 'grocery' WHERE slug = 'existing-shop'",
      );
      await runner.query(
        "UPDATE shops SET store_theme = 'pansari' WHERE slug = 'theme-shop'",
      );
      themes = (await runner.query(
        "SELECT slug, store_theme FROM shops WHERE slug IN ('existing-shop', 'theme-shop') ORDER BY slug",
      )) as { slug: string; store_theme: string }[];
      expect(themes).toEqual([
        { slug: 'existing-shop', store_theme: 'grocery' },
        { slug: 'theme-shop', store_theme: 'pansari' },
      ]);

      await rollbackNewerMigrations(database, runner);
      await database.undoLastMigration(); // Pansari theme constraint
      themes = (await runner.query(
        "SELECT slug, store_theme FROM shops WHERE slug IN ('existing-shop', 'theme-shop') ORDER BY slug",
      )) as { slug: string; store_theme: string }[];
      expect(themes).toEqual([
        { slug: 'existing-shop', store_theme: 'grocery' },
        { slug: 'theme-shop', store_theme: 'restaurant' },
      ]);

      await database.runMigrations();
      themes = (await runner.query(
        "SELECT slug, store_theme FROM shops WHERE slug IN ('existing-shop', 'theme-shop') ORDER BY slug",
      )) as { slug: string; store_theme: string }[];
      expect(themes).toEqual([
        { slug: 'existing-shop', store_theme: 'grocery' },
        { slug: 'theme-shop', store_theme: 'restaurant' },
      ]);
      await runner.query(
        "UPDATE shops SET store_theme = 'pansari' WHERE slug = 'theme-shop'",
      );
      await rollbackNewerMigrations(database, runner);
      await database.undoLastMigration(); // Pansari theme constraint
      await database.undoLastMigration(); // Storefront theme column
      expect(await runner.hasColumn('shops', 'store_theme')).toBe(false);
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
      const remainingMigrations = (await runner.query(
        'SELECT id FROM migrations ORDER BY id DESC',
      )) as { id: number }[];
      for (let i = 0; i < remainingMigrations.length; i++) {
        await database.undoLastMigration();
      }
      expect(await runner.hasTable('foundation')).toBe(false);
    } finally {
      await runner.release();
      await resetTestDatabase(database);
      await database.destroy();
    }
  });
});
