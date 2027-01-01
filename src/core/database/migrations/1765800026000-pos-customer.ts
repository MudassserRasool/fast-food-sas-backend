import { MigrationInterface, QueryRunner } from 'typeorm';

export class PosCustomer1765800026000 implements MigrationInterface {
  async up(db: QueryRunner): Promise<void> {
    await db.query(`ALTER TABLE sales ADD COLUMN khata_customer_id uuid,
      ADD CONSTRAINT sales_khata_customer_fk FOREIGN KEY (khata_customer_id,shop_id)
        REFERENCES khata_customers(id,shop_id)`);
  }

  async down(db: QueryRunner): Promise<void> {
    await db.query('ALTER TABLE sales DROP COLUMN khata_customer_id');
  }
}
