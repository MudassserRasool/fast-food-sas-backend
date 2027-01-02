import type { MigrationInterface, QueryRunner } from 'typeorm';

export class PosReturnDisposition1765800035000 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`
      ALTER TABLE sale_return_lines
        ADD COLUMN disposition text NOT NULL DEFAULT 'wastage'
          CHECK (disposition IN ('resellable','supplier_claim','wastage'));
      UPDATE sale_return_lines SET disposition=CASE WHEN restock THEN 'resellable' ELSE 'wastage' END;
    `);
  }

  async down(runner: QueryRunner): Promise<void> {
    await runner.query('ALTER TABLE sale_return_lines DROP COLUMN disposition');
  }
}
