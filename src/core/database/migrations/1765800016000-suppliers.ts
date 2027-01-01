import type { MigrationInterface, QueryRunner } from 'typeorm';

export class Suppliers1765800016000 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`
      CREATE TABLE suppliers (
        id uuid NOT NULL DEFAULT gen_random_uuid(),
        shop_id uuid NOT NULL REFERENCES shops(id),
        name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 160),
        phone text CHECK (phone IS NULL OR length(btrim(phone)) BETWEEN 1 AND 40),
        notes text CHECK (notes IS NULL OR length(notes) <= 1000),
        created_by uuid REFERENCES users(id),
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (id),
        UNIQUE (id,shop_id)
      );
      CREATE INDEX suppliers_shop_name ON suppliers(shop_id,lower(name),id);

      CREATE TABLE supplier_purchases (
        id uuid NOT NULL DEFAULT gen_random_uuid(),
        shop_id uuid NOT NULL REFERENCES shops(id),
        supplier_id uuid,
        reference text NOT NULL CHECK (length(btrim(reference)) BETWEEN 1 AND 120),
        purchased_at timestamptz NOT NULL DEFAULT now(),
        total_minor bigint NOT NULL CHECK (total_minor >= 0),
        applied_credit_minor bigint NOT NULL DEFAULT 0 CHECK (applied_credit_minor >= 0 AND applied_credit_minor <= total_minor),
        notes text CHECK (notes IS NULL OR length(notes) <= 1000),
        created_by uuid REFERENCES users(id),
        created_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (id),
        UNIQUE (id,shop_id),
        UNIQUE (shop_id,reference),
        FOREIGN KEY (supplier_id,shop_id) REFERENCES suppliers(id,shop_id)
      );
      CREATE INDEX supplier_purchases_supplier_date ON supplier_purchases(shop_id,supplier_id,purchased_at DESC,id);

      CREATE TABLE supplier_purchase_lines (
        id uuid NOT NULL DEFAULT gen_random_uuid(),
        shop_id uuid NOT NULL,
        purchase_id uuid NOT NULL,
        product_id uuid NOT NULL,
        quantity integer NOT NULL CHECK (quantity > 0),
        total_minor bigint NOT NULL CHECK (total_minor >= 0),
        expires_on date,
        created_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (id),
        UNIQUE (id,shop_id,purchase_id),
        UNIQUE (purchase_id,product_id),
        FOREIGN KEY (purchase_id,shop_id) REFERENCES supplier_purchases(id,shop_id),
        FOREIGN KEY (shop_id,product_id) REFERENCES inventory_items(shop_id,product_id)
      );

      CREATE TABLE supplier_payments (
        id uuid NOT NULL DEFAULT gen_random_uuid(),
        shop_id uuid NOT NULL,
        supplier_id uuid NOT NULL,
        amount_minor bigint NOT NULL CHECK (amount_minor > 0),
        paid_at timestamptz NOT NULL DEFAULT now(),
        method text NOT NULL DEFAULT 'cash' CHECK (length(btrim(method)) BETWEEN 1 AND 32),
        reference text NOT NULL CHECK (length(btrim(reference)) BETWEEN 1 AND 120),
        notes text CHECK (notes IS NULL OR length(notes) <= 1000),
        created_by uuid REFERENCES users(id),
        created_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (id),
        UNIQUE (id,shop_id),
        UNIQUE (shop_id,reference),
        FOREIGN KEY (supplier_id,shop_id) REFERENCES suppliers(id,shop_id)
      );
      CREATE INDEX supplier_payments_supplier_date ON supplier_payments(shop_id,supplier_id,paid_at DESC,id);

      CREATE TABLE supplier_payment_allocations (
        id uuid NOT NULL DEFAULT gen_random_uuid(),
        shop_id uuid NOT NULL,
        payment_id uuid NOT NULL,
        purchase_id uuid NOT NULL,
        amount_minor bigint NOT NULL CHECK (amount_minor > 0),
        created_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (id),
        UNIQUE (payment_id,purchase_id),
        FOREIGN KEY (payment_id,shop_id) REFERENCES supplier_payments(id,shop_id),
        FOREIGN KEY (purchase_id,shop_id) REFERENCES supplier_purchases(id,shop_id)
      );

      CREATE TABLE supplier_returns (
        id uuid NOT NULL DEFAULT gen_random_uuid(),
        shop_id uuid NOT NULL,
        supplier_id uuid NOT NULL,
        purchase_id uuid,
        status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','partially_handed_over','handed_over','settled')),
        reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 1000),
        created_by uuid REFERENCES users(id),
        created_at timestamptz NOT NULL DEFAULT now(),
        closed_at timestamptz,
        PRIMARY KEY (id),
        UNIQUE (id,shop_id),
        FOREIGN KEY (supplier_id,shop_id) REFERENCES suppliers(id,shop_id),
        FOREIGN KEY (purchase_id,shop_id) REFERENCES supplier_purchases(id,shop_id)
      );
      CREATE INDEX supplier_returns_supplier_date ON supplier_returns(shop_id,supplier_id,created_at DESC,id);

      CREATE TABLE supplier_return_lines (
        id uuid NOT NULL DEFAULT gen_random_uuid(),
        shop_id uuid NOT NULL,
        return_id uuid NOT NULL,
        purchase_id uuid,
        purchase_line_id uuid,
        product_id uuid NOT NULL,
        requested_quantity integer NOT NULL CHECK (requested_quantity > 0),
        handed_over_quantity integer NOT NULL DEFAULT 0 CHECK (handed_over_quantity >= 0),
        released_quantity integer NOT NULL DEFAULT 0 CHECK (released_quantity >= 0),
        claim_cost_minor bigint NOT NULL CHECK (claim_cost_minor >= 0),
        reason text,
        created_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (id),
        UNIQUE (id,shop_id),
        UNIQUE (return_id,product_id),
        CHECK (handed_over_quantity+released_quantity <= requested_quantity),
        FOREIGN KEY (return_id,shop_id) REFERENCES supplier_returns(id,shop_id),
        FOREIGN KEY (purchase_line_id,shop_id,purchase_id) REFERENCES supplier_purchase_lines(id,shop_id,purchase_id),
        FOREIGN KEY (shop_id,product_id) REFERENCES inventory_items(shop_id,product_id)
      );
      CREATE INDEX supplier_return_lines_purchase ON supplier_return_lines(shop_id,purchase_line_id);

      CREATE TABLE supplier_return_handovers (
        id uuid NOT NULL DEFAULT gen_random_uuid(),
        shop_id uuid NOT NULL,
        return_id uuid NOT NULL,
        line_id uuid NOT NULL,
        quantity integer NOT NULL CHECK (quantity > 0),
        reference text NOT NULL CHECK (length(btrim(reference)) BETWEEN 1 AND 160),
        actor_id uuid REFERENCES users(id),
        handed_over_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (id),
        UNIQUE (shop_id,reference),
        FOREIGN KEY (return_id,shop_id) REFERENCES supplier_returns(id,shop_id),
        FOREIGN KEY (line_id,shop_id) REFERENCES supplier_return_lines(id,shop_id)
      );

      CREATE TABLE supplier_return_settlements (
        id uuid NOT NULL DEFAULT gen_random_uuid(),
        shop_id uuid NOT NULL,
        return_id uuid NOT NULL,
        line_id uuid NOT NULL,
        kind text NOT NULL CHECK (kind IN ('replacement','refund','credit','rejected')),
        quantity integer NOT NULL DEFAULT 0 CHECK (quantity >= 0),
        amount_minor bigint NOT NULL DEFAULT 0 CHECK (amount_minor >= 0),
        reference text NOT NULL CHECK (length(btrim(reference)) BETWEEN 1 AND 160),
        reason text,
        actor_id uuid REFERENCES users(id),
        created_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (id),
        UNIQUE (id,shop_id),
        UNIQUE (shop_id,reference),
        FOREIGN KEY (return_id,shop_id) REFERENCES supplier_returns(id,shop_id),
        FOREIGN KEY (line_id,shop_id) REFERENCES supplier_return_lines(id,shop_id),
        CHECK ((kind='replacement' AND quantity > 0) OR (kind='rejected' AND quantity >= 0) OR (kind IN ('refund','credit') AND quantity = 0)),
        CHECK ((kind IN ('refund','credit') AND amount_minor > 0) OR (kind IN ('replacement','rejected') AND amount_minor >= 0))
      );
      CREATE INDEX supplier_return_settlements_line ON supplier_return_settlements(shop_id,line_id,created_at,id);

      CREATE TABLE supplier_return_replacement_receipts (
        id uuid NOT NULL DEFAULT gen_random_uuid(),
        shop_id uuid NOT NULL,
        return_id uuid NOT NULL,
        line_id uuid NOT NULL,
        settlement_id uuid NOT NULL,
        quantity integer NOT NULL CHECK (quantity > 0),
        stock_value_minor bigint NOT NULL CHECK (stock_value_minor >= 0),
        claim_value_minor bigint NOT NULL CHECK (claim_value_minor >= 0),
        reference text NOT NULL CHECK (length(btrim(reference)) BETWEEN 1 AND 160),
        expires_on date,
        actor_id uuid REFERENCES users(id),
        received_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (id),
        UNIQUE (shop_id,reference),
        FOREIGN KEY (return_id,shop_id) REFERENCES supplier_returns(id,shop_id),
        FOREIGN KEY (line_id,shop_id) REFERENCES supplier_return_lines(id,shop_id),
        FOREIGN KEY (settlement_id,shop_id) REFERENCES supplier_return_settlements(id,shop_id)
      );

      CREATE TABLE supplier_ledger_entries (
        id uuid NOT NULL DEFAULT gen_random_uuid(),
        shop_id uuid NOT NULL,
        supplier_id uuid NOT NULL,
        entry_type text NOT NULL CHECK (entry_type IN ('opening_balance','purchase','payment','return_refund','return_credit')),
        amount_delta_minor bigint NOT NULL CHECK (amount_delta_minor <> 0),
        reference text NOT NULL CHECK (length(btrim(reference)) BETWEEN 1 AND 160),
        purchase_id uuid,
        payment_id uuid,
        return_id uuid,
        settlement_id uuid,
        actor_id uuid REFERENCES users(id),
        notes text,
        created_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (id),
        UNIQUE (shop_id,reference),
        FOREIGN KEY (supplier_id,shop_id) REFERENCES suppliers(id,shop_id),
        FOREIGN KEY (purchase_id,shop_id) REFERENCES supplier_purchases(id,shop_id),
        FOREIGN KEY (payment_id,shop_id) REFERENCES supplier_payments(id,shop_id),
        FOREIGN KEY (return_id,shop_id) REFERENCES supplier_returns(id,shop_id),
        FOREIGN KEY (settlement_id,shop_id) REFERENCES supplier_return_settlements(id,shop_id)
      );
      CREATE INDEX supplier_ledger_history ON supplier_ledger_entries(shop_id,supplier_id,created_at DESC,id);
    `);
  }

  async down(runner: QueryRunner): Promise<void> {
    await runner.query(`
      DROP TABLE supplier_ledger_entries;
      DROP TABLE supplier_return_replacement_receipts;
      DROP TABLE supplier_return_settlements;
      DROP TABLE supplier_return_handovers;
      DROP TABLE supplier_return_lines;
      DROP TABLE supplier_returns;
      DROP TABLE supplier_payment_allocations;
      DROP TABLE supplier_payments;
      DROP TABLE supplier_purchase_lines;
      DROP TABLE supplier_purchases;
      DROP TABLE suppliers;
    `);
  }
}
