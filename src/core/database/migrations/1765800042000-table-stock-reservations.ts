import type { MigrationInterface, QueryRunner } from 'typeorm';

export class TableStockReservations1765800042000 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`
      ALTER TABLE table_stock_components
        DROP CONSTRAINT table_stock_components_state_check;
      ALTER TABLE table_stock_components
        ADD CONSTRAINT table_stock_components_state_check
        CHECK (state IN ('reserved','consumed','restored','wasted'));
      CREATE INDEX table_stock_components_round_state
        ON table_stock_components(shop_id,session_id,round_key,state,component_product_id);
    `);
  }

  async down(runner: QueryRunner): Promise<void> {
    await runner.query(`
      DO $$ BEGIN
        IF EXISTS (SELECT 1 FROM table_stock_components WHERE state='reserved') THEN
          RAISE EXCEPTION 'Cannot roll back table stock reservations while held components exist';
        END IF;
      END $$;
      DROP INDEX table_stock_components_round_state;
      ALTER TABLE table_stock_components
        DROP CONSTRAINT table_stock_components_state_check;
      ALTER TABLE table_stock_components
        ADD CONSTRAINT table_stock_components_state_check
        CHECK (state IN ('consumed','restored','wasted'));
    `);
  }
}
