import type { MigrationInterface, QueryRunner } from 'typeorm';

export class PosKhataLinks1765800022000 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`
      ALTER TABLE khata_invoice_items ADD COLUMN source_sale_line_id uuid;
      ALTER TABLE khata_invoice_items ADD CONSTRAINT khata_invoice_item_sale_line_fk
        FOREIGN KEY (source_sale_line_id,shop_id) REFERENCES sale_lines(id,shop_id);
      CREATE UNIQUE INDEX khata_invoice_item_sale_line
        ON khata_invoice_items(shop_id,source_sale_line_id) WHERE source_sale_line_id IS NOT NULL;
    `);
  }

  async down(runner: QueryRunner): Promise<void> {
    await runner.query(`
      DROP INDEX khata_invoice_item_sale_line;
      ALTER TABLE khata_invoice_items DROP CONSTRAINT khata_invoice_item_sale_line_fk;
      ALTER TABLE khata_invoice_items DROP COLUMN source_sale_line_id;
    `);
  }
}
