import { testDatabaseUrl } from './test-database';
import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { DataSource } from 'typeorm';
import { databaseOptions } from '../src/core/database/database-options';
import { TableCancellationRequests1765800033000 } from '../src/core/database/migrations/1765800033000-table-cancellation-requests';
import { TableItemServing1765800039000 } from '../src/core/database/migrations/1765800039000-table-item-serving';
import { TableDeposits1765800037000 } from '../src/core/database/migrations/1765800037000-table-deposits';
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
          quantity: 40,
          totalMinor: 12000,
          reference: `kitchen-open:${productId}`,
        }),
      );
    }, 60000);

    afterAll(async () => {
      await prisma.$disconnect();
      if (db?.isInitialized) await db.destroy();
    });

    it('enforces the staff cap, requires owner below-cost reason, and reconciles adjustment after cancellation', async () => {
      const staffId = randomUUID();
      await db.query(
        "INSERT INTO staff_accounts(id,shop_id,username,display_name,password_hash,created_by) VALUES($1,$2,$3,'Kitchen waiter','integration-only',$4)",
        [staffId, shopId, `waiter-${staffId}`, actorId],
      );
      await db.query(
        'INSERT INTO pos_settings(shop_id,staff_discount_percent) VALUES($1,10) ON CONFLICT(shop_id) DO UPDATE SET staff_discount_percent=10',
        [shopId],
      );
      const area = await service.createArea(shopId, actorId, {
        name: `Adjustment room ${randomUUID()}`,
        sortOrder: 0,
      });
      const table = await service.createTable(shopId, actorId, {
        areaId: String(area.id),
        name: `A-${randomUUID().slice(0, 6)}`,
        seats: 4,
      });
      const opened = await service.openTable(
        shopId,
        String(table.id),
        actorId,
        { guestCount: 2 },
      );
      await service.assignWaiter(shopId, String(opened.id), actorId, {
        waiterUserId: staffId,
      });
      await service.addSessionItems(shopId, String(opened.id), actorId, {
        idempotencyKey: `adjust-staff-${randomUUID()}`,
        items: [{ productId, quantity: 1 }],
      });
      await expect(
        service.setTableAdjustment(shopId, String(opened.id), staffId, {
          discountMinor: 101,
          roundingMinor: 0,
        }),
      ).rejects.toMatchObject({
        response: { code: 'DISCOUNT_OWNER_REQUIRED' },
      });
      await expect(
        service.setTableAdjustment(shopId, String(opened.id), actorId, {
          discountMinor: 800,
          roundingMinor: 0,
        }),
      ).rejects.toMatchObject({
        response: { code: 'OWNER_APPROVAL_REQUIRED' },
      });
      await service.setTableAdjustment(shopId, String(opened.id), actorId, {
        discountMinor: 800,
        roundingMinor: 0,
        belowCostApprovalReason: 'Approved for integration regression',
      });
      const billItem = await db.query<Array<{ id: string }>>(
        'SELECT id FROM table_bill_items WHERE shop_id=$1 AND session_id=$2',
        [shopId, opened.id],
      );
      await service.cancelTableItem(
        shopId,
        String(opened.id),
        String(billItem[0].id),
        actorId,
        { disposition: 'unused', reason: 'Integration cancellation' },
      );
      await expect(
        service.provisionalBill(shopId, String(opened.id)),
      ).resolves.toMatchObject({
        subtotalMinor: 0,
        discountMinor: 0,
        totalMinor: 0,
      });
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
      if (!round.ticketId)
        throw new Error('Expected the table round to dispatch');
      const replay = await service.addSessionItems(
        shopId,
        String(opened.id),
        actorId,
        {
          idempotencyKey: 'kitchen-integration-round-01',
          items: [{ productId, quantity: 1 }],
        },
      );
      expect(replay.ticketId).toBe(round.ticketId);
      expect(
        (await service.session(shopId, String(opened.id))).items,
      ).toHaveLength(1);
      await service.updateTicketState(shopId, round.ticketId, actorId, {
        state: 'preparing',
      });
      await service.updateTicketState(shopId, round.ticketId, actorId, {
        state: 'ready',
      });
      const readySession = await service.session(shopId, String(opened.id));
      const served = await service.serveTableItem(
        shopId,
        String(opened.id),
        String(readySession.items[0].id),
        actorId,
      );
      expect(served.alreadyServed).toBe(false);
      const servedSession = await service.session(shopId, String(opened.id));
      expect(servedSession.items[0].servedAt).toBeTruthy();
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
      expect(
        shares.reduce((sum, share) => sum + Number(share.totalMinor), 0),
      ).toBe(1000);
      expect(shares.map((share) => share.totalMinor)).toEqual([500, 500]);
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
    it('transfers open tables and merges unpaid sessions without changing the bill total', async () => {
      const area = await service.createArea(shopId, actorId, {
        name: 'Transfer room',
        sortOrder: 4,
      });
      const sourceTable = await service.createTable(shopId, actorId, {
        areaId: String(area.id),
        name: 'X-1',
        seats: 2,
      });
      const targetTable = await service.createTable(shopId, actorId, {
        areaId: String(area.id),
        name: 'X-2',
        seats: 2,
      });
      const extraTable = await service.createTable(shopId, actorId, {
        areaId: String(area.id),
        name: 'X-3',
        seats: 2,
      });
      const source = await service.openTable(
        shopId,
        String(sourceTable.id),
        actorId,
        { guestCount: 1 },
      );
      const transferred = await service.transferTable(
        shopId,
        String(source.id),
        actorId,
        { targetTableId: String(targetTable.id) },
      );
      expect(transferred.tableId).toBe(targetTable.id);
      const extra = await service.openTable(
        shopId,
        String(extraTable.id),
        actorId,
        { guestCount: 1 },
      );
      await service.mergeTables(shopId, String(extra.id), actorId, {
        targetSessionId: String(source.id),
      });
      await expect(
        service.session(shopId, String(extra.id)),
      ).resolves.toMatchObject({ state: 'merged' });
      await expect(
        service.session(shopId, String(source.id)),
      ).resolves.toMatchObject({ tableId: targetTable.id, totalMinor: 0 });
    });
    it('reconciles rounding across equal shares and locks settled table edits', async () => {
      const area = await service.createArea(shopId, actorId, {
        name: 'Split acceptance room',
        sortOrder: 5,
      });
      const [sourceTable, targetTable, freeTable] = await Promise.all(
        ['S-1', 'S-2', 'S-3'].map((name) =>
          service.createTable(shopId, actorId, {
            areaId: String(area.id),
            name,
            seats: 4,
          }),
        ),
      );
      const source = await service.openTable(
        shopId,
        String(sourceTable.id),
        actorId,
        { guestCount: 2 },
      );
      const target = await service.openTable(
        shopId,
        String(targetTable.id),
        actorId,
        { guestCount: 1 },
      );
      await service.addSessionItems(shopId, String(source.id), actorId, {
        idempotencyKey: 'split-acceptance-round-01',
        items: [{ productId, quantity: 1 }],
      });
      const bill = await service.setTableAdjustment(
        shopId,
        String(source.id),
        actorId,
        { discountMinor: 1, roundingMinor: -1 },
      );
      expect(bill).toMatchObject({
        subtotalMinor: 1000,
        discountMinor: 1,
        roundingMinor: -1,
        totalMinor: 998,
        dueMinor: 998,
      });
      expect(bill.items).toHaveLength(1);
      const shares = await service.createSplits(
        shopId,
        String(source.id),
        actorId,
        {
          method: 'equal',
          shares: [
            { label: 'A', amountMinor: 0 },
            { label: 'B', amountMinor: 0 },
            { label: 'C', amountMinor: 0 },
          ],
        },
      );
      expect(shares.map((share) => share.totalMinor)).toEqual([333, 333, 332]);
      expect(shares.reduce((sum, share) => sum + share.totalMinor, 0)).toBe(
        998,
      );
      await expect(
        service.setTableAdjustment(shopId, String(source.id), actorId, {
          discountMinor: 0,
          roundingMinor: 0,
        }),
      ).rejects.toThrow('Bill adjustments are locked after splitting');
      await expect(
        service.transferTable(shopId, String(source.id), actorId, {
          targetTableId: String(freeTable.id),
        }),
      ).rejects.toThrow('A bill with shares cannot be moved or merged');
      await expect(
        service.mergeTables(shopId, String(source.id), actorId, {
          targetSessionId: String(target.id),
        }),
      ).rejects.toThrow('A bill with shares cannot be moved or merged');

      const payment = await service.recordSharePayment(
        shopId,
        String(source.id),
        shares[0].id,
        actorId,
        {
          idempotencyKey: 'split-acceptance-payment-01',
          method: 'qr',
          amountMinor: 333,
        },
      );
      const paymentId =
        'id' in payment ? String(payment.id) : String(payment.paymentId);
      await service.confirmSharePayment(
        shopId,
        paymentId,
        actorId,
        { status: 'confirmed' },
        String(source.id),
        shares[0].id,
      );
      await expect(
        service.recordSharePayment(
          shopId,
          String(source.id),
          shares[0].id,
          actorId,
          {
            idempotencyKey: 'split-acceptance-locked-retry',
            method: 'qr',
            amountMinor: 1,
          },
        ),
      ).rejects.toThrow('Paid share is locked');
      await expect(
        service.closeTable(shopId, String(source.id), actorId),
      ).rejects.toThrow(
        'Every bill share must be paid before the table is released',
      );
      for (const share of shares.slice(1)) {
        const pending = await service.recordSharePayment(
          shopId,
          String(source.id),
          share.id,
          actorId,
          {
            idempotencyKey: `split-acceptance-payment-${share.label}`,
            method: 'qr',
            amountMinor: share.totalMinor,
          },
        );
        const id =
          'id' in pending ? String(pending.id) : String(pending.paymentId);
        await service.confirmSharePayment(
          shopId,
          id,
          actorId,
          { status: 'confirmed' },
          String(source.id),
          share.id,
        );
      }
      const closed = await service.closeTable(
        shopId,
        String(source.id),
        actorId,
      );
      expect(closed.saleId).toBeTruthy();
      await expect(
        service.session(shopId, String(source.id)),
      ).resolves.toMatchObject({
        state: 'closed',
      });
      await expect(service.tables(shopId)).resolves.toEqual(
        expect.arrayContaining([
          expect.objectContaining({ id: sourceTable.id, sessionId: null }),
        ]),
      );
    });
    it('returns scoped item allocations for by-item table shares', async () => {
      const area = await service.createArea(shopId, actorId, {
        name: `Receipt room ${randomUUID()}`,
        sortOrder: 8,
      });
      const table = await service.createTable(shopId, actorId, {
        areaId: String(area.id),
        name: `R-${randomUUID().slice(0, 6)}`,
        seats: 4,
      });
      const opened = await service.openTable(
        shopId,
        String(table.id),
        actorId,
        { guestCount: 2 },
      );
      await service.addSessionItems(shopId, String(opened.id), actorId, {
        idempotencyKey: `share-items-${randomUUID()}`,
        items: [{ productId, quantity: 1 }],
      });
      const bill = await service.provisionalBill(
        shopId,
        String(opened.id),
      );
      const itemId = String(bill.items[0].id);
      const shares = await service.createSplits(
        shopId,
        String(opened.id),
        actorId,
        {
          method: 'by_item',
          shares: [
            { label: 'Guest A', amountMinor: 0, items: [{ billItemId: itemId, quantity: 0.5 }] },
            { label: 'Guest B', amountMinor: 0, items: [{ billItemId: itemId, quantity: 0.5 }] },
          ],
        },
      );
      const session = await service.session(shopId, String(opened.id));
      expect(session.shares).toEqual(
        shares.map((share) =>
          expect.objectContaining({
            id: share.id,
            items: [
              expect.objectContaining({
                billItemId: itemId,
                quantity: 0.5,
                allocatedMinor: 500,
              }),
            ],
          }),
        ),
      );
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
      const baselineStock = await db.query<Array<{ on_hand: string }>>(
        'SELECT on_hand::text FROM inventory_items WHERE shop_id=$1 AND product_id=$2',
        [shopId, productId],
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
      expect(Number(firstStock[0].on_hand)).toBe(
        Number(baselineStock[0].on_hand),
      );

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
    it('limits staff table reads and waiter actions to assigned sessions', async () => {
      const waiterId = randomUUID();
      const otherWaiterId = randomUUID();
      await db.query(
        'INSERT INTO staff_accounts(id,shop_id,username,display_name,password_hash,created_by) VALUES($1,$2,$3,$4,$5,$6),($7,$2,$8,$9,$5,$6)',
        [
          waiterId,
          shopId,
          `waiter-${waiterId}`,
          'Assigned waiter',
          'integration-only',
          actorId,
          otherWaiterId,
          `waiter-${otherWaiterId}`,
          'Other waiter',
        ],
      );
      const area = await service.createArea(shopId, actorId, {
        name: 'Waiter scope room',
        sortOrder: 2,
      });
      const table = await service.createTable(shopId, actorId, {
        areaId: String(area.id),
        name: 'W-1',
        seats: 2,
      });
      const opened = await service.openTable(
        shopId,
        String(table.id),
        actorId,
        {
          guestCount: 2,
          waiterUserId: waiterId,
        },
      );
      const emptyTable = await service.createTable(shopId, actorId, {
        areaId: String(area.id),
        name: 'W-2',
        seats: 2,
      });
      const tableRows = await service.tables(shopId);
      expect(() => JSON.stringify(tableRows)).not.toThrow();
      const jsonTableRows: Array<Record<string, unknown>> = JSON.parse(
        JSON.stringify(tableRows),
      ) as Array<Record<string, unknown>>;
      expect(jsonTableRows).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ id: table.id, waiterUserId: waiterId }),
          expect.objectContaining({
            id: emptyTable.id,
            totalMinor: 0,
            paidMinor: 0,
          }),
        ]),
      );

      await expect(
        service.session(shopId, String(opened.id), waiterId),
      ).resolves.toMatchObject({ waiterUserId: waiterId });
      await expect(
        service.session(shopId, String(opened.id), otherWaiterId),
      ).rejects.toThrow('This table is assigned to another waiter');
      await expect(
        service.requestBill(shopId, String(opened.id), waiterId),
      ).resolves.toMatchObject({ id: opened.id });
      await expect(
        service.requestBill(shopId, String(opened.id), otherWaiterId),
      ).rejects.toThrow('This table is assigned to another waiter');
    });
    it('keeps waiter cancellation requests pending without stock changes until owner review', async () => {
      const waiterId = randomUUID();
      await db.query(
        'INSERT INTO staff_accounts(id,shop_id,username,display_name,password_hash,created_by) VALUES($1,$2,$3,$4,$5,$6)',
        [
          waiterId,
          shopId,
          `cancel-${waiterId}`,
          'Cancel waiter',
          'integration-only',
          actorId,
        ],
      );
      await prisma.$transaction((tx) =>
        stock.post(tx, {
          shopId,
          productId,
          actorId,
          kind: 'adjustment',
          quantity: 1,
          totalMinor: 300,
          reference: `kitchen-cancel-request:${randomUUID()}`,
          reason: 'Integration test stock',
        }),
      );
      const area = await service.createArea(shopId, actorId, {
        name: 'Cancellation request room',
        sortOrder: 3,
      });
      const table = await service.createTable(shopId, actorId, {
        areaId: String(area.id),
        name: 'R-1',
        seats: 2,
      });
      const opened = await service.openTable(
        shopId,
        String(table.id),
        actorId,
        {
          guestCount: 1,
          waiterUserId: waiterId,
        },
      );
      await service.addSessionItems(shopId, String(opened.id), waiterId, {
        idempotencyKey: 'waiter-cancel-request-round',
        items: [{ productId, quantity: 1 }],
      });
      const current = await service.session(
        shopId,
        String(opened.id),
        waiterId,
      );
      const itemId = String(current.items[0].id);
      await expect(
        service.cancelTableItem(shopId, String(opened.id), itemId, waiterId, {
          reason: 'Waiter cannot bypass review',
          disposition: 'unused',
        }),
      ).rejects.toThrow(
        'Waiters must request item cancellation for owner review',
      );
      const before = await db.query<Array<{ on_hand: number }>>(
        'SELECT on_hand::int AS on_hand FROM inventory_items WHERE shop_id=$1 AND product_id=$2',
        [shopId, productId],
      );
      const cancellation = await service.requestTableItemCancellation(
        shopId,
        String(opened.id),
        itemId,
        waiterId,
        { reason: 'Guest changed their mind' },
      );
      const during = await db.query<Array<{ on_hand: number }>>(
        'SELECT on_hand::int AS on_hand FROM inventory_items WHERE shop_id=$1 AND product_id=$2',
        [shopId, productId],
      );
      expect(during[0].on_hand).toBe(before[0].on_hand);
      expect(cancellation).toMatchObject({
        status: 'pending',
        billItemId: itemId,
      });
      await service.reviewTableItemCancellation(
        shopId,
        String(cancellation.id),
        actorId,
        {
          status: 'approved',
          disposition: 'unused',
        },
      );
      const after = await db.query<Array<{ on_hand: number }>>(
        'SELECT on_hand::int AS on_hand FROM inventory_items WHERE shop_id=$1 AND product_id=$2',
        [shopId, productId],
      );
      expect(after[0].on_hand).toBe(before[0].on_hand + 1);
    });
    it('rolls the cancellation-request migration back and forward cleanly', async () => {
      const queryRunner = db.createQueryRunner();
      await queryRunner.connect();
      const migration = new TableCancellationRequests1765800033000();
      await migration.down(queryRunner);
      const rolledBack: unknown = await db.query(
        `SELECT to_regclass('table_cancellation_requests')::text AS requests_table,
          (SELECT conname FROM pg_constraint WHERE conname='table_bill_items_id_shop_unique') AS scoped_key`,
      );
      expect(rolledBack).toEqual([{ requests_table: null, scoped_key: null }]);
      await migration.up(queryRunner);
      const rolledForward: unknown = await db.query(
        `SELECT to_regclass('table_cancellation_requests')::text AS requests_table,
          (SELECT conname FROM pg_constraint WHERE conname='table_bill_items_id_shop_unique') AS scoped_key`,
      );
      expect(rolledForward).toEqual([
        {
          requests_table: 'table_cancellation_requests',
          scoped_key: 'table_bill_items_id_shop_unique',
        },
      ]);
      await queryRunner.release();
    });
    it('rolls the serving migration back and forward without removing cancellation requests', async () => {
      const queryRunner = db.createQueryRunner();
      await queryRunner.connect();
      const migration = new TableItemServing1765800039000();
      await migration.down(queryRunner);
      const rolledBack: unknown = await db.query(
        `SELECT EXISTS(SELECT 1 FROM information_schema.columns WHERE table_name='table_bill_items' AND column_name='served_at') AS served_column,
          to_regclass('table_cancellation_requests')::text AS requests_table`,
      );
      expect(rolledBack).toEqual([
        { served_column: false, requests_table: 'table_cancellation_requests' },
      ]);
      await migration.up(queryRunner);
      const rolledForward: unknown = await db.query(
        `SELECT EXISTS(SELECT 1 FROM information_schema.columns WHERE table_name='table_bill_items' AND column_name='served_at') AS served_column,
          to_regclass('table_cancellation_requests')::text AS requests_table`,
      );
      expect(rolledForward).toEqual([
        { served_column: true, requests_table: 'table_cancellation_requests' },
      ]);
      await queryRunner.release();
    });
    it('holds stock before deposit, wastes one reserved round, then dispatches the remaining round once', async () => {
      await service.updateSettings(shopId, actorId, {
        policies: [
          { orderType: 'online', timing: 'after_service' },
          { orderType: 'pos', timing: 'before_preparation' },
        ],
      });
      const area = await service.createArea(shopId, actorId, {
        name: 'Deposit gated room',
        sortOrder: 9,
      });
      const table = await service.createTable(shopId, actorId, {
        areaId: String(area.id),
        name: 'D-1',
        seats: 2,
      });
      const opened = await service.openTable(
        shopId,
        String(table.id),
        actorId,
        {
          guestCount: 2,
        },
      );
      const first = await service.addSessionItems(
        shopId,
        String(opened.id),
        actorId,
        {
          idempotencyKey: 'deposit-reserved-round-01',
          items: [{ productId, quantity: 1 }],
        },
      );
      const second = await service.addSessionItems(
        shopId,
        String(opened.id),
        actorId,
        {
          idempotencyKey: 'deposit-reserved-round-02',
          items: [{ productId, quantity: 1 }],
        },
      );
      expect(first).toMatchObject({
        state: 'awaiting_deposit',
        ticketId: null,
      });
      expect(second).toMatchObject({
        state: 'awaiting_deposit',
        ticketId: null,
      });
      const reservedBefore: unknown = await db.query(
        'SELECT round_key,state FROM table_stock_components WHERE shop_id=$1 AND session_id=$2 ORDER BY round_key',
        [shopId, opened.id],
      );
      expect(reservedBefore).toEqual([
        { round_key: 'deposit-reserved-round-01', state: 'reserved' },
        { round_key: 'deposit-reserved-round-02', state: 'reserved' },
      ]);
      const beforeCancel = await service.session(shopId, String(opened.id));
      const firstItem = beforeCancel.items.find(
        (item) => item.roundKey === 'deposit-reserved-round-01',
      );
      if (!firstItem)
        throw new Error('First reserved round item was not found');
      await service.cancelTableItem(
        shopId,
        String(opened.id),
        String(firstItem.id),
        actorId,
        { reason: 'Spilled before preparation', disposition: 'wasted' },
      );
      const afterCancel = await service.session(shopId, String(opened.id));
      expect(afterCancel.totalMinor).toBe(1000);
      const deposit = await service.recordTableDeposit(
        shopId,
        String(opened.id),
        actorId,
        {
          idempotencyKey: 'deposit-gated-confirmation-01',
          method: 'qr',
          amountMinor: 1000,
        },
      );
      expect(deposit.status).toBe('pending');
      await service.confirmTableDeposit(
        shopId,
        String(opened.id),
        deposit.id,
        actorId,
        'confirmed',
      );
      const afterDispatch: unknown = await db.query(
        'SELECT round_key,state FROM table_stock_components WHERE shop_id=$1 AND session_id=$2 ORDER BY round_key',
        [shopId, opened.id],
      );
      expect(afterDispatch).toEqual([
        { round_key: 'deposit-reserved-round-01', state: 'wasted' },
        { round_key: 'deposit-reserved-round-02', state: 'consumed' },
      ]);
      const dispatched: unknown = await db.query(
        'SELECT count(*)::int AS count FROM table_item_rounds WHERE shop_id=$1 AND session_id=$2',
        [shopId, opened.id],
      );
      expect(dispatched).toEqual([{ count: 1 }]);
      const retry = await service.addSessionItems(
        shopId,
        String(opened.id),
        actorId,
        {
          idempotencyKey: 'deposit-reserved-round-02',
          items: [{ productId, quantity: 1 }],
        },
      );
      expect(retry.ticketId).toBeTruthy();
      const stillOneTicket: unknown = await db.query(
        'SELECT count(*)::int AS count FROM table_item_rounds WHERE shop_id=$1 AND session_id=$2',
        [shopId, opened.id],
      );
      expect(stillOneTicket).toEqual([{ count: 1 }]);
      const prepaidShares = await service.createSplits(
        shopId,
        String(opened.id),
        actorId,
        {
          method: 'equal',
          shares: [
            { label: 'Deposit guest A', amountMinor: 0 },
            { label: 'Deposit guest B', amountMinor: 0 },
          ],
        },
      );
      expect(prepaidShares.map((share) => share.paidMinor)).toEqual([500, 500]);
      expect(prepaidShares.every((share) => Boolean(share.lockedAt))).toBe(
        true,
      );
      const depositAllocation: unknown = await db.query(
        'SELECT sum(amount_minor)::int AS amount FROM table_deposit_allocations WHERE shop_id=$1 AND session_id=$2',
        [shopId, opened.id],
      );
      expect(depositAllocation).toEqual([{ amount: 1000 }]);
      const cashierTable = await service.createTable(shopId, actorId, {
        areaId: String(area.id),
        name: 'D-2',
        seats: 2,
      });
      const cashierSession = await service.openTable(
        shopId,
        String(cashierTable.id),
        actorId,
        { guestCount: 1 },
      );
      const cashierRound = await service.addSessionItems(
        shopId,
        String(cashierSession.id),
        actorId,
        {
          idempotencyKey: 'deposit-cashier-round-01',
          items: [{ productId, quantity: 1 }],
        },
      );
      expect(cashierRound.state).toBe('awaiting_deposit');
      const cashierRegister = await register.createRegister(
        shopId,
        actorId,
        'Deposit cashier till',
      );
      const cashierShift = await register.openShift(
        shopId,
        actorId,
        cashierRegister.id,
        { openingCashMinor: 100 },
      );
      const cashDepositInput = {
        idempotencyKey: 'deposit-cashier-01',
        method: 'cash' as const,
        amountMinor: 1000,
        shiftId: cashierShift.id,
      };
      const cashDeposit = await service.recordTableDeposit(
        shopId,
        String(cashierSession.id),
        actorId,
        cashDepositInput,
      );
      await service.recordTableDeposit(
        shopId,
        String(cashierSession.id),
        actorId,
        cashDepositInput,
      );
      const cashierCustody: unknown = await db.query(
        'SELECT register_entry_id IS NOT NULL AS register_entry,waiter_movement_id IS NULL AS no_waiter_movement FROM table_deposits WHERE shop_id=$1 AND id=$2',
        [shopId, cashDeposit.id],
      );
      expect(cashierCustody).toEqual([
        { register_entry: true, no_waiter_movement: true },
      ]);
      const cashierMovementCount: unknown = await db.query(
        'SELECT count(*)::int AS count FROM cash_movements WHERE shop_id=$1 AND source_reference=$2',
        [
          shopId,
          `table-deposit:${String(cashierSession.id)}:deposit-cashier-01`,
        ],
      );
      expect(cashierMovementCount).toEqual([{ count: 1 }]);
    });
    it('rolls the table deposit migration down and forward independently', async () => {
      const queryRunner = db.createQueryRunner();
      await queryRunner.connect();
      const migration = new TableDeposits1765800037000();
      await migration.down(queryRunner);
      const rolledBack: unknown = await db.query(
        `SELECT to_regclass('table_deposits')::text AS deposits,
          to_regclass('table_pending_rounds')::text AS pending_rounds`,
      );
      expect(rolledBack).toEqual([{ deposits: null, pending_rounds: null }]);
      await migration.up(queryRunner);
      const rolledForward: unknown = await db.query(
        `SELECT to_regclass('table_deposits')::text AS deposits,
          to_regclass('table_pending_rounds')::text AS pending_rounds`,
      );
      expect(rolledForward).toEqual([
        { deposits: 'table_deposits', pending_rounds: 'table_pending_rounds' },
      ]);
      await queryRunner.release();
    });
  },
);
