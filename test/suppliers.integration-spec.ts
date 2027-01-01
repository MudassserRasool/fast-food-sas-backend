import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { DataSource } from 'typeorm';
import { databaseOptions } from '../src/core/database/database-options';
import { StockLedger } from '../src/modules/inventory/stock-ledger';
import { SupplierService } from '../src/modules/suppliers/supplier.service';
import { resetTestDatabase } from './reset-database';
import { testDatabaseUrl } from './test-database';

describe('Supplier flows against disposable PostgreSQL', () => {
  const url = testDatabaseUrl();
  const prisma = new PrismaClient({ datasourceUrl: url });
  const service = new SupplierService(prisma, new StockLedger());
  const db = new DataSource(databaseOptions({ DATABASE_URL: url }));
  const shopId = randomUUID();
  const otherShopId = randomUUID();
  const actorId = randomUUID();
  const categoryId = randomUUID();
  const productId = randomUUID();

  beforeAll(async () => {
    await db.initialize();
    await resetTestDatabase(db);
    await db.runMigrations();
    await db.query(
      `INSERT INTO shops(id,slug,name,owner_name,status)
       VALUES ($1,'supplier-integration-shop','Supplier shop','Owner','approved'),
              ($2,'supplier-integration-other','Other shop','Owner','approved')`,
      [shopId, otherShopId],
    );
    await db.query(
      "INSERT INTO users(id,email,password_hash,role,shop_id) VALUES($1,'supplier-owner@fixture.invalid','test','shopkeeper',$2)",
      [actorId, shopId],
    );
    await db.query(
      "INSERT INTO categories(id,shop_id,name) VALUES($1,$2,'Supplier fixture')",
      [categoryId, shopId],
    );
    await db.query(
      `INSERT INTO products(id,shop_id,category_id,name,price_minor,prep_time_minutes)
       VALUES($1,$2,$3,'Supplier fixture product',100,0)`,
      [productId, shopId, categoryId],
    );
    await db.query(
      `INSERT INTO inventory_items(shop_id,product_id,barcode,plu,unit,kind,online_enabled,pos_enabled,pos_price_minor,cost_mode)
       VALUES($1,$2,'SUPPLIER-FIXTURE','9281','piece','finished',true,true,100,'automatic')`,
      [shopId, productId],
    );
  });

  afterAll(async () => {
    await prisma.$disconnect();
    if (db.isInitialized) {
      await resetTestDatabase(db);
      await db.destroy();
    }
  });

  it('receives purchases, applies credits and payments, and settles partial supplier returns', async () => {
    const supplier = await service.create(shopId, actorId, {
      name: 'Fixture supplier',
      openingBalanceMinor: -500,
    });
    const firstPurchase = await service.createPurchase(
      shopId,
      actorId,
      supplier.id,
      {
        reference: 'SUP-INV-001',
        lines: [{ productId, quantity: 100, totalMinor: 10000 }],
      },
    );
    expect(firstPurchase).toMatchObject({
      totalMinor: 10000,
      appliedCreditMinor: 500,
      balanceMinor: 9500,
    });

    const firstPayment = await service.recordPayment(
      shopId,
      actorId,
      supplier.id,
      { amountMinor: 6000, reference: 'SUP-PAY-001' },
    );
    expect(firstPayment.allocations).toEqual([
      { purchaseId: firstPurchase.id, amountMinor: 6000 },
    ]);
    const excessPayment = await service.recordPayment(
      shopId,
      actorId,
      supplier.id,
      { amountMinor: 4000, reference: 'SUP-PAY-002' },
    );
    expect(excessPayment).toMatchObject({
      advanceMinor: 500,
      balanceMinor: -500,
    });

    const secondPurchase = await service.createPurchase(
      shopId,
      actorId,
      supplier.id,
      {
        reference: 'SUP-INV-002',
        lines: [{ productId, quantity: 10, totalMinor: 2000 }],
      },
    );
    expect(secondPurchase).toMatchObject({
      appliedCreditMinor: 500,
      balanceMinor: 1500,
    });

    const claim = await service.createReturn(shopId, actorId, {
      supplierId: supplier.id,
      purchaseId: firstPurchase.id,
      reason: 'Damaged cartons',
      lines: [{ productId, quantity: 20 }],
    });
    const lineId = claim.lines[0].id;
    expect(claim).toMatchObject({ status: 'pending' });
    await service.handoverReturn(shopId, actorId, claim.id, {
      lines: [{ lineId, quantity: 10 }],
    });
    const replacement = await service.settleReturn(shopId, actorId, claim.id, {
      lineId,
      kind: 'replacement',
      quantity: 4,
    });
    const replacementSettlement = replacement.lines[0].settlements.find(
      (row) => row.kind === 'replacement',
    );
    if (!replacementSettlement)
      throw new Error('Replacement settlement was not persisted');
    const replacementId = String(replacementSettlement.id);
    await service.receiveReplacement(shopId, actorId, claim.id, {
      settlementId: replacementId,
      quantity: 4,
      totalMinor: 400,
      reference: 'SUP-REPL-001',
    });
    const settled = await service.settleReturn(shopId, actorId, claim.id, {
      lineId,
      kind: 'rejected',
      quantity: 6,
      reason: 'Supplier declined the remaining claim',
    });
    expect(settled).toMatchObject({ status: 'settled' });
    expect(settled.lines[0]).toMatchObject({
      requestedQuantity: 20,
      handedOverQuantity: 10,
      releasedQuantity: 10,
      replacementApprovedQuantity: 4,
      rejectedQuantity: 6,
    });

    const creditClaim = await service.createReturn(shopId, actorId, {
      supplierId: supplier.id,
      purchaseId: secondPurchase.id,
      reason: 'Supplier credit test',
      lines: [{ productId, quantity: 1 }],
    });
    const creditLineId = creditClaim.lines[0].id;
    await service.handoverReturn(shopId, actorId, creditClaim.id, {
      lines: [{ lineId: creditLineId, quantity: 1 }],
    });
    await service.settleReturn(shopId, actorId, creditClaim.id, {
      lineId: creditLineId,
      kind: 'credit',
      amountMinor: 200,
    });

    const refundClaim = await service.createReturn(shopId, actorId, {
      supplierId: supplier.id,
      purchaseId: secondPurchase.id,
      reason: 'Cash refund test',
      lines: [{ productId, quantity: 2 }],
    });
    const refundLineId = refundClaim.lines[0].id;
    await service.handoverReturn(shopId, actorId, refundClaim.id, {
      lines: [{ lineId: refundLineId, quantity: 2 }],
    });
    await service.settleReturn(shopId, actorId, refundClaim.id, {
      lineId: refundLineId,
      kind: 'refund',
      amountMinor: 400,
    });

    const details = await service.get(shopId, supplier.id);
    expect(details.balanceMinor).toBe(900);
    expect(details.purchases).toHaveLength(2);
    expect(details.returnSettlements).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: 'credit', amountMinor: 200 }),
        expect.objectContaining({ kind: 'refund', amountMinor: 400 }),
      ]),
    );
    await expect(service.get(otherShopId, supplier.id)).rejects.toThrow(
      'Supplier not found',
    );
    const stock = await db.query<{ on_hand: number; pending_return: number }[]>(
      'SELECT on_hand::int,pending_return::int FROM inventory_items WHERE shop_id=$1 AND product_id=$2',
      [shopId, productId],
    );
    expect(stock).toEqual([{ on_hand: 101, pending_return: 0 }]);
  });
});
