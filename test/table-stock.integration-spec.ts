import { testDatabaseUrl } from './test-database';
import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { DataSource } from 'typeorm';
import { databaseOptions } from '../src/core/database/database-options';
import { TableStockService } from '../src/modules/pos/table-stock.service';
import { StockLedger } from '../src/modules/inventory/stock-ledger';
import { ReportingRepository } from '../src/modules/reporting/reporting.repository';
import { businessDateAt } from '../src/modules/reporting/reporting-projection';

function isolatedDatabaseUrl() {
  const raw = process.env.TABLE_STOCK_INTEGRATION_DATABASE_URL;
  if (!raw)
    return process.env.TEST_DATABASE_URL ? testDatabaseUrl() : undefined;
  const url = new URL(raw);
  if (
    !['postgres:', 'postgresql:'].includes(url.protocol) ||
    !['127.0.0.1', 'localhost', '::1'].includes(url.hostname) ||
    url.port !== '55744' ||
    url.pathname !== '/hotel_sas_table_stock_int_20270101'
  ) {
    throw new Error(
      'Table stock integration requires its unique local disposable PostgreSQL URL.',
    );
  }
  return url.href;
}

const url = isolatedDatabaseUrl();
const describeDatabase = url ? describe : describe.skip;

describeDatabase('POS table stock against disposable PostgreSQL', () => {
  const prisma = new PrismaClient({ datasourceUrl: url! });
  const service = new TableStockService(new StockLedger());
  const reports = new ReportingRepository(prisma);
  let db: DataSource;
  const shopId = randomUUID();
  const actorId = randomUUID();
  const categoryId = randomUUID();
  const productId = randomUUID();
  const areaId = randomUUID();
  const tableId = randomUUID();
  const sessionId = randomUUID();

  beforeAll(async () => {
    db = await new DataSource(
      databaseOptions({ DATABASE_URL: url! }),
    ).initialize();
    await db.runMigrations();
    await db.query(
      "INSERT INTO shops(id,slug,name,owner_name,status) VALUES($1,$2,'Table stock integration','Owner','approved')",
      [shopId, `table-stock-${shopId}`],
    );
    await db.query(
      "INSERT INTO users(id,email,password_hash,role,shop_id) VALUES($1,$2,'integration-only','shopkeeper',$3)",
      [actorId, `${actorId}@table-stock.integration`, shopId],
    );
    await db.query(
      "INSERT INTO categories(id,shop_id,name) VALUES($1,$2,'Table stock')",
      [categoryId, shopId],
    );
    await db.query(
      "INSERT INTO products(id,shop_id,category_id,name,price_minor,prep_time_minutes) VALUES($1,$2,$3,'Tracked item',250,0)",
      [productId, shopId, categoryId],
    );
    await db.query(
      "INSERT INTO inventory_items(shop_id,product_id,barcode,plu,unit,kind,online_enabled,pos_enabled,pos_price_minor,cost_mode) VALUES($1,$2,$3,'2001','piece','finished',true,true,250,'automatic')",
      [shopId, productId, `table-stock-${productId}`],
    );
    await db.query(
      "INSERT INTO dining_areas(id,shop_id,name) VALUES($1,$2,'Dining')",
      [areaId, shopId],
    );
    await db.query(
      "INSERT INTO dining_tables(id,shop_id,area_id,name,seats) VALUES($1,$2,$3,'T1',4)",
      [tableId, shopId, areaId],
    );
    await db.query(
      "INSERT INTO table_sessions(id,shop_id,table_id,token,guest_count,opened_by) VALUES($1,$2,$3,'TS-1',2,$4)",
      [sessionId, shopId, tableId, actorId],
    );
    await prisma.$transaction((tx) =>
      new StockLedger().post(tx, {
        shopId,
        productId,
        actorId,
        kind: 'opening',
        quantity: 5,
        totalMinor: 500,
        reference: 'table-stock-opening',
      }),
    );
  });

  afterAll(async () => {
    await prisma.$disconnect();
    if (db?.isInitialized) await db.destroy();
  });

  it('consumes once at entry and recognizes one paid table sale without a second stock movement', async () => {
    const snapshots = await prisma.$transaction((tx) =>
      service.consumeTableItemsInTransaction({
        tx,
        shopId,
        sessionId,
        actorId,
        roundKey: 'table-round-0001',
        items: [{ sourceLineId: randomUUID(), productId, quantity: 1 }],
      }),
    );
    expect(snapshots).toEqual([
      {
        productId,
        quantity: 1,
        name: 'Tracked item',
        unitPriceMinor: 250,
        unit: 'piece',
        costMode: 'automatic',
        costMinor: 100,
      },
    ]);
    const itemId = randomUUID();
    await db.query(
      `INSERT INTO table_bill_items(id,shop_id,session_id,round_key,source_item_id,product_id,name,quantity,
        unit_price_minor,line_total_minor,created_by,inventory_unit,cost_mode_snapshot,cost_minor_snapshot)
       VALUES($1,$2,$3,'table-round-0001',$1,$4,'Tracked item',1,250,250,$5,'piece','automatic',100)`,
      [itemId, shopId, sessionId, productId, actorId],
    );
    expect(
      await prisma.$transaction((tx) =>
        service.cancelTableItemInTransaction({
          tx,
          shopId,
          sessionId,
          billItemId: itemId,
          actorId,
          reason: 'Guest changed the order before preparation',
          disposition: 'unused',
        }),
      ),
    ).toEqual({ billItemId: itemId, alreadyCancelled: false });
    expect(
      await prisma.$transaction((tx) =>
        service.cancelTableItemInTransaction({
          tx,
          shopId,
          sessionId,
          billItemId: itemId,
          actorId,
          reason: 'Guest changed the order before preparation',
          disposition: 'unused',
        }),
      ),
    ).toEqual({ billItemId: itemId, alreadyCancelled: true });
    const saleItemId = randomUUID();
    const secondSnapshots = await prisma.$transaction((tx) =>
      service.consumeTableItemsInTransaction({
        tx,
        shopId,
        sessionId,
        actorId,
        roundKey: 'table-round-0002',
        items: [{ sourceLineId: randomUUID(), productId, quantity: 1 }],
      }),
    );
    expect(secondSnapshots[0].costMinor).toBe(100);
    await db.query(
      `INSERT INTO table_bill_items(id,shop_id,session_id,round_key,source_item_id,product_id,name,quantity,
        unit_price_minor,line_total_minor,created_by,inventory_unit,cost_mode_snapshot,cost_minor_snapshot)
       VALUES($1,$2,$3,'table-round-0002',$1,$4,'Tracked item',1,250,250,$5,'piece','automatic',100)`,
      [saleItemId, shopId, sessionId, productId, actorId],
    );
    const wastedItemId = randomUUID();
    await prisma.$transaction((tx) =>
      service.consumeTableItemsInTransaction({
        tx,
        shopId,
        sessionId,
        actorId,
        roundKey: 'table-round-0003',
        items: [{ sourceLineId: randomUUID(), productId, quantity: 1 }],
      }),
    );
    await db.query(
      `INSERT INTO table_bill_items(id,shop_id,session_id,round_key,source_item_id,product_id,name,quantity,
        unit_price_minor,line_total_minor,created_by,inventory_unit,cost_mode_snapshot,cost_minor_snapshot)
       VALUES($1,$2,$3,'table-round-0003',$1,$4,'Tracked item',1,250,250,$5,'piece','automatic',100)`,
      [wastedItemId, shopId, sessionId, productId, actorId],
    );
    await prisma.$transaction((tx) =>
      service.cancelTableItemInTransaction({
        tx,
        shopId,
        sessionId,
        billItemId: wastedItemId,
        actorId,
        reason: 'Prepared item was discarded',
        disposition: 'wasted',
      }),
    );
    const splitId = randomUUID();
    await db.query(
      "INSERT INTO table_bill_splits(id,shop_id,session_id,split_number,label,method,total_minor) VALUES($1,$2,$3,1,'All','custom',250)",
      [splitId, shopId, sessionId],
    );
    const paymentId = randomUUID();
    await db.query(
      "INSERT INTO table_share_payments(id,shop_id,session_id,split_id,idempotency_key,method,amount_minor,status,created_by,confirmed_by,confirmed_at) VALUES($1,$2,$3,$4,'table-pay-key-0001','cash',250,'confirmed',$5,$5,now())",
      [paymentId, shopId, sessionId, splitId, actorId],
    );
    await db.query(
      'UPDATE table_bill_splits SET paid_minor=250,locked_at=now() WHERE id=$1',
      [splitId],
    );
    expect(
      await db.query(
        "SELECT count(*)::int AS count FROM stock_movements WHERE shop_id=$1 AND product_id=$2 AND kind='sale'",
        [shopId, productId],
      ),
    ).toEqual([{ count: 3 }]);
    const first = await prisma.$transaction((tx) =>
      service.recognizeTableSaleInTransaction({
        tx,
        shopId,
        sessionId,
        actorId,
      }),
    );
    const second = await prisma.$transaction((tx) =>
      service.recognizeTableSaleInTransaction({
        tx,
        shopId,
        sessionId,
        actorId,
      }),
    );
    expect(first.alreadyRecognized).toBe(false);
    expect(second).toMatchObject({
      saleId: first.saleId,
      alreadyRecognized: true,
    });
    expect(
      await db.query(
        'SELECT channel,status,total_minor,cost_minor FROM sales WHERE id=$1',
        [first.saleId],
      ),
    ).toEqual([
      {
        channel: 'table',
        status: 'completed',
        total_minor: '250',
        cost_minor: '100',
      },
    ]);
    expect(
      await db.query(
        "SELECT count(*)::int AS count FROM stock_movements WHERE shop_id=$1 AND product_id=$2 AND kind='sale'",
        [shopId, productId],
      ),
    ).toEqual([{ count: 3 }]);
    expect(
      await db.query(
        "SELECT count(*)::int AS count FROM sales WHERE shop_id=$1 AND channel='table' AND id=$2",
        [shopId, first.saleId],
      ),
    ).toEqual([{ count: 1 }]);
    expect(
      await db.query(
        "SELECT count(*)::int AS count FROM stock_movements WHERE shop_id=$1 AND product_id=$2 AND kind='restoration'",
        [shopId, productId],
      ),
    ).toEqual([{ count: 1 }]);
    expect(
      await db.query(
        'SELECT count(*)::int AS count FROM sale_tenders WHERE sale_id=$1',
        [first.saleId],
      ),
    ).toEqual([{ count: 1 }]);
    const [cancellation] = await db.query<
      Array<{ cancelled_at: Date; cutoff_minutes: number }>
    >(
      `SELECT i.cancelled_at,COALESCE(s.cutoff_minutes,m.cutoff_minutes,0)::int AS cutoff_minutes
       FROM table_bill_items i JOIN shops s ON s.id=i.shop_id
       LEFT JOIN shop_models m ON m.id=s.business_model_id
       WHERE i.id=$1`,
      [wastedItemId],
    );
    const today = businessDateAt(
      cancellation.cancelled_at,
      cancellation.cutoff_minutes,
    );
    const report = await reports.loadDailyReport(shopId, today, today);
    expect(report.input.wastage).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ movementId: wastedItemId, costMinor: 100 }),
      ]),
    );
  });

  it('reserves table stock, consumes it once on dispatch, and releases an unused reservation', async () => {
    const reserveRound = 'table-reservation-dispatch';
    const snapshots = await prisma.$transaction((tx) =>
      service.reserveTableItemsInTransaction({
        tx,
        shopId,
        sessionId,
        actorId,
        roundKey: reserveRound,
        items: [{ sourceLineId: randomUUID(), productId, quantity: 1 }],
      }),
    );
    expect(snapshots[0]).toMatchObject({ costMinor: 100 });
    expect(
      await db.query(
        'SELECT on_hand::int,reserved::int FROM inventory_items WHERE shop_id=$1 AND product_id=$2',
        [shopId, productId],
      ),
    ).toEqual([{ on_hand: 3, reserved: 1 }]);
    await prisma.$transaction((tx) =>
      service.consumeReservedTableItemsInTransaction({
        tx,
        shopId,
        sessionId,
        actorId,
        roundKey: reserveRound,
      }),
    );
    await prisma.$transaction((tx) =>
      service.consumeReservedTableItemsInTransaction({
        tx,
        shopId,
        sessionId,
        actorId,
        roundKey: reserveRound,
      }),
    );
    expect(
      await db.query(
        'SELECT on_hand::int,reserved::int FROM inventory_items WHERE shop_id=$1 AND product_id=$2',
        [shopId, productId],
      ),
    ).toEqual([{ on_hand: 2, reserved: 0 }]);
    const unusedRound = 'table-reservation-unused';
    await prisma.$transaction((tx) =>
      service.reserveTableItemsInTransaction({
        tx,
        shopId,
        sessionId,
        actorId,
        roundKey: unusedRound,
        items: [{ sourceLineId: randomUUID(), productId, quantity: 1 }],
      }),
    );
    const unusedReservation = await db.query<Array<{ source_line_id: string }>>(
      'SELECT source_line_id FROM table_stock_components WHERE shop_id=$1 AND session_id=$2 AND round_key=$3 LIMIT 1',
      [shopId, sessionId, unusedRound],
    );
    await prisma.$transaction((tx) =>
      service.releaseUnusedTableItemsInTransaction({
        tx,
        shopId,
        sessionId,
        actorId,
        roundKey: unusedRound,
        sourceLineId: unusedReservation[0].source_line_id,
        reason: 'Guest canceled before dispatch',
      }),
    );
    expect(
      await db.query(
        `SELECT i.on_hand::int,i.reserved::int,
          count(*) FILTER (WHERE m.kind='sale')::int AS sale_count
         FROM inventory_items i JOIN stock_movements m USING(shop_id,product_id)
         WHERE i.shop_id=$1 AND i.product_id=$2 GROUP BY i.shop_id,i.product_id`,
        [shopId, productId],
      ),
    ).toEqual([{ on_hand: 2, reserved: 0, sale_count: 4 }]);
  });

  it('releases and consumes same-product variant reservations independently by source line', async () => {
    const roundKey = `variant-${randomUUID()}`;
    const firstLine = randomUUID();
    const secondLine = randomUUID();
    await db.query(
      `INSERT INTO table_bill_items(id,shop_id,session_id,round_key,source_item_id,product_id,name,quantity,
        unit_price_minor,line_total_minor,created_by,inventory_unit,cost_mode_snapshot,cost_minor_snapshot)
       VALUES($1,$3,$4,$5,$1,$6,'Variant A',1,250,250,$7,'piece','automatic',100),
             ($2,$3,$4,$5,$2,$6,'Variant B',1,250,250,$7,'piece','automatic',100)`,
      [firstLine, secondLine, shopId, sessionId, roundKey, productId, actorId],
    );
    const snapshots = await prisma.$transaction((tx) =>
      service.reserveTableItemsInTransaction({
        tx,
        shopId,
        sessionId,
        actorId,
        roundKey,
        items: [
          { sourceLineId: firstLine, productId, quantity: 1 },
          { sourceLineId: secondLine, productId, quantity: 1 },
        ],
      }),
    );
    expect(snapshots.map((item) => item.sourceLineId)).toEqual([
      firstLine,
      secondLine,
    ]);
    await prisma.$transaction((tx) =>
      service.releaseUnusedTableItemsInTransaction({
        tx,
        shopId,
        sessionId,
        actorId,
        roundKey,
        sourceLineId: firstLine,
        reason: 'Cancel one size selection',
      }),
    );
    const states = await db.query<
      Array<{ source_line_id: string; state: string }>
    >(
      'SELECT source_line_id,state FROM table_stock_components WHERE shop_id=$1 AND session_id=$2 AND round_key=$3 ORDER BY source_line_id',
      [shopId, sessionId, roundKey],
    );
    expect(states).toEqual([
      { source_line_id: firstLine, state: 'restored' },
      { source_line_id: secondLine, state: 'reserved' },
    ]);
    await prisma.$transaction((tx) =>
      service.consumeReservedTableItemsInTransaction({
        tx,
        shopId,
        sessionId,
        actorId,
        roundKey,
      }),
    );
    const finalStates = await db.query<
      Array<{ source_line_id: string; state: string }>
    >(
      'SELECT source_line_id,state FROM table_stock_components WHERE shop_id=$1 AND session_id=$2 AND round_key=$3 ORDER BY source_line_id',
      [shopId, sessionId, roundKey],
    );
    expect(finalStates).toEqual([
      { source_line_id: firstLine, state: 'restored' },
      { source_line_id: secondLine, state: 'consumed' },
    ]);
  });

  it('wastes only the selected reserved item and keeps sibling components held', async () => {
    const siblingId = randomUUID();
    await db.query(
      `INSERT INTO products(id,shop_id,category_id,name,price_minor,prep_time_minutes)
       VALUES($1,$2,$3,'Sibling item',250,0)`,
      [siblingId, shopId, categoryId],
    );
    await db.query(
      "INSERT INTO inventory_items(shop_id,product_id,barcode,plu,unit,kind,online_enabled,pos_enabled,pos_price_minor,cost_mode) VALUES($1,$2,$3,'2002','piece','finished',true,true,250,'automatic')",
      [shopId, siblingId, `table-stock-${siblingId}`],
    );
    await prisma.$transaction((tx) =>
      new StockLedger().post(tx, {
        shopId,
        productId: siblingId,
        actorId,
        kind: 'opening',
        quantity: 2,
        totalMinor: 300,
        reference: 'table-stock-sibling-opening',
      }),
    );
    const roundKey = 'table-reservation-waste-one';
    await prisma.$transaction((tx) =>
      service.reserveTableItemsInTransaction({
        tx,
        shopId,
        sessionId,
        actorId,
        roundKey,
        items: [
          { sourceLineId: randomUUID(), productId, quantity: 1 },
          { sourceLineId: randomUUID(), productId: siblingId, quantity: 1 },
        ],
      }),
    );
    const selectedLine = await db.query<Array<{ source_line_id: string }>>(
      'SELECT source_line_id FROM table_stock_components WHERE shop_id=$1 AND session_id=$2 AND round_key=$3 AND source_product_id=$4 LIMIT 1',
      [shopId, sessionId, roundKey, productId],
    );
    await prisma.$transaction((tx) =>
      service.wasteReservedTableItemsInTransaction({
        tx,
        shopId,
        sessionId,
        actorId,
        roundKey,
        sourceLineId: selectedLine[0].source_line_id,
        reason: 'Selected item was damaged before dispatch',
      }),
    );
    await prisma.$transaction((tx) =>
      service.wasteReservedTableItemsInTransaction({
        tx,
        shopId,
        sessionId,
        actorId,
        roundKey,
        sourceLineId: selectedLine[0].source_line_id,
        reason: 'Retry after response timeout',
      }),
    );
    const stock = await db.query<
      Array<{ product_id: string; on_hand: number; reserved: number }>
    >(
      `SELECT product_id,on_hand::int,reserved::int FROM inventory_items
         WHERE shop_id=$1 AND product_id=ANY($2::uuid[]) ORDER BY product_id`,
      [shopId, [productId, siblingId]],
    );
    expect(stock).toEqual(
      expect.arrayContaining([
        { product_id: productId, on_hand: 1, reserved: 0 },
        { product_id: siblingId, on_hand: 2, reserved: 1 },
      ]),
    );
    expect(
      await db.query(
        `SELECT count(*)::int AS count FROM stock_movements
         WHERE shop_id=$1 AND product_id=$2 AND kind='waste'`,
        [shopId, productId],
      ),
    ).toEqual([{ count: 1 }]);
  });
});
