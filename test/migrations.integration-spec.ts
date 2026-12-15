import { DataSource } from 'typeorm';
import { databaseOptions } from '../src/core/database/database-options';
import { testDatabaseUrl } from './test-database';

describe('Foundation migration', () => {
  it('runs up and down against PostgreSQL', async () => {
    const database = await new DataSource(
      databaseOptions({ DATABASE_URL: testDatabaseUrl() }),
    ).initialize();
    try {
      await database.runMigrations();
      expect(await database.createQueryRunner().hasTable('foundation')).toBe(
        true,
      );
      await database.undoLastMigration();
      expect(await database.createQueryRunner().hasTable('foundation')).toBe(
        false,
      );
    } finally {
      await database.destroy();
    }
  });
});
