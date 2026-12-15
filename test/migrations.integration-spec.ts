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
      await database.undoLastMigration();
      expect(await runner.hasTable('checkout_uploads')).toBe(false);
      expect(await runner.hasTable('orders')).toBe(true);
      await database.undoLastMigration();
      await database.undoLastMigration();
      expect(await runner.hasTable('customer_sessions')).toBe(false);
      await database.undoLastMigration();
      await database.undoLastMigration();
      expect(await runner.hasTable('orders')).toBe(false);
      expect(await runner.hasTable('foundation')).toBe(true);
      await database.runMigrations();
      expect(await runner.hasTable('orders')).toBe(true);
      await database.undoLastMigration();
      await database.undoLastMigration();
      await database.undoLastMigration();
      await database.undoLastMigration();
      await database.undoLastMigration();
      await database.undoLastMigration();
      expect(await runner.hasTable('foundation')).toBe(false);
    } finally {
      await runner.release();
      await database.destroy();
    }
  });
});
