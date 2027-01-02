import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { DataSource } from 'typeorm';
import { databaseOptions } from '../src/core/database/database-options';
import { PosRunningBillSettlementBackfill1765800044000 } from '../src/core/database/migrations/1765800044000-pos-running-bill-settlement-backfill';
import { KitchenService } from '../src/modules/kitchen/kitchen.service';
import { KhataService } from '../src/modules/khata/khata.service';
import { StockLedger } from '../src/modules/inventory/stock-ledger';
import { PosRepository } from '../src/modules/pos/pos.repository';
import { PosService } from '../src/modules/pos/pos.service';
import { TableStockService } from '../src/modules/pos/table-stock.service';
import {
  RegisterService,
  RegisterTransactionsService,
} from '../src/modules/register/register.service';

const rawUrl = process.env.POS_RUNNING_BILLS_TEST_DATABASE_URL;
if (!rawUrl) throw new Error('POS_RUNNING_BILLS_TEST_DATABASE_URL is required');
const testUrl = new URL(rawUrl);
if (
  !['localhost', '127.0.0.1', '::1'].includes(testUrl.hostname) ||
  !/^\/food_test_pos_running_[a-f0-9]{8,32}$/.test(testUrl.pathname)
)
  throw new Error(
    'POS running-bill tests require a unique local food_test_pos_running_<hex> database',
  );

describe('POS running bills against disposable PostgreSQL', () => {
  const prisma = new PrismaClient({ datasourceUrl: testUrl.href });
  let db: DataSource;
  let pos: PosService;
  let shopId: string;
  let userId: string;
  let productId: string;
  let registerId: string;
  let shiftId: string;

  beforeAll(async () => {
    db = await new DataSource(
      databaseOptions({ DATABASE_URL: testUrl.href }),
    ).initialize();
    await db.query('DROP SCHEMA public CASCADE');
    await db.query('CREATE SCHEMA public');
    await db.runMigrations();
    shopId = randomUUID();
    userId = randomUUID();
    productId = randomUUID();
    registerId = randomUUID();
    shiftId = randomUUID();
    const categoryId = randomUUID();
    await db.query(
      `INSERT INTO shops(id,slug,name,owner_name,status,business_model_id)
       SELECT $1,$2,'Running bill test','Owner','approved',id FROM shop_models WHERE key='kiryana'`,
      [shopId, `running-${shopId.slice(0, 8)}`],
    );
    await db.query(
      "INSERT INTO users(id,email,password_hash,role,shop_id) VALUES($1,$2,'integration','shopkeeper',$3)",
      [userId, `running-${userId}@integration.invalid`, shopId],
    );
    await db.query(
      "INSERT INTO categories(id,shop_id,name) VALUES($1,$2,'Takeaway')",
      [categoryId, shopId],
    );
    await db.query(
      "INSERT INTO products(id,shop_id,category_id,name,price_minor,prep_time_minutes) VALUES($1,$2,$3,'Takeaway meal',1000,5)",
      [productId, shopId, categoryId],
    );
    await db.query(
      `INSERT INTO inventory_items(shop_id,product_id,barcode,plu,unit,kind,minimum,quick_quantities,
        online_enabled,pos_enabled,pos_price_minor,cost_mode) VALUES($1,$2,$3,$4,'piece','finished',1,'{1}',true,true,1000,'automatic')`,
      [
        shopId,
        productId,
        `RB${productId.slice(0, 8)}`,
        productId
          .replace(/[^0-9]/g, '')
          .padEnd(12, '0')
          .slice(0, 12),
      ],
    );
    await db.query(
      'INSERT INTO cash_registers(id,shop_id,name,created_by) VALUES($1,$2,$3,$4)',
      [registerId, shopId, 'Takeaway register', userId],
    );
    await db.query(
      'INSERT INTO cashier_shifts(id,shop_id,register_id,cashier_id,opening_cash_minor) VALUES($1,$2,$3,$4,5000)',
      [shiftId, shopId, registerId, userId],
    );
    await db.query(
      "INSERT INTO kitchen_payment_policies(shop_id,order_type,timing,advance_percent,updated_by) VALUES($1,'pos','after_service',0,$2)",
      [shopId, userId],
    );
    await db.query(
      "INSERT INTO stock_movements(shop_id,product_id,kind,quantity_delta,value_delta_minor,reference,actor_id) VALUES($1,$2,'opening',10,5000,'running-opening',$3)",
      [shopId, productId, userId],
    );
    const stock = new StockLedger();
    const registerService = new RegisterService(prisma, {} as never);
    const registers = new RegisterTransactionsService(registerService);
    const khata = new KhataService(prisma);
    const kitchen = new KitchenService(
      prisma,
      { publish: jest.fn() } as never,
      new TableStockService(stock),
      registers,
      khata,
    );
    pos = new PosService(
      prisma,
      new PosRepository(prisma),
      stock,
      khata,
      registerService,
      kitchen,
      {} as never,
      {
        kitchenEnabled: jest.fn().mockResolvedValue(true),
        isEnabled: jest.fn().mockResolvedValue(true),
      } as never,
    );
  });

  afterAll(async () => {
    await prisma.$disconnect();
    if (db?.isInitialized) await db.destroy();
  });

  it('prepares once, records deposits and partial settlements, then recognizes one sale without a second stock movement', async () => {
    const created = await pos.createRunningBill(
      shopId,
      userId,
      `running-${randomUUID()}`,
      {
        lines: [{ productId, quantity: 2 }],
        tenders: [{ method: 'cash', amountMinor: 500 }],
      },
    );
    expect(created.sale).toMatchObject({
      status: 'running',
      paidMinor: 500,
      outstandingMinor: 1500,
      settledAt: null,
    });
    const saleId = created.sale.id;
    const stockAtPreparation = await prisma.$queryRaw<
      Array<{ on_hand: bigint; movement_count: bigint }>
    >`
      SELECT i.on_hand,
        (SELECT count(*) FROM stock_movements m WHERE m.shop_id=i.shop_id
          AND m.product_id=i.product_id AND m.reference=${`pos:${saleId}:sale`}) AS movement_count
      FROM inventory_items i WHERE i.shop_id=${shopId}::uuid AND i.product_id=${productId}::uuid
    `;
    expect(stockAtPreparation[0]).toEqual({
      on_hand: 8n,
      movement_count: 1n,
    });
    const ticketsBefore = await prisma.$queryRaw<Array<{ count: bigint }>>`
      SELECT count(*) AS count FROM kitchen_tickets
      WHERE shop_id=${shopId}::uuid AND source_type='pos' AND source_id=${saleId}::uuid
    `;
    expect(ticketsBefore[0].count).toBe(1n);

    const partial = await pos.settleRunningBill(
      shopId,
      userId,
      saleId,
      `settle-${randomUUID()}`,
      { tenders: [{ method: 'online', amountMinor: 500 }] },
    );
    expect(partial.sale).toMatchObject({
      status: 'running',
      paidMinor: 1000,
      outstandingMinor: 1000,
      settledAt: null,
    });
    const completed = await pos.settleRunningBill(
      shopId,
      userId,
      saleId,
      `settle-${randomUUID()}`,
      { tenders: [{ method: 'cash', amountMinor: 1000 }] },
    );
    expect(completed.sale).toMatchObject({
      status: 'completed',
      paidMinor: 2000,
      outstandingMinor: 0,
    });
    expect(completed.sale.settledAt).toEqual(expect.any(String));
    const settledAt = completed.sale.settledAt;
    const finalState = await prisma.$queryRaw<
      Array<{
        on_hand: bigint;
        movement_count: bigint;
        ticket_count: bigint;
        cash_count: bigint;
      }>
    >`
      SELECT i.on_hand,
        (SELECT count(*) FROM stock_movements m WHERE m.shop_id=i.shop_id
          AND m.product_id=i.product_id AND m.reference=${`pos:${saleId}:sale`}) AS movement_count,
        (SELECT count(*) FROM kitchen_tickets t WHERE t.shop_id=i.shop_id
          AND t.source_type='pos' AND t.source_id=${saleId}::uuid) AS ticket_count,
        (SELECT count(*) FROM cash_movements c WHERE c.shop_id=i.shop_id
          AND c.kind='sale' AND c.source_reference LIKE ${`pos-sale:${saleId}:tender:%`}) AS cash_count
      FROM inventory_items i WHERE i.shop_id=${shopId}::uuid AND i.product_id=${productId}::uuid
    `;
    expect(finalState[0]).toEqual({
      on_hand: 8n,
      movement_count: 1n,
      ticket_count: 1n,
      cash_count: 2n,
    });
    const [saleLine] = await prisma.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM sale_lines WHERE shop_id=${shopId}::uuid
        AND sale_id=${saleId}::uuid ORDER BY id LIMIT 1
    `;
    await pos.returnSale(
      shopId,
      userId,
      saleId,
      {
        lines: [{ saleLineId: saleLine.id, quantity: 1, restock: true }],
        reason: 'One meal returned after settlement',
        refundMethod: 'online',
      },
      `return-${randomUUID()}`,
    );
    expect((await pos.getSale(shopId, saleId)).sale.settledAt).toBe(settledAt);
    const [latestPayment] = await prisma.$queryRaw<Array<{ settled_at: Date }>>`
      SELECT max(created_at) AS settled_at FROM sale_tenders
      WHERE shop_id=${shopId}::uuid AND sale_id=${saleId}::uuid
        AND kind IN ('payment','credit','credit_adjustment','exchange_credit')
    `;
    await prisma.$executeRaw`
      UPDATE sales SET settled_at=NULL WHERE shop_id=${shopId}::uuid AND id=${saleId}::uuid
    `;
    const runner = db.createQueryRunner();
    await runner.connect();
    await new PosRunningBillSettlementBackfill1765800044000().up(runner);
    await runner.release();
    expect((await pos.getSale(shopId, saleId)).sale.settledAt).toBe(
      latestPayment.settled_at.toISOString(),
    );
  });

  it('cancels unused prepared stock by exact restoration and makes cancellation idempotent', async () => {
    const [stockBefore] = await prisma.$queryRaw<Array<{ on_hand: bigint }>>`
      SELECT on_hand FROM inventory_items
      WHERE shop_id=${shopId}::uuid AND product_id=${productId}::uuid
    `;
    const bill = await pos.createRunningBill(
      shopId,
      userId,
      `running-${randomUUID()}`,
      {
        lines: [{ productId, quantity: 2 }],
        tenders: [{ method: 'cash', amountMinor: 500 }],
      },
    );
    const key = `cancel-${randomUUID()}`;
    const input = {
      reason: 'Meal was not handed over',
      disposition: 'unused' as const,
      refundMethod: 'cash' as const,
    };
    const first = await pos.cancelRunningBill(
      shopId,
      userId,
      bill.sale.id,
      key,
      input,
    );
    const retry = await pos.cancelRunningBill(
      shopId,
      userId,
      bill.sale.id,
      key,
      input,
    );
    expect(retry).toEqual(first);
    expect(first).toMatchObject({ status: 'cancelled', refundedMinor: 500 });
    const stock = await prisma.$queryRaw<Array<{ on_hand: bigint }>>`
      SELECT on_hand FROM inventory_items
      WHERE shop_id=${shopId}::uuid AND product_id=${productId}::uuid
    `;
    expect(stock[0].on_hand).toBe(stockBefore.on_hand);
    const returns = await prisma.$queryRaw<
      Array<{ quantity: bigint; value_delta_minor: bigint }>
    >`
      SELECT quantity_delta AS quantity,value_delta_minor FROM stock_movements
      WHERE shop_id=${shopId}::uuid AND reference LIKE ${`pos:${bill.sale.id}:running-cancel:%`}
    `;
    expect(returns).toEqual([{ quantity: 2n, value_delta_minor: 1000n }]);
    const cashRefunds = await prisma.$queryRaw<Array<{ count: bigint }>>`
      SELECT count(*) AS count FROM cash_movements
      WHERE shop_id=${shopId}::uuid AND kind='refund'
        AND source_reference LIKE ${`pos-running-cancel:%`}
    `;
    expect(cashRefunds[0].count).toBe(1n);
  });

  it('records wasted preparation cost without restoring stock a second time', async () => {
    const [stockBefore] = await prisma.$queryRaw<Array<{ on_hand: bigint }>>`
      SELECT on_hand FROM inventory_items
      WHERE shop_id=${shopId}::uuid AND product_id=${productId}::uuid
    `;
    const bill = await pos.createRunningBill(
      shopId,
      userId,
      `running-${randomUUID()}`,
      { lines: [{ productId, quantity: 2 }] },
    );
    await pos.cancelRunningBill(
      shopId,
      userId,
      bill.sale.id,
      `cancel-${randomUUID()}`,
      { reason: 'Prepared items spoiled', disposition: 'wasted' },
    );
    const [state] = await prisma.$queryRaw<
      Array<{ on_hand: bigint; waste: bigint; restore_count: bigint }>
    >`
      SELECT i.on_hand,c.wasted_cost_minor AS waste,
        (SELECT count(*) FROM stock_movements m WHERE m.shop_id=i.shop_id
          AND m.reference LIKE ${`pos:${bill.sale.id}:running-cancel:%`}) AS restore_count
      FROM inventory_items i JOIN pos_running_bill_cancellations c
        ON c.shop_id=i.shop_id AND c.sale_id=${bill.sale.id}::uuid
      WHERE i.shop_id=${shopId}::uuid AND i.product_id=${productId}::uuid
    `;
    expect(state).toEqual({
      on_hand: stockBefore.on_hand - 2n,
      waste: 1000n,
      restore_count: 0n,
    });
  });
});
