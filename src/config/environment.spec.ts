import {
  validateApplicationEnvironment,
  validateEnvironment,
} from './environment';

describe('environment validation', () => {
  const validEnvironment = {
    DATABASE_URL: 'postgres://localhost/test',
    OTP_ENCRYPTION_KEY: '12345678901234567890123456789012',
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
      }),
    ).toThrow('OTP_ENCRYPTION_KEY is required');
  });
});
