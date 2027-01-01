import type { MigrationInterface, QueryRunner } from 'typeorm';

export class KhataApprovals1765800025000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE shops
        ADD COLUMN khata_owner_pin_salt text,
        ADD COLUMN khata_owner_pin_hash text,
        ADD COLUMN khata_owner_pin_failures integer NOT NULL DEFAULT 0,
        ADD COLUMN khata_owner_pin_locked_until timestamptz,
        ADD CONSTRAINT shops_khata_owner_pin_pair CHECK (
          (khata_owner_pin_salt IS NULL) = (khata_owner_pin_hash IS NULL)
        ),
        ADD CONSTRAINT shops_khata_owner_pin_failures CHECK (khata_owner_pin_failures >= 0);

      ALTER TABLE khata_merge_requests
        DROP CONSTRAINT khata_merge_requests_requested_by_fkey,
        ADD CONSTRAINT khata_merge_requests_requested_by_actor_fkey
          FOREIGN KEY (requested_by, shop_id) REFERENCES operational_actors(id, shop_id);

      ALTER TABLE khata_credit_approvals
        ADD COLUMN decision_method text CHECK (decision_method IN ('remote', 'owner_pin')),
        ADD COLUMN invalidated_at timestamptz,
        ADD COLUMN invalidation_reason text;
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE khata_credit_approvals
        DROP COLUMN invalidation_reason,
        DROP COLUMN invalidated_at,
        DROP COLUMN decision_method;
      ALTER TABLE khata_merge_requests
        DROP CONSTRAINT khata_merge_requests_requested_by_actor_fkey,
        ADD CONSTRAINT khata_merge_requests_requested_by_fkey FOREIGN KEY (requested_by) REFERENCES users(id);
      ALTER TABLE shops
        DROP CONSTRAINT shops_khata_owner_pin_failures,
        DROP CONSTRAINT shops_khata_owner_pin_pair,
        DROP COLUMN khata_owner_pin_locked_until,
        DROP COLUMN khata_owner_pin_failures,
        DROP COLUMN khata_owner_pin_hash,
        DROP COLUMN khata_owner_pin_salt;
    `);
  }
}
