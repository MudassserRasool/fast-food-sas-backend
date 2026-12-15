import { testDatabaseUrl } from './test-database';

process.env.DATABASE_URL = testDatabaseUrl();

process.env.JWT_SECRET = 'fixture-only-jwt-secret-with-more-than-32-characters';
