import { testDatabaseUrl } from './test-database';
import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { DataSource } from 'typeorm';
import { databaseOptions } from '../src/core/database/database-options';
import { StockLedger } from '../src/modules/inventory/stock-ledger';
import {
  RegisterService,
  RegisterTransactionsService,
} from '../src/modules/register/register.service';
import { KhataService } from '../src/modules/khata/khata.service';
import { KitchenService } from '../src/modules/kitchen/kitchen.service';
import { TableStockService } from '../src/modules/pos/table-stock.service';

function isolatedDatabaseUrl() {
  const raw = process.env.KITCHEN_INTEGRATION_DATABASE_URL;
  if (!raw)
    return process.env.TEST_DATABASE_URL ? testDatabaseUrl() : undefined;
  const url = new URL(raw);
  if (
    !['postgres:', 'postgresql:'].includes(url.protocol) ||
    !['127.0.0.1', 'localhost', '::1'].includes(url.hostname) ||
    url.pathname !== '/hotel_sas_kitchen_int_20270101'
  ) {
    throw new Error(
      'Kitchen integration requires the unique local disposable PostgreSQL container URL.',
    );
  }
  return url.href;
}

const url = isolatedDatabaseUrl();
const describeDatabase = url ? describe : describe.skip;

describeDatabase(
  'Kitchen/table lifecycle against disposable PostgreSQL',
  () => {
    const prisma = new PrismaClient({ datasourceUrl: url! });
    let db: DataSource;
    const shopId = randomUUID();
    const actorId = randomUUID();
    const categoryId = randomUUID();
    const productId = randomUUID();
    const stock = new StockLedger();
    const register = new RegisterService(prisma, {} as never);
    const service = new KitchenService(
      prisma,
      { publish: jest.fn() } as never,
      new TableStockService(stock),
      new RegisterTransactionsService(register),
      new KhataService(prisma),
    );

    beforeAll(async () => {
      db = await new DataSource(
        databaseOptions({ DATABASE_URL: url! }),
      ).initialize();
      await db.runMigrations();
      await db.query(
        "INSERT INTO shops(id,slug,name,owner_name,status) VALUES($1,$2,'Kitchen integration','Owner','approved')",
        [shopId, `kitchen-${shopId}`],
      );
      await db.query(
        "INSERT INTO users(id,email,password_hash,role,shop_id) VALUES($1,$2,'integration-only','shopkeeper',$3)",
        [actorId, `${actorId}@kitchen.integration`, shopId],
      );
      await db.query(
        'INSERT INTO categories(id,shop_id,name) VALUES($1,$2,$3)',
        [categoryId, shopId, 'Kitchen integration'],
      );
      await db.query(
        'INSERT INTO products(id,shop_id,category_id,name,price_minor,prep_time_minutes) VALUES($1,$2,$3,$4,1000,0)',
        [productId, shopId, categoryId, 'Test bowl'],
      );
      await db.query(
        "INSERT INTO inventory_items(shop_id,product_id,barcode,plu,unit,kind,online_enabled,pos_enabled,pos_price_minor,cost_mode) VALUES($1,$2,$3,$4,'piece','finished',true,true,1000,'automatic')",
        [
          shopId,
          productId,
          productId,
          parseInt(productId.slice(0, 8), 16).toString(),
        ],
      );
      await prisma.$transaction((tx) =>
        stock.post(tx, {
          shopId,
          productId,
          actorId,
          kind: 'opening',
          quantity: 4,
          totalMinor: 1200,
          reference: `kitchen-open:${productId}`,
        }),
      );
    }, 60000);

    afterAll(async () => {
      await prisma.$disconnect();
      if (db?.isInitialized) await db.destroy();
    });

    it('opens a tokenized table, enqueues a ticket, locks paid shares and posts cash once', async () => {
      const area = await service.createArea(shopId, actorId, {
        name: 'Dining room',
        sortOrder: 0,
      });
      const table = await service.createTable(shopId, actorId, {
        areaId: String(area.id),
        name: 'T-1',
        seats: 4,
      });
      const opened = await service.openTable(
        shopId,
        String(table.id),
        actorId,
        {
          guestCount: 2,
        },
      );
      const round = await service.addSessionItems(
        shopId,
        String(opened.id),
        actorId,
        {
          idempotencyKey: 'kitchen-integration-round-01',
          items: [{ productId, quantity: 1 }],
        },
      );
      expect(round.token).toBeTruthy();
      await service.updateTicketState(shopId, round.ticketId, actorId, {
        state: 'preparing',
      });
      await service.updateTicketState(shopId, round.ticketId, actorId, {
        state: 'ready',
      });
      const shares = await service.createSplits(
        shopId,
        String(opened.id),
        actorId,
        {
          method: 'equal',
          shares: [
            { label: 'Guest 1', amountMinor: 0 },
            { label: 'Guest 2', amountMinor: 0 },
          ],
        },
      );
      const registerSummary = await register.createRegister(
        shopId,
        actorId,
        'Till',
      );
      const shift = await register.openShift(
        shopId,
        actorId,
        registerSummary.id,
        {
          openingCashMinor: 500,
        },
      );
      const paid = await service.recordSharePayment(
        shopId,
        String(opened.id),
        shares[0].id,
        actorId,
        {
          idempotencyKey: 'kitchen-cash-payment-01',
          method: 'cash',
          amountMinor: 500,
          shiftId: shift.id,
        },
      );
      expect(paid).toMatchObject({ status: 'confirmed', locked: true });
      await expect(
        service.closeTable(shopId, String(opened.id), actorId),
      ).rejects.toThrow('Every bill share must be paid');
      await service.recordSharePayment(
        shopId,
        String(opened.id),
        shares[1].id,
        actorId,
        {
          idempotencyKey: 'kitchen-cash-payment-02',
          method: 'cash',
          amountMinor: 500,
          shiftId: shift.id,
        },
      );
      const closed = await service.closeTable(
        shopId,
        String(opened.id),
        actorId,
      );
      expect(closed).toMatchObject({ state: 'closed' });
      const recognizedSales: unknown = await db.query(
        'SELECT channel,cost_minor::int AS cost_minor FROM sales WHERE id=$1',
        [closed.saleId],
      );
      expect(recognizedSales).toEqual([{ channel: 'table', cost_minor: 300 }]);
      const registerState: unknown = await register.listRegisters(shopId);
      expect(registerState).toMatchObject([
        { openShift: { expectedCashMinor: 1500 } },
      ]);
    });
    it('posts credit shares to Khata and supports manual QR confirmation', async () => {
      const area = await service.createArea(shopId, actorId, {
        name: 'Second dining room',
        sortOrder: 1,
      });
      const table = await service.createTable(shopId, actorId, {
        areaId: String(area.id),
        name: 'T-2',
        seats: 4,
      });
      const opened = await service.openTable(
        shopId,
        String(table.id),
        actorId,
        {
          guestCount: 2,
        },
      );
      await service.addSessionItems(shopId, String(opened.id), actorId, {
        idempotencyKey: 'kitchen-integration-round-02',
        items: [{ productId, quantity: 1 }],
      });
      const shares = await service.createSplits(
        shopId,
        String(opened.id),
        actorId,
        {
          method: 'equal',
          shares: [
            { label: 'Guest 1', amountMinor: 0 },
            { label: 'Guest 2', amountMinor: 0 },
          ],
        },
      );
      const customer = await new KhataService(prisma).createCustomer(
        shopId,
        {
          name: 'Kitchen credit customer',
          phone: `+92${randomUUID().replaceAll('-', '').slice(0, 10)}`,
          creditLimitMinor: 5000,
        },
        actorId,
      );
      const credit = await service.recordSharePayment(
        shopId,
        String(opened.id),
        shares[0].id,
        actorId,
        {
          idempotencyKey: 'kitchen-credit-payment-01',
          method: 'credit',
          amountMinor: 500,
          customerId: customer.id,
        },
      );
      expect(credit).toMatchObject({ status: 'confirmed', locked: true });
      const qr = await service.recordSharePayment(
        shopId,
        String(opened.id),
        shares[1].id,
        actorId,
        {
          idempotencyKey: 'kitchen-qr-payment-01',
          method: 'qr',
          amountMinor: 500,
        },
      );
      expect(qr).toMatchObject({ status: 'pending' });
      const paymentId = 'id' in qr ? String(qr.id) : String(qr.paymentId);
      await expect(
        service.confirmSharePayment(
          shopId,
          paymentId,
          actorId,
          { status: 'confirmed' },
          String(opened.id),
          shares[1].id,
        ),
      ).resolves.toMatchObject({ status: 'confirmed', locked: true });
      await expect(
        service.closeTable(shopId, String(opened.id), actorId),
      ).resolves.toMatchObject({ state: 'closed' });
    });
    it('restores unused table stock and marks consumed cancellations as waste', async () => {
      const area = await service.createArea(shopId, actorId, {
        name: 'Cancellation room',
        sortOrder: 2,
      });
      const table = await service.createTable(shopId, actorId, {
        areaId: String(area.id),
        name: 'T-3',
        seats: 4,
      });
      const opened = await service.openTable(
        shopId,
        String(table.id),
        actorId,
        {
          guestCount: 1,
        },
      );
      const firstRound = await service.addSessionItems(
        shopId,
        String(opened.id),
        actorId,
        {
          idempotencyKey: 'kitchen-cancel-unused-round',
          items: [{ productId, quantity: 1 }],
        },
      );
      const afterEntry = await service.session(shopId, String(opened.id));
      await service.cancelTableItem(
        shopId,
        String(opened.id),
        String(afterEntry.items[0].id),
        actorId,
        { reason: 'Guest changed order', disposition: 'unused' },
      );
      const firstStock = await db.query<Array<{ on_hand: string }>>(
        'SELECT on_hand::text FROM inventory_items WHERE shop_id=$1 AND product_id=$2',
        [shopId, productId],
      );
      expect(Number(firstStock[0].on_hand)).toBe(2);

      const secondRound = await service.addSessionItems(
        shopId,
        String(opened.id),
        actorId,
        {
          idempotencyKey: 'kitchen-cancel-wasted-round',
          items: [{ productId, quantity: 1 }],
        },
      );
      const current = await service.session(shopId, String(opened.id));
      const lastItem = current.items[current.items.length - 1];
      await service.cancelTableItem(
        shopId,
        String(opened.id),
        String(lastItem.id),
        actorId,
        { reason: 'Dropped during prep', disposition: 'wasted' },
      );
      const states = await db.query<
        Array<{ state: string; disposition: string | null }>
      >(
        `SELECT c.state,b.cancel_disposition AS disposition FROM table_stock_components c
       JOIN table_bill_items b ON b.shop_id=c.shop_id AND b.session_id=c.session_id
         AND b.round_key=c.round_key AND b.product_id=c.source_product_id
       WHERE c.shop_id=$1 AND c.session_id=$2 ORDER BY b.round_key`,
        [shopId, opened.id],
      );
      expect(states.map((row) => [row.state, row.disposition])).toEqual([
        ['restored', 'unused'],
        ['wasted', 'wasted'],
      ]);
      expect(firstRound.ticketId).not.toBe(secondRound.ticketId);
    });
  },
);
