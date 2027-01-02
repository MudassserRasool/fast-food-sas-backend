import type { MigrationInterface, QueryRunner } from 'typeorm';

export class PosRunningBillSettlement1765800043000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      'ALTER TABLE sales ADD COLUMN settled_at timestamptz',
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('ALTER TABLE sales DROP COLUMN settled_at');
  }
}
