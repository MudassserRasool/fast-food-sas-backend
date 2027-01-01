import type { MigrationInterface, QueryRunner } from 'typeorm';

export class PosDiscountLimit1765800027000 implements MigrationInterface {
  async up(db: QueryRunner): Promise<void> {
    await db.query(`ALTER TABLE pos_settings ADD COLUMN staff_discount_percent integer
      NOT NULL DEFAULT 0 CHECK (staff_discount_percent BETWEEN 0 AND 100)`);
  }
  async down(db: QueryRunner): Promise<void> {
    await db.query(
      'ALTER TABLE pos_settings DROP COLUMN staff_discount_percent',
    );
  }
}
