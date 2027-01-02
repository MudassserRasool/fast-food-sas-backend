import type { MigrationInterface, QueryRunner } from 'typeorm';

export class OnlineStock1765800015500 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`
      ALTER TABLE shop_models
        ADD COLUMN cutoff_minutes integer NOT NULL DEFAULT 0 CHECK (cutoff_minutes BETWEEN 0 AND 1439),
        ADD COLUMN reserve_minutes integer NOT NULL DEFAULT 30 CHECK (reserve_minutes BETWEEN 1 AND 1440),
        ADD COLUMN deduct_at text NOT NULL DEFAULT 'completion' CHECK (deduct_at IN ('acceptance','completion')),
        ADD COLUMN hold_minutes integer NOT NULL DEFAULT 15 CHECK (hold_minutes BETWEEN 1 AND 1440),
        ADD COLUMN below_cost text NOT NULL DEFAULT 'approval' CHECK (below_cost IN ('block','approval','warn')),
        ADD COLUMN allow_shortage boolean NOT NULL DEFAULT false;
      UPDATE shop_models SET cutoff_minutes=240,reserve_minutes=15,deduct_at='acceptance' WHERE key='fast_food';
      ALTER TABLE shops
        ADD COLUMN cutoff_minutes integer CHECK (cutoff_minutes BETWEEN 0 AND 1439),
        ADD COLUMN reserve_minutes integer CHECK (reserve_minutes BETWEEN 1 AND 1440),
        ADD COLUMN deduct_at text CHECK (deduct_at IN ('acceptance','completion')),
        ADD COLUMN hold_minutes integer CHECK (hold_minutes BETWEEN 1 AND 1440),
        ADD COLUMN below_cost text CHECK (below_cost IN ('block','approval','warn')),
        ADD COLUMN allow_shortage boolean;
      -- Preserve the legacy midnight behavior for shops present before the
      -- Fast Food model cutoff becomes 04:00. Later shops keep the model default.
      CREATE TABLE legacy_shop_cutoff_snapshot (
        shop_id uuid PRIMARY KEY REFERENCES shops(id) ON DELETE CASCADE,
        captured_at timestamptz NOT NULL DEFAULT now()
      );
      INSERT INTO legacy_shop_cutoff_snapshot (shop_id)
      SELECT s.id FROM shops s
      JOIN shop_models m ON m.id=s.business_model_id
      WHERE m.key='fast_food';
      UPDATE shops s SET cutoff_minutes=0
      FROM legacy_shop_cutoff_snapshot legacy
      WHERE s.id=legacy.shop_id AND s.cutoff_minutes IS NULL;
      CREATE TABLE online_stock (
        shop_id uuid NOT NULL, order_id uuid NOT NULL,
        deduct_at text NOT NULL CHECK (deduct_at IN ('acceptance','completion')),
        reserve_minutes integer NOT NULL CHECK (reserve_minutes BETWEEN 1 AND 1440),
        expires_at timestamptz, review_alerted_at timestamptz,
        state text NOT NULL CHECK (state IN ('held','consumed','released','completed')),
        PRIMARY KEY(shop_id,order_id),
        FOREIGN KEY(order_id,shop_id) REFERENCES orders(id,shop_id)
      );
      CREATE INDEX online_stock_timeout ON online_stock(expires_at) WHERE state='held' AND expires_at IS NOT NULL;
      CREATE TABLE online_stock_lines (
        shop_id uuid NOT NULL, order_id uuid NOT NULL, product_id uuid NOT NULL,
        unit text NOT NULL, cost_mode text NOT NULL, cost_minor bigint, amount_difference_minor integer NOT NULL DEFAULT 0,
        PRIMARY KEY(shop_id,order_id,product_id),
        FOREIGN KEY(shop_id,order_id) REFERENCES online_stock(shop_id,order_id),
        FOREIGN KEY(product_id,shop_id) REFERENCES products(id,shop_id)
      );
      CREATE TABLE online_stock_parts (
        shop_id uuid NOT NULL, order_id uuid NOT NULL, product_id uuid NOT NULL,
        ingredient_id uuid NOT NULL, quantity bigint NOT NULL CHECK (quantity>0), cost_minor bigint,
        wasted_quantity bigint NOT NULL DEFAULT 0 CHECK(wasted_quantity BETWEEN 0 AND quantity),
        PRIMARY KEY(shop_id,order_id,product_id,ingredient_id),
        FOREIGN KEY(shop_id,order_id,product_id) REFERENCES online_stock_lines(shop_id,order_id,product_id),
        FOREIGN KEY(shop_id,ingredient_id) REFERENCES inventory_items(shop_id,product_id)
      );
    `);
  }

  async down(runner: QueryRunner): Promise<void> {
    await runner.query(`
      DROP TABLE online_stock_parts,online_stock_lines,online_stock;
      ALTER TABLE shops DROP COLUMN cutoff_minutes,DROP COLUMN reserve_minutes,DROP COLUMN deduct_at,
        DROP COLUMN hold_minutes,DROP COLUMN below_cost,DROP COLUMN allow_shortage;
      DROP TABLE legacy_shop_cutoff_snapshot;
      ALTER TABLE shop_models DROP COLUMN cutoff_minutes,DROP COLUMN reserve_minutes,DROP COLUMN deduct_at,
        DROP COLUMN hold_minutes,DROP COLUMN below_cost,DROP COLUMN allow_shortage;
    `);
  }
}
