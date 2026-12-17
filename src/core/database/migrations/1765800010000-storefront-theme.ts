import { MigrationInterface, QueryRunner } from 'typeorm';

export class StorefrontTheme1765800010000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE shops
      ADD COLUMN store_theme text NOT NULL DEFAULT 'restaurant'
      CONSTRAINT shops_store_theme_check
      CHECK (store_theme IN ('restaurant', 'grocery', 'electronics'))
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('ALTER TABLE shops DROP COLUMN store_theme');
  }
}
