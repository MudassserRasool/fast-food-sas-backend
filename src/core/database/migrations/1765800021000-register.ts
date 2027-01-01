import type { MigrationInterface, QueryRunner } from 'typeorm';

export class Register1765800021000 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`
      CREATE TABLE cash_registers (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        shop_id uuid NOT NULL REFERENCES shops(id),
        name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 80),
        is_active boolean NOT NULL DEFAULT true,
        created_by uuid NOT NULL REFERENCES users(id),
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE(id,shop_id), UNIQUE(shop_id,name)
      );
      CREATE TABLE cashier_shifts (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        shop_id uuid NOT NULL REFERENCES shops(id),
        register_id uuid NOT NULL,
        cashier_id uuid NOT NULL REFERENCES users(id),
        status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','closed','handover')),
        opening_cash_minor bigint NOT NULL CHECK (opening_cash_minor >= 0),
        closing_count_minor bigint CHECK (closing_count_minor >= 0),
        discrepancy_minor bigint,
        closing_note text,
        review_status text NOT NULL DEFAULT 'not_required' CHECK (review_status IN ('not_required','pending','resolved')),
        opened_at timestamptz NOT NULL DEFAULT now(),
        closed_at timestamptz,
        closed_by uuid REFERENCES users(id),
        updated_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE(id,shop_id),
        FOREIGN KEY(register_id,shop_id) REFERENCES cash_registers(id,shop_id),
        CHECK ((status='open')=(closed_at IS NULL)),
        CHECK ((status='open')=(closing_count_minor IS NULL))
      );
      CREATE UNIQUE INDEX one_open_shift_per_register
        ON cashier_shifts(shop_id,register_id) WHERE status='open';
      CREATE INDEX cashier_shifts_history ON cashier_shifts(shop_id,opened_at DESC,id);
      CREATE INDEX cashier_shifts_cashier ON cashier_shifts(shop_id,cashier_id,status,opened_at DESC);

      CREATE TABLE cash_movements (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        shop_id uuid NOT NULL,
        register_id uuid NOT NULL,
        shift_id uuid NOT NULL,
        kind text NOT NULL CHECK (kind IN ('opening','sale','refund','expense','expense_recovery','owner_deposit','khata_collection','waiter_settlement','adjustment')),
        amount_minor bigint NOT NULL CHECK (amount_minor <> 0),
        source_reference text NOT NULL CHECK (length(btrim(source_reference)) BETWEEN 1 AND 180),
        actor_id uuid REFERENCES users(id),
        reason text,
        created_at timestamptz NOT NULL DEFAULT now(),
        FOREIGN KEY(register_id,shop_id) REFERENCES cash_registers(id,shop_id),
        FOREIGN KEY(shift_id,shop_id) REFERENCES cashier_shifts(id,shop_id),
        UNIQUE(shop_id,kind,source_reference)
      );
      CREATE INDEX cash_movements_shift ON cash_movements(shop_id,shift_id,created_at,id);
      CREATE INDEX cash_movements_register ON cash_movements(shop_id,register_id,created_at DESC);
      CREATE FUNCTION cash_movements_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'Cash movements are immutable'; END $$;
      CREATE TRIGGER cash_movements_no_mutation BEFORE UPDATE OR DELETE ON cash_movements
        FOR EACH ROW EXECUTE FUNCTION cash_movements_immutable();

      CREATE TABLE cash_handovers (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        shop_id uuid NOT NULL REFERENCES shops(id),
        register_id uuid NOT NULL,
        source_shift_id uuid NOT NULL,
        source_cashier_id uuid NOT NULL REFERENCES users(id),
        sender_count_minor bigint NOT NULL CHECK (sender_count_minor >= 0),
        receiving_cashier_id uuid REFERENCES users(id),
        receiver_count_minor bigint CHECK (receiver_count_minor >= 0),
        destination_shift_id uuid,
        discrepancy_minor bigint,
        status text NOT NULL DEFAULT 'awaiting_receiver' CHECK (status IN ('awaiting_receiver','review','resolved')),
        created_at timestamptz NOT NULL DEFAULT now(),
        received_at timestamptz,
        FOREIGN KEY(register_id,shop_id) REFERENCES cash_registers(id,shop_id),
        FOREIGN KEY(source_shift_id,shop_id) REFERENCES cashier_shifts(id,shop_id),
        FOREIGN KEY(destination_shift_id,shop_id) REFERENCES cashier_shifts(id,shop_id),
        CHECK ((receiver_count_minor IS NULL)=(received_at IS NULL)),
        CHECK ((receiver_count_minor IS NULL)=(destination_shift_id IS NULL))
      );
      CREATE INDEX cash_handovers_review ON cash_handovers(shop_id,status,created_at DESC);

      CREATE TABLE cash_reconciliation_reviews (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        shop_id uuid NOT NULL REFERENCES shops(id),
        entity_type text NOT NULL CHECK (entity_type IN ('shift','handover','waiter_handover')),
        entity_id uuid NOT NULL,
        actor_id uuid NOT NULL REFERENCES users(id),
        resolution text NOT NULL CHECK (length(btrim(resolution)) BETWEEN 1 AND 1000),
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX cash_reconciliation_review_history ON cash_reconciliation_reviews(shop_id,entity_type,entity_id,created_at);

      CREATE TABLE expense_categories (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        shop_id uuid NOT NULL REFERENCES shops(id),
        name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 80),
        funding_source text NOT NULL DEFAULT 'either' CHECK (funding_source IN ('cash','bank','either')),
        approval_required boolean NOT NULL DEFAULT true,
        max_amount_minor bigint CHECK (max_amount_minor IS NULL OR max_amount_minor > 0),
        is_active boolean NOT NULL DEFAULT true,
        created_by uuid NOT NULL REFERENCES users(id),
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE(id,shop_id), UNIQUE(shop_id,name)
      );
      CREATE TABLE expenses (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        shop_id uuid NOT NULL REFERENCES shops(id),
        category_id uuid NOT NULL,
        amount_minor bigint NOT NULL CHECK (amount_minor > 0),
        funding_source text NOT NULL CHECK (funding_source IN ('cash','bank')),
        shift_id uuid,
        status text NOT NULL CHECK (status IN ('pending_approval','approved','rejected','recovery_required','resolved')),
        emergency_exception boolean NOT NULL DEFAULT false,
        recovered_amount_minor bigint NOT NULL DEFAULT 0 CHECK (recovered_amount_minor >= 0 AND recovered_amount_minor <= amount_minor),
        paid_at timestamptz,
        receipt_reference text,
        reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 1000),
        submitted_by uuid NOT NULL REFERENCES users(id),
        reviewed_by uuid REFERENCES users(id),
        reviewed_at timestamptz,
        review_note text,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE(id,shop_id),
        FOREIGN KEY(category_id,shop_id) REFERENCES expense_categories(id,shop_id),
        FOREIGN KEY(shift_id,shop_id) REFERENCES cashier_shifts(id,shop_id),
        CHECK (status NOT IN ('rejected','recovery_required','resolved') OR reviewed_at IS NOT NULL)
      );
      CREATE INDEX expenses_review_queue ON expenses(shop_id,status,created_at DESC);
      CREATE TABLE expense_attachments (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        shop_id uuid NOT NULL,
        expense_id uuid NOT NULL,
        original_name text NOT NULL CHECK (length(btrim(original_name)) BETWEEN 1 AND 200),
        mime_type text NOT NULL CHECK (mime_type IN ('image/jpeg','image/png','application/pdf')),
        byte_size integer NOT NULL CHECK (byte_size BETWEEN 1 AND 10485760),
        storage_path text NOT NULL UNIQUE,
        uploaded_by uuid NOT NULL REFERENCES users(id),
        created_at timestamptz NOT NULL DEFAULT now(),
        FOREIGN KEY(expense_id,shop_id) REFERENCES expenses(id,shop_id)
      );
      CREATE INDEX expense_attachments_expense ON expense_attachments(shop_id,expense_id,created_at,id);
      CREATE TABLE expense_reviews (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        shop_id uuid NOT NULL REFERENCES shops(id),
        expense_id uuid NOT NULL,
        actor_id uuid NOT NULL REFERENCES users(id),
        decision text NOT NULL CHECK (decision IN ('approved','rejected','recovered','resolved')),
        note text NOT NULL CHECK (length(btrim(note)) BETWEEN 1 AND 1000),
        created_at timestamptz NOT NULL DEFAULT now(),
        FOREIGN KEY(expense_id,shop_id) REFERENCES expenses(id,shop_id)
      );
      CREATE INDEX expense_review_history ON expense_reviews(shop_id,expense_id,created_at);

      CREATE TABLE waiter_cash_movements (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        shop_id uuid NOT NULL REFERENCES shops(id),
        waiter_id uuid NOT NULL REFERENCES users(id),
        amount_minor bigint NOT NULL CHECK (amount_minor <> 0),
        kind text NOT NULL CHECK (kind IN ('cash_collected','cash_settlement')),
        source_reference text NOT NULL CHECK (length(btrim(source_reference)) BETWEEN 1 AND 180),
        shift_id uuid,
        actor_id uuid REFERENCES users(id),
        created_at timestamptz NOT NULL DEFAULT now(),
        FOREIGN KEY(shift_id,shop_id) REFERENCES cashier_shifts(id,shop_id),
        UNIQUE(shop_id,kind,source_reference),
        CHECK ((kind='cash_collected')=(amount_minor > 0)),
        CHECK ((kind='cash_settlement')=(shift_id IS NOT NULL))
      );
      CREATE INDEX waiter_cash_balance ON waiter_cash_movements(shop_id,waiter_id,created_at,id);
      CREATE FUNCTION waiter_cash_movements_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'Waiter cash movements are immutable'; END $$;
      CREATE TRIGGER waiter_cash_movements_no_mutation BEFORE UPDATE OR DELETE ON waiter_cash_movements
        FOR EACH ROW EXECUTE FUNCTION waiter_cash_movements_immutable();

      CREATE TABLE waiter_handovers (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        shop_id uuid NOT NULL REFERENCES shops(id),
        waiter_id uuid NOT NULL REFERENCES users(id),
        shift_id uuid NOT NULL,
        declared_amount_minor bigint NOT NULL CHECK (declared_amount_minor > 0),
        received_amount_minor bigint CHECK (received_amount_minor >= 0),
        discrepancy_minor bigint,
        status text NOT NULL DEFAULT 'awaiting_cashier' CHECK (status IN ('awaiting_cashier','review','resolved')),
        initiated_by uuid NOT NULL REFERENCES users(id),
        verified_by uuid REFERENCES users(id),
        created_at timestamptz NOT NULL DEFAULT now(),
        verified_at timestamptz,
        FOREIGN KEY(shift_id,shop_id) REFERENCES cashier_shifts(id,shop_id),
        CHECK ((received_amount_minor IS NULL)=(verified_at IS NULL)),
        CHECK ((received_amount_minor IS NULL)=(verified_by IS NULL))
      );
      CREATE INDEX waiter_handovers_review ON waiter_handovers(shop_id,status,created_at DESC);
    `);
  }

  async down(runner: QueryRunner): Promise<void> {
    await runner.query(`
      DROP TABLE waiter_handovers, waiter_cash_movements;
      DROP FUNCTION waiter_cash_movements_immutable();
      DROP TABLE expense_reviews, expense_attachments, expenses, expense_categories;
      DROP TABLE cash_reconciliation_reviews, cash_handovers, cash_movements, cashier_shifts, cash_registers;
      DROP FUNCTION cash_movements_immutable();
    `);
  }
}
