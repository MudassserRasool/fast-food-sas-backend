import { MigrationInterface, QueryRunner } from 'typeorm';

export class PansariStoreTheme1765800011000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE shops DROP CONSTRAINT shops_store_theme_check;
      ALTER TABLE shops ADD CONSTRAINT shops_store_theme_check
      CHECK (store_theme IN ('restaurant', 'grocery', 'electronics', 'pansari'))
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      UPDATE shops SET store_theme = 'restaurant' WHERE store_theme = 'pansari';
      ALTER TABLE shops DROP CONSTRAINT shops_store_theme_check;
      ALTER TABLE shops ADD CONSTRAINT shops_store_theme_check
      CHECK (store_theme IN ('restaurant', 'grocery', 'electronics'))
    `);
  }
}
