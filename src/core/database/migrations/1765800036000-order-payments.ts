import type { MigrationInterface, QueryRunner } from 'typeorm';

export class OrderPayments1765800036000 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`
      CREATE TABLE order_payments (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        shop_id uuid NOT NULL,
        order_id uuid NOT NULL,
        amount_minor integer NOT NULL CHECK (amount_minor > 0),
        method text NOT NULL CHECK (method IN ('cash','online','qr')),
        reference text NOT NULL CHECK (length(btrim(reference)) BETWEEN 1 AND 160),
        idempotency_key text NOT NULL CHECK (length(btrim(idempotency_key)) BETWEEN 8 AND 128),
        shift_id uuid,
        confirmed_at timestamptz NOT NULL DEFAULT now(),
        actor_id uuid NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        FOREIGN KEY(order_id,shop_id) REFERENCES orders(id,shop_id),
        FOREIGN KEY(shift_id,shop_id) REFERENCES cashier_shifts(id,shop_id),
        FOREIGN KEY(actor_id,shop_id) REFERENCES operational_actors(id,shop_id),
        CHECK ((method='cash')=(shift_id IS NOT NULL)),
        UNIQUE(shop_id,idempotency_key)
      );
      CREATE INDEX order_payments_order ON order_payments(shop_id,order_id,confirmed_at,id);
      CREATE FUNCTION immutable_order_payment() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'Order payments are append-only'; END $$;
      CREATE TRIGGER order_payment_immutable BEFORE UPDATE OR DELETE ON order_payments
      FOR EACH ROW EXECUTE FUNCTION immutable_order_payment();
    `);
  }

  async down(runner: QueryRunner): Promise<void> {
    await runner.query(
      'DROP TABLE order_payments; DROP FUNCTION immutable_order_payment();',
    );
  }
}
