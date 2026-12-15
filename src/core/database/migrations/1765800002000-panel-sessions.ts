import type { MigrationInterface, QueryRunner } from 'typeorm';

export class PanelSessions1765800002000 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`
      CREATE TABLE refresh_sessions (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id uuid NOT NULL REFERENCES users(id), family_id uuid NOT NULL,
        token_hash text NOT NULL UNIQUE, expires_at timestamptz NOT NULL,
        consumed_at timestamptz, revoked_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX refresh_sessions_user ON refresh_sessions(user_id);
      CREATE INDEX refresh_sessions_family ON refresh_sessions(family_id);
      CREATE TABLE password_resets (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL REFERENCES users(id),
        token_hash text NOT NULL UNIQUE, expires_at timestamptz NOT NULL, used_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
      );
    `);
  }

  async down(runner: QueryRunner): Promise<void> {
    await runner.query('DROP TABLE password_resets, refresh_sessions');
  }
}
