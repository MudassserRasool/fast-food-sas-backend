import { testDatabaseUrl } from './test-database';

process.env.DATABASE_URL = testDatabaseUrl();

process.env.JWT_SECRET = 'fixture-only-jwt-secret-with-more-than-32-characters';

process.env.FILE_SHARE_SECRET =
  'fixture-only-file-share-secret-more-than-32-characters';
process.env.OTP_ENCRYPTION_KEY = '0123456789abcdef0123456789abcdef';
process.env.IDEMPOTENCY_ENCRYPTION_KEY = 'abcdef0123456789abcdef0123456789';
