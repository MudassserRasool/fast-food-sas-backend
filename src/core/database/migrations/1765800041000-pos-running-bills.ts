import type { MigrationInterface, QueryRunner } from 'typeorm';

export class PosRunningBills1765800041000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE sales DROP CONSTRAINT sales_status_check;
      ALTER TABLE sales ADD CONSTRAINT sales_status_check
        CHECK (status IN ('held','running','completed','partially_returned','returned','cancelled','expired'));

      CREATE TABLE pos_running_bill_cancellations (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        shop_id uuid NOT NULL,
        sale_id uuid NOT NULL,
        actor_id uuid NOT NULL,
        disposition text NOT NULL CHECK (disposition IN ('unused','wasted')),
        reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 500),
        refund_method text CHECK (refund_method IN ('cash','online','qr')),
        refunded_minor bigint NOT NULL DEFAULT 0 CHECK (refunded_minor >= 0),
        wasted_cost_minor bigint NOT NULL DEFAULT 0 CHECK (wasted_cost_minor >= 0),
        created_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE (shop_id,sale_id),
        FOREIGN KEY (sale_id,shop_id) REFERENCES sales(id,shop_id),
        FOREIGN KEY (actor_id,shop_id) REFERENCES operational_actors(id,shop_id),
        CHECK ((refunded_minor = 0) = (refund_method IS NULL)),
        CHECK ((disposition = 'wasted') OR wasted_cost_minor = 0)
      );
      CREATE INDEX pos_running_bill_cancellations_sale
        ON pos_running_bill_cancellations(shop_id,sale_id,created_at);
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DROP TABLE pos_running_bill_cancellations;
      ALTER TABLE sales DROP CONSTRAINT sales_status_check;
      ALTER TABLE sales ADD CONSTRAINT sales_status_check
        CHECK (status IN ('held','completed','partially_returned','returned','cancelled','expired'));
    `);
  }
}
