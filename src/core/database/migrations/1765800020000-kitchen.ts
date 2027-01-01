import type { MigrationInterface, QueryRunner } from 'typeorm';

export class Kitchen1765800020000 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`
      CREATE TABLE kitchen_payment_policies (
        shop_id uuid NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
        order_type text NOT NULL CHECK (order_type IN ('online','pos')),
        timing text NOT NULL CHECK (timing IN ('before_preparation','after_service','partial_advance')),
        advance_percent integer NOT NULL DEFAULT 0 CHECK (advance_percent BETWEEN 0 AND 100),
        updated_by uuid REFERENCES users(id),
        updated_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (shop_id, order_type),
        CHECK ((timing='partial_advance' AND advance_percent>0) OR (timing<>'partial_advance' AND advance_percent=0))
      );
      CREATE TABLE kitchen_token_counters (
        shop_id uuid NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
        service_date date NOT NULL,
        last_number integer NOT NULL DEFAULT 0 CHECK (last_number >= 0),
        PRIMARY KEY(shop_id,service_date)
      );
      CREATE TABLE kitchen_tickets (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        shop_id uuid NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
        source_type text NOT NULL CHECK (source_type IN ('online','pos','table')),
        source_id uuid NOT NULL,
        round_key text NOT NULL CHECK (length(btrim(round_key)) BETWEEN 1 AND 120),
        token text NOT NULL,
        table_id uuid,
        table_token text,
        waiter_actor_id uuid,
        status text NOT NULL DEFAULT 'new' CHECK (status IN ('new','preparing','ready','cancelled')),
        note text,
        created_by uuid REFERENCES users(id),
        started_by uuid REFERENCES users(id),
        ready_by uuid REFERENCES users(id),
        cancelled_by uuid REFERENCES users(id),
        started_at timestamptz,
        ready_at timestamptz,
        cancelled_at timestamptz,
        cancel_reason text,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE(id,shop_id),
        UNIQUE(shop_id,token),
        UNIQUE(shop_id,source_type,source_id,round_key),
        CHECK ((status='cancelled')=(cancelled_at IS NOT NULL)),
        CHECK ((status='cancelled')=(cancel_reason IS NOT NULL)),
        CHECK ((status='cancelled')=(cancelled_by IS NOT NULL)),
        CHECK (status<>'ready' OR ready_at IS NOT NULL)
      );
      CREATE INDEX kitchen_tickets_queue ON kitchen_tickets(shop_id,status,created_at,id);
      CREATE INDEX kitchen_tickets_source ON kitchen_tickets(shop_id,source_type,source_id);
      CREATE TABLE kitchen_ticket_items (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        shop_id uuid NOT NULL,
        ticket_id uuid NOT NULL,
        source_item_id uuid NOT NULL,
        product_id uuid,
        name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 240),
        quantity numeric(12,3) NOT NULL CHECK (quantity > 0),
        note text,
        status text NOT NULL DEFAULT 'new' CHECK (status IN ('new','preparing','ready','cancelled')),
        cancelled_by uuid REFERENCES users(id),
        cancelled_at timestamptz,
        cancel_reason text,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        FOREIGN KEY(ticket_id,shop_id) REFERENCES kitchen_tickets(id,shop_id) ON DELETE CASCADE,
        UNIQUE(ticket_id,source_item_id),
        CHECK ((status='cancelled')=(cancelled_at IS NOT NULL)),
        CHECK ((status='cancelled')=(cancel_reason IS NOT NULL)),
        CHECK ((status='cancelled')=(cancelled_by IS NOT NULL))
      );
      CREATE INDEX kitchen_ticket_items_order ON kitchen_ticket_items(shop_id,ticket_id,created_at,id);

      CREATE TABLE dining_areas (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        shop_id uuid NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
        name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 80),
        sort_order integer NOT NULL DEFAULT 0,
        active boolean NOT NULL DEFAULT true,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE(id,shop_id), UNIQUE(shop_id,name)
      );
      CREATE TABLE dining_tables (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        shop_id uuid NOT NULL,
        area_id uuid NOT NULL,
        name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 80),
        seats integer NOT NULL CHECK (seats BETWEEN 1 AND 100),
        active boolean NOT NULL DEFAULT true,
        assigned_waiter_id uuid,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        FOREIGN KEY(area_id,shop_id) REFERENCES dining_areas(id,shop_id),
        UNIQUE(id,shop_id), UNIQUE(shop_id,area_id,name)
      );
      CREATE TABLE table_token_counters (
        shop_id uuid NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
        service_date date NOT NULL,
        last_number integer NOT NULL DEFAULT 0 CHECK (last_number >= 0),
        PRIMARY KEY(shop_id,service_date)
      );
      CREATE TABLE table_sessions (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        shop_id uuid NOT NULL,
        table_id uuid NOT NULL,
        token text NOT NULL,
        guest_count integer NOT NULL CHECK (guest_count BETWEEN 1 AND 100),
        waiter_actor_id uuid,
        state text NOT NULL DEFAULT 'open' CHECK (state IN ('open','closed','merged')),
        bill_requested_at timestamptz,
        discount_minor integer NOT NULL DEFAULT 0 CHECK (discount_minor >= 0),
        rounding_minor integer NOT NULL DEFAULT 0 CHECK (rounding_minor BETWEEN -99 AND 99),
        merged_into_id uuid,
        opened_by uuid REFERENCES users(id),
        closed_by uuid REFERENCES users(id),
        opened_at timestamptz NOT NULL DEFAULT now(),
        closed_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        FOREIGN KEY(table_id,shop_id) REFERENCES dining_tables(id,shop_id),
        FOREIGN KEY(merged_into_id,shop_id) REFERENCES table_sessions(id,shop_id),
        UNIQUE(id,shop_id), UNIQUE(shop_id,token),
        CHECK ((state='closed')=(closed_at IS NOT NULL)),
        CHECK ((state='merged')=(merged_into_id IS NOT NULL))
      );
      CREATE UNIQUE INDEX table_sessions_one_open ON table_sessions(shop_id,table_id) WHERE state='open';
      CREATE INDEX table_sessions_waiter ON table_sessions(shop_id,waiter_actor_id,opened_at DESC) WHERE state='open';
      CREATE TABLE table_bill_items (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        shop_id uuid NOT NULL,
        session_id uuid NOT NULL,
        round_key text NOT NULL CHECK (length(btrim(round_key)) BETWEEN 1 AND 120),
        source_item_id uuid NOT NULL,
        product_id uuid,
        name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 240),
        quantity numeric(12,3) NOT NULL CHECK (quantity > 0),
        unit_price_minor integer NOT NULL CHECK (unit_price_minor >= 0),
        line_total_minor integer NOT NULL CHECK (line_total_minor >= 0),
        note text,
        created_by uuid REFERENCES users(id),
        created_at timestamptz NOT NULL DEFAULT now(),
        FOREIGN KEY(session_id,shop_id) REFERENCES table_sessions(id,shop_id),
        UNIQUE(shop_id,session_id,source_item_id)
      );
      CREATE INDEX table_bill_items_session ON table_bill_items(shop_id,session_id,created_at,id);
      CREATE TABLE table_item_rounds (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        shop_id uuid NOT NULL,
        session_id uuid NOT NULL,
        round_key text NOT NULL CHECK (length(btrim(round_key)) BETWEEN 8 AND 128),
        ticket_id uuid NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        FOREIGN KEY(session_id,shop_id) REFERENCES table_sessions(id,shop_id),
        FOREIGN KEY(ticket_id,shop_id) REFERENCES kitchen_tickets(id,shop_id),
        UNIQUE(shop_id,session_id,round_key)
      );
      CREATE TABLE table_bill_splits (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        shop_id uuid NOT NULL,
        session_id uuid NOT NULL,
        split_number integer NOT NULL CHECK (split_number > 0),
        label text NOT NULL,
        method text NOT NULL CHECK (method IN ('equal','by_item','custom')),
        total_minor integer NOT NULL CHECK (total_minor >= 0),
        paid_minor integer NOT NULL DEFAULT 0 CHECK (paid_minor BETWEEN 0 AND total_minor),
        locked_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        FOREIGN KEY(session_id,shop_id) REFERENCES table_sessions(id,shop_id),
        UNIQUE(shop_id,session_id,split_number), UNIQUE(id,shop_id,session_id),
        CHECK ((paid_minor=total_minor AND total_minor>0)=(locked_at IS NOT NULL))
      );
      CREATE INDEX table_bill_splits_session ON table_bill_splits(shop_id,session_id,split_number);
      CREATE TABLE table_bill_split_items (
        shop_id uuid NOT NULL,
        session_id uuid NOT NULL,
        split_id uuid NOT NULL,
        bill_item_id uuid NOT NULL,
        quantity numeric(12,3) NOT NULL CHECK (quantity > 0),
        allocated_minor integer NOT NULL CHECK (allocated_minor >= 0),
        PRIMARY KEY(split_id,bill_item_id),
        FOREIGN KEY(split_id,shop_id,session_id) REFERENCES table_bill_splits(id,shop_id,session_id) ON DELETE CASCADE,
        FOREIGN KEY(bill_item_id) REFERENCES table_bill_items(id) ON DELETE CASCADE
      );
      CREATE TABLE table_share_payments (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        shop_id uuid NOT NULL,
        session_id uuid NOT NULL,
        split_id uuid NOT NULL,
        idempotency_key text NOT NULL CHECK (length(btrim(idempotency_key)) BETWEEN 8 AND 128),
        method text NOT NULL CHECK (method IN ('cash','online','qr','credit')),
        amount_minor integer NOT NULL CHECK (amount_minor > 0),
        status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','confirmed','rejected','voided')),
        register_entry_id uuid,
        khata_entry_id uuid,
        note text,
        created_by uuid REFERENCES users(id),
        confirmed_by uuid REFERENCES users(id),
        created_at timestamptz NOT NULL DEFAULT now(),
        confirmed_at timestamptz,
        FOREIGN KEY(split_id,shop_id,session_id) REFERENCES table_bill_splits(id,shop_id,session_id),
        UNIQUE(id,shop_id,session_id), UNIQUE(shop_id,session_id,idempotency_key)
      );
      CREATE INDEX table_share_payments_split ON table_share_payments(shop_id,session_id,split_id,status);
    `);
  }

  async down(runner: QueryRunner): Promise<void> {
    await runner.query(`
      DROP TABLE table_share_payments, table_bill_split_items, table_bill_splits,
        table_item_rounds, table_bill_items, table_sessions, table_token_counters, dining_tables,
        dining_areas, kitchen_ticket_items, kitchen_tickets, kitchen_token_counters,
        kitchen_payment_policies;
    `);
  }
}
