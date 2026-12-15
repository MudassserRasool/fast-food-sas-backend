import type { MigrationInterface, QueryRunner } from 'typeorm';

export class Orders1765800007000 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`
      ALTER TABLE orders ADD COLUMN guest_token_hash text UNIQUE;
      ALTER TABLE orders ADD COLUMN guest_token_expires_at timestamptz;
      ALTER TABLE orders ADD COLUMN guest_token_revoked_at timestamptz;
      CREATE TABLE order_counters (
        shop_id uuid PRIMARY KEY REFERENCES shops(id),
        last_number bigint NOT NULL DEFAULT 0 CHECK (last_number >= 0),
        updated_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE TABLE idempotency_records (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(), shop_id uuid NOT NULL REFERENCES shops(id),
        key_hash text NOT NULL, request_fingerprint text NOT NULL, order_id uuid,
        result_ciphertext text, expires_at timestamptz NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE (shop_id,key_hash),
        FOREIGN KEY (order_id,shop_id) REFERENCES orders(id,shop_id),
        CHECK ((order_id IS NULL) = (result_ciphertext IS NULL))
      );
      CREATE INDEX idempotency_expiry ON idempotency_records(expires_at);
      CREATE TABLE checkout_uploads (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(), shop_id uuid NOT NULL REFERENCES shops(id),
        phone_e164 text NOT NULL, customer_id uuid, order_id uuid, file_path text NOT NULL,
        status text NOT NULL DEFAULT 'ready' CHECK (status IN ('ready','claimed','expired')),
        review_status text NOT NULL DEFAULT 'pending' CHECK (review_status IN ('pending','accepted','not_received')),
        expires_at timestamptz NOT NULL, claimed_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE (id,shop_id),
        FOREIGN KEY (customer_id,shop_id) REFERENCES customers(id,shop_id),
        FOREIGN KEY (order_id,shop_id) REFERENCES orders(id,shop_id),
        CHECK ((status = 'claimed') = (claimed_at IS NOT NULL)),
        CHECK ((status = 'claimed') = (order_id IS NOT NULL))
      );
      CREATE INDEX checkout_uploads_expiry ON checkout_uploads(expires_at) WHERE status='ready';
      CREATE INDEX checkout_uploads_order ON checkout_uploads(shop_id,order_id,created_at);
    `);
  }

  async down(runner: QueryRunner): Promise<void> {
    await runner.query(
      'DROP TABLE checkout_uploads, idempotency_records, order_counters',
    );
    await runner.query(
      'ALTER TABLE orders DROP COLUMN guest_token_revoked_at, DROP COLUMN guest_token_expires_at, DROP COLUMN guest_token_hash',
    );
  }
}
