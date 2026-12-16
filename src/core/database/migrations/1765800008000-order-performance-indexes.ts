import { MigrationInterface, QueryRunner } from 'typeorm';

export class OrderPerformanceIndexes1765800008000 implements MigrationInterface {
  name = 'OrderPerformanceIndexes1765800008000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      'CREATE INDEX "orders_shop_created" ON "orders" ("shop_id", "created_at" DESC, "id" DESC)',
    );
    await queryRunner.query(
      'CREATE INDEX "orders_created" ON "orders" ("created_at")',
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP INDEX "orders_created"');
    await queryRunner.query('DROP INDEX "orders_shop_created"');
  }
}
