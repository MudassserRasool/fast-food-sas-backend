export function testDatabaseUrl() {
  const url = URL.parse(process.env.TEST_DATABASE_URL ?? '');
  if (!url || url.pathname !== '/food_test') {
    throw new Error(
      'TEST_DATABASE_URL must point to the dedicated food_test database',
    );
  }
  return url.href;
}
