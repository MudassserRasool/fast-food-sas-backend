import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { DataSource } from 'typeorm';
import { databaseOptions } from '../src/core/database/database-options';
import { allocatePickupToken } from '../src/modules/order/pickup-token';
import { serializable } from '../src/core/database/transaction-context';
import { PosService } from '../src/modules/pos/pos.service';
import type { CreatePosSaleDto } from '../src/modules/pos/dto/pos.dto';

const rawUrl = process.env.PICKUP_TEST_DATABASE_URL;
if (!rawUrl) throw new Error('PICKUP_TEST_DATABASE_URL is required');
const testUrl = new URL(rawUrl);
if (
  !['localhost', '127.0.0.1', '::1'].includes(testUrl.hostname) ||
  !/^\/food_test_pickup_[a-f0-9]{8,32}$/.test(testUrl.pathname)
)
  throw new Error(
    'Pickup tests require a unique local food_test_pickup_<hex> database',
  );

describe('Fast Food pickup token allocation against disposable PostgreSQL', () => {
  const prisma = new PrismaClient({ datasourceUrl: testUrl.href });
  let database: DataSource;
  let shopId: string;
  let otherShopId: string;

  beforeAll(async () => {
    database = await new DataSource(
      databaseOptions({ DATABASE_URL: testUrl.href }),
    ).initialize();
    await database.query('DROP SCHEMA IF EXISTS public CASCADE');
    await database.query('CREATE SCHEMA public');
    await database.runMigrations();
    shopId = randomUUID();
    otherShopId = randomUUID();
    await database.query(
      `INSERT INTO shops(id,slug,name,owner_name,business_model_id)
       SELECT $1,$2,'Pickup shop','Owner',id FROM shop_models WHERE key='fast_food'`,
      [shopId, `pickup-${shopId.slice(0, 8)}`],
    );
    await database.query(
      `INSERT INTO shops(id,slug,name,owner_name,business_model_id)
       SELECT $1,$2,'Other pickup shop','Owner',id FROM shop_models WHERE key='fast_food'`,
      [otherShopId, `pickup-${otherShopId.slice(0, 8)}`],
    );
    await database.query(
      'UPDATE shops SET cutoff_minutes=240 WHERE id=ANY($1::uuid[])',
      [[shopId, otherShopId]],
    );
  });

  afterAll(async () => {
    await prisma.$disconnect();
    if (database?.isInitialized) {
      await database.query('DROP SCHEMA IF EXISTS public CASCADE');
      await database.destroy();
    }
  });

  it('allocates a unique consecutive sequence under concurrent transactions', async () => {
    const at = new Date('2027-01-01T19:00:00.000Z');
    const tokens = await Promise.all(
      Array.from({ length: 8 }, () =>
        serializable(prisma, (tx) => allocatePickupToken(tx, shopId, at)),
      ),
    );
    expect(tokens.map((item) => item.number).sort((a, b) => a - b)).toEqual([
      1, 2, 3, 4, 5, 6, 7, 8,
    ]);
    expect(new Set(tokens.map((item) => item.token)).size).toBe(8);
    expect(tokens.every((item) => item.businessDate === '2027-01-01')).toBe(
      true,
    );
  });

  it('uses the effective 4 AM Karachi cutoff and restarts by shop', async () => {
    const beforeCutoff = await serializable(prisma, (tx) =>
      allocatePickupToken(tx, shopId, new Date('2027-01-01T18:59:59.000Z')),
    );
    const afterCutoff = await serializable(prisma, (tx) =>
      allocatePickupToken(tx, shopId, new Date('2027-01-01T23:00:00.000Z')),
    );
    const otherTenant = await serializable(prisma, (tx) =>
      allocatePickupToken(
        tx,
        otherShopId,
        new Date('2027-01-01T23:00:00.000Z'),
      ),
    );
    expect(beforeCutoff.businessDate).toBe('2027-01-01');
    expect(afterCutoff.businessDate).toBe('2027-01-02');
    expect(otherTenant).toMatchObject({
      token: 'P270102-0001',
      businessDate: '2027-01-02',
      number: 1,
    });
  });

  it('canonicalizes and replays a POS idempotency retry without another token', async () => {
    const pos = new PosService(
      prisma,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
    const internals = pos as unknown as {
      canonicalPosInput: (
        tx: Parameters<typeof allocatePickupToken>[0],
        id: string,
        body: CreatePosSaleDto,
      ) => Promise<CreatePosSaleDto>;
      claimIdempotency: (
        tx: Parameters<typeof allocatePickupToken>[0],
        id: string,
        key: string,
        operation: string,
        body: unknown,
      ) => Promise<string | null>;
      finishIdempotency: (
        tx: Parameters<typeof allocatePickupToken>[0],
        id: string,
        key: string,
        saleId: string,
      ) => Promise<void>;
    };
    const key = 'pickup-retry-integration';
    const saleId = randomUUID();
    const body = {
      lines: [{ productId: randomUUID(), quantity: 1 }],
    } satisfies CreatePosSaleDto;
    const first = await serializable(prisma, async (tx) => {
      const canonical = await internals.canonicalPosInput(tx, shopId, body);
      const existing = await internals.claimIdempotency(
        tx,
        shopId,
        key,
        'checkout',
        canonical,
      );
      if (existing) return existing;
      const pickup = await allocatePickupToken(
        tx,
        shopId,
        new Date('2027-01-03T12:00:00.000Z'),
      );
      await tx.$executeRaw`
        INSERT INTO sales(id,shop_id,sale_number,channel,fulfillment_mode,status,
          subtotal_minor,total_minor,pickup_token,pickup_business_date,pickup_number,pickup_status)
        VALUES(${saleId}::uuid,${shopId}::uuid,9001,'pos',${canonical.fulfillmentMode},'completed',
          100,100,${pickup.token},${pickup.businessDate}::date,${pickup.number},'waiting')`;
      await internals.finishIdempotency(tx, shopId, key, saleId);
      return saleId;
    });
    const replay = await serializable(prisma, async (tx) => {
      const canonical = await internals.canonicalPosInput(tx, shopId, {
        ...body,
        fulfillmentMode: 'takeaway',
      });
      return internals.claimIdempotency(tx, shopId, key, 'checkout', canonical);
    });
    const rows = await prisma.$queryRaw<Array<{ last_number: number }>>`
      SELECT last_number FROM pickup_token_counters
      WHERE shop_id=${shopId}::uuid AND business_date='2027-01-03'::date`;
    expect(replay).toBe(first);
    expect(rows[0]?.last_number).toBe(1);
  });
});
