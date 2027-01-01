import type { MigrationInterface, QueryRunner } from 'typeorm';

export class Inventory1765800015000 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`
      CREATE TABLE inventory_items (
        shop_id uuid NOT NULL REFERENCES shops(id),
        product_id uuid NOT NULL,
        barcode text NOT NULL CHECK (length(btrim(barcode)) BETWEEN 1 AND 80),
        plu text NOT NULL CHECK (plu ~ '^[0-9]{1,12}$'),
        unit text NOT NULL CHECK (unit IN ('piece','kg','liter')),
        kind text NOT NULL CHECK (kind IN ('finished','raw')),
        minimum integer NOT NULL DEFAULT 1 CHECK (minimum > 0),
        quick_quantities integer[] NOT NULL DEFAULT '{}',
        low_stock integer CHECK (low_stock >= 0),
        online_enabled boolean NOT NULL,
        pos_enabled boolean NOT NULL,
        pos_price_minor integer NOT NULL CHECK (pos_price_minor BETWEEN 0 AND 10000000),
        cost_mode text NOT NULL CHECK (cost_mode IN ('automatic','recipe','manual','unspecified')),
        manual_cost_minor integer CHECK (manual_cost_minor >= 0),
        paused_until timestamptz,
        paused_indefinitely boolean NOT NULL DEFAULT false,
        on_hand bigint NOT NULL DEFAULT 0,
        reserved bigint NOT NULL DEFAULT 0 CHECK (reserved >= 0),
        pending_return bigint NOT NULL DEFAULT 0 CHECK (pending_return >= 0),
        value_minor bigint NOT NULL DEFAULT 0,
        updated_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (shop_id,product_id),
        FOREIGN KEY (product_id,shop_id) REFERENCES products(id,shop_id),
        UNIQUE (shop_id,barcode), UNIQUE (shop_id,plu),
        CHECK ((cost_mode='manual')=(manual_cost_minor IS NOT NULL)),
        CHECK (reserved + pending_return <= greatest(on_hand,0)),
        CHECK (cost_mode='automatic' OR (on_hand=0 AND reserved=0 AND pending_return=0 AND value_minor=0)),
        CHECK (cost_mode<>'recipe' OR unit='piece'),
        CHECK (kind<>'raw' OR (NOT online_enabled AND NOT pos_enabled))
      );
      CREATE TABLE inventory_packs (
        shop_id uuid NOT NULL, product_id uuid NOT NULL,
        name text NOT NULL CHECK (btrim(name)<>''),
        units integer NOT NULL CHECK (units>0),
        PRIMARY KEY(shop_id,product_id,name),
        FOREIGN KEY(shop_id,product_id) REFERENCES inventory_items(shop_id,product_id)
      );
      CREATE TABLE inventory_recipes (
        shop_id uuid NOT NULL, product_id uuid NOT NULL, ingredient_id uuid NOT NULL,
        quantity integer NOT NULL CHECK (quantity>0),
        PRIMARY KEY(shop_id,product_id,ingredient_id),
        CHECK (product_id<>ingredient_id),
        FOREIGN KEY(shop_id,product_id) REFERENCES inventory_items(shop_id,product_id),
        FOREIGN KEY(shop_id,ingredient_id) REFERENCES inventory_items(shop_id,product_id)
      );
      CREATE INDEX inventory_ingredient ON inventory_recipes(shop_id,ingredient_id);
      CREATE TABLE stock_movements (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        shop_id uuid NOT NULL, product_id uuid NOT NULL,
        kind text NOT NULL CHECK (kind IN ('opening','purchase','adjustment','damage','expiry','sale','customer_return','supplier_return','replacement','reserve','release','quarantine','unquarantine','restoration','waste','shortage_correction')),
        quantity_delta bigint NOT NULL,
        reserved_delta bigint NOT NULL DEFAULT 0,
        pending_delta bigint NOT NULL DEFAULT 0,
        value_delta_minor bigint NOT NULL,
        reference text NOT NULL CHECK (length(btrim(reference)) BETWEEN 1 AND 200),
        actor_id uuid REFERENCES users(id),
        reason text,
        expires_on date,
        created_at timestamptz NOT NULL DEFAULT now(),
        FOREIGN KEY(shop_id,product_id) REFERENCES inventory_items(shop_id,product_id),
        UNIQUE(shop_id,product_id,kind,reference),
        CHECK (kind NOT IN ('damage','expiry','adjustment','waste') OR coalesce(btrim(reason),'') <> '')
      );
      CREATE INDEX stock_history ON stock_movements(shop_id,product_id,created_at DESC,id);
      CREATE INDEX stock_expiry ON stock_movements(shop_id,expires_on) WHERE expires_on IS NOT NULL;
      CREATE FUNCTION inventory_post_movement() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF TG_OP <> 'INSERT' THEN RAISE EXCEPTION 'Stock movements are immutable'; END IF;
        UPDATE inventory_items SET
          on_hand=on_hand+NEW.quantity_delta,
          reserved=reserved+NEW.reserved_delta,
          pending_return=pending_return+NEW.pending_delta,
          value_minor=value_minor+NEW.value_delta_minor,
          updated_at=now()
        WHERE shop_id=NEW.shop_id AND product_id=NEW.product_id AND cost_mode='automatic';
        IF NOT FOUND THEN RAISE EXCEPTION 'Stock tracking required'; END IF;
        RETURN NEW;
      END $$;
      CREATE TRIGGER stock_post AFTER INSERT OR UPDATE OR DELETE ON stock_movements
      FOR EACH ROW EXECUTE FUNCTION inventory_post_movement();
    `);
  }

  async down(runner: QueryRunner): Promise<void> {
    await runner.query(`
      DROP TABLE stock_movements;
      DROP FUNCTION inventory_post_movement();
      DROP TABLE inventory_recipes, inventory_packs;
      DROP TABLE inventory_items;
    `);
  }
}
