import type { MigrationInterface, QueryRunner } from 'typeorm';

export class TableStock1765800024000 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`
      ALTER TABLE sales DROP CONSTRAINT sales_channel_check;
      ALTER TABLE sales ADD CONSTRAINT sales_channel_check CHECK (channel IN ('pos','online','table'));

      ALTER TABLE table_bill_items
        ADD COLUMN inventory_unit text NOT NULL DEFAULT 'piece'
          CHECK (inventory_unit IN ('piece','kg','liter')),
        ADD COLUMN cost_mode_snapshot text NOT NULL DEFAULT 'unspecified'
          CHECK (cost_mode_snapshot IN ('automatic','recipe','manual','unspecified')),
        ADD COLUMN cost_minor_snapshot bigint CHECK (cost_minor_snapshot >= 0),
        ADD COLUMN sale_recognized_at timestamptz,
        ADD COLUMN cancelled_quantity numeric(12,3) NOT NULL DEFAULT 0
          CHECK (cancelled_quantity >= 0 AND cancelled_quantity <= quantity),
        ADD COLUMN cancel_reason text;

      ALTER TABLE table_sessions ADD COLUMN recognized_sale_id uuid;
      ALTER TABLE table_sessions ADD CONSTRAINT table_sessions_recognized_sale_fk
        FOREIGN KEY (recognized_sale_id,shop_id) REFERENCES sales(id,shop_id);
      CREATE UNIQUE INDEX table_sessions_recognized_sale ON table_sessions(recognized_sale_id)
        WHERE recognized_sale_id IS NOT NULL;

      CREATE TABLE table_stock_components (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        shop_id uuid NOT NULL,
        session_id uuid NOT NULL,
        round_key text NOT NULL,
        source_product_id uuid NOT NULL,
        component_product_id uuid NOT NULL,
        quantity bigint NOT NULL CHECK (quantity > 0),
        cost_minor bigint NOT NULL CHECK (cost_minor >= 0),
        movement_id uuid NOT NULL REFERENCES stock_movements(id),
        state text NOT NULL DEFAULT 'consumed' CHECK (state IN ('consumed','restored','wasted')),
        reversal_movement_id uuid REFERENCES stock_movements(id),
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        FOREIGN KEY (session_id,shop_id) REFERENCES table_sessions(id,shop_id),
        FOREIGN KEY (source_product_id,shop_id) REFERENCES products(id,shop_id),
        FOREIGN KEY (component_product_id,shop_id) REFERENCES products(id,shop_id),
        UNIQUE (shop_id,session_id,round_key,source_product_id,component_product_id)
      );
      CREATE INDEX table_stock_components_session ON table_stock_components(shop_id,session_id,state);
    `);
  }

  async down(runner: QueryRunner): Promise<void> {
    await runner.query(`
      DROP TABLE table_stock_components;
      ALTER TABLE table_sessions DROP CONSTRAINT table_sessions_recognized_sale_fk;
      DROP INDEX table_sessions_recognized_sale;
      ALTER TABLE table_sessions DROP COLUMN recognized_sale_id;
      ALTER TABLE table_bill_items DROP COLUMN inventory_unit, DROP COLUMN cost_mode_snapshot,
        DROP COLUMN cost_minor_snapshot, DROP COLUMN sale_recognized_at,
        DROP COLUMN cancelled_quantity, DROP COLUMN cancel_reason;
      ALTER TABLE sales DROP CONSTRAINT sales_channel_check;
      ALTER TABLE sales ADD CONSTRAINT sales_channel_check CHECK (channel IN ('pos','online'));
    `);
  }
}
