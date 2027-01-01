import type { MigrationInterface, QueryRunner } from 'typeorm';

// Some pilot databases applied table stock before cancellation tracking was added.
// Leave existing historical rows unknown rather than assigning fictitious waste.
export class TableCancellation1765800029000 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`
      ALTER TABLE table_bill_items
        ADD COLUMN IF NOT EXISTS cancel_disposition text
          CHECK (cancel_disposition IN ('unused','wasted')),
        ADD COLUMN IF NOT EXISTS cancelled_at timestamptz
    `);
  }

  async down(runner: QueryRunner): Promise<void> {
    await runner.query(`
      ALTER TABLE table_bill_items
        DROP COLUMN IF EXISTS cancel_disposition,
        DROP COLUMN IF EXISTS cancelled_at
    `);
  }
}
