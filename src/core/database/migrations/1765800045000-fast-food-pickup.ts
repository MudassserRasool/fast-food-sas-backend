import type { MigrationInterface, QueryRunner } from 'typeorm';

export class FastFoodPickup1765800045000 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`
      CREATE TABLE pickup_token_counters (
        shop_id uuid NOT NULL REFERENCES shops(id),
        business_date date NOT NULL,
        last_number integer NOT NULL CHECK (last_number > 0),
        updated_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (shop_id,business_date)
      );

      ALTER TABLE orders
        ADD COLUMN fulfillment_mode text NOT NULL DEFAULT 'delivery'
          CHECK (fulfillment_mode IN ('delivery','takeaway')),
        ADD COLUMN pickup_token text,
        ADD COLUMN pickup_business_date date,
        ADD COLUMN pickup_number integer,
        ADD COLUMN pickup_status text
          CHECK (pickup_status IN ('waiting','ready','collected','cancelled')),
        ADD CONSTRAINT orders_pickup_identity_check CHECK (
          (pickup_token IS NULL AND pickup_business_date IS NULL AND pickup_number IS NULL AND pickup_status IS NULL)
          OR (pickup_token IS NOT NULL AND pickup_business_date IS NOT NULL AND pickup_number IS NOT NULL AND pickup_number > 0
            AND pickup_status IS NOT NULL AND fulfillment_mode='takeaway')
        );
      CREATE UNIQUE INDEX orders_pickup_token ON orders(shop_id,pickup_token);
      CREATE UNIQUE INDEX orders_pickup_number ON orders(shop_id,pickup_business_date,pickup_number);

      ALTER TABLE sales
        ADD COLUMN fulfillment_mode text
          CHECK (fulfillment_mode IS NULL OR fulfillment_mode IN ('delivery','takeaway')),
        ADD COLUMN pickup_token text,
        ADD COLUMN pickup_business_date date,
        ADD COLUMN pickup_number integer,
        ADD COLUMN pickup_status text
          CHECK (pickup_status IN ('waiting','ready','collected','cancelled')),
        ADD CONSTRAINT sales_pickup_identity_check CHECK (
          (pickup_token IS NULL AND pickup_business_date IS NULL AND pickup_number IS NULL AND pickup_status IS NULL)
          OR (pickup_token IS NOT NULL AND pickup_business_date IS NOT NULL AND pickup_number IS NOT NULL AND pickup_number > 0
            AND pickup_status IS NOT NULL AND fulfillment_mode='takeaway')
        );
      CREATE UNIQUE INDEX sales_pickup_token ON sales(shop_id,pickup_token);
      CREATE UNIQUE INDEX sales_pickup_number ON sales(shop_id,pickup_business_date,pickup_number);

      CREATE FUNCTION prevent_pickup_token_mutation() RETURNS trigger AS $$
      BEGIN
        IF OLD.pickup_token IS NOT NULL AND (
          NEW.pickup_token IS DISTINCT FROM OLD.pickup_token OR
          NEW.pickup_business_date IS DISTINCT FROM OLD.pickup_business_date OR
          NEW.pickup_number IS DISTINCT FROM OLD.pickup_number
        ) THEN
          RAISE EXCEPTION 'pickup token identity is immutable';
        END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql;
      CREATE TRIGGER orders_pickup_token_immutable
        BEFORE UPDATE ON orders FOR EACH ROW EXECUTE FUNCTION prevent_pickup_token_mutation();
      CREATE TRIGGER sales_pickup_token_immutable
        BEFORE UPDATE ON sales FOR EACH ROW EXECUTE FUNCTION prevent_pickup_token_mutation();
    `);
  }

  async down(runner: QueryRunner): Promise<void> {
    await runner.query(`
      DROP TRIGGER sales_pickup_token_immutable ON sales;
      DROP TRIGGER orders_pickup_token_immutable ON orders;
      DROP FUNCTION prevent_pickup_token_mutation();
      DROP INDEX sales_pickup_number;
      DROP INDEX sales_pickup_token;
      DROP INDEX orders_pickup_number;
      DROP INDEX orders_pickup_token;
      ALTER TABLE sales DROP CONSTRAINT sales_pickup_identity_check,
        DROP COLUMN pickup_status,DROP COLUMN pickup_number,DROP COLUMN pickup_business_date,
        DROP COLUMN pickup_token,DROP COLUMN fulfillment_mode;
      ALTER TABLE orders DROP CONSTRAINT orders_pickup_identity_check,
        DROP COLUMN pickup_status,DROP COLUMN pickup_number,DROP COLUMN pickup_business_date,
        DROP COLUMN pickup_token,DROP COLUMN fulfillment_mode;
      DROP TABLE pickup_token_counters;
    `);
  }
}
