import { randomUUID } from 'node:crypto';
import { DataSource } from 'typeorm';
import { databaseOptions } from '../src/core/database/database-options';
import { OnlineStock1765800015500 } from '../src/core/database/migrations/1765800015500-online-stock';
import { resetTestDatabase } from './reset-database';
import { testDatabaseUrl } from './test-database';

describe('legacy shop cutoff preservation migration', () => {
  let database: DataSource;
  let fastFoodModelId: string;
  let kiryanaModelId: string;
  const legacyFastFoodId = randomUUID();
  const legacyKiryanaId = randomUUID();
  const newFastFoodId = randomUUID();

  beforeAll(async () => {
    const options = databaseOptions({
      ...process.env,
      DATABASE_URL: testDatabaseUrl(),
    });
    const migrations = options.migrations as Array<new () => object>;
    const cutoffMigrationIndex = migrations.findIndex(
      (migration) => migration === OnlineStock1765800015500,
    );
    database = await new DataSource({
      ...options,
      migrations: migrations.slice(0, cutoffMigrationIndex),
    }).initialize();
    await resetTestDatabase(database);
    await database.runMigrations();

    const models: Array<{ id: string; key: string }> = await database.query(
      `SELECT id,key FROM shop_models WHERE key IN ('fast_food','kiryana')`,
    );
    fastFoodModelId = models.find((model) => model.key === 'fast_food')!.id;
    kiryanaModelId = models.find((model) => model.key === 'kiryana')!.id;
    await database.query(
      `INSERT INTO shops(id,slug,name,owner_name,business_model_id)
       VALUES ($1,$2,'Legacy Fast Food','Owner',$3),($4,$5,'Legacy Kiryana','Owner',$6)`,
      [
        legacyFastFoodId,
        `legacy-fast-${legacyFastFoodId}`,
        fastFoodModelId,
        legacyKiryanaId,
        `legacy-kiryana-${legacyKiryanaId}`,
        kiryanaModelId,
      ],
    );
    const runner = database.createQueryRunner();
    await runner.connect();
    try {
      await new OnlineStock1765800015500().up(runner);
    } finally {
      await runner.release();
    }
  });

  afterAll(async () => {
    if (database?.isInitialized) {
      await resetTestDatabase(database);
      await database.destroy();
    }
  });

  it('pins existing Fast Food shops at midnight and leaves new defaults model-driven', async () => {
    const rows: Array<{
      id: string;
      cutoff_minutes: number | null;
      model_cutoff: number;
      snapshot: boolean;
    }> = await database.query(
      `SELECT s.id,s.cutoff_minutes,m.cutoff_minutes AS model_cutoff,
         EXISTS(SELECT 1 FROM legacy_shop_cutoff_snapshot x WHERE x.shop_id=s.id) AS snapshot
       FROM shops s JOIN shop_models m ON m.id=s.business_model_id
       WHERE s.id=ANY($1::uuid[]) ORDER BY s.id`,
      [[legacyFastFoodId, legacyKiryanaId]],
    );
    expect(rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: legacyFastFoodId,
          cutoff_minutes: 0,
          model_cutoff: 240,
          snapshot: true,
        }),
        expect.objectContaining({
          id: legacyKiryanaId,
          cutoff_minutes: null,
          model_cutoff: 0,
          snapshot: false,
        }),
      ]),
    );

    await database.query(
      `INSERT INTO shops(id,slug,name,owner_name,business_model_id)
       VALUES ($1,$2,'New Fast Food','Owner',$3)`,
      [newFastFoodId, `new-fast-${newFastFoodId}`, fastFoodModelId],
    );
    const fresh: Array<{
      cutoff_minutes: number | null;
      model_cutoff: number;
    }> = await database.query(
      `SELECT s.cutoff_minutes,m.cutoff_minutes AS model_cutoff
         FROM shops s JOIN shop_models m ON m.id=s.business_model_id WHERE s.id=$1`,
      [newFastFoodId],
    );
    expect(fresh[0]).toEqual({ cutoff_minutes: null, model_cutoff: 240 });

    await database.query('UPDATE shops SET cutoff_minutes=75 WHERE id=$1', [
      legacyFastFoodId,
    ]);
    await database.query(
      `UPDATE shops SET cutoff_minutes=0
       WHERE id=ANY($1::uuid[]) AND cutoff_minutes IS NULL`,
      [[legacyFastFoodId, newFastFoodId]],
    );
    const explicit: Array<{ cutoff_minutes: number | null }> =
      await database.query('SELECT cutoff_minutes FROM shops WHERE id=$1', [
        legacyFastFoodId,
      ]);
    expect(explicit[0].cutoff_minutes).toBe(75);
  });
});
