import type { MigrationInterface, QueryRunner } from 'typeorm';

export class ImportBatches1765800005000 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`
      CREATE TABLE import_batches (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        shop_id uuid NOT NULL REFERENCES shops(id),
        csv_path text, zip_path text,
        source_hash text, validation_report jsonb, validated_rows jsonb,
        status text NOT NULL DEFAULT 'uploaded' CHECK (status IN ('uploaded','validated','committed')),
        expires_at timestamptz NOT NULL DEFAULT now() + interval '1 day',
        committed_at timestamptz, result jsonb,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX import_batches_shop ON import_batches(shop_id, created_at);
    `);
  }

  async down(runner: QueryRunner): Promise<void> {
    await runner.query('DROP TABLE import_batches');
  }
}
