import { testDatabaseUrl } from './test-database';
import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { DataSource } from 'typeorm';
import { databaseOptions } from '../src/core/database/database-options';
import { KhataService } from '../src/modules/khata/khata.service';
import { PosRepository } from '../src/modules/pos/pos.repository';
import { PosService } from '../src/modules/pos/pos.service';
import { StockLedger } from '../src/modules/inventory/stock-ledger';
import { RegisterService } from '../src/modules/register/register.service';

function disposableKhataUrl(): string | undefined {
  const raw = process.env.KHATA_TEST_DATABASE_URL;
  if (!raw)
    return process.env.TEST_DATABASE_URL ? testDatabaseUrl() : undefined;
  const url = new URL(raw);
  if (
    !['postgres:', 'postgresql:'].includes(url.protocol) ||
    !['localhost', '127.0.0.1', '::1'].includes(url.hostname) ||
    !/^\/food_test_khata_[a-f0-9]{8,32}$/.test(url.pathname)
  ) {
    throw new Error(
      'KHATA_TEST_DATABASE_URL must target a unique local food_test_khata_<hex> database',
    );
  }
  return url.href;
}

const url = disposableKhataUrl();
const describeLocalPostgres = url ? describe : describe.skip;

describeLocalPostgres('Customer Khata against disposable PostgreSQL', () => {
  const prisma = new PrismaClient({ datasourceUrl: url! });
  const service = new KhataService(prisma);
  let db: DataSource;
  const shopId = randomUUID();
  const actorId = randomUUID();

  beforeAll(async () => {
    db = await new DataSource(
      databaseOptions({ DATABASE_URL: url! }),
    ).initialize();
    await db.query('DROP SCHEMA public CASCADE');
    await db.query('CREATE SCHEMA public');
    await db.runMigrations();
    await db.query(
      "INSERT INTO shops(id,slug,name,owner_name,status) VALUES($1,$2,'Khata integration','Owner','approved')",
      [shopId, `khata-${shopId.slice(0, 8)}`],
    );
    await db.query(
      "INSERT INTO users(id,email,password_hash,role,shop_id) VALUES($1,$2,'integration-only','shopkeeper',$3)",
      [actorId, `khata-${actorId}@integration.invalid`, shopId],
    );
  });

  afterAll(async () => {
    await prisma.$disconnect();
    if (db?.isInitialized) await db.destroy();
  });

  it('records opening balance, advance, credit approval, collection, return and approved merge with provenance', async () => {
    const debtor = await service.createCustomer(
      shopId,
      {
        name: 'Khata debtor',
        phone: '+923001234567',
        creditLimitMinor: 300,
      },
      actorId,
    );
    const target = await service.createCustomer(
      shopId,
      {
        name: 'Khata target',
        phone: '+923001234568',
        creditLimitMinor: 5000,
      },
      actorId,
    );
    await service.openingBalance(
      shopId,
      debtor.id,
      {
        side: 'credit',
        amountMinor: 50,
        reason: 'verified opening advance',
      },
      actorId,
    );

    const sale = await service.recordCreditSale({
      shopId,
      customerId: debtor.id,
      invoiceRef: `khata-sale-${randomUUID()}`,
      items: [{ name: 'test item', quantity: 2, netMinor: 300 }],
      totalMinor: 300,
      collectedMinor: 0,
      actorId,
      applyAdvance: true,
    });
    expect(sale).toMatchObject({
      advanceAppliedMinor: 50,
      amountDueMinor: 250,
    });

    const approvalInput = {
      invoiceRef: `khata-approved-${randomUUID()}`,
      totalMinor: 200,
      collectedMinor: 0,
      items: [{ name: 'approved item', quantity: 1, netMinor: 200 }],
      applyAdvance: true,
    };
    const approval = await service.requestCreditApproval(
      shopId,
      debtor.id,
      approvalInput,
      'integration approval',
      actorId,
    );
    await service.decideCreditApproval(
      shopId,
      approval.id,
      true,
      actorId,
      'approved',
    );
    const approvedSale = await service.recordCreditSale({
      shopId,
      customerId: debtor.id,
      ...approvalInput,
      actorId,
      creditApprovalId: approval.id,
    });
    expect(approvedSale.amountDueMinor).toBe(200);
    await expect(
      service.recordCreditSale({
        shopId,
        customerId: debtor.id,
        ...approvalInput,
        actorId,
        creditApprovalId: approval.id,
      }),
    ).rejects.toThrow();

    const collection = await service.collect(
      shopId,
      debtor.id,
      400,
      undefined,
      undefined,
      'integration collection',
      actorId,
    );
    expect(collection.balance).toMatchObject({
      outstandingMinor: 50,
      advanceMinor: 0,
    });

    const invoice = await service.getInvoice(shopId, sale.invoiceId);
    expect(invoice.dueMinor).toBe(0);
    const itemRows = await prisma.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM khata_invoice_items WHERE shop_id=${shopId}::uuid AND invoice_id=${sale.invoiceId}::uuid`;
    const returned = await service.returnInvoice(
      shopId,
      sale.invoiceId,
      [
        {
          invoiceItemId: itemRows[0].id,
          quantity: 1,
          disposition: 'resellable',
        },
      ],
      'integration return',
      actorId,
    );
    expect(returned.refundMinor).toBe(150);

    const merge = await service.requestMerge(
      shopId,
      debtor.id,
      target.id,
      'verified matching identity',
      actorId,
    );
    await service.decideMerge(shopId, merge.id, true, actorId, 'merged');
    const moved = await service.statement(shopId, debtor.id);
    expect(moved.canonicalCustomerId).toBe(target.id);
    expect(
      moved.entries.some((row) => String(row.sourceCustomerId) === debtor.id),
    ).toBe(true);
  });

  it('keeps advances when opted out and applies them by default on later credit sales', async () => {
    const customer = await service.createCustomer(
      shopId,
      {
        name: 'Advance opt-out customer',
        phone: '+923001234574',
        creditLimitMinor: 500,
      },
      actorId,
    );
    await service.openingBalance(
      shopId,
      customer.id,
      { side: 'credit', amountMinor: 200, reason: 'opening advance' },
      actorId,
    );
    const saleInput = {
      shopId,
      customerId: customer.id,
      items: [{ name: 'Advance test item', quantity: 1, netMinor: 300 }],
      totalMinor: 300,
      collectedMinor: 100,
      actorId,
    };
    const optedOut = await service.recordCreditSale({
      ...saleInput,
      invoiceRef: `opt-out-${randomUUID()}`,
      applyAdvance: false,
    });
    expect(optedOut).toMatchObject({
      creditAmountMinor: 200,
      amountDueMinor: 200,
      advanceAppliedMinor: 0,
      advanceMinor: 200,
    });
    const defaulted = await service.recordCreditSale({
      ...saleInput,
      invoiceRef: `default-advance-${randomUUID()}`,
    });
    expect(defaulted).toMatchObject({
      creditAmountMinor: 200,
      amountDueMinor: 0,
      advanceAppliedMinor: 200,
      advanceMinor: 0,
    });
    expect(
      (await service.getInvoice(shopId, optedOut.invoiceId)).dueMinor,
    ).toBe(200);
    expect(
      (await service.getInvoice(shopId, defaulted.invoiceId)).dueMinor,
    ).toBe(0);
  });

  it('applies Khata returns to the originating invoice debt before creating an advance', async () => {
    const customer = await service.createCustomer(
      shopId,
      {
        name: 'Return debt priority customer',
        phone: '+923001234575',
        creditLimitMinor: 1000,
      },
      actorId,
    );
    const sale = await service.recordCreditSale({
      shopId,
      customerId: customer.id,
      invoiceRef: `return-priority-${randomUUID()}`,
      items: [{ name: 'Returnable item', quantity: 2, netMinor: 200 }],
      totalMinor: 200,
      collectedMinor: 50,
      actorId,
    });
    const [item] = await prisma.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM khata_invoice_items
      WHERE shop_id=${shopId}::uuid AND invoice_id=${sale.invoiceId}::uuid
    `;
    const firstReturn = await service.returnInvoice(
      shopId,
      sale.invoiceId,
      [{ invoiceItemId: item.id, quantity: 1, disposition: 'resellable' }],
      'partial return while invoice has debt',
      actorId,
    );
    expect(firstReturn).toMatchObject({
      refundMinor: 100,
      amountAgainstDebtMinor: 100,
      advanceCreatedMinor: 0,
      balance: { outstandingMinor: 50, advanceMinor: 0 },
    });
    const finalReturn = await service.returnInvoice(
      shopId,
      sale.invoiceId,
      [{ invoiceItemId: item.id, quantity: 1, disposition: 'resellable' }],
      'final return clears invoice debt first',
      actorId,
    );
    expect(finalReturn).toMatchObject({
      refundMinor: 100,
      amountAgainstDebtMinor: 50,
      advanceCreatedMinor: 50,
      balance: { outstandingMinor: 0, advanceMinor: 50 },
    });
  });

  it('records multiple POS tenders once and allocates only the unpaid remainder to Khata', async () => {
    const customer = await service.createCustomer(
      shopId,
      {
        name: 'Multi-tender Khata customer',
        phone: '+923001234576',
        creditLimitMinor: 5000,
      },
      actorId,
    );
    const categoryId = randomUUID();
    const productId = randomUUID();
    const registerId = randomUUID();
    const shiftId = randomUUID();
    await db.query(
      "INSERT INTO categories(id,shop_id,name) VALUES($1,$2,'Khata integration')",
      [categoryId, shopId],
    );
    await db.query(
      "INSERT INTO products(id,shop_id,category_id,name,price_minor,prep_time_minutes) VALUES($1,$2,$3,'Multi-tender item',1000,1)",
      [productId, shopId, categoryId],
    );
    await db.query(
      `INSERT INTO inventory_items(shop_id,product_id,barcode,plu,unit,kind,minimum,
        online_enabled,pos_enabled,pos_price_minor,cost_mode)
       VALUES($1,$2,$3,'99123','piece','finished',1,true,true,1000,'automatic')`,
      [shopId, productId, `khata-${productId}`],
    );
    await db.query(
      "INSERT INTO stock_movements(shop_id,product_id,kind,quantity_delta,value_delta_minor,reference,actor_id) VALUES($1,$2,'opening',5,2500,$3,$4)",
      [shopId, productId, `khata-multi-opening-${randomUUID()}`, actorId],
    );
    await db.query(
      'INSERT INTO cash_registers(id,shop_id,name,created_by) VALUES($1,$2,$3,$4)',
      [registerId, shopId, 'Khata integration register', actorId],
    );
    await db.query(
      'INSERT INTO cashier_shifts(id,shop_id,register_id,cashier_id,opening_cash_minor) VALUES($1,$2,$3,$4,5000)',
      [shiftId, shopId, registerId, actorId],
    );
    const register = new RegisterService(prisma, {} as never);
    const pos = new PosService(
      prisma,
      new PosRepository(prisma),
      new StockLedger(),
      service,
      register,
      {} as never,
      {} as never,
      {
        isEnabled: jest.fn().mockResolvedValue(true),
        kitchenEnabled: jest.fn().mockResolvedValue(false),
      } as never,
    );
    const sale = await pos.checkoutImmediate(
      shopId,
      actorId,
      `multi-tender-${randomUUID()}`,
      {
        khataCustomerId: customer.id,
        lines: [{ productId, quantity: 2 }],
        tenders: [
          { method: 'cash', amountMinor: 500 },
          { method: 'online', amountMinor: 300 },
        ],
      },
    );
    expect(sale.sale).toMatchObject({ paidMinor: 800, outstandingMinor: 1200 });
    const account = await service.getCustomer(shopId, customer.id);
    expect(account.invoices).toEqual([
      expect.objectContaining({ reference: sale.sale.id, dueMinor: 1200 }),
    ]);
    const tenders = await prisma.$queryRaw<
      Array<{ method: string; amount_minor: bigint }>
    >`
      SELECT method,amount_minor FROM sale_tenders
      WHERE shop_id=${shopId}::uuid AND sale_id=${sale.sale.id}::uuid
        AND kind='payment' ORDER BY method
    `;
    expect(tenders).toEqual([
      { method: 'cash', amount_minor: 500n },
      { method: 'online', amount_minor: 300n },
    ]);
    const creditTenders = await prisma.$queryRaw<Array<{ count: bigint }>>`
      SELECT count(*) AS count FROM sale_tenders
      WHERE shop_id=${shopId}::uuid AND sale_id=${sale.sale.id}::uuid
        AND kind='credit'
    `;
    expect(creditTenders[0].count).toBe(1n);
  });

  it('supports owner PIN approval and replaces an approval after the invoice snapshot changes', async () => {
    const customer = await service.createCustomer(
      shopId,
      {
        name: 'PIN approval customer',
        phone: '+923001234569',
        creditLimitMinor: 100,
      },
      actorId,
    );
    await service.setOwnerPin(shopId, '482761', undefined, actorId);
    expect(await service.ownerPinStatus(shopId)).toEqual({ configured: true });

    const invoiceRef = `pin-sale-${randomUUID()}`;
    const initial = {
      invoiceRef,
      totalMinor: 200,
      collectedMinor: 0,
      items: [{ name: 'PIN item', quantity: 1, netMinor: 200 }],
    };
    const first = await service.requestCreditApproval(
      shopId,
      customer.id,
      initial,
      'PIN integration request',
      actorId,
      'staff',
    );
    await service.approveCreditWithOwnerPin(
      shopId,
      first.id,
      '482761',
      actorId,
    );
    expect(await service.getCreditApproval(shopId, first.id)).toMatchObject({
      status: 'approved',
      decisionMethod: 'owner_pin',
    });
    const approvalRows = await prisma.$queryRaw<
      Array<{
        reason: string;
        credit_amount_minor: bigint;
        over_limit_minor: bigint;
        approved_by: string;
        decision_method: string;
        approved_at: Date;
      }>
    >`
      SELECT reason, credit_amount_minor, over_limit_minor, approved_by,
        decision_method, approved_at FROM khata_credit_approvals
      WHERE shop_id=${shopId}::uuid AND id=${first.id}::uuid
    `;
    expect(approvalRows[0]).toMatchObject({
      reason: 'PIN integration request',
      credit_amount_minor: 200n,
      over_limit_minor: 100n,
      approved_by: actorId,
      decision_method: 'owner_pin',
    });
    expect(approvalRows[0].approved_at).toBeInstanceOf(Date);
    const approvalAudit = await prisma.$queryRaw<
      Array<{ action: string; after: { creditAmountMinor?: number } | null }>
    >`
      SELECT action, after FROM audit_logs
      WHERE shop_id=${shopId}::uuid AND entity_type='khata_credit_approval'
        AND entity_id=${first.id}::uuid ORDER BY created_at, id
    `;
    expect(approvalAudit.map((row) => row.action)).toEqual([
      'requested',
      'approved',
    ]);
    expect(approvalAudit[0].after).toMatchObject({ creditAmountMinor: 200 });

    const changed = {
      ...initial,
      totalMinor: 250,
      items: [{ name: 'PIN item updated', quantity: 1, netMinor: 250 }],
    };
    const replacement = await service.requestCreditApproval(
      shopId,
      customer.id,
      changed,
      'Changed invoice snapshot',
      actorId,
      'staff',
    );
    expect(replacement.id).not.toBe(first.id);
    expect(replacement.status).toBe('pending');
    expect(await service.getCreditApproval(shopId, first.id)).toMatchObject({
      status: 'expired',
      invalidationReason: 'bill_changed',
    });
    await service.openingBalance(
      shopId,
      customer.id,
      { side: 'debit', amountMinor: 1, reason: 'ledger invalidation' },
      actorId,
    );
    expect(
      await service.getCreditApproval(shopId, replacement.id),
    ).toMatchObject({
      status: 'expired',
      invalidationReason: 'opening_balance_changed',
    });
    const reapproved = await service.requestCreditApproval(
      shopId,
      customer.id,
      changed,
      'Reapproval after ledger change',
      actorId,
      'staff',
    );
    expect(reapproved.id).not.toBe(replacement.id);
    expect(reapproved.status).toBe('pending');
    await prisma.$executeRaw`
      UPDATE khata_credit_approvals SET expires_at = now() - interval '1 minute'
      WHERE id = ${reapproved.id}::uuid AND shop_id = ${shopId}::uuid
    `;
    expect(
      await service.getCreditApproval(shopId, reapproved.id),
    ).toMatchObject({
      status: 'expired',
      invalidationReason: 'business_day_ended',
    });
  });

  it('mirrors Khata invoice collections to the linked POS sale and blocks direct Khata returns', async () => {
    const customer = await service.createCustomer(
      shopId,
      {
        name: 'POS linked customer',
        phone: '+923001234570',
        creditLimitMinor: 5000,
      },
      actorId,
    );
    const saleId = randomUUID();
    await db.query(
      `INSERT INTO sales (id, shop_id, sale_number, channel, status, subtotal_minor, total_minor, outstanding_minor, opened_by)
       VALUES ($1,$2,991,'pos','completed',600,600,600,$3)`,
      [saleId, shopId, actorId],
    );
    const invoice = await service.recordCreditSale({
      shopId,
      customerId: customer.id,
      invoiceRef: saleId,
      items: [{ name: 'POS linked item', quantity: 1, netMinor: 600 }],
      totalMinor: 600,
      collectedMinor: 0,
      actorId,
    });
    await service.collect(
      shopId,
      customer.id,
      250,
      [invoice.invoiceId],
      false,
      'POS linked collection',
      actorId,
      'online',
    );
    const sales = (await db.query(
      'SELECT paid_minor, outstanding_minor FROM sales WHERE id=$1 AND shop_id=$2',
      [saleId, shopId],
    )) as unknown as Array<{
      paid_minor: string;
      outstanding_minor: string;
    }>;
    expect(sales[0]).toMatchObject({
      paid_minor: '250',
      outstanding_minor: '350',
    });
    const tenders = (await db.query(
      `SELECT kind, method, amount_minor FROM sale_tenders
       WHERE shop_id=$1 AND sale_id=$2 AND kind='collection'`,
      [shopId, saleId],
    )) as unknown as Array<{
      kind: string;
      method: string;
      amount_minor: string;
    }>;
    expect(tenders).toEqual([
      { kind: 'collection', method: 'online', amount_minor: '250' },
    ]);
    await expect(
      service.returnInvoice(
        shopId,
        invoice.invoiceId,
        [],
        'Must use POS return',
        actorId,
      ),
    ).rejects.toThrow(
      'POS invoices must be returned from the POS sale workflow',
    );
  });

  it('requires a verified matching online identity before linking a profile', async () => {
    const profile = await service.createCustomer(
      shopId,
      {
        name: 'Linkable customer',
        phone: '+923001234571',
        creditLimitMinor: 0,
      },
      actorId,
    );
    const onlineCustomerId = randomUUID();
    await db.query(
      'INSERT INTO customers(id, shop_id, name, phone_e164) VALUES($1,$2,$3,$4)',
      [onlineCustomerId, shopId, 'Verified customer', '+923001234571'],
    );
    await expect(
      service.linkOnlineCustomer(shopId, profile.id, onlineCustomerId, actorId),
    ).rejects.toThrow('verified active session and matching phone');
    await db.query(
      `INSERT INTO customer_sessions(shop_id, customer_id, expires_at)
       VALUES($1,$2,now() + interval '1 hour')`,
      [shopId, onlineCustomerId],
    );
    await expect(
      service.linkOnlineCustomer(shopId, profile.id, onlineCustomerId, actorId),
    ).resolves.toEqual({ id: profile.id, onlineCustomerId });
  });

  it('confirms selected-invoice excess before routing it to other debt and advance', async () => {
    const customer = await service.createCustomer(
      shopId,
      {
        name: 'Selected allocation customer',
        phone: '+923001234572',
        creditLimitMinor: 5000,
      },
      actorId,
    );
    const createInvoice = (invoiceRef: string) =>
      service.recordCreditSale({
        shopId,
        customerId: customer.id,
        invoiceRef,
        items: [{ name: invoiceRef, quantity: 1, netMinor: 100 }],
        totalMinor: 100,
        collectedMinor: 0,
        actorId,
      });
    const older = await createInvoice(`older-${randomUUID()}`);
    const selected = await createInvoice(`selected-${randomUUID()}`);
    await expect(
      service.collect(
        shopId,
        customer.id,
        250,
        [selected.invoiceId],
        false,
        'selected excess confirmation',
        actorId,
      ),
    ).rejects.toThrow(
      'Confirm how selected-invoice excess should be allocated',
    );
    const collection = await service.collect(
      shopId,
      customer.id,
      250,
      [selected.invoiceId],
      true,
      'selected excess confirmed',
      actorId,
    );
    expect(collection.allocations).toEqual([
      { invoiceId: selected.invoiceId, amountMinor: 100 },
      { invoiceId: older.invoiceId, amountMinor: 100 },
    ]);
    expect(collection.advanceCreatedMinor).toBe(50);
    expect(collection.balance).toMatchObject({
      outstandingMinor: 0,
      advanceMinor: 50,
    });
    const statement = await service.statement(shopId, customer.id);
    expect(statement.entries.some((entry) => entry.kind === 'collection')).toBe(
      true,
    );
    const report = await service.outstandingReport(shopId);
    expect(
      report.customers.find((row) => row.id === customer.id),
    ).toMatchObject({ advanceMinor: 50, outstandingMinor: 0 });
  });

  it('uses the configured Karachi cutoff and keeps credit approval independent of POS reservation expiry', async () => {
    await db.query('UPDATE shops SET cutoff_minutes=0 WHERE id=$1', [shopId]);
    const customer = await service.createCustomer(
      shopId,
      {
        name: 'Cutoff approval customer',
        phone: '+923001234573',
        creditLimitMinor: 50,
      },
      actorId,
    );
    const saleId = randomUUID();
    await db.query(
      `INSERT INTO sales (id, shop_id, sale_number, channel, status, subtotal_minor, total_minor, outstanding_minor, held_until, reservation_active, opened_by)
       VALUES ($1,$2,992,'pos','held',100,100,0,now() - interval '1 minute',true,$3)`,
      [saleId, shopId, actorId],
    );
    const approval = await service.requestCreditApproval(
      shopId,
      customer.id,
      {
        invoiceRef: saleId,
        totalMinor: 100,
        collectedMinor: 0,
        items: [{ name: 'Reserved item', quantity: 1, netMinor: 100 }],
      },
      'cutoff and reservation independence',
      actorId,
    );
    const now = new Date();
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Karachi',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(now);
    const part = (type: string) =>
      Number(parts.find((entry) => entry.type === type)?.value);
    const expectedCutoff = new Date(
      Date.UTC(part('year'), part('month') - 1, part('day') + 1, -5),
    );
    expect(new Date(approval.expiresAt).getTime()).toBe(
      expectedCutoff.getTime(),
    );

    const pos = new PosService(
      prisma,
      new PosRepository(prisma),
      {} as never,
      service,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
    await pos.releaseExpiredReservations(shopId);
    const sales = (await db.query(
      'SELECT status, reservation_active FROM sales WHERE id=$1 AND shop_id=$2',
      [saleId, shopId],
    )) as unknown as Array<{ status: string; reservation_active: boolean }>;
    expect(sales[0]).toEqual({ status: 'held', reservation_active: false });
    expect(await service.getCreditApproval(shopId, approval.id)).toMatchObject({
      status: 'pending',
    });
  });
});
