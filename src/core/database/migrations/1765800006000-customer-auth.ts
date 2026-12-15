import type { MigrationInterface, QueryRunner } from 'typeorm';

export class CustomerAuth1765800006000 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`
      CREATE TABLE customer_sessions (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(), shop_id uuid NOT NULL REFERENCES shops(id),
        customer_id uuid NOT NULL, expires_at timestamptz NOT NULL, revoked_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
        FOREIGN KEY (customer_id, shop_id) REFERENCES customers(id, shop_id)
      );
      CREATE INDEX customer_sessions_customer ON customer_sessions(shop_id, customer_id);
      CREATE TABLE otp_requests (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(), shop_id uuid NOT NULL REFERENCES shops(id),
        phone_e164 text NOT NULL, method text NOT NULL CHECK (method IN ('manual','sms')),
        code_ciphertext text, provider_reference text,
        status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','used','expired','locked','failed')),
        attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
        expires_at timestamptz NOT NULL, requested_ip_hash text NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX otp_requests_phone ON otp_requests(shop_id, phone_e164, created_at);
      CREATE INDEX otp_requests_ip ON otp_requests(requested_ip_hash, created_at);
    `);
  }

  async down(runner: QueryRunner): Promise<void> {
    await runner.query('DROP TABLE customer_sessions, otp_requests');
  }
}
