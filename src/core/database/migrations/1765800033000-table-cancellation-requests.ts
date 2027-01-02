import type { MigrationInterface, QueryRunner } from 'typeorm';

export class TableCancellationRequests1765800033000 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`
      ALTER TABLE table_bill_items
        ADD CONSTRAINT table_bill_items_id_shop_unique UNIQUE(id,shop_id);
      CREATE TABLE table_cancellation_requests (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        shop_id uuid NOT NULL,
        session_id uuid NOT NULL,
        bill_item_id uuid NOT NULL,
        requested_by uuid NOT NULL,
        reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 500),
        status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
        disposition text CHECK (disposition IN ('unused','wasted')),
        decision_reason text CHECK (decision_reason IS NULL OR length(btrim(decision_reason)) BETWEEN 1 AND 500),
        decided_by uuid,
        decided_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT now(),
        FOREIGN KEY(session_id,shop_id) REFERENCES table_sessions(id,shop_id),
        FOREIGN KEY(bill_item_id,shop_id) REFERENCES table_bill_items(id,shop_id),
        FOREIGN KEY(requested_by,shop_id) REFERENCES operational_actors(id,shop_id),
        FOREIGN KEY(decided_by,shop_id) REFERENCES operational_actors(id,shop_id),
        CHECK ((status='pending')=(decided_at IS NULL)),
        CHECK ((status='approved')=(disposition IS NOT NULL))
      );
      CREATE UNIQUE INDEX table_cancellation_one_pending
        ON table_cancellation_requests(shop_id,bill_item_id) WHERE status='pending';
      CREATE INDEX table_cancellation_review_queue
        ON table_cancellation_requests(shop_id,status,created_at,id);
    `);
  }

  async down(runner: QueryRunner): Promise<void> {
    await runner.query('DROP TABLE table_cancellation_requests');
    await runner.query(
      'ALTER TABLE table_bill_items DROP CONSTRAINT table_bill_items_id_shop_unique',
    );
  }
}
