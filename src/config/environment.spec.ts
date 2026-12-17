import {
  validateApplicationEnvironment,
  validateEnvironment,
} from './environment';

describe('environment validation', () => {
  const validEnvironment = {
    DATABASE_URL: 'postgres://localhost/test',
    OTP_ENCRYPTION_KEY: '12345678901234567890123456789012',
    IDEMPOTENCY_ENCRYPTION_KEY: 'abcdefghijklmnopqrstuvwx12345678',
  };
  it('requires a database URL', () => {
    expect(() => validateEnvironment({})).toThrow('DATABASE_URL is required');
  });

  it('rejects a malformed database URL', () => {
    expect(() =>
      validateEnvironment({
        ...validEnvironment,
        DATABASE_URL: 'http://localhost/test',
      }),
    ).toThrow('PostgreSQL');
  });

  it('rejects an invalid port', () => {
    expect(() =>
      validateEnvironment({ ...validEnvironment, PORT: 'zero' }),
    ).toThrow('PORT');
  });

  it('sets the default port', () => {
    expect(validateEnvironment(validEnvironment).PORT).toBe(3000);
  });

  it('requires a 32-byte OTP encryption key', () => {
    expect(() => validateEnvironment(validEnvironment)).not.toThrow();
    expect(() =>
      validateEnvironment({ ...validEnvironment, OTP_ENCRYPTION_KEY: 'short' }),
    ).toThrow('32 bytes');
  });

  it('requires the OTP encryption key in the running application environment', () => {
    expect(() =>
      validateApplicationEnvironment(validEnvironment),
    ).not.toThrow();
    expect(() =>
      validateApplicationEnvironment({
        DATABASE_URL: validEnvironment.DATABASE_URL,
        IDEMPOTENCY_ENCRYPTION_KEY: validEnvironment.IDEMPOTENCY_ENCRYPTION_KEY,
      }),
    ).toThrow('OTP_ENCRYPTION_KEY is required');
    expect(() =>
      validateApplicationEnvironment({
        DATABASE_URL: validEnvironment.DATABASE_URL,
        OTP_ENCRYPTION_KEY: validEnvironment.OTP_ENCRYPTION_KEY,
      }),
    ).toThrow('IDEMPOTENCY_ENCRYPTION_KEY is required');
  });

  it('validates explicit CORS origins and the opt-in stock reset flag', () => {
    expect(
      validateApplicationEnvironment({
        ...validEnvironment,
        CORS_ALLOWED_ORIGINS: 'https://app.example.com,http://localhost:3000',
        ENABLE_SCHEDULED_STOCK_RESET: 'false',
      }),
    ).toHaveProperty(
      'CORS_ALLOWED_ORIGINS',
      'https://app.example.com,http://localhost:3000',
    );
    expect(() =>
      validateApplicationEnvironment({
        ...validEnvironment,
        CORS_ALLOWED_ORIGINS: 'https://app.example.com/path',
      }),
    ).toThrow('exact secure origins');
    expect(() =>
      validateApplicationEnvironment({
        ...validEnvironment,
        ENABLE_SCHEDULED_STOCK_RESET: 'yes',
      }),
    ).toThrow('must be true or false');
  });
});
