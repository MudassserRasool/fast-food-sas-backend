import { MigrationInterface, QueryRunner } from 'typeorm';

export class ShopkeeperPasswordSetup1765800009000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      'ALTER TABLE users ADD COLUMN password_setup_admin_id uuid',
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      'ALTER TABLE users DROP COLUMN password_setup_admin_id',
    );
  }
}
