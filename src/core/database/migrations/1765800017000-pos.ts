import type { MigrationInterface, QueryRunner } from 'typeorm';

export class Pos1765800017000 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`
      CREATE TABLE pos_sale_counters (
        shop_id uuid PRIMARY KEY REFERENCES shops(id),
        last_number bigint NOT NULL DEFAULT 0 CHECK (last_number >= 0),
        updated_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE TABLE pos_settings (
        shop_id uuid PRIMARY KEY REFERENCES shops(id),
        hold_minutes integer NOT NULL DEFAULT 15 CHECK (hold_minutes BETWEEN 1 AND 1440),
        return_window_days integer NOT NULL DEFAULT 7 CHECK (return_window_days BETWEEN 0 AND 3650),
        require_below_cost_reason boolean NOT NULL DEFAULT true,
        updated_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE TABLE sales (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        shop_id uuid NOT NULL REFERENCES shops(id),
        sale_number bigint NOT NULL CHECK (sale_number > 0),
        channel text NOT NULL CHECK (channel IN ('pos','online')),
        source_order_id uuid,
        origin_sale_id uuid,
        customer_id uuid,
        customer_name text,
        customer_phone text,
        status text NOT NULL CHECK (status IN ('held','completed','partially_returned','returned','cancelled','expired')),
        subtotal_minor bigint NOT NULL CHECK (subtotal_minor >= 0),
        discount_minor bigint NOT NULL DEFAULT 0 CHECK (discount_minor >= 0),
        total_minor bigint NOT NULL CHECK (total_minor >= 0),
        paid_minor bigint NOT NULL DEFAULT 0 CHECK (paid_minor >= 0),
        outstanding_minor bigint NOT NULL DEFAULT 0 CHECK (outstanding_minor >= 0),
        cost_minor bigint CHECK (cost_minor >= 0),
        approval_reason text,
        held_until timestamptz,
        reservation_active boolean NOT NULL DEFAULT false,
        reservation_generation integer NOT NULL DEFAULT 0 CHECK (reservation_generation >= 0),
        opened_by uuid REFERENCES users(id),
        completed_by uuid REFERENCES users(id),
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE (id,shop_id),
        UNIQUE (shop_id,sale_number),
        UNIQUE (shop_id,source_order_id),
        FOREIGN KEY (source_order_id,shop_id) REFERENCES orders(id,shop_id),
        FOREIGN KEY (origin_sale_id,shop_id) REFERENCES sales(id,shop_id),
        FOREIGN KEY (customer_id,shop_id) REFERENCES customers(id,shop_id),
        CHECK (discount_minor <= subtotal_minor),
        CHECK (total_minor = subtotal_minor - discount_minor),
        CHECK (NOT reservation_active OR (status='held' AND held_until IS NOT NULL))
      );
      CREATE INDEX sales_shop_created ON sales(shop_id,created_at DESC,id DESC);
      CREATE INDEX sales_customer_created ON sales(shop_id,customer_id,created_at DESC);
      CREATE TABLE sale_lines (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        shop_id uuid NOT NULL,
        sale_id uuid NOT NULL,
        product_id uuid,
        product_name text NOT NULL,
        barcode text,
        plu text,
        unit text NOT NULL CHECK (unit IN ('piece','kg','liter')),
        unit_size integer NOT NULL CHECK (unit_size IN (1,1000)),
        quantity bigint NOT NULL CHECK (quantity > 0),
        unit_price_minor integer NOT NULL CHECK (unit_price_minor >= 0),
        gross_minor bigint NOT NULL CHECK (gross_minor >= 0),
        discount_minor bigint NOT NULL DEFAULT 0 CHECK (discount_minor >= 0),
        total_minor bigint NOT NULL CHECK (total_minor >= 0),
        rounding_minor bigint NOT NULL DEFAULT 0,
        cost_minor bigint CHECK (cost_minor >= 0),
        unit_cost_minor integer CHECK (unit_cost_minor >= 0),
        cost_mode text NOT NULL CHECK (cost_mode IN ('automatic','recipe','manual','unspecified')),
        recipe_snapshot jsonb NOT NULL DEFAULT '[]'::jsonb,
        returned_quantity bigint NOT NULL DEFAULT 0 CHECK (returned_quantity >= 0),
        created_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE (id,shop_id),
        UNIQUE (id,sale_id,shop_id),
        FOREIGN KEY (sale_id,shop_id) REFERENCES sales(id,shop_id),
        FOREIGN KEY (product_id,shop_id) REFERENCES products(id,shop_id),
        CHECK (discount_minor <= gross_minor),
        CHECK (total_minor = gross_minor - discount_minor),
        CHECK (returned_quantity <= quantity)
      );
      CREATE INDEX sale_lines_sale ON sale_lines(shop_id,sale_id,id);
      CREATE TABLE sale_tenders (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        shop_id uuid NOT NULL,
        sale_id uuid NOT NULL,
        kind text NOT NULL CHECK (kind IN ('payment','credit','collection','credit_adjustment','refund','exchange_credit')),
        method text NOT NULL CHECK (method IN ('cash','online','qr','credit')),
        amount_minor bigint NOT NULL CHECK (amount_minor > 0),
        reference text NOT NULL,
        reason text,
        actor_id uuid REFERENCES users(id),
        created_at timestamptz NOT NULL DEFAULT now(),
        FOREIGN KEY (sale_id,shop_id) REFERENCES sales(id,shop_id),
        UNIQUE (shop_id,sale_id,kind,reference)
      );
      CREATE INDEX sale_tenders_sale ON sale_tenders(shop_id,sale_id,created_at,id);
      CREATE TABLE sale_returns (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        shop_id uuid NOT NULL,
        sale_id uuid NOT NULL,
        return_number bigint NOT NULL CHECK (return_number > 0),
        total_minor bigint NOT NULL CHECK (total_minor > 0),
        credit_applied_minor bigint NOT NULL DEFAULT 0 CHECK (credit_applied_minor >= 0),
        refund_minor bigint NOT NULL DEFAULT 0 CHECK (refund_minor >= 0),
        reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 500),
        actor_id uuid REFERENCES users(id),
        created_at timestamptz NOT NULL DEFAULT now(),
        FOREIGN KEY (sale_id,shop_id) REFERENCES sales(id,shop_id),
        UNIQUE (id,sale_id,shop_id),
        UNIQUE (shop_id,sale_id,return_number),
        CHECK (credit_applied_minor + refund_minor <= total_minor)
      );
      CREATE TABLE sale_return_lines (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        shop_id uuid NOT NULL,
        sale_id uuid NOT NULL,
        return_id uuid NOT NULL,
        sale_line_id uuid NOT NULL,
        quantity bigint NOT NULL CHECK (quantity > 0),
        net_amount_minor bigint NOT NULL CHECK (net_amount_minor >= 0),
        cost_amount_minor bigint,
        restock boolean NOT NULL DEFAULT false,
        reason text,
        created_at timestamptz NOT NULL DEFAULT now(),
        FOREIGN KEY (return_id,sale_id,shop_id) REFERENCES sale_returns(id,sale_id,shop_id),
        FOREIGN KEY (sale_line_id,sale_id,shop_id) REFERENCES sale_lines(id,sale_id,shop_id),
        FOREIGN KEY (sale_id,shop_id) REFERENCES sales(id,shop_id)
      );
      CREATE TABLE pos_idempotency (
        shop_id uuid NOT NULL REFERENCES shops(id),
        key_hash text NOT NULL,
        request_hash text NOT NULL,
        sale_id uuid,
        created_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY(shop_id,key_hash),
        FOREIGN KEY (sale_id,shop_id) REFERENCES sales(id,shop_id)
      );
    `);
  }

  async down(runner: QueryRunner): Promise<void> {
    await runner.query(`
      DROP TABLE pos_idempotency, sale_return_lines, sale_returns, sale_tenders,
        sale_lines, sales, pos_settings, pos_sale_counters;
    `);
  }
}
