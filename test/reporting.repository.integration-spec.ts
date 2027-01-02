import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { ReportingRepository } from '../src/modules/reporting/reporting.repository';
import {
  businessDateAt,
  projectDailyReport,
} from '../src/modules/reporting/reporting-projection';

import { openTestDatabase } from './reset-database';
import { testDatabaseUrl } from './test-database';

const databaseUrl = testDatabaseUrl();

describe('ReportingRepository against migrated PostgreSQL', () => {
  const database = new PrismaClient({ datasourceUrl: databaseUrl });
  const repository = new ReportingRepository(database);
  const shopId = randomUUID();
  const categoryId = randomUUID();
  const productId = randomUUID();
  const inventoryMovementId = randomUUID();
  const saleId = randomUUID();
  const lineId = randomUUID();
  const returnId = randomUUID();
  const returnLineId = randomUUID();
  const claimReturnLineId = randomUUID();
  const supplierId = randomUUID();
  const supplierReturnId = randomUUID();
  const supplierReturnLineId = randomUUID();
  const directSupplierReturnId = randomUUID();
  const directSupplierReturnLineId = randomUUID();
  const runningSaleId = randomUUID();
  const runningLineId = randomUUID();
  const runningReturnId = randomUUID();
  const runningReturnLineId = randomUUID();
  const tableAreaId = randomUUID();
  const tableId = randomUUID();
  const tableSessionId = randomUUID();
  const reservedWasteItemId = randomUUID();
  const consumedWasteItemId = randomUUID();
  const reservedWasteMovementId = randomUUID();
  const reservedWasteComponentId = randomUUID();
  const consumedWasteComponentId = randomUUID();
  const today = businessDateAt(new Date(), 240);

  beforeAll(async () => {
    const db = await openTestDatabase(true);
    await db.destroy();
  });

  afterAll(async () => {
    await database.$disconnect();
  });

  it('loads completed POS sales, returns, cost snapshots and the model cutoff', async () => {
    const modelRows = await database.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM shop_models WHERE key='fast_food'
    `;
    expect(modelRows[0]).toBeDefined();

    await database.$executeRaw`
      INSERT INTO shops (id,slug,name,owner_name,business_model_id)
      VALUES (${shopId}::uuid,${`reporting-it-${shopId.replaceAll('-', '')}`},
        'Reporting integration shop','Reporting Test',${modelRows[0].id}::uuid)
    `;
    await database.$executeRaw`
      INSERT INTO categories (id,shop_id,name)
      VALUES (${categoryId}::uuid,${shopId}::uuid,'Reporting fixture category')
    `;
    await database.$executeRaw`
      INSERT INTO products (id,shop_id,category_id,name,price_minor,prep_time_minutes)
      VALUES (${productId}::uuid,${shopId}::uuid,${categoryId}::uuid,'Integration tea',500,0)
    `;
    await database.$executeRaw`
      INSERT INTO inventory_items (shop_id,product_id,barcode,plu,unit,kind,online_enabled,
        pos_enabled,pos_price_minor,cost_mode)
      VALUES (${shopId}::uuid,${productId}::uuid,${`barcode-${shopId}`},'123456789',
        'piece','finished',false,true,500,'automatic')
    `;
    await database.$executeRaw`
      INSERT INTO sales (id,shop_id,sale_number,channel,status,subtotal_minor,total_minor)
      VALUES (${saleId}::uuid,${shopId}::uuid,1,'pos','partially_returned',1000,1000)
    `;
    await database.$executeRaw`
      INSERT INTO sale_lines (id,shop_id,sale_id,product_id,product_name,unit,unit_size,quantity,
        unit_price_minor,gross_minor,total_minor,cost_minor,cost_mode)
      VALUES (${lineId}::uuid,${shopId}::uuid,${saleId}::uuid,${productId}::uuid,'Integration tea','piece',1,2,
        500,1000,1000,400,'automatic')
    `;
    await database.$executeRaw`
      INSERT INTO sale_tenders (shop_id,sale_id,kind,method,amount_minor,reference)
      VALUES (${shopId}::uuid,${saleId}::uuid,'payment','cash',1000,'reporting-integration-checkout')
    `;
    await database.$executeRaw`
      INSERT INTO sale_returns (id,shop_id,sale_id,return_number,total_minor,reason)
      VALUES (${returnId}::uuid,${shopId}::uuid,${saleId}::uuid,1,200,'Integration fixture')
    `;
    await database.$executeRaw`
      INSERT INTO sale_return_lines (id,shop_id,sale_id,return_id,sale_line_id,quantity,
        net_amount_minor,cost_amount_minor,restock,disposition)
      VALUES (${returnLineId}::uuid,${shopId}::uuid,${saleId}::uuid,${returnId}::uuid,
        ${lineId}::uuid,1,200,80,true,'resellable')
    `;
    await database.$executeRaw`
      INSERT INTO sale_return_lines (id,shop_id,sale_id,return_id,sale_line_id,quantity,
        net_amount_minor,cost_amount_minor,restock,disposition)
      VALUES (${claimReturnLineId}::uuid,${shopId}::uuid,${saleId}::uuid,${returnId}::uuid,
        ${lineId}::uuid,1,200,80,true,'supplier_claim')
    `;
    await database.$executeRaw`
      INSERT INTO suppliers(id,shop_id,name) VALUES (${supplierId}::uuid,${shopId}::uuid,'Claim supplier')
    `;
    await database.$executeRaw`
      INSERT INTO supplier_returns(id,shop_id,supplier_id,reason)
      VALUES (${supplierReturnId}::uuid,${shopId}::uuid,${supplierId}::uuid,'Pending linked POS claim')
    `;
    await database.$executeRaw`
      INSERT INTO supplier_return_lines(id,shop_id,return_id,product_id,requested_quantity,
        claim_cost_minor,sale_return_line_id)
      VALUES (${supplierReturnLineId}::uuid,${shopId}::uuid,${supplierReturnId}::uuid,
        ${productId}::uuid,1,80,${claimReturnLineId}::uuid)
    `;
    await database.$executeRaw`
      INSERT INTO stock_movements (id,shop_id,product_id,kind,quantity_delta,value_delta_minor,reference)
      VALUES (${inventoryMovementId}::uuid,${shopId}::uuid,${productId}::uuid,
        'shortage_correction',-1,-125,${`reporting-shortage-${inventoryMovementId}`})
    `;
    await database.$executeRaw`
      INSERT INTO dining_areas(id,shop_id,name)
      VALUES (${tableAreaId}::uuid,${shopId}::uuid,'Reporting dining area')
    `;
    await database.$executeRaw`
      INSERT INTO dining_tables(id,shop_id,area_id,name,seats)
      VALUES (${tableId}::uuid,${shopId}::uuid,${tableAreaId}::uuid,'Reporting table',4)
    `;
    await database.$executeRaw`
      INSERT INTO table_sessions(id,shop_id,table_id,token,guest_count)
      VALUES (${tableSessionId}::uuid,${shopId}::uuid,${tableId}::uuid,
        ${`reporting-${tableSessionId}`},1)
    `;
    await database.$executeRaw`
      INSERT INTO table_bill_items(id,shop_id,session_id,round_key,source_item_id,product_id,
        name,quantity,unit_price_minor,line_total_minor,cost_mode_snapshot,cost_minor_snapshot,
        cancelled_quantity,cancel_reason,cancel_disposition,cancelled_at)
      VALUES
        (${reservedWasteItemId}::uuid,${shopId}::uuid,${tableSessionId}::uuid,'reserved-round',
          ${reservedWasteItemId}::uuid,${productId}::uuid,'Reserved waste',1,100,100,'automatic',80,
          1,'Damaged before dispatch','wasted',now()),
        (${consumedWasteItemId}::uuid,${shopId}::uuid,${tableSessionId}::uuid,'consumed-round',
          ${consumedWasteItemId}::uuid,${productId}::uuid,'Consumed waste',1,100,100,'automatic',30,
          1,'Damaged after dispatch','wasted',now())
    `;
    await database.$executeRaw`
      INSERT INTO stock_movements (id,shop_id,product_id,kind,quantity_delta,value_delta_minor,reference,reason)
      VALUES (${reservedWasteMovementId}::uuid,${shopId}::uuid,${productId}::uuid,
        'waste',-1,-80,${`reporting-table-waste-${reservedWasteMovementId}`},'Damaged before dispatch')
    `;
    await database.$executeRaw`
      INSERT INTO table_stock_components(id,shop_id,session_id,round_key,source_product_id,
        component_product_id,quantity,cost_minor,movement_id,state,reversal_movement_id)
      VALUES
        (${reservedWasteComponentId}::uuid,${shopId}::uuid,${tableSessionId}::uuid,'reserved-round',
          ${productId}::uuid,${productId}::uuid,1,80,${reservedWasteMovementId}::uuid,'wasted',
          ${reservedWasteMovementId}::uuid),
        (${consumedWasteComponentId}::uuid,${shopId}::uuid,${tableSessionId}::uuid,'consumed-round',
          ${productId}::uuid,${productId}::uuid,1,30,${inventoryMovementId}::uuid,'wasted',NULL)
    `;

    const report = await repository.loadDailyReport(shopId, today, today);
    expect(report.input.cutoffMinutes).toBe(240);
    expect(report.missingSources).toEqual([]);
    expect(report.input.sales).toHaveLength(1);
    expect(report.input.returns).toHaveLength(1);
    expect(report.input.wastage.map((row) => row.costMinor).sort()).toEqual([
      30, 80,
    ]);
    expect(report.input.sales[0].completedAt).toBeInstanceOf(Date);
    expect(report.pendingSupplierClaims).toEqual([
      expect.objectContaining({
        saleReturnId: returnId,
        saleReturnLineId: claimReturnLineId,
        claimValueMinor: 80,
        supplierReturnStatus: 'pending',
      }),
    ]);

    const projection = projectDailyReport(report.input);
    expect(projection.bestSellers[0]).toMatchObject({
      productId,
      unit: 'piece',
      quantitySold: 2,
      quantityReturned: 2,
      netQuantity: 0,
    });
    expect(projection.totals).toMatchObject({
      completedSaleCount: 1,
      grossSalesMinor: 1000,
      returnReversalsMinor: 400,
      netSalesMinor: 600,
      weightedCostMinor: 320,
      additionalCogsMinor: 125,
      profit: {
        grossProfitConfirmedMinor: 155,
        wastageTrackedCostMinor: 110,
      },
    });

    await database.$executeRaw`
      INSERT INTO supplier_return_settlements(shop_id,return_id,line_id,kind,quantity,
        amount_minor,reference,reason)
      VALUES (${shopId}::uuid,${supplierReturnId}::uuid,${supplierReturnLineId}::uuid,
        'rejected',1,80,${`reject-${supplierReturnLineId}`},'Supplier rejected claim')
    `;
    await database.$executeRaw`
      UPDATE supplier_returns SET status='settled' WHERE id=${supplierReturnId}::uuid
    `;
    await database.$executeRaw`
      INSERT INTO supplier_returns(id,shop_id,supplier_id,reason)
      VALUES (${directSupplierReturnId}::uuid,${shopId}::uuid,${supplierId}::uuid,'Direct supplier claim')
    `;
    await database.$executeRaw`
      INSERT INTO supplier_return_lines(id,shop_id,return_id,product_id,requested_quantity,
        handed_over_quantity,claim_cost_minor)
      VALUES (${directSupplierReturnLineId}::uuid,${shopId}::uuid,${directSupplierReturnId}::uuid,
        ${productId}::uuid,1,1,50)
    `;
    await database.$executeRaw`
      INSERT INTO supplier_return_settlements(shop_id,return_id,line_id,kind,quantity,
        amount_minor,reference,reason)
      VALUES (${shopId}::uuid,${directSupplierReturnId}::uuid,${directSupplierReturnLineId}::uuid,
        'rejected',1,50,${`reject-direct-${directSupplierReturnLineId}`},'Direct supplier rejection')
    `;
    const afterRejection = await repository.loadDailyReport(
      shopId,
      today,
      today,
    );
    expect(afterRejection.pendingSupplierClaims).toEqual([]);
    expect(afterRejection.rejectedSupplierClaims).toEqual([
      expect.objectContaining({
        saleReturnLineId: claimReturnLineId,
        rejectedValueMinor: 80,
      }),
    ]);
    expect(
      projectDailyReport(afterRejection.input).totals.profit
        .wastageTrackedCostMinor,
    ).toBe(110);
    expect(projectDailyReport(afterRejection.input).totals).toMatchObject({
      additionalCogsMinor: 205,
      weightedCostMinor: 320,
      profit: {
        grossProfitConfirmedMinor: 75,
        wastageTrackedCostMinor: 110,
        profitAfterWastageConfirmedMinor: -35,
      },
    });

    const partialPaidAt = new Date('2026-12-30T18:30:00.000Z');
    const settledAt = new Date('2026-12-30T23:30:00.000Z');
    const returnedAt = new Date('2026-12-31T02:00:00.000Z');
    await database.$executeRaw`
      INSERT INTO sales (id,shop_id,sale_number,channel,status,subtotal_minor,total_minor,
        paid_minor,outstanding_minor,created_at,updated_at,settled_at)
      VALUES (${runningSaleId}::uuid,${shopId}::uuid,2,'pos','partially_returned',1000,1000,
        1000,0,${partialPaidAt},${returnedAt},${settledAt})
    `;
    await database.$executeRaw`
      INSERT INTO sale_lines (id,shop_id,sale_id,product_id,product_name,unit,unit_size,quantity,
        unit_price_minor,gross_minor,total_minor,cost_minor,cost_mode)
      VALUES (${runningLineId}::uuid,${shopId}::uuid,${runningSaleId}::uuid,${productId}::uuid,
        'Running bill tea','piece',1,1,1000,1000,1000,500,'automatic')
    `;
    await database.$executeRaw`
      INSERT INTO sale_tenders (shop_id,sale_id,kind,method,amount_minor,reference,created_at)
      VALUES (${shopId}::uuid,${runningSaleId}::uuid,'payment','cash',400,'running-partial',${partialPaidAt}),
        (${shopId}::uuid,${runningSaleId}::uuid,'payment','cash',600,'running-final',${settledAt})
    `;
    await database.$executeRaw`
      INSERT INTO sale_returns (id,shop_id,sale_id,return_number,total_minor,reason,created_at)
      VALUES (${runningReturnId}::uuid,${shopId}::uuid,${runningSaleId}::uuid,1,200,
        'Return after final settlement',${returnedAt})
    `;
    await database.$executeRaw`
      INSERT INTO sale_return_lines (id,shop_id,sale_id,return_id,sale_line_id,quantity,
        net_amount_minor,cost_amount_minor,restock,disposition)
      VALUES (${runningReturnLineId}::uuid,${shopId}::uuid,${runningSaleId}::uuid,
        ${runningReturnId}::uuid,${runningLineId}::uuid,1,200,100,true,'resellable')
    `;

    const priorBusinessDate = await repository.loadDailyReport(
      shopId,
      '2026-12-30',
      '2026-12-30',
    );
    expect(
      priorBusinessDate.input.sales.map((sale) => sale.saleId),
    ).not.toContain(runningSaleId);
    const settlementBusinessDate = await repository.loadDailyReport(
      shopId,
      '2026-12-31',
      '2026-12-31',
    );
    const runningSale = settlementBusinessDate.input.sales.find(
      (sale) => sale.saleId === runningSaleId,
    );
    expect(runningSale?.completedAt).toEqual(settledAt);
    expect(settlementBusinessDate.input.returns).toEqual([
      expect.objectContaining({
        originalSaleId: runningSaleId,
        returnedAt,
      }),
    ]);
    expect(
      projectDailyReport(settlementBusinessDate.input).totals,
    ).toMatchObject({
      completedSaleCount: 1,
      grossSalesMinor: 1000,
      returnReversalsMinor: 200,
      netSalesMinor: 800,
    });
  });
});
