import type { MigrationInterface, QueryRunner } from 'typeorm';

export class PosReturnSupplierIntake1765800034000 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`
      ALTER TABLE sale_return_lines
        ADD CONSTRAINT sale_return_lines_id_shop_unique UNIQUE (id,shop_id);
      ALTER TABLE supplier_return_lines
        ADD COLUMN sale_return_line_id uuid,
        ADD CONSTRAINT supplier_return_lines_sale_return_unique
          UNIQUE (shop_id,sale_return_line_id),
        ADD CONSTRAINT supplier_return_lines_sale_return_fk
          FOREIGN KEY (sale_return_line_id,shop_id)
          REFERENCES sale_return_lines(id,shop_id);
      CREATE INDEX supplier_return_lines_sale_return
        ON supplier_return_lines(shop_id,sale_return_line_id)
        WHERE sale_return_line_id IS NOT NULL;
    `);
  }

  async down(runner: QueryRunner): Promise<void> {
    await runner.query(`
      DROP INDEX supplier_return_lines_sale_return;
      ALTER TABLE supplier_return_lines
        DROP CONSTRAINT supplier_return_lines_sale_return_fk,
        DROP CONSTRAINT supplier_return_lines_sale_return_unique,
        DROP COLUMN sale_return_line_id;
      ALTER TABLE sale_return_lines
        DROP CONSTRAINT sale_return_lines_id_shop_unique;
    `);
  }
}
