import { validateEnvironment } from './environment';

describe('environment validation', () => {
  it('requires a database URL', () => {
    expect(() => validateEnvironment({})).toThrow('DATABASE_URL is required');
  });

  it('rejects a malformed database URL', () => {
    expect(() =>
      validateEnvironment({ DATABASE_URL: 'http://localhost/test' }),
    ).toThrow('PostgreSQL');
  });

  it('rejects an invalid port', () => {
    expect(() => validateEnvironment({ PORT: 'zero' })).toThrow('PORT');
  });

  it('sets the default port', () => {
    expect(
      validateEnvironment({ DATABASE_URL: 'postgres://localhost/test' }).PORT,
    ).toBe(3000);
  });
});
