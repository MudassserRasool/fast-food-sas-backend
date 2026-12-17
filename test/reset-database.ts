import { databaseOptions } from '../src/core/database/database-options';

import { DataSource } from 'typeorm';
import { testDatabaseUrl } from './test-database';

// Fixtures use a separate connection so tests can verify the application independently.
export async function openTestDatabase(reset = false) {
  const database = await new DataSource(
    databaseOptions({ ...process.env, DATABASE_URL: testDatabaseUrl() }),
  ).initialize();
  try {
    if (reset) await resetTestDatabase(database);
    await database.runMigrations();
    return database;
  } catch (error) {
    await database.destroy();
    throw error;
  }
}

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
