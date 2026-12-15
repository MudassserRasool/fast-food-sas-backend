import { validateEnvironment } from '../../config/environment';
import { Foundation1765800000000 } from './migrations/1765800000000-foundation';

export function databaseOptions(env: Record<string, unknown>) {
  return {
    type: 'postgres' as const,
    url: validateEnvironment(env).DATABASE_URL,
    entities: [],
    migrations: [Foundation1765800000000],
    synchronize: false,
    extra: {
      connectionTimeoutMillis: 1500,
      query_timeout: 1500,
      statement_timeout: 1500,
    },
  };
}
