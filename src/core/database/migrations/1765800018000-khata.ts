import { MigrationInterface, QueryRunner } from 'typeorm';

export class Khata1765800018000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE khata_customers (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        shop_id uuid NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
        name text NOT NULL CHECK (length(trim(name)) > 0),
        phone_e164 text,
        customer_id uuid,
        credit_limit_minor bigint NOT NULL DEFAULT 0 CHECK (credit_limit_minor >= 0),
        balance_minor bigint NOT NULL DEFAULT 0,
        outstanding_minor bigint NOT NULL DEFAULT 0 CHECK (outstanding_minor >= 0),
        advance_minor bigint NOT NULL DEFAULT 0 CHECK (advance_minor >= 0),
        ledger_version bigint NOT NULL DEFAULT 0 CHECK (ledger_version >= 0),
        merged_into_id uuid,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE (id, shop_id),
        FOREIGN KEY (customer_id, shop_id) REFERENCES customers(id, shop_id),
        FOREIGN KEY (merged_into_id, shop_id) REFERENCES khata_customers(id, shop_id),
        CHECK (balance_minor = outstanding_minor - advance_minor),
        CHECK (merged_into_id IS NULL OR merged_into_id <> id)
      );
      CREATE UNIQUE INDEX khata_customers_phone_active
        ON khata_customers (shop_id, phone_e164)
        WHERE phone_e164 IS NOT NULL AND merged_into_id IS NULL;
      CREATE UNIQUE INDEX khata_customers_online_customer
        ON khata_customers (shop_id, customer_id)
        WHERE customer_id IS NOT NULL;
      CREATE INDEX khata_customers_shop_name ON khata_customers (shop_id, lower(name));

      CREATE TABLE khata_invoices (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        shop_id uuid NOT NULL,
        customer_id uuid NOT NULL,
        source_customer_id uuid NOT NULL,
        invoice_type text NOT NULL DEFAULT 'sale' CHECK (invoice_type IN ('sale', 'opening_balance')),
        external_ref text NOT NULL,
        total_minor bigint NOT NULL CHECK (total_minor > 0),
        actor_id uuid NOT NULL REFERENCES users(id),
        created_at timestamptz NOT NULL DEFAULT now(),
        FOREIGN KEY (customer_id, shop_id) REFERENCES khata_customers(id, shop_id),
        FOREIGN KEY (source_customer_id, shop_id) REFERENCES khata_customers(id, shop_id),
        UNIQUE (id, shop_id),
        UNIQUE (shop_id, external_ref)
      );
      CREATE INDEX khata_invoices_customer_created
        ON khata_invoices (shop_id, customer_id, created_at DESC, id DESC);

      CREATE TABLE khata_invoice_items (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        shop_id uuid NOT NULL,
        invoice_id uuid NOT NULL,
        product_id uuid,
        item_name text NOT NULL,
        quantity integer NOT NULL CHECK (quantity > 0),
        net_minor bigint NOT NULL CHECK (net_minor >= 0),
        returned_quantity integer NOT NULL DEFAULT 0 CHECK (returned_quantity >= 0),
        FOREIGN KEY (invoice_id, shop_id) REFERENCES khata_invoices(id, shop_id) ON DELETE CASCADE,
        UNIQUE (id, shop_id),
        CHECK (returned_quantity <= quantity)
      );
      CREATE INDEX khata_invoice_items_invoice ON khata_invoice_items (shop_id, invoice_id);

      CREATE TABLE khata_transactions (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        shop_id uuid NOT NULL,
        customer_id uuid NOT NULL,
        source_customer_id uuid NOT NULL,
        kind text NOT NULL CHECK (kind IN (
          'opening_balance', 'credit_sale', 'collection', 'return'
        )),
        side text NOT NULL CHECK (side IN ('debit', 'credit')),
        amount_minor bigint NOT NULL CHECK (amount_minor > 0 OR kind = 'return'),
        reference_type text,
        reference_id uuid,
        reason text,
        actor_id uuid NOT NULL REFERENCES users(id),
        created_at timestamptz NOT NULL DEFAULT now(),
        FOREIGN KEY (customer_id, shop_id) REFERENCES khata_customers(id, shop_id),
        FOREIGN KEY (source_customer_id, shop_id) REFERENCES khata_customers(id, shop_id),
        UNIQUE (id, shop_id)
      );
      CREATE INDEX khata_transactions_customer_created
        ON khata_transactions (shop_id, customer_id, created_at DESC, id DESC);

      CREATE TABLE khata_invoice_allocations (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        shop_id uuid NOT NULL,
        transaction_id uuid NOT NULL,
        invoice_id uuid NOT NULL,
        amount_minor bigint NOT NULL CHECK (amount_minor > 0),
        created_at timestamptz NOT NULL DEFAULT now(),
        FOREIGN KEY (transaction_id, shop_id) REFERENCES khata_transactions(id, shop_id),
        FOREIGN KEY (invoice_id, shop_id) REFERENCES khata_invoices(id, shop_id),
        UNIQUE (transaction_id, invoice_id)
      );
      CREATE INDEX khata_allocations_invoice ON khata_invoice_allocations (shop_id, invoice_id);

      CREATE TABLE khata_return_items (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        shop_id uuid NOT NULL,
        transaction_id uuid NOT NULL,
        invoice_item_id uuid NOT NULL,
        quantity integer NOT NULL CHECK (quantity > 0),
        amount_minor bigint NOT NULL CHECK (amount_minor >= 0),
        disposition text NOT NULL CHECK (disposition IN ('resellable', 'supplier_claim', 'wastage')),
        FOREIGN KEY (transaction_id, shop_id) REFERENCES khata_transactions(id, shop_id),
        FOREIGN KEY (invoice_item_id, shop_id) REFERENCES khata_invoice_items(id, shop_id)
      );
      CREATE INDEX khata_return_items_invoice_item ON khata_return_items (shop_id, invoice_item_id);

      CREATE TABLE khata_merge_requests (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        shop_id uuid NOT NULL,
        source_customer_id uuid NOT NULL,
        target_customer_id uuid NOT NULL,
        status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
        verification_note text NOT NULL,
        requested_by uuid NOT NULL REFERENCES users(id),
        decided_by uuid REFERENCES users(id),
        decided_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT now(),
        FOREIGN KEY (source_customer_id, shop_id) REFERENCES khata_customers(id, shop_id),
        FOREIGN KEY (target_customer_id, shop_id) REFERENCES khata_customers(id, shop_id),
        CHECK (source_customer_id <> target_customer_id)
      );
      CREATE INDEX khata_merge_requests_shop_status ON khata_merge_requests (shop_id, status, created_at DESC);

      CREATE TABLE khata_credit_approvals (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        shop_id uuid NOT NULL,
        customer_id uuid NOT NULL,
        invoice_ref text NOT NULL,
        sale_fingerprint text NOT NULL CHECK (length(sale_fingerprint) = 64),
        credit_amount_minor bigint NOT NULL CHECK (credit_amount_minor > 0),
        over_limit_minor bigint NOT NULL CHECK (over_limit_minor > 0),
        reason text NOT NULL,
        ledger_version bigint NOT NULL CHECK (ledger_version >= 0),
        status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'used', 'expired')),
        requested_by uuid NOT NULL REFERENCES users(id),
        approved_by uuid REFERENCES users(id),
        approved_at timestamptz,
        expires_at timestamptz NOT NULL,
        used_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        FOREIGN KEY (customer_id, shop_id) REFERENCES khata_customers(id, shop_id)
      );
      CREATE INDEX khata_credit_approvals_customer_status
        ON khata_credit_approvals (shop_id, customer_id, status, created_at DESC);
      CREATE UNIQUE INDEX khata_credit_approvals_active_invoice
        ON khata_credit_approvals (shop_id, invoice_ref)
        WHERE status IN ('pending', 'approved');
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DROP TABLE khata_credit_approvals;
      DROP TABLE khata_merge_requests;
      DROP TABLE khata_return_items;
      DROP TABLE khata_invoice_allocations;
      DROP TABLE khata_transactions;
      DROP TABLE khata_invoice_items;
      DROP TABLE khata_invoices;
      DROP TABLE khata_customers;
    `);
  }
}
