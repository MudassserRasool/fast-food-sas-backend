import { DataSource } from 'typeorm';
import { testDatabaseUrl } from './test-database';

export async function resetTestDatabase(database: DataSource): Promise<void> {
  const expected = new URL(testDatabaseUrl());
  const actual = new URL(
    database.options.type === 'postgres' ? database.options.url! : '',
  );
  if (actual.href !== expected.href || actual.pathname !== '/food_test') {
    throw new Error(
      'Database reset requires the dedicated food_test connection',
    );
  }
  await database.query('DROP SCHEMA public CASCADE');
  await database.query('CREATE SCHEMA public');
}
