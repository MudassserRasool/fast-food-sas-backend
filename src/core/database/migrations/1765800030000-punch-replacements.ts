import type { MigrationInterface, QueryRunner } from 'typeorm';

export class PunchReplacements1765800030000 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`
      ALTER TABLE staff_attendance_punches ADD CONSTRAINT punch_identity UNIQUE (id, staff_id, shop_id);
      ALTER TABLE staff_attendance_corrections ADD COLUMN original_punch_id uuid,
        ADD CONSTRAINT correction_original_fk FOREIGN KEY (original_punch_id, staff_id, shop_id)
        REFERENCES staff_attendance_punches (id, staff_id, shop_id);
      CREATE UNIQUE INDEX one_approved_replacement ON staff_attendance_corrections(original_punch_id)
        WHERE status='approved' AND original_punch_id IS NOT NULL;
      CREATE VIEW staff_effective_punches AS
        SELECT p.* FROM staff_attendance_punches p
        WHERE NOT EXISTS (SELECT 1 FROM staff_attendance_corrections c
          WHERE c.original_punch_id=p.id AND c.status='approved');
    `);
  }
  async down(runner: QueryRunner): Promise<void> {
    await runner.query(`
      DROP VIEW staff_effective_punches;
      ALTER TABLE staff_attendance_corrections DROP COLUMN original_punch_id;
      ALTER TABLE staff_attendance_punches DROP CONSTRAINT punch_identity;
    `);
  }
}
