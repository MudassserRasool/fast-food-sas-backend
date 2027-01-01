import type { MigrationInterface, QueryRunner } from 'typeorm';

export class ShopDomains1765800012000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE shop_domains (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        shop_id uuid NOT NULL REFERENCES shops(id),
        hostname text NOT NULL UNIQUE,
        state text NOT NULL CHECK (state IN ('pending','certificate_pending','active','redirect','revoked','failed')),
        ownership_token text NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        last_checked_at timestamptz,
        verified_at timestamptz,
        last_error text,
        check_attempts integer NOT NULL DEFAULT 0 CHECK (check_attempts >= 0),
        consecutive_failures integer NOT NULL DEFAULT 0 CHECK (consecutive_failures >= 0),
        routing_verified_at timestamptz
      );
      CREATE INDEX shop_domains_shop_state ON shop_domains (shop_id, state, created_at DESC);
      INSERT INTO shop_domains (shop_id, hostname, state, ownership_token, verified_at, last_checked_at)
      SELECT id, custom_domain, CASE WHEN domain_status = 'connected' THEN 'active' ELSE 'pending' END,
        md5(gen_random_uuid()::text || clock_timestamp()::text) || md5(random()::text || clock_timestamp()::text),
        CASE WHEN domain_status = 'connected' THEN updated_at ELSE NULL END,
        updated_at
      FROM shops WHERE custom_domain IS NOT NULL;
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP TABLE shop_domains');
  }
}
