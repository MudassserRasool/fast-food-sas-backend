import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { DataSource } from 'typeorm';
import { databaseOptions } from '../src/core/database/database-options';
import { StockLedger } from '../src/modules/inventory/stock-ledger';
import { receivedQuantity } from '../src/modules/inventory/inventory-math';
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
  const measuredProductId = randomUUID();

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
    await db.query(
      `INSERT INTO products(id,shop_id,category_id,name,price_minor,prep_time_minutes)
       VALUES($1,$2,$3,'Measured supplier fixture',100,0)`,
      [measuredProductId, shopId, categoryId],
    );
    await db.query(
      `INSERT INTO inventory_items(shop_id,product_id,barcode,plu,unit,kind,online_enabled,pos_enabled,pos_price_minor,cost_mode)
       VALUES($1,$2,'SUPPLIER-KG-FIXTURE','9282','kg','raw',false,false,100,'automatic')`,
      [shopId, measuredProductId],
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

    const beforeConcurrent = await db.query<{ value_minor: number }[]>(
      'SELECT value_minor::int FROM inventory_items WHERE shop_id=$1 AND product_id=$2',
      [shopId, productId],
    );
    const concurrent = await Promise.all([
      service.createPurchase(shopId, actorId, supplier.id, {
        reference: 'SUP-RACE-001',
        lines: [{ productId, quantity: 7, totalMinor: 1400 }],
      }),
      service.createPurchase(shopId, actorId, supplier.id, {
        reference: 'SUP-RACE-002',
        lines: [{ productId, quantity: 11, totalMinor: 3300 }],
      }),
    ]);
    expect(concurrent).toHaveLength(2);
    expect(
      await db.query(
        `SELECT i.on_hand::int AS on_hand,i.reserved::int AS reserved,
          i.pending_return::int AS pending_return,i.value_minor::int AS value_minor,
          COALESCE(SUM(m.quantity_delta),0)::int AS ledger_on_hand,
          COALESCE(SUM(m.reserved_delta),0)::int AS ledger_reserved,
          COALESCE(SUM(m.pending_delta),0)::int AS ledger_pending_return,
          COALESCE(SUM(m.value_delta_minor),0)::int AS ledger_value_minor
         FROM inventory_items i LEFT JOIN stock_movements m USING(shop_id,product_id)
         WHERE i.shop_id=$1 AND i.product_id=$2
         GROUP BY i.shop_id,i.product_id`,
        [shopId, productId],
      ),
    ).toEqual([
      {
        on_hand: 119,
        reserved: 0,
        pending_return: 0,
        value_minor: beforeConcurrent[0].value_minor + 4700,
        ledger_on_hand: 119,
        ledger_reserved: 0,
        ledger_pending_return: 0,
        ledger_value_minor: beforeConcurrent[0].value_minor + 4700,
      },
    ]);
  });

  it('intakes a POS supplier-claim return exactly once into quarantine', async () => {
    const supplier = await service.create(shopId, actorId, {
      name: 'POS claim fixture supplier',
    });
    const product = randomUUID();
    await db.query(
      "INSERT INTO products(id,shop_id,category_id,name,price_minor,prep_time_minutes) VALUES($1,$2,$3,'POS claim fixture',200,0)",
      [product, shopId, categoryId],
    );
    await db.query(
      "INSERT INTO inventory_items(shop_id,product_id,barcode,plu,unit,kind,online_enabled,pos_enabled,pos_price_minor,cost_mode) VALUES($1,$2,$3,$4,'piece','finished',true,true,200,'automatic')",
      [shopId, product, `claim-${product}`, '9988'],
    );
    const cost = await prisma.$transaction(async (tx) => {
      const received = await new StockLedger().post(tx, {
        shopId,
        productId: product,
        actorId,
        kind: 'opening',
        quantity: 1,
        totalMinor: 115,
        reference: `pos-claim-opening:${product}`,
      });
      const sold = await new StockLedger().post(tx, {
        shopId,
        productId: product,
        actorId,
        kind: 'sale',
        quantity: 1,
        reference: `pos-claim-sale:${product}`,
      });
      expect(received.costMinor).toBe(115);
      return sold.costMinor;
    });
    const saleId = randomUUID();
    const saleLineId = randomUUID();
    const saleReturnId = randomUUID();
    const saleReturnLineId = randomUUID();
    const saleNumber = Number(
      (
        await db.query<{ next: string }[]>(
          'SELECT COALESCE(MAX(sale_number),0)+1 AS next FROM sales WHERE shop_id=$1',
          [shopId],
        )
      )[0].next,
    );
    await db.query(
      `INSERT INTO sales(id,shop_id,sale_number,channel,status,subtotal_minor,total_minor,paid_minor,opened_by,completed_by,cost_minor)
       VALUES($1,$2,$3,'pos','completed',200,200,200,$4,$4,$5)`,
      [saleId, shopId, saleNumber, actorId, cost],
    );
    await db.query(
      `INSERT INTO sale_lines(id,shop_id,sale_id,product_id,product_name,unit,unit_size,quantity,
        unit_price_minor,gross_minor,total_minor,cost_minor,unit_cost_minor,cost_mode)
       VALUES($1,$2,$3,$4,'POS claim fixture','piece',1,1,200,200,200,$5::bigint,$6::integer,'automatic')`,
      [saleLineId, shopId, saleId, product, cost, cost],
    );
    await db.query(
      `INSERT INTO sale_returns(id,shop_id,sale_id,return_number,total_minor,refund_minor,reason,actor_id)
       VALUES($1,$2,$3,1,200,200,'Supplier claim return',$4)`,
      [saleReturnId, shopId, saleId, actorId],
    );

    const input = {
      shopId,
      actorId,
      saleReturnLineId,
      productId: product,
      quantity: 1,
      originalCostMinor: cost,
      supplierId: supplier.id,
      reason: 'Returned damaged item',
    };
    const claim = await prisma.$transaction(async (tx) => {
      await new StockLedger().post(tx, {
        shopId,
        productId: product,
        actorId,
        kind: 'customer_return',
        quantity: 1,
        totalMinor: cost,
        reference: `pos:return:${saleReturnId}`,
      });
      await tx.$executeRaw`INSERT INTO sale_return_lines(id,shop_id,sale_id,return_id,sale_line_id,
        quantity,net_amount_minor,cost_amount_minor,restock,disposition,reason)
        VALUES (${saleReturnLineId}::uuid,${shopId}::uuid,${saleId}::uuid,${saleReturnId}::uuid,
          ${saleLineId}::uuid,1,200,${cost},true,'supplier_claim','Damaged item')`;
      return service.intakePosReturn(tx, input);
    });
    expect(claim.lines).toHaveLength(1);
    expect(claim.lines[0]).toMatchObject({
      productId: product,
      requestedQuantity: 1,
      claimCostMinor: cost,
      saleReturnLineId,
    });
    await db.query(
      "UPDATE sale_return_lines SET disposition='resellable' WHERE id=$1",
      [saleReturnLineId],
    );
    await expect(
      prisma.$transaction((tx) => service.intakePosReturn(tx, input)),
    ).rejects.toThrow('not marked for supplier claim');
    await db.query(
      "UPDATE sale_return_lines SET disposition='supplier_claim' WHERE id=$1",
      [saleReturnLineId],
    );
    const retry = await prisma.$transaction((tx) =>
      service.intakePosReturn(tx, input),
    );
    expect(retry.id).toBe(claim.id);
    expect(
      await db.query(
        `SELECT on_hand::int,pending_return::int,value_minor::int FROM inventory_items
         WHERE shop_id=$1 AND product_id=$2`,
        [shopId, product],
      ),
    ).toEqual([{ on_hand: 1, pending_return: 1, value_minor: cost }]);
    expect(
      await db.query(
        `SELECT count(*)::int AS count FROM stock_movements
         WHERE shop_id=$1 AND product_id=$2 AND kind='quarantine'`,
        [shopId, product],
      ),
    ).toEqual([{ count: 1 }]);
  });

  it('records an unnamed cash purchase and receives its stock without a supplier account', async () => {
    const product = randomUUID();
    await db.query(
      "INSERT INTO products(id,shop_id,category_id,name,price_minor,prep_time_minutes) VALUES($1,$2,$3,'Unnamed cash purchase fixture',100,0)",
      [product, shopId, categoryId],
    );
    await db.query(
      "INSERT INTO inventory_items(shop_id,product_id,barcode,plu,unit,kind,online_enabled,pos_enabled,pos_price_minor,cost_mode) VALUES($1,$2,$3,'9989','piece','finished',false,false,100,'automatic')",
      [shopId, product, `unnamed-purchase-${product}`],
    );
    const purchase = await service.createPurchase(shopId, actorId, null, {
      reference: 'SUP-UNNAMED-CASH-001',
      lines: [{ productId: product, quantity: 3, totalMinor: 525 }],
    });
    expect(purchase).toMatchObject({
      supplierId: null,
      totalMinor: 525,
      appliedCreditMinor: 0,
    });
    expect(
      await db.query(
        `SELECT i.on_hand::int,i.value_minor::int,h.supplier_id,
          SUM(m.quantity_delta)::int AS ledger_units,SUM(m.value_delta_minor)::int AS ledger_value
         FROM inventory_items i JOIN supplier_purchase_lines l ON l.shop_id=i.shop_id AND l.product_id=i.product_id
         JOIN supplier_purchases h ON h.shop_id=l.shop_id AND h.id=l.purchase_id
         JOIN stock_movements m ON m.shop_id=i.shop_id AND m.product_id=i.product_id
         WHERE i.shop_id=$1 AND i.product_id=$2 GROUP BY i.shop_id,i.product_id,h.supplier_id`,
        [shopId, product],
      ),
    ).toEqual([
      {
        on_hand: 3,
        value_minor: 525,
        supplier_id: null,
        ledger_units: 3,
        ledger_value: 525,
      },
    ]);
  });

  it('converts supplier pack sizes into base units and keeps measured stock and value caches aligned', async () => {
    const supplier = await service.create(shopId, actorId, {
      name: 'Measured fixture supplier',
    });
    const quantity = receivedQuantity(2, 500);
    expect(quantity).toBe(1000);
    await service.createPurchase(shopId, actorId, supplier.id, {
      reference: 'SUP-KG-2PACKS',
      lines: [{ productId: measuredProductId, quantity, totalMinor: 24000 }],
    });
    expect(
      await db.query(
        `SELECT i.on_hand::int AS on_hand,i.value_minor::int AS value_minor,
          SUM(m.quantity_delta)::int AS ledger_on_hand,SUM(m.value_delta_minor)::int AS ledger_value_minor
         FROM inventory_items i JOIN stock_movements m USING(shop_id,product_id)
         WHERE i.shop_id=$1 AND i.product_id=$2 GROUP BY i.shop_id,i.product_id`,
        [shopId, measuredProductId],
      ),
    ).toEqual([
      {
        on_hand: 1000,
        value_minor: 24000,
        ledger_on_hand: 1000,
        ledger_value_minor: 24000,
      },
    ]);
  });
});
