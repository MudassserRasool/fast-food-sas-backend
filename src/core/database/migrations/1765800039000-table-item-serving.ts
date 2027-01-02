import type { MigrationInterface, QueryRunner } from 'typeorm';

export class TableItemServing1765800039000 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`
      ALTER TABLE table_bill_items
        ADD COLUMN served_at timestamptz,
        ADD COLUMN served_by uuid,
        ADD CONSTRAINT table_bill_items_served_by_shop_fk
          FOREIGN KEY(served_by,shop_id) REFERENCES operational_actors(id,shop_id),
        ADD CONSTRAINT table_bill_items_served_pair_check
          CHECK ((served_at IS NULL)=(served_by IS NULL));
    `);
  }

  async down(runner: QueryRunner): Promise<void> {
    await runner.query(`
      ALTER TABLE table_bill_items
        DROP CONSTRAINT table_bill_items_served_by_shop_fk,
        DROP CONSTRAINT table_bill_items_served_pair_check,
        DROP COLUMN served_at,
        DROP COLUMN served_by;
    `);
  }
}
