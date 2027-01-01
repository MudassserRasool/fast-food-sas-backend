import type { MigrationInterface, QueryRunner } from 'typeorm';

// Owner approvals, settings and role administration keep their users-only FKs.
const references: Record<string, string[]> = {
  stock_movements: ['actor_id'],
  sales: ['opened_by', 'completed_by'],
  sale_tenders: ['actor_id'],
  sale_returns: ['actor_id'],
  khata_invoices: ['actor_id'],
  khata_transactions: ['actor_id'],
  khata_credit_approvals: ['requested_by'],
  kitchen_tickets: ['created_by', 'started_by', 'ready_by', 'cancelled_by'],
  kitchen_ticket_items: ['cancelled_by'],
  table_sessions: ['opened_by', 'closed_by'],
  table_bill_items: ['created_by'],
  table_share_payments: ['created_by', 'confirmed_by'],
  cashier_shifts: ['cashier_id', 'closed_by'],
  cash_movements: ['actor_id'],
  cash_handovers: ['source_cashier_id', 'receiving_cashier_id'],
  expenses: ['submitted_by'],
  expense_attachments: ['uploaded_by'],
  waiter_cash_movements: ['waiter_id', 'actor_id'],
  waiter_handovers: ['waiter_id', 'initiated_by', 'verified_by'],
};

export class OperationalActors1765800023000 implements MigrationInterface {
  async up(runner: QueryRunner) {
    await runner.query(`
 DO $$ DECLARE t text;
 BEGIN
   FOREACH t IN ARRAY ARRAY['kitchen_tickets','table_sessions'] LOOP
     IF EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema=current_schema() AND table_name=t AND column_name='waiter_user_id') THEN
       EXECUTE format('ALTER TABLE %I RENAME COLUMN waiter_user_id TO waiter_actor_id',t);
     END IF;
   END LOOP;
 END $$;
 CREATE TABLE operational_actors(
   id uuid PRIMARY KEY, shop_id uuid NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
   actor_type text NOT NULL CHECK(actor_type IN ('user','staff')),
   user_id uuid UNIQUE REFERENCES users(id) ON DELETE CASCADE,
   staff_id uuid UNIQUE REFERENCES staff_accounts(id) ON DELETE CASCADE,
   UNIQUE(id,shop_id),
   CHECK(CASE WHEN actor_type='user' THEN user_id IS NOT NULL AND user_id=id AND staff_id IS NULL
     ELSE staff_id IS NOT NULL AND staff_id=id AND user_id IS NULL END)
 );
 CREATE FUNCTION sync_operational_actor() RETURNS trigger LANGUAGE plpgsql AS $$
 BEGIN
   IF TG_OP='UPDATE' THEN
     IF OLD.shop_id IS NOT DISTINCT FROM NEW.shop_id THEN RETURN NEW; END IF;
     DELETE FROM operational_actors WHERE id=OLD.id;
   END IF;
   IF NEW.shop_id IS NOT NULL THEN
     IF TG_TABLE_NAME='users' THEN
       INSERT INTO operational_actors(id,shop_id,actor_type,user_id) VALUES(NEW.id,NEW.shop_id,'user',NEW.id);
     ELSE
       INSERT INTO operational_actors(id,shop_id,actor_type,staff_id) VALUES(NEW.id,NEW.shop_id,'staff',NEW.id);
     END IF;
   END IF;
   RETURN NEW;
 END $$;
 CREATE TRIGGER sync_shop_actor AFTER INSERT OR UPDATE OF shop_id ON users FOR EACH ROW EXECUTE FUNCTION sync_operational_actor();
 CREATE TRIGGER sync_staff_actor AFTER INSERT OR UPDATE OF shop_id ON staff_accounts FOR EACH ROW EXECUTE FUNCTION sync_operational_actor();
 INSERT INTO operational_actors(id,shop_id,actor_type,user_id) SELECT id,shop_id,'user',id FROM users WHERE shop_id IS NOT NULL;
 INSERT INTO operational_actors(id,shop_id,actor_type,staff_id) SELECT id,shop_id,'staff',id FROM staff_accounts;
 CREATE FUNCTION identify_staff_audit() RETURNS trigger LANGUAGE plpgsql AS $$
 BEGIN
   IF NEW.actor_type IN ('staff','user') AND EXISTS(SELECT 1 FROM operational_actors WHERE id=NEW.actor_id AND actor_type='staff') THEN
     IF NOT EXISTS(SELECT 1 FROM operational_actors WHERE id=NEW.actor_id AND shop_id=NEW.shop_id) THEN
       RAISE EXCEPTION 'Staff audit tenant mismatch';
     END IF;
     NEW.actor_type:='staff';
   END IF;
   RETURN NEW;
 END $$;
 CREATE TRIGGER identify_staff_audit BEFORE INSERT ON audit_logs FOR EACH ROW EXECUTE FUNCTION identify_staff_audit();
 `);
    await this.swap(runner, true);
  }
  private async swap(runner: QueryRunner, up: boolean) {
    for (const [table, fields] of Object.entries(references)) {
      for (const field of fields) {
        const name = table + '_' + field + '_fkey';
        await runner.query(
          `ALTER TABLE ${table} DROP CONSTRAINT ${name}, ADD CONSTRAINT ${name} FOREIGN KEY ${up ? '(' + field + ',shop_id) REFERENCES operational_actors(id,shop_id)' : '(' + field + ') REFERENCES users(id)'}`,
        );
      }
    }
  }
  async down(runner: QueryRunner) {
    // Refuse rollback if it would orphan posted staff transactions.
    await this.swap(runner, false);
    await runner.query(`
 DROP TRIGGER identify_staff_audit ON audit_logs;
 DROP FUNCTION identify_staff_audit();
 DROP TRIGGER sync_staff_actor ON staff_accounts;
 DROP TRIGGER sync_shop_actor ON users;
 DROP FUNCTION sync_operational_actor();
 DROP TABLE operational_actors;
 `);
  }
}
