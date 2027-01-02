import 'reflect-metadata';
import { DataSource } from 'typeorm';
import { databaseOptions } from '../src/core/database/database-options';

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function requestedShopIds(args: string[]): string[] {
  const value = args.find((arg) => arg.startsWith('--shop-ids='))?.slice(11);
  if (!value)
    throw new Error(
      'Provide --shop-ids=<uuid,...> from a trusted legacy shop roster.',
    );
  const ids = [
    ...new Set(
      value
        .split(',')
        .map((id) => id.trim())
        .filter(Boolean),
    ),
  ];
  if (ids.length === 0 || ids.some((id) => !UUID.test(id))) {
    throw new Error('Every --shop-ids entry must be a valid UUID.');
  }
  return ids;
}

async function main() {
  const args = process.argv.slice(2);
  const ids = requestedShopIds(args);
  const apply = args.includes('--apply');
  const options = databaseOptions(process.env);
  const database = new DataSource({
    type: options.type,
    url: options.url,
    entities: [],
    migrations: [],
    synchronize: false,
    extra: options.extra,
  });
  await database.initialize();
  try {
    const rows: Array<{
      id: string;
      cutoff_minutes: number | null;
      model_key: string | null;
    }> = await database.query(
      `SELECT s.id,s.cutoff_minutes,m.key AS model_key
       FROM shops s LEFT JOIN shop_models m ON m.id=s.business_model_id
       WHERE s.id=ANY($1::uuid[]) ORDER BY s.id`,
      [ids],
    );
    const found = new Set(rows.map((row) => row.id.toLowerCase()));
    const missing = ids.filter((id) => !found.has(id.toLowerCase()));
    if (missing.length)
      throw new Error(`Unknown shop IDs: ${missing.join(', ')}`);
    const wrongModel = rows.filter((row) => row.model_key !== 'fast_food');
    if (wrongModel.length) {
      throw new Error(
        `Only Fast Food shops can be backfilled: ${wrongModel.map((row) => row.id).join(', ')}`,
      );
    }
    const eligible = rows.filter((row) => row.cutoff_minutes === null);
    console.log(`Trusted shop IDs supplied: ${ids.length}`);
    for (const row of rows) {
      console.log(
        `${row.id}: ${row.cutoff_minutes === null ? 'NULL (eligible)' : `explicit ${row.cutoff_minutes} minutes (preserved)`}`,
      );
    }
    console.log(`Fast Food shops with NULL override: ${eligible.length}`);
    console.log(
      `Shops with existing explicit override preserved: ${rows.length - eligible.length}`,
    );
    if (!apply) {
      console.log(
        'Dry run only. Add --apply to set NULL overrides to 0 (midnight).',
      );
      return;
    }
    const updated: Array<{ id: string }> = await database.query(
      `UPDATE shops SET cutoff_minutes=0,updated_at=now()
       WHERE id=ANY($1::uuid[]) AND cutoff_minutes IS NULL
         AND business_model_id=(SELECT id FROM shop_models WHERE key='fast_food')
       RETURNING id`,
      [ids],
    );
    console.log(`Applied midnight override to ${updated.length} shop(s).`);
  } finally {
    await database.destroy();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : 'Backfill failed.');
  process.exitCode = 1;
});
