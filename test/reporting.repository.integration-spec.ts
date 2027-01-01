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
        net_amount_minor,cost_amount_minor,restock)
      VALUES (${returnLineId}::uuid,${shopId}::uuid,${saleId}::uuid,${returnId}::uuid,
        ${lineId}::uuid,1,200,80,true)
    `;
    await database.$executeRaw`
      INSERT INTO stock_movements (id,shop_id,product_id,kind,quantity_delta,value_delta_minor,reference)
      VALUES (${inventoryMovementId}::uuid,${shopId}::uuid,${productId}::uuid,
        'shortage_correction',-1,-125,${`reporting-shortage-${inventoryMovementId}`})
    `;

    const report = await repository.loadDailyReport(shopId, today, today);
    expect(report.input.cutoffMinutes).toBe(240);
    expect(report.missingSources).toEqual([]);
    expect(report.input.sales).toHaveLength(1);
    expect(report.input.returns).toHaveLength(1);
    expect(report.input.sales[0].completedAt).toBeInstanceOf(Date);

    const projection = projectDailyReport(report.input);
    expect(projection.bestSellers[0]).toMatchObject({
      productId,
      unit: 'piece',
      quantitySold: 2,
      quantityReturned: 1,
      netQuantity: 1,
    });
    expect(projection.totals).toMatchObject({
      completedSaleCount: 1,
      grossSalesMinor: 1000,
      returnReversalsMinor: 200,
      netSalesMinor: 800,
      weightedCostMinor: 320,
      additionalCogsMinor: 125,
      profit: { grossProfitConfirmedMinor: 355 },
    });
  });
});
