export function validateEnvironment(env: Record<string, unknown>) {
  const port = Number(env.PORT ?? 3000);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('PORT must be an integer from 1 to 65535');
  }
  const databaseUrl = env.DATABASE_URL;
  if (typeof databaseUrl !== 'string') {
    throw new Error('DATABASE_URL is required');
  }
  const otpEncryptionKey = env.OTP_ENCRYPTION_KEY;
  if (
    otpEncryptionKey !== undefined &&
    (typeof otpEncryptionKey !== 'string' ||
      Buffer.byteLength(otpEncryptionKey) !== 32)
  ) {
    throw new Error('OTP_ENCRYPTION_KEY must be exactly 32 bytes');
  }
  const idempotencyEncryptionKey = env.IDEMPOTENCY_ENCRYPTION_KEY;
  if (
    idempotencyEncryptionKey !== undefined &&
    (typeof idempotencyEncryptionKey !== 'string' ||
      Buffer.byteLength(idempotencyEncryptionKey) !== 32)
  ) {
    throw new Error('IDEMPOTENCY_ENCRYPTION_KEY must be exactly 32 bytes');
  }
  const url = URL.parse(databaseUrl);
  if (
    !url ||
    !['postgres:', 'postgresql:'].includes(url.protocol) ||
    !url.hostname ||
    url.pathname.length < 2
  ) {
    throw new Error('DATABASE_URL must identify a PostgreSQL database');
  }
  return { ...env, PORT: port, DATABASE_URL: databaseUrl };
}

export function validateApplicationEnvironment(env: Record<string, unknown>) {
  const validated = validateEnvironment(env);
  if (typeof env.OTP_ENCRYPTION_KEY !== 'string') {
    throw new Error('OTP_ENCRYPTION_KEY is required');
  }
  if (typeof env.IDEMPOTENCY_ENCRYPTION_KEY !== 'string') {
    throw new Error('IDEMPOTENCY_ENCRYPTION_KEY is required');
  }
  return validated;
}
