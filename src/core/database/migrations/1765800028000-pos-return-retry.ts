import type { MigrationInterface, QueryRunner } from 'typeorm';

export class PosReturnRetry1765800028000 implements MigrationInterface {
  async up(db: QueryRunner): Promise<void> {
    await db.query(
      'ALTER TABLE pos_idempotency ADD COLUMN return_result jsonb',
    );
  }
  async down(db: QueryRunner): Promise<void> {
    await db.query('ALTER TABLE pos_idempotency DROP COLUMN return_result');
  }
}
