import type { MigrationInterface, QueryRunner } from 'typeorm';

export class StaffAttendanceAcceptance1765800032000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE staff_break_entries
        ADD COLUMN missed_end boolean NOT NULL DEFAULT false;
      DO $$
      DECLARE constraint_name text;
      BEGIN
        SELECT c.conname INTO constraint_name
        FROM pg_constraint c
        WHERE c.conrelid = 'staff_break_entries'::regclass
          AND pg_get_constraintdef(c.oid) LIKE '%total_minutes%1440%'
        LIMIT 1;
        IF constraint_name IS NOT NULL THEN
          EXECUTE format('ALTER TABLE staff_break_entries DROP CONSTRAINT %I', constraint_name);
        END IF;
      END $$;
      ALTER TABLE staff_break_entries
        ADD CONSTRAINT staff_break_entries_duration_check
        CHECK (total_minutes IS NULL OR total_minutes BETWEEN 1 AND 10080);
      CREATE FUNCTION staff_breaks_guard_one_open() RETURNS trigger AS $$
      BEGIN
        IF NEW.status = 'in_progress' THEN
          PERFORM pg_advisory_xact_lock(hashtextextended(NEW.shop_id::text || ':' || NEW.staff_id::text, 0));
          IF EXISTS (
            SELECT 1 FROM staff_break_entries b
            WHERE b.staff_id = NEW.staff_id AND b.shop_id = NEW.shop_id
              AND b.status = 'in_progress' AND b.id <> NEW.id
          ) THEN
            RAISE EXCEPTION 'Staff member already has an open break.' USING ERRCODE = '23505';
          END IF;
        END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql;
      CREATE TRIGGER staff_breaks_one_open_guard
        BEFORE INSERT OR UPDATE OF status ON staff_break_entries
        FOR EACH ROW EXECUTE FUNCTION staff_breaks_guard_one_open();
      DO $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM staff_break_entries
          WHERE status = 'in_progress'
          GROUP BY staff_id, shop_id HAVING count(*) > 1
        ) THEN
          CREATE UNIQUE INDEX staff_breaks_one_open_per_staff
            ON staff_break_entries (staff_id, shop_id)
            WHERE status = 'in_progress';
        ELSE
          RAISE WARNING 'Existing duplicate open breaks were preserved for owner review; the database guard will block new duplicates.';
        END IF;
      END $$;
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DO $$
      BEGIN
        IF EXISTS (SELECT 1 FROM staff_break_entries WHERE total_minutes > 1440) THEN
          RAISE EXCEPTION 'Cannot roll back staff attendance migration while breaks exceed 24 hours.';
        END IF;
      END $$;
      DROP INDEX IF EXISTS staff_breaks_one_open_per_staff;
      DROP TRIGGER staff_breaks_one_open_guard ON staff_break_entries;
      DROP FUNCTION staff_breaks_guard_one_open();
      ALTER TABLE staff_break_entries DROP CONSTRAINT staff_break_entries_duration_check;
      ALTER TABLE staff_break_entries ADD CHECK (total_minutes BETWEEN 1 AND 1440);
      ALTER TABLE staff_break_entries DROP COLUMN missed_end;
    `);
  }
}
