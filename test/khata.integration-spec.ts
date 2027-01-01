import { testDatabaseUrl } from './test-database';
import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { DataSource } from 'typeorm';
import { databaseOptions } from '../src/core/database/database-options';
import { KhataService } from '../src/modules/khata/khata.service';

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
});
