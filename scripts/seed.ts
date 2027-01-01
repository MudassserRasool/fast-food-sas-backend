import { copyFile, mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { DataSource } from 'typeorm';
import { databaseOptions } from '../src/core/database/database-options';

export async function seedToneFixture(
  storageRoot = resolve(process.env.STORAGE_PATH ?? './storage'),
) {
  const toneFixturePath = resolve(storageRoot, 'fixtures/chime.wav');
  await mkdir(dirname(toneFixturePath), { recursive: true });
  await copyFile(resolve(__dirname, 'fixtures/chime.wav'), toneFixturePath);
}

export async function seed() {
  const url = URL.parse(process.env.DATABASE_URL ?? '');
  if (!url || !['/food_dev', '/food_test'].includes(url.pathname)) {
    throw new Error('Fixtures require a food_dev or food_test database');
  }
  await seedToneFixture();

  const database = await new DataSource(
    databaseOptions(process.env),
  ).initialize();
  try {
    await database.transaction(async (manager) => {
      await manager.query(`
        INSERT INTO tones (id, name, file_path)
        VALUES ('00000000-0000-4000-8000-000000000001', 'Fixture chime', 'fixtures/chime.wav')
        ON CONFLICT (id) DO NOTHING;
        INSERT INTO platform_settings (id, default_suspension_mode)
        VALUES ('00000000-0000-4000-8000-000000000002', 'block_checkout')
        ON CONFLICT (singleton) DO NOTHING;
        INSERT INTO shops (id, slug, name, owner_name, status, suspension_reason, suspended_at, notification_tone_id)
        VALUES
          ('00000000-0000-4000-8000-000000000011', 'fixture-approved', 'Fixture Approved', 'Fixture Owner', 'approved', NULL, NULL, '00000000-0000-4000-8000-000000000001'),
          ('00000000-0000-4000-8000-000000000012', 'fixture-pending', 'Fixture Pending', 'Fixture Owner', 'pending', NULL, NULL, NULL),
          ('00000000-0000-4000-8000-000000000013', 'fixture-suspended', 'Fixture Suspended', 'Fixture Owner', 'suspended', 'Fixture suspension', '2026-12-15T00:00:00Z', NULL)
        ON CONFLICT (id) DO NOTHING;
        INSERT INTO users (id, email, password_hash, role, shop_id, status)
        VALUES
          ('00000000-0000-4000-8000-000000000021', 'admin@fixture.invalid', 'fixture-disabled', 'super_admin', NULL, 'disabled'),
          ('00000000-0000-4000-8000-000000000022', 'shopkeeper@fixture.invalid', 'fixture-disabled', 'shopkeeper', '00000000-0000-4000-8000-000000000011', 'disabled')
        ON CONFLICT (id) DO NOTHING;
        INSERT INTO customers (id, shop_id, name, phone_e164)
        VALUES ('00000000-0000-4000-8000-000000000031', '00000000-0000-4000-8000-000000000011', 'Fixture Customer', '+12025550101')
        ON CONFLICT (id) DO NOTHING;
        INSERT INTO blocked_numbers (id, shop_id, phone_e164, reason, blocked_by_user_id)
        VALUES ('00000000-0000-4000-8000-000000000041', '00000000-0000-4000-8000-000000000011', '+12025550102', 'Fixture block', '00000000-0000-4000-8000-000000000022')
        ON CONFLICT (id) DO NOTHING;
        INSERT INTO categories (id, shop_id, name)
        VALUES ('00000000-0000-4000-8000-000000000051', '00000000-0000-4000-8000-000000000011', 'Fixture Menu')
        ON CONFLICT (id) DO NOTHING;
        INSERT INTO products (id, shop_id, category_id, name, price_minor, prep_time_minutes)
        VALUES ('00000000-0000-4000-8000-000000000061', '00000000-0000-4000-8000-000000000011', '00000000-0000-4000-8000-000000000051', 'Fixture Burger', 35000, 20)
        ON CONFLICT (id) DO NOTHING;
        INSERT INTO orders (
          id, shop_id, order_number, customer_id, customer_name, customer_phone, payment_method, status,
          rejection_reason, subtotal_minor, total_minor, estimated_minutes_auto, estimated_minutes_effective,
          accepted_at, completed_at, rejected_at
        )
        SELECT
          ('00000000-0000-4000-8000-00000000007' || fixture.n)::uuid,
          c.shop_id, 'FIXTURE-' || fixture.n, c.id, c.name, c.phone_e164, 'cod', fixture.status,
          CASE WHEN fixture.status = 'rejected' THEN 'Fixture rejection' END,
          35000, 35000, 20, 20,
          CASE WHEN fixture.status IN ('in_progress', 'done') THEN '2026-12-15T00:10:00Z'::timestamptz END,
          CASE WHEN fixture.status = 'done' THEN '2026-12-15T00:30:00Z'::timestamptz END,
          CASE WHEN fixture.status = 'rejected' THEN '2026-12-15T00:15:00Z'::timestamptz END
        FROM customers c CROSS JOIN (VALUES (1, 'pending'), (2, 'in_progress'), (3, 'done'), (4, 'rejected')) fixture(n, status)
        WHERE c.id = '00000000-0000-4000-8000-000000000031'
        ON CONFLICT (id) DO NOTHING;
        INSERT INTO order_items (id, shop_id, order_id, product_id, name, unit_price_minor, quantity, prep_time_minutes, line_total_minor)
        SELECT replace(o.id::text, '00000000007', '00000000008')::uuid, o.shop_id, o.id, p.id, p.name, p.price_minor, 1, p.prep_time_minutes, p.price_minor
        FROM orders o JOIN products p ON p.shop_id = o.shop_id
        WHERE o.id BETWEEN '00000000-0000-4000-8000-000000000071' AND '00000000-0000-4000-8000-000000000074'
          AND p.id = '00000000-0000-4000-8000-000000000061'
        ON CONFLICT (id) DO NOTHING;
      `);
    });
  } finally {
    await database.destroy();
  }
}

if (require.main === module)
  void seed().catch((error: unknown) => {
    console.error(
      error instanceof Error ? error.message : 'Fixture seed failed',
    );
    process.exitCode = 1;
  });
