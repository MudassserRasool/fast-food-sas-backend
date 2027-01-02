import type { MigrationInterface, QueryRunner } from 'typeorm';

export class TableDeposits1765800037000 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`
      CREATE TABLE table_deposits (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        shop_id uuid NOT NULL,
        session_id uuid NOT NULL,
        idempotency_key text NOT NULL CHECK (length(btrim(idempotency_key)) BETWEEN 1 AND 100),
        method text NOT NULL CHECK (method IN ('cash','online','qr')),
        amount_minor integer NOT NULL CHECK (amount_minor > 0),
        status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','confirmed','rejected')),
        shift_id uuid,
        register_entry_id uuid,
        waiter_movement_id uuid,
        created_by uuid NOT NULL,
        confirmed_by uuid,
        confirmed_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE(shop_id,session_id,idempotency_key),
        UNIQUE(id,shop_id,session_id),
        FOREIGN KEY(session_id,shop_id) REFERENCES table_sessions(id,shop_id),
        FOREIGN KEY(created_by,shop_id) REFERENCES operational_actors(id,shop_id),
        FOREIGN KEY(confirmed_by,shop_id) REFERENCES operational_actors(id,shop_id),
        CHECK ((method='cash')=(shift_id IS NOT NULL)),
        CHECK ((status='confirmed')=(confirmed_at IS NOT NULL)),
        CHECK (method='cash' OR (register_entry_id IS NULL AND waiter_movement_id IS NULL))
      );
      CREATE INDEX table_deposits_session ON table_deposits(shop_id,session_id,status,created_at,id);
      CREATE TABLE table_deposit_refunds (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        shop_id uuid NOT NULL,
        session_id uuid NOT NULL,
        deposit_id uuid NOT NULL,
        idempotency_key text NOT NULL CHECK (length(btrim(idempotency_key)) BETWEEN 1 AND 100),
        amount_minor integer NOT NULL CHECK (amount_minor > 0),
        shift_id uuid NOT NULL,
        register_entry_id uuid,
        waiter_movement_id uuid,
        created_by uuid NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE(shop_id,deposit_id,idempotency_key),
        FOREIGN KEY(deposit_id,shop_id,session_id) REFERENCES table_deposits(id,shop_id,session_id),
        FOREIGN KEY(created_by,shop_id) REFERENCES operational_actors(id,shop_id)
      );
      CREATE INDEX table_deposit_refunds_session ON table_deposit_refunds(shop_id,session_id,deposit_id);
      CREATE TABLE table_pending_rounds (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        shop_id uuid NOT NULL,
        session_id uuid NOT NULL,
        round_key text NOT NULL CHECK (length(btrim(round_key)) BETWEEN 8 AND 128),
        required_advance_minor integer NOT NULL CHECK (required_advance_minor >= 0),
        status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','queued')),
        ticket_id uuid,
        created_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE(shop_id,session_id,round_key),
        FOREIGN KEY(session_id,shop_id) REFERENCES table_sessions(id,shop_id),
        FOREIGN KEY(ticket_id,shop_id) REFERENCES kitchen_tickets(id,shop_id),
        CHECK ((status='queued')=(ticket_id IS NOT NULL))
      );
      CREATE INDEX table_pending_rounds_queue ON table_pending_rounds(shop_id,session_id,status,created_at);
      CREATE TABLE table_deposit_allocations (
        shop_id uuid NOT NULL,
        session_id uuid NOT NULL,
        deposit_id uuid NOT NULL,
        split_id uuid NOT NULL,
        amount_minor integer NOT NULL CHECK (amount_minor > 0),
        created_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY(deposit_id,split_id),
        FOREIGN KEY(deposit_id,shop_id,session_id) REFERENCES table_deposits(id,shop_id,session_id),
        FOREIGN KEY(split_id,shop_id,session_id) REFERENCES table_bill_splits(id,shop_id,session_id)
      );
    `);
  }

  async down(runner: QueryRunner): Promise<void> {
    await runner.query(`
      DROP TABLE table_deposit_allocations,table_pending_rounds,table_deposit_refunds,table_deposits;
    `);
  }
}
