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
    await expect(
      service.receiveHandover(shopId, cashierId, handover.id, 9700),
    ).rejects.toThrow('independent count');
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

  it('posts an owner deposit as one separate drawer movement', async () => {
    const register = await service.createRegister(
      shopId,
      cashierId,
      'Deposit till',
    );
    const shift = await service.openShift(shopId, cashierId, register.id, {
      openingCashMinor: 1000,
    });
    const sourceReference = `owner-deposit:${randomUUID()}`;
    const input = {
      shopId,
      shiftId: shift.id,
      actorId: cashierId,
      amountMinor: 5000,
      sourceReference,
    };
    await inTransaction((manager) =>
      service.recordCashReceived(
        { manager },
        { ...input, kind: 'owner_deposit' },
      ),
    );
    await inTransaction((manager) =>
      service.recordCashReceived(
        { manager },
        { ...input, kind: 'owner_deposit' },
      ),
    );
    const movements: Array<{ kind: string; amount_minor: string }> =
      await db.query(
        `SELECT kind,amount_minor FROM cash_movements
       WHERE shop_id=$1 AND source_reference=$2`,
        [shopId, sourceReference],
      );
    expect(movements).toEqual([
      { kind: 'owner_deposit', amount_minor: '5000' },
    ]);
    expect(
      (await service.listRegisters(shopId)).find(
        (item) => item.id === register.id,
      )?.openShift,
    ).toMatchObject({ expectedCashMinor: 6000 });
  });

  it('records pre-sale table deposits and refunds once without a sale reference', async () => {
    const register = await service.createRegister(
      shopId,
      cashierId,
      'Table deposit till',
    );
    const shift = await service.openShift(shopId, cashierId, register.id, {
      openingCashMinor: 0,
    });
    const areaId = randomUUID();
    const tableId = randomUUID();
    const sessionId = randomUUID();
    await db.query(
      'INSERT INTO dining_areas(id,shop_id,name) VALUES($1,$2,$3)',
      [areaId, shopId, 'Deposit area'],
    );
    await db.query(
      'INSERT INTO dining_tables(id,shop_id,area_id,name,seats) VALUES($1,$2,$3,$4,4)',
      [tableId, shopId, areaId, 'Deposit table'],
    );
    await db.query(
      `INSERT INTO table_sessions(id,shop_id,table_id,token,guest_count)
       VALUES($1,$2,$3,$4,2)`,
      [sessionId, shopId, tableId, `deposit-${sessionId}`],
    );
    const deposit = {
      tx: undefined as unknown as Prisma.TransactionClient,
      shopId,
      sessionId,
      actorId: cashierId,
      amountMinor: 5000,
      shiftId: shift.id,
      idempotencyKey: 'pre-sale-1',
    };
    const depositResult = await inTransaction((tx) =>
      service.recordTableDepositInTransaction({ ...deposit, tx }),
    );
    const retryResult = await inTransaction((tx) =>
      service.recordTableDepositInTransaction({ ...deposit, tx }),
    );
    expect(retryResult).toEqual(depositResult);
    expect(depositResult.registerEntryId).toBeTruthy();
    const sourceReference = `table-deposit:${sessionId}:pre-sale-1`;
    const refundInput = {
      shopId,
      sessionId,
      actorId: cashierId,
      shiftId: shift.id,
      depositReference: sourceReference,
      amountMinor: 2000,
      idempotencyKey: 'refund-1',
    };
    const refund = await inTransaction((tx) =>
      service.recordTableDepositRefundInTransaction({ ...refundInput, tx }),
    );
    const refundRetry = await inTransaction((tx) =>
      service.recordTableDepositRefundInTransaction({ ...refundInput, tx }),
    );
    expect(refundRetry).toEqual(refund);
    const secondRegister = await service.createRegister(
      shopId,
      secondCashierId,
      'Waiter deposit refund till',
    );
    const secondShift = await service.openShift(
      shopId,
      secondCashierId,
      secondRegister.id,
      { openingCashMinor: 0 },
    );
    const otherCashierRetry = await inTransaction((tx) =>
      service.recordTableDepositRefundInTransaction({
        ...refundInput,
        tx,
        actorId: secondCashierId,
        shiftId: secondShift.id,
      }),
    );
    expect(otherCashierRetry.registerEntryId).toBe(refund.registerEntryId);
    await expect(
      inTransaction((tx) =>
        service.recordTableDepositRefundInTransaction({
          ...refundInput,
          tx,
          actorId: secondCashierId,
          shiftId: secondShift.id,
          amountMinor: 3100,
          idempotencyKey: 'refund-too-much',
        }),
      ),
    ).rejects.toThrow('exceeds the unrefunded amount');
    expect(
      (await service.listRegisters(shopId)).find(
        (item) => item.id === register.id,
      )?.openShift,
    ).toMatchObject({ expectedCashMinor: 3000 });
    const movements: Array<{ kind: string; source_reference: string }> =
      await db.query(
        `SELECT kind,source_reference FROM cash_movements
       WHERE shop_id=$1 AND shift_id=$2 ORDER BY created_at,id`,
        [shopId, shift.id],
      );
    expect(movements).toEqual([
      {
        kind: 'owner_deposit',
        source_reference: sourceReference,
      },
      {
        kind: 'refund',
        source_reference: `table-deposit-refund:${sourceReference}:refund-1`,
      },
    ]);

    const waiterSessionId = randomUUID();
    const waiterTableId = randomUUID();
    await db.query(
      'INSERT INTO dining_tables(id,shop_id,area_id,name,seats) VALUES($1,$2,$3,$4,4)',
      [waiterTableId, shopId, areaId, 'Waiter deposit table'],
    );
    await db.query(
      `INSERT INTO table_sessions(id,shop_id,table_id,token,guest_count,waiter_actor_id)
       VALUES($1,$2,$3,$4,2,$5)`,
      [
        waiterSessionId,
        shopId,
        waiterTableId,
        `waiter-deposit-${waiterSessionId}`,
        waiterId,
      ],
    );
    const waiterDepositInput = {
      shopId,
      sessionId: waiterSessionId,
      actorId: waiterId,
      amountMinor: 4000,
      shiftId: shift.id,
      idempotencyKey: 'waiter-held-1',
      waiterId,
    };
    const waiterDeposit = await inTransaction((tx) =>
      service.recordTableDepositInTransaction({ ...waiterDepositInput, tx }),
    );
    expect(waiterDeposit).toMatchObject({ registerEntryId: null });
    expect(waiterDeposit.waiterMovementId).toBeTruthy();
    await expect(
      inTransaction((tx) =>
        service.recordTableDepositInTransaction({
          ...waiterDepositInput,
          tx,
          waiterId: secondCashierId,
          idempotencyKey: 'wrong-waiter',
        }),
      ),
    ).rejects.toThrow('assigned waiter');
    await inTransaction((tx) =>
      service.recordTableDepositInTransaction({ ...waiterDepositInput, tx }),
    );
    const waiterRefundInput = {
      shopId,
      sessionId: waiterSessionId,
      actorId: secondCashierId,
      shiftId: secondShift.id,
      depositReference: `table-deposit:${waiterSessionId}:waiter-held-1`,
      amountMinor: 1500,
      idempotencyKey: 'waiter-refund-1',
    };
    await inTransaction((tx) =>
      service.recordTableDepositRefundInTransaction({
        ...waiterRefundInput,
        tx,
      }),
    );
    await expect(
      inTransaction((tx) =>
        service.recordTableDepositRefundInTransaction({
          ...waiterRefundInput,
          tx,
          amountMinor: 2600,
          idempotencyKey: 'waiter-refund-too-much',
        }),
      ),
    ).rejects.toThrow('exceeds the unrefunded amount');
    expect(await service.listWaiterBalances(shopId)).toEqual([
      expect.objectContaining({ waiterId, balanceMinor: 2500 }),
    ]);
    expect(
      (await service.listRegisters(shopId)).find(
        (item) => item.id === secondRegister.id,
      )?.openShift,
    ).toMatchObject({ expectedCashMinor: 0 });
  });

  it('recovers a rejected paid expense before resolving its outflow', async () => {
    const register = await service.createRegister(
      shopId,
      cashierId,
      'Recovery till',
    );
    const shift = await service.openShift(shopId, cashierId, register.id, {
      openingCashMinor: 10000,
    });
    const category = await service.createExpenseCategory(shopId, cashierId, {
      name: 'Emergency recovery',
      fundingSource: 'cash',
      approvalRequired: true,
    });
    const expense = await service.createExpense(shopId, cashierId, {
      categoryId: category.id,
      amountMinor: 3000,
      fundingSource: 'cash',
      shiftId: shift.id,
      emergencyException: true,
      paidImmediately: true,
      reason: 'Urgent shop repair',
    });
    expect(expense.status).toBe('pending_approval');
    expect(
      (await service.listRegisters(shopId)).find(
        (item) => item.id === register.id,
      )?.openShift,
    ).toMatchObject({ expectedCashMinor: 7000 });
    await service.reviewExpense(shopId, secondCashierId, expense.id, {
      decision: 'reject',
      note: 'Receipt did not support the emergency spend',
    });
    await expect(
      service.recoverExpense(shopId, cashierId, expense.id, {
        shiftId: shift.id,
        amountMinor: 1000,
        note: 'First recovery',
      }),
    ).resolves.toMatchObject({
      recoveredAmountMinor: 1000,
      remainingAmountMinor: 2000,
      status: 'recovery_required',
    });
    await expect(
      service.recoverExpense(shopId, cashierId, expense.id, {
        shiftId: shift.id,
        amountMinor: 2000,
        note: 'Final recovery',
      }),
    ).resolves.toMatchObject({
      recoveredAmountMinor: 3000,
      remainingAmountMinor: 0,
      status: 'resolved',
    });
    expect(
      (await service.listRegisters(shopId)).find(
        (item) => item.id === register.id,
      )?.openShift,
    ).toMatchObject({ expectedCashMinor: 10000 });
    const recoveredMovements: Array<{ count: number; amount: string }> =
      await db.query(
        `SELECT count(*)::int AS count,coalesce(sum(amount_minor),0)::text AS amount
       FROM cash_movements WHERE shop_id=$1 AND kind='expense_recovery'`,
        [shopId],
      );
    expect(recoveredMovements[0]).toEqual({ count: 2, amount: '3000' });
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
    expect(
      (await service.listRegisters(shopId)).find(
        (item) => item.id === register.id,
      )?.openShift,
    ).toMatchObject({ expectedCashMinor: 17000 });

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
      remainingBalanceMinor: 2700,
      discrepancyMinor: -200,
      status: 'review',
    });
    expect(
      (await service.listWaiterBalances(shopId)).filter(
        (item) => item.waiterId === waiterId,
      ),
    ).toEqual([expect.objectContaining({ waiterId, balanceMinor: 2700 })]);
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
