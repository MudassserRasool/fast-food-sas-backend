import type { MigrationInterface, QueryRunner } from 'typeorm';

export class CustomerCarts1765800013000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE customer_carts (
        customer_id uuid NOT NULL,
        shop_id uuid NOT NULL,
        items jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(items) = 'array'),
        updated_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (customer_id, shop_id),
        FOREIGN KEY (customer_id, shop_id) REFERENCES customers(id, shop_id) ON DELETE CASCADE,
        FOREIGN KEY (shop_id) REFERENCES shops(id) ON DELETE CASCADE
      );
      CREATE INDEX customer_carts_shop_updated ON customer_carts (shop_id, updated_at);
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP TABLE customer_carts');
  }
}
