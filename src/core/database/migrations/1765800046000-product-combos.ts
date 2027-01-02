import type { MigrationInterface, QueryRunner } from 'typeorm';

export class ProductCombos1765800046000 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`
      CREATE TABLE product_combos (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        shop_id uuid NOT NULL,
        product_id uuid NOT NULL,
        name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
        active boolean NOT NULL DEFAULT true,
        version integer NOT NULL DEFAULT 1 CHECK (version > 0),
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE (id,shop_id),
        UNIQUE (shop_id,product_id),
        FOREIGN KEY (product_id,shop_id) REFERENCES products(id,shop_id)
      );

      CREATE TABLE product_combo_sizes (
        id uuid PRIMARY KEY,
        shop_id uuid NOT NULL,
        combo_id uuid NOT NULL,
        name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 80),
        price_delta_minor integer NOT NULL CHECK (price_delta_minor BETWEEN -10000000 AND 10000000),
        is_default boolean NOT NULL DEFAULT false,
        sort_order integer NOT NULL DEFAULT 0,
        active boolean NOT NULL DEFAULT true,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE (id,shop_id,combo_id),
        UNIQUE (combo_id,name),
        FOREIGN KEY (combo_id,shop_id) REFERENCES product_combos(id,shop_id) ON DELETE CASCADE
      );
      CREATE UNIQUE INDEX product_combo_one_default_size
        ON product_combo_sizes(shop_id,combo_id) WHERE is_default AND active;

      CREATE TABLE product_combo_components (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        shop_id uuid NOT NULL,
        combo_id uuid NOT NULL,
        size_id uuid NOT NULL,
        component_product_id uuid NOT NULL,
        quantity numeric(12,3) NOT NULL CHECK (quantity > 0 AND quantity <= 1000000),
        sort_order integer NOT NULL DEFAULT 0,
        created_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE (id,shop_id,combo_id,size_id),
        UNIQUE (size_id,component_product_id),
        FOREIGN KEY (combo_id,shop_id) REFERENCES product_combos(id,shop_id) ON DELETE CASCADE,
        FOREIGN KEY (size_id,shop_id,combo_id) REFERENCES product_combo_sizes(id,shop_id,combo_id) ON DELETE CASCADE,
        FOREIGN KEY (component_product_id,shop_id) REFERENCES products(id,shop_id)
      );
      CREATE INDEX product_combo_components_size
        ON product_combo_components(shop_id,size_id,sort_order,id);

      CREATE TABLE product_combo_addons (
        id uuid PRIMARY KEY,
        shop_id uuid NOT NULL,
        combo_id uuid NOT NULL,
        component_product_id uuid NOT NULL,
        name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
        component_quantity numeric(12,3) NOT NULL CHECK (component_quantity > 0 AND component_quantity <= 1000000),
        price_minor integer NOT NULL CHECK (price_minor BETWEEN 0 AND 10000000),
        max_quantity integer NOT NULL DEFAULT 1 CHECK (max_quantity BETWEEN 1 AND 20),
        sort_order integer NOT NULL DEFAULT 0,
        active boolean NOT NULL DEFAULT true,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE (id,shop_id,combo_id),
        UNIQUE (combo_id,name),
        FOREIGN KEY (combo_id,shop_id) REFERENCES product_combos(id,shop_id) ON DELETE CASCADE,
        FOREIGN KEY (component_product_id,shop_id) REFERENCES products(id,shop_id)
      );
      CREATE INDEX product_combo_addons_combo
        ON product_combo_addons(shop_id,combo_id,sort_order,id) WHERE active;

      ALTER TABLE order_items ADD COLUMN combo_snapshot jsonb;
      ALTER TABLE sale_lines ADD COLUMN combo_snapshot jsonb;
      ALTER TABLE table_bill_items ADD COLUMN combo_snapshot jsonb;

      -- Source line IDs preserve allocations when the same product is sold in
      -- multiple combo sizes or with different add-ons in one transaction.
      ALTER TABLE order_items
        ADD CONSTRAINT order_items_combo_source_line_unique
        UNIQUE (id,order_id,shop_id,product_id);
      ALTER TABLE table_bill_items
        ADD CONSTRAINT table_bill_items_combo_source_line_unique
        UNIQUE (id,shop_id,session_id,product_id);

      ALTER TABLE online_stock_lines ADD COLUMN source_line_id uuid;
      DO $$
      BEGIN
        IF EXISTS (
          SELECT 1 FROM online_stock_lines l
          WHERE NOT EXISTS (
            SELECT 1 FROM order_items i
            WHERE i.shop_id=l.shop_id AND i.order_id=l.order_id AND i.product_id=l.product_id
          )
        ) THEN
          RAISE EXCEPTION 'Cannot attach existing online stock lines to order item source lines';
        END IF;
      END $$;
      UPDATE online_stock_lines l
      SET source_line_id=(
        SELECT i.id FROM order_items i
        WHERE i.shop_id=l.shop_id AND i.order_id=l.order_id AND i.product_id=l.product_id
        ORDER BY i.created_at,i.id LIMIT 1
      );
      ALTER TABLE online_stock_lines ALTER COLUMN source_line_id SET NOT NULL;
      ALTER TABLE online_stock_parts ADD COLUMN source_line_id uuid;
      UPDATE online_stock_parts p
      SET source_line_id=l.source_line_id
      FROM online_stock_lines l
      WHERE l.shop_id=p.shop_id AND l.order_id=p.order_id AND l.product_id=p.product_id;
      ALTER TABLE online_stock_parts ALTER COLUMN source_line_id SET NOT NULL;

      ALTER TABLE online_stock_parts
        DROP CONSTRAINT online_stock_parts_shop_id_order_id_product_id_fkey,
        DROP CONSTRAINT online_stock_parts_pkey;
      ALTER TABLE online_stock_lines DROP CONSTRAINT online_stock_lines_pkey;
      ALTER TABLE online_stock_lines
        ADD CONSTRAINT online_stock_lines_pkey PRIMARY KEY (shop_id,order_id,source_line_id),
        ADD CONSTRAINT online_stock_lines_source_product_unique UNIQUE (shop_id,order_id,source_line_id,product_id),
        ADD CONSTRAINT online_stock_lines_order_item_fk
          FOREIGN KEY (source_line_id,order_id,shop_id,product_id)
          REFERENCES order_items(id,order_id,shop_id,product_id);
      ALTER TABLE online_stock_parts
        ADD CONSTRAINT online_stock_parts_pkey PRIMARY KEY (shop_id,order_id,source_line_id,ingredient_id),
        ADD CONSTRAINT online_stock_parts_source_line_fk
          FOREIGN KEY (shop_id,order_id,source_line_id,product_id)
          REFERENCES online_stock_lines(shop_id,order_id,source_line_id,product_id),
        ADD CONSTRAINT online_stock_parts_ingredient_fk
          FOREIGN KEY (shop_id,ingredient_id) REFERENCES inventory_items(shop_id,product_id);

      ALTER TABLE table_stock_components ADD COLUMN source_line_id uuid;
      ALTER TABLE table_stock_components DROP CONSTRAINT IF EXISTS table_stock_components_source_line_fk;
      ALTER TABLE table_stock_components
        ADD CONSTRAINT table_stock_components_source_line_fk
        FOREIGN KEY (source_line_id,shop_id,session_id,source_product_id)
        REFERENCES table_bill_items(id,shop_id,session_id,product_id)
        DEFERRABLE INITIALLY DEFERRED;
      DO $$
      DECLARE old_unique text;
      BEGIN
        SELECT conname INTO old_unique
        FROM pg_constraint
        WHERE conrelid='table_stock_components'::regclass AND contype='u'
          AND pg_get_constraintdef(oid) LIKE '%shop_id, session_id, round_key, source_product_id, component_product_id%';
        IF old_unique IS NOT NULL THEN
          EXECUTE format('ALTER TABLE table_stock_components DROP CONSTRAINT %I',old_unique);
        END IF;
      END $$;
      CREATE UNIQUE INDEX table_stock_components_line_allocation
        ON table_stock_components(shop_id,session_id,round_key,source_line_id,component_product_id)
        WHERE source_line_id IS NOT NULL;
      CREATE UNIQUE INDEX table_stock_components_legacy_allocation
        ON table_stock_components(shop_id,session_id,round_key,source_product_id,component_product_id)
        WHERE source_line_id IS NULL;

      CREATE FUNCTION guard_product_combo_reference() RETURNS trigger LANGUAGE plpgsql AS $$
      DECLARE parent_product_id uuid;
      BEGIN
        SELECT product_id INTO parent_product_id FROM product_combos
        WHERE id=NEW.combo_id AND shop_id=NEW.shop_id;
        IF parent_product_id IS NULL THEN
          RETURN NEW;
        END IF;
        IF NEW.component_product_id=parent_product_id THEN
          RAISE EXCEPTION 'A combo cannot contain itself' USING ERRCODE='23514';
        END IF;
        IF EXISTS (SELECT 1 FROM product_combos c
          WHERE c.shop_id=NEW.shop_id AND c.product_id=NEW.component_product_id) THEN
          RAISE EXCEPTION 'Nested combos are not supported' USING ERRCODE='23514';
        END IF;
        IF EXISTS (
          SELECT 1 FROM inventory_recipes r
          JOIN inventory_items child ON child.shop_id=r.shop_id AND child.product_id=r.ingredient_id
          WHERE r.shop_id=NEW.shop_id AND r.product_id=NEW.component_product_id
            AND child.cost_mode='recipe'
        ) THEN
          RAISE EXCEPTION 'Nested recipes are not supported' USING ERRCODE='23514';
        END IF;
        RETURN NEW;
      END $$;
      CREATE TRIGGER product_combo_component_reference_guard
        BEFORE INSERT OR UPDATE OF combo_id,shop_id,component_product_id ON product_combo_components
        FOR EACH ROW EXECUTE FUNCTION guard_product_combo_reference();
      CREATE TRIGGER product_combo_addon_reference_guard
        BEFORE INSERT OR UPDATE OF combo_id,shop_id,component_product_id ON product_combo_addons
        FOR EACH ROW EXECUTE FUNCTION guard_product_combo_reference();

      CREATE FUNCTION guard_combo_parent_product() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF EXISTS (
          SELECT 1 FROM product_combo_components c
          WHERE c.shop_id=NEW.shop_id AND c.component_product_id=NEW.product_id
          UNION ALL
          SELECT 1 FROM product_combo_addons a
          WHERE a.shop_id=NEW.shop_id AND a.component_product_id=NEW.product_id
        ) THEN
          RAISE EXCEPTION 'A combo component cannot also be a combo' USING ERRCODE='23514';
        END IF;
        RETURN NEW;
      END $$;
      CREATE TRIGGER product_combo_parent_product_guard
        BEFORE INSERT OR UPDATE OF shop_id,product_id ON product_combos
        FOR EACH ROW EXECUTE FUNCTION guard_combo_parent_product();

      CREATE FUNCTION guard_combo_recipe_nesting() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF EXISTS (
          SELECT 1 FROM product_combo_components c
          WHERE c.shop_id=NEW.shop_id AND c.component_product_id=NEW.product_id
          UNION ALL
          SELECT 1 FROM product_combo_addons a
          WHERE a.shop_id=NEW.shop_id AND a.component_product_id=NEW.product_id
        ) AND (
          EXISTS (SELECT 1 FROM inventory_items i
            WHERE i.shop_id=NEW.shop_id AND i.product_id=NEW.ingredient_id AND i.cost_mode='recipe')
          OR EXISTS (SELECT 1 FROM product_combos c
            WHERE c.shop_id=NEW.shop_id AND c.product_id=NEW.ingredient_id)
        ) THEN
          RAISE EXCEPTION 'Nested recipes and combos are not supported' USING ERRCODE='23514';
        END IF;
        RETURN NEW;
      END $$;
      CREATE TRIGGER product_combo_recipe_nesting_guard
        BEFORE INSERT OR UPDATE OF shop_id,product_id,ingredient_id ON inventory_recipes
        FOR EACH ROW EXECUTE FUNCTION guard_combo_recipe_nesting();

      CREATE FUNCTION validate_product_combo_default_size() RETURNS trigger LANGUAGE plpgsql AS $$
      DECLARE target_combo_id uuid; target_shop_id uuid;
      DECLARE active_size_count integer; default_size_count integer;
      BEGIN
        IF TG_TABLE_NAME='product_combos' THEN
          target_combo_id=coalesce(NEW.id,OLD.id);
          target_shop_id=coalesce(NEW.shop_id,OLD.shop_id);
        ELSE
          target_combo_id=coalesce(NEW.combo_id,OLD.combo_id);
          target_shop_id=coalesce(NEW.shop_id,OLD.shop_id);
        END IF;
        IF EXISTS (SELECT 1 FROM product_combos c
          WHERE c.id=target_combo_id AND c.shop_id=target_shop_id AND c.active) THEN
          SELECT count(*) FILTER (WHERE active),
                 count(*) FILTER (WHERE active AND is_default)
          INTO active_size_count,default_size_count
          FROM product_combo_sizes
          WHERE combo_id=target_combo_id AND shop_id=target_shop_id;
          IF active_size_count<1 OR default_size_count<>1 THEN
            RAISE EXCEPTION 'An active combo must have exactly one active default size'
              USING ERRCODE='23514';
          END IF;
        END IF;
        RETURN NULL;
      END $$;
      CREATE CONSTRAINT TRIGGER product_combo_default_size_check
        AFTER INSERT OR UPDATE OR DELETE ON product_combos
        DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
        EXECUTE FUNCTION validate_product_combo_default_size();
      CREATE CONSTRAINT TRIGGER product_combo_sizes_default_check
        AFTER INSERT OR UPDATE OR DELETE ON product_combo_sizes
        DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
        EXECUTE FUNCTION validate_product_combo_default_size();
    `);
  }

  async down(runner: QueryRunner): Promise<void> {
    await runner.query(`
      DO $$
      BEGIN
        IF EXISTS (SELECT 1 FROM online_stock_lines
          GROUP BY shop_id,order_id,product_id HAVING count(*)>1) THEN
          RAISE EXCEPTION 'Cannot revert combo allocations while an order has multiple lines for one product';
        END IF;
        IF EXISTS (SELECT 1 FROM table_stock_components
          WHERE source_line_id IS NOT NULL
          GROUP BY shop_id,session_id,round_key,source_product_id,component_product_id HAVING count(*)>1) THEN
          RAISE EXCEPTION 'Cannot revert combo allocations while a table round has multiple source lines for one component';
        END IF;
      END $$;

      DROP TRIGGER IF EXISTS product_combo_sizes_default_check ON product_combo_sizes;
      DROP TRIGGER IF EXISTS product_combo_default_size_check ON product_combos;
      DROP FUNCTION IF EXISTS validate_product_combo_default_size();
      DROP TRIGGER IF EXISTS product_combo_recipe_nesting_guard ON inventory_recipes;
      DROP FUNCTION IF EXISTS guard_combo_recipe_nesting();
      DROP TRIGGER IF EXISTS product_combo_parent_product_guard ON product_combos;
      DROP FUNCTION IF EXISTS guard_combo_parent_product();
      DROP TRIGGER IF EXISTS product_combo_addon_reference_guard ON product_combo_addons;
      DROP TRIGGER IF EXISTS product_combo_component_reference_guard ON product_combo_components;
      DROP FUNCTION IF EXISTS guard_product_combo_reference();

      DROP INDEX IF EXISTS table_stock_components_line_allocation;
      DROP INDEX IF EXISTS table_stock_components_legacy_allocation;
      ALTER TABLE table_stock_components
        DROP CONSTRAINT IF EXISTS table_stock_components_source_line_fk,
        DROP COLUMN source_line_id;
      ALTER TABLE table_stock_components
        ADD CONSTRAINT table_stock_components_legacy_source_component_unique
        UNIQUE (shop_id,session_id,round_key,source_product_id,component_product_id);

      ALTER TABLE online_stock_parts
        DROP CONSTRAINT online_stock_parts_source_line_fk,
        DROP CONSTRAINT online_stock_parts_ingredient_fk,
        DROP CONSTRAINT online_stock_parts_pkey;
      ALTER TABLE online_stock_lines
        DROP CONSTRAINT online_stock_lines_order_item_fk,
        DROP CONSTRAINT online_stock_lines_source_product_unique,
        DROP CONSTRAINT online_stock_lines_pkey;
      ALTER TABLE online_stock_lines
        DROP COLUMN source_line_id,
        ADD CONSTRAINT online_stock_lines_pkey PRIMARY KEY (shop_id,order_id,product_id);
      ALTER TABLE online_stock_parts
        DROP COLUMN source_line_id,
        ADD CONSTRAINT online_stock_parts_pkey PRIMARY KEY (shop_id,order_id,product_id,ingredient_id),
        ADD CONSTRAINT online_stock_parts_shop_id_order_id_product_id_fkey
          FOREIGN KEY (shop_id,order_id,product_id)
          REFERENCES online_stock_lines(shop_id,order_id,product_id),
        ADD CONSTRAINT online_stock_parts_ingredient_fk
          FOREIGN KEY (shop_id,ingredient_id) REFERENCES inventory_items(shop_id,product_id);
      ALTER TABLE order_items DROP CONSTRAINT order_items_combo_source_line_unique;
      ALTER TABLE table_bill_items DROP CONSTRAINT table_bill_items_combo_source_line_unique;

      ALTER TABLE table_bill_items DROP COLUMN combo_snapshot;
      ALTER TABLE sale_lines DROP COLUMN combo_snapshot;
      ALTER TABLE order_items DROP COLUMN combo_snapshot;
      DROP TABLE product_combo_addons,product_combo_components,product_combo_sizes,product_combos;
    `);
  }
}
