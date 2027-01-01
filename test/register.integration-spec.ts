import { randomUUID } from 'node:crypto';
import { Prisma, PrismaClient } from '@prisma/client';
import { DataSource } from 'typeorm';
import { databaseOptions } from '../src/core/database/database-options';
import { StorageService } from '../src/core/storage/storage.service';
import { RegisterService } from '../src/modules/register/register.service';
import { resetTestDatabase } from './reset-database';
import { testDatabaseUrl } from './test-database';

describe('Register ledger against disposable PostgreSQL', () => {
  const url = testDatabaseUrl();
  const prisma = new PrismaClient({ datasourceUrl: url });
  let db: DataSource;
  let service: RegisterService;
  let shopId: string;
  let cashierId: string;
  let secondCashierId: string;
  let waiterId: string;
  const files = new Map<string, Buffer>();

  beforeAll(async () => {
    db = await new DataSource(
      databaseOptions({ DATABASE_URL: url }),
    ).initialize();
    await resetTestDatabase(db);
    await db.runMigrations();
    shopId = randomUUID();
    cashierId = randomUUID();
    secondCashierId = randomUUID();
    waiterId = randomUUID();
    await db.query(
      'INSERT INTO shops(id,slug,name,owner_name) VALUES($1,$2,$3,$4)',
      [shopId, `register-${shopId}`, 'Register test', 'Test owner'],
    );
    for (const id of [cashierId, secondCashierId]) {
      await db.query(
        "INSERT INTO users(id,email,password_hash,role,shop_id) VALUES($1,$2,'test-hash','shopkeeper',$3)",
        [id, `${id}@register.test`, shopId],
      );
    }
    await db.query(
      "INSERT INTO staff_accounts(id,shop_id,username,display_name,password_hash,created_by) VALUES($1,$2,$3,'Staff waiter','test-hash',$4)",
      [waiterId, shopId, waiterId, cashierId],
    );
    const storage: StorageService = {
      write: (input) =>
        Promise.resolve().then(() => {
          const path = `${input.ownerId}/${randomUUID()}.${input.extension}`;
          files.set(path, input.bytes);
          return path;
        }),
      read: (path) =>
        Promise.resolve().then(() => files.get(path) ?? Buffer.alloc(0)),
      remove: (path) => Promise.resolve().then(() => void files.delete(path)),
    };
    service = new RegisterService(prisma, storage);
  }, 60000);

  afterAll(async () => {
    await prisma.$disconnect();
    if (db?.isInitialized) {
      await resetTestDatabase(db);
      await db.destroy();
    }
  });

  const inTransaction = <T>(
    work: (manager: Prisma.TransactionClient) => Promise<T>,
  ) => prisma.$transaction((manager) => work(manager));

  it('posts POS cash once per source reference inside the caller transaction', async () => {
    const register = await service.createRegister(
      shopId,
      cashierId,
      'Front till',
    );
    const shift = await service.openShift(shopId, cashierId, register.id, {
      openingCashMinor: 5000,
    });
    const input = {
      shopId,
      shiftId: shift.id,
      actorId: cashierId,
      amountMinor: 1299,
      sourceReference: `pos-sale:${randomUUID()}`,
    };
    await inTransaction(async (manager) => {
      await service.recordSaleCash({ manager }, input);
      await service.recordSaleCash({ manager }, input);
    });
    expect(await service.listRegisters(shopId)).toMatchObject([
      { id: register.id, openShift: { expectedCashMinor: 6299 } },
    ]);
    await expect(
      inTransaction((manager) =>
        service.recordSaleCash(
          { manager },
          {
            ...input,
            amountMinor: 1300,
          },
        ),
      ),
    ).rejects.toThrow('different cash movement');
    await expect(
      inTransaction((manager) =>
        service.recordSaleCash(
          { manager },
          {
            ...input,
            actorId: secondCashierId,
            sourceReference: `pos-sale:${randomUUID()}`,
          },
        ),
      ),
    ).rejects.toThrow('belongs to another cashier');
    expect(
      await db.query(
        "SELECT count(*)::int AS count FROM cash_movements WHERE shop_id=$1 AND kind='sale' AND source_reference=$2",
        [shopId, input.sourceReference],
      ),
    ).toEqual([{ count: 1 }]);
    await expect(service.listRegisters(randomUUID())).resolves.toEqual([]);
  });

  it('records independent cashier handover counts and resolves discrepancies', async () => {
    const register = await service.createRegister(
      shopId,
      cashierId,
      'Side till',
    );
    const shift = await service.openShift(shopId, cashierId, register.id, {
      openingCashMinor: 10000,
    });
    const handover = await service.handover(shopId, cashierId, shift.id, {
      countedCashMinor: 9700,
      note: 'Shift change',
    });
    const received = await service.receiveHandover(
      shopId,
      secondCashierId,
      handover.id,
      9600,
    );
    expect(received).toMatchObject({
      discrepancyMinor: -100,
      status: 'review',
    });
    expect(
      (await service.listRegisters(shopId)).find(
        (item) => item.id === register.id,
      ),
    ).toMatchObject({ openShift: { openingCashMinor: 9600 } });
    await expect(
      service.receiveHandover(shopId, cashierId, handover.id, 9700),
    ).rejects.toThrow('no longer awaiting');
    await expect(
      service.reviewReconciliation(
        shopId,
        cashierId,
        'handover',
        handover.id,
        'Count checked against the till',
      ),
    ).resolves.toMatchObject({ status: 'resolved' });
    expect((await service.listReconciliation(shopId)).handovers).toEqual([
      expect.objectContaining({ status: 'resolved', discrepancyMinor: -100 }),
    ]);
  });

  it('applies expense rules and settles waiter balances only after independent verification', async () => {
    const register = await service.createRegister(
      shopId,
      cashierId,
      'Expense till',
    );
    const shift = await service.openShift(shopId, cashierId, register.id, {
      openingCashMinor: 20000,
    });
    const category = await service.createExpenseCategory(shopId, cashierId, {
      name: 'Supplies',
      fundingSource: 'cash',
      approvalRequired: true,
      maxAmountMinor: 5000,
    });
    const expense = await service.createExpense(shopId, cashierId, {
      categoryId: category.id,
      amountMinor: 3000,
      fundingSource: 'cash',
      reason: 'Paper goods',
    });
    await expect(
      service.createExpense(shopId, cashierId, {
        categoryId: category.id,
        amountMinor: 6000,
        fundingSource: 'cash',
        reason: 'Over category limit',
      }),
    ).rejects.toThrow();
    await expect(
      service.reviewExpense(shopId, cashierId, expense.id, {
        decision: 'approve',
        note: 'Self approval attempt',
      }),
    ).rejects.toThrow('own expense');
    await expect(
      service.reviewExpense(shopId, waiterId, expense.id, {
        decision: 'approve',
        note: 'Staff approval attempt',
      }),
    ).rejects.toThrow('Only an owner');
    await service.reviewExpense(shopId, secondCashierId, expense.id, {
      decision: 'approve',
      note: 'Approved',
    });
    await service.payExpense(shopId, cashierId, expense.id, {
      shiftId: shift.id,
    });
    const staffExpense = await service.createExpense(shopId, waiterId, {
      categoryId: (
        await service.createExpenseCategory(shopId, cashierId, {
          name: 'Staff reimbursements',
          fundingSource: 'bank',
          approvalRequired: true,
        })
      ).id,
      amountMinor: 900,
      fundingSource: 'bank',
      reason: 'Staff supplies',
    });
    expect(await service.listExpenses(shopId, waiterId)).toEqual([
      expect.objectContaining({ id: staffExpense.id, submittedBy: waiterId }),
    ]);
    await expect(
      service.uploadExpenseAttachment(shopId, waiterId, expense.id, {
        buffer: Buffer.from('forbidden'),
        mimetype: 'application/pdf',
        originalname: 'receipt.pdf',
        size: 9,
      }),
    ).rejects.toThrow('not found');
    const attachment = await service.uploadExpenseAttachment(
      shopId,
      waiterId,
      staffExpense.id,
      {
        buffer: Buffer.from('receipt'),
        mimetype: 'application/pdf',
        originalname: 'own-receipt.pdf',
        size: 7,
      },
    );
    await expect(
      service.expenseAttachment(
        shopId,
        cashierId,
        staffExpense.id,
        attachment.id,
      ),
    ).resolves.toMatchObject({ bytes: Buffer.from('receipt') });
    await expect(
      service.expenseAttachment(shopId, waiterId, expense.id, attachment.id),
    ).rejects.toThrow('not found');
    expect((await service.listRegisters(shopId))[0].openShift).toMatchObject({
      expectedCashMinor: 17000,
    });

    await inTransaction((manager) =>
      service.recordWaiterCashCollected(
        { manager },
        {
          shopId,
          shiftId: shift.id,
          actorId: cashierId,
          waiterId,
          amountMinor: 4200,
          sourceReference: `waiter-cash:${randomUUID()}`,
        },
      ),
    );
    const receiverRegister = await service.createRegister(
      shopId,
      secondCashierId,
      'Waiter receiving till',
    );
    const receiverShift = await service.openShift(
      shopId,
      secondCashierId,
      receiverRegister.id,
      { openingCashMinor: 0 },
    );
    const handover = await service.createWaiterHandover(
      shopId,
      cashierId,
      waiterId,
      { shiftId: shift.id, declaredAmountMinor: 4200 },
    );
    const verified = await service.verifyWaiterHandover(
      shopId,
      secondCashierId,
      handover.id,
      receiverShift.id,
      4000,
    );
    expect(verified).toMatchObject({
      remainingBalanceMinor: 200,
      discrepancyMinor: -200,
      status: 'review',
    });
    expect(await service.listWaiterBalances(shopId)).toEqual([
      expect.objectContaining({ waiterId, balanceMinor: 200 }),
    ]);
    await expect(
      service.reviewReconciliation(
        shopId,
        cashierId,
        'waiter_handover',
        handover.id,
        'Verified count recorded',
      ),
    ).resolves.toMatchObject({ status: 'resolved' });
  });
});
