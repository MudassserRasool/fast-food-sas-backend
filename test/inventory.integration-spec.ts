import { OrderService } from '../src/modules/order/order.service';
import { OrderRepository } from '../src/modules/order/order.repository';
import { ConfigService } from '@nestjs/config';
import { OnlineStock } from '../src/modules/inventory/online-stock';
import { InventoryService } from '../src/modules/inventory/inventory.service';
import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { DataSource } from 'typeorm';
import { databaseOptions } from '../src/core/database/database-options';
import {
  StockLedger,
  type StockMovementInput,
} from '../src/modules/inventory/stock-ledger';
import { testDatabaseUrl } from './test-database';
import { resetTestDatabase } from './reset-database';
import { SchedulerService } from '../src/core/scheduler/scheduler.service';

describe('Inventory ledger against PostgreSQL', () => {
  const url = testDatabaseUrl();
  const prisma = new PrismaClient({ datasourceUrl: url });
  const ledger = new StockLedger();
  let db: DataSource;
  const shopId = randomUUID(),
    categoryId = randomUUID();
  beforeAll(async () => {
    const opts = databaseOptions({ DATABASE_URL: url });
    db = await new DataSource(opts).initialize();
    await resetTestDatabase(db);
    await db.runMigrations();
    await db.query(
      "INSERT INTO shops(id,slug,name,owner_name) VALUES($1,'inventory-shop','Shop','Owner')",
      [shopId],
    );
    await db.query(
      "INSERT INTO categories(id,shop_id,name) VALUES($1,$2,'Bulk')",
      [categoryId, shopId],
    );
  });
  afterAll(async () => {
    await prisma.$disconnect();
    if (db?.isInitialized) {
      await resetTestDatabase(db);
      await db.destroy();
    }
  });
  async function item() {
    const id = randomUUID();
    await db.query(
      'INSERT INTO products(id,shop_id,category_id,name,price_minor,prep_time_minutes) VALUES($1,$2,$3,$4,100,0)',
      [id, shopId, categoryId, id],
    );
    await db.query(
      "INSERT INTO inventory_items(shop_id,product_id,barcode,plu,unit,kind,online_enabled,pos_enabled,pos_price_minor,cost_mode) VALUES($1,$2,$3,$4,'piece','finished',true,true,100,'automatic')",
      [shopId, id, id, parseInt(id.slice(0, 8), 16).toString()],
    );
    return id;
  }
  const post = (
    productId: string,
    kind: StockMovementInput['kind'],
    quantity: number,
    options: Partial<StockMovementInput> = {},
  ) =>
    prisma.$transaction((tx) =>
      ledger.post(tx, {
        shopId,
        productId,
        actorId: null,
        kind,
        quantity,
        reference: randomUUID(),
        ...options,
      }),
    );
  it('protects holds and matches partial receipts against authorized shortage costs', async () => {
    const id = await item(),
      actorId = randomUUID();
    await db.query(
      "INSERT INTO users(id,email,password_hash,role,shop_id) VALUES($1,'shortage@fixture.invalid','fixture','shopkeeper',$2)",
      [actorId, shopId],
    );
    const exception = { actorId, shortageReason: 'Delayed delivery' };
    await post(id, 'opening', 2, { totalMinor: 200 });
    await expect(post(id, 'sale', 5, exception)).rejects.toThrow(
      'enabled policy',
    );
    await db.query('UPDATE shops SET allow_shortage=true WHERE id=$1', [
      shopId,
    ]);
    await post(id, 'reserve', 1);
    await expect(post(id, 'sale', 5, exception)).rejects.toThrow(
      'Insufficient',
    );
    await post(id, 'release', 1);
    await expect(
      post(id, 'sale', 5, { shortageReason: 'Unauthorized' }),
    ).rejects.toThrow('owner');
    expect((await post(id, 'sale', 5, exception)).costMinor).toBe(500);
    await post(id, 'purchase', 1, { totalMinor: 120 });
    await post(id, 'purchase', 4, { totalMinor: 600 });
    expect(
      await db.query(
        'SELECT on_hand::int,value_minor::int FROM inventory_items WHERE product_id=$1',
        [id],
      ),
    ).toEqual([{ on_hand: 2, value_minor: 300 }]);
    expect(
      await db.query(
        "SELECT value_delta_minor::int FROM stock_movements WHERE product_id=$1 AND kind='shortage_correction' ORDER BY value_delta_minor",
        [id],
      ),
    ).toEqual([{ value_delta_minor: -100 }, { value_delta_minor: -20 }]);
  });
  it('allows only one independent sale for the last unit', async () => {
    const id = await item();
    await post(id, 'opening', 1, { totalMinor: 71 });
    const results = await Promise.allSettled([
      post(id, 'sale', 1),
      post(id, 'sale', 1),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.find((r) => r.status === 'rejected')?.reason).toMatchObject({
      message: 'Insufficient available stock',
    });
    expect(
      await db.query(
        'SELECT on_hand::int,value_minor::int FROM inventory_items WHERE product_id=$1',
        [id],
      ),
    ).toEqual([{ on_hand: 0, value_minor: 0 }]);
  });
  it('protects held and quarantined stock and reconciles quantities and costs', async () => {
    const id = await item();
    await post(id, 'purchase', 10, { totalMinor: 1000 });
    await post(id, 'purchase', 10, { totalMinor: 2000 });
    await post(id, 'reserve', 12);
    await post(id, 'quarantine', 5);
    await expect(post(id, 'damage', 4, { reason: 'broken' })).rejects.toThrow(
      'Insufficient',
    );
    await post(id, 'supplier_return', 3);
    await post(id, 'unquarantine', 2);
    await post(id, 'release', 12);
    expect((await post(id, 'sale', 12)).costMinor).toBe(1800);
    const rows = await db.query<unknown[]>(
      `SELECT i.on_hand::int,i.value_minor::int,i.reserved::int,i.pending_return::int,
     sum(m.quantity_delta)::int AS units,sum(m.value_delta_minor)::int AS cost FROM inventory_items i
     JOIN stock_movements m USING(shop_id,product_id) WHERE i.product_id=$1 GROUP BY i.shop_id,i.product_id`,
      [id],
    );
    expect(rows).toEqual([
      {
        on_hand: 5,
        value_minor: 750,
        reserved: 0,
        pending_return: 0,
        units: 5,
        cost: 750,
      },
    ]);
  });
  it('rejects duplicate receipts, cross-shop access and history mutation', async () => {
    const id = await item();
    const input = { totalMinor: 85, reference: 'INV-1' };
    await post(id, 'purchase', 1, input);
    await expect(post(id, 'purchase', 1, input)).rejects.toThrow(
      'already posted',
    );
    await expect(post(id, 'sale', 1, { shopId: randomUUID() })).rejects.toThrow(
      'not found',
    );
    await expect(
      db.query('DELETE FROM stock_movements WHERE product_id=$1', [id]),
    ).rejects.toThrow('immutable');
    expect(
      await db.query(
        'SELECT on_hand::int FROM inventory_items WHERE product_id=$1',
        [id],
      ),
    ).toEqual([{ on_hand: 1 }]);
  });

  it('saves packs, recipe links and generated codes, and limits requests to the shop', async () => {
    const service = new InventoryService(prisma, ledger);
    const id = randomUUID(),
      ingredient = await item();
    await db.query(
      'INSERT INTO products(id,shop_id,category_id,name,price_minor,prep_time_minutes) VALUES($1,$2,$3,$4,100,0)',
      [id, shopId, categoryId, id],
    );
    const input = {
      unit: 'piece' as const,
      kind: 'finished' as const,
      minimum: 1,
      quickQuantities: [1, 5],
      posPriceMinor: 200,
      onlineEnabled: true,
      posEnabled: true,
      pausedIndefinitely: false,
      costMode: 'recipe',
      packs: [{ name: 'box', units: 10 }],
      ingredients: [{ itemId: ingredient, quantity: 2 }],
    };
    const saved = await service.save(shopId, id, input);
    expect(saved).toMatchObject({
      ...input,
      productId: id,
    });
    expect(saved.barcode).toMatch(/^IN/);
    expect(saved.plu).toMatch(/^[0-9]+$/);
    expect(await service.save(shopId, id, input)).toMatchObject({
      barcode: saved.barcode,
      plu: saved.plu,
    });
    await expect(service.save(randomUUID(), id, input)).rejects.toThrow(
      'not found',
    );
    await expect(
      service.save(shopId, id, {
        ...input,
        ingredients: [{ itemId: id, quantity: 1 }],
      }),
    ).rejects.toThrow('tracked ingredients');
    await expect(
      service.save(shopId, id, { ...input, barcode: ingredient }),
    ).rejects.toThrow('already in use');
    const found = await service.items(shopId, { page: 1, limit: 100 });
    expect(found.data).toContainEqual(
      expect.objectContaining({
        productId: id,
        ingredients: input.ingredients,
      }),
    );
    expect(
      await service.items(randomUUID(), { page: 1, limit: 100 }),
    ).toMatchObject({ data: [], meta: { total: 0 } });
  });

  it('honors model and shop shortage policy overrides without bypassing protected reservations', async () => {
    const modelRows = await db.query<{ id: string }[]>(
      "SELECT id FROM shop_models WHERE key='kiryana'",
    );
    await db.query('UPDATE shop_models SET allow_shortage=true WHERE id=$1', [
      modelRows[0].id,
    ]);
    await db.query(
      'UPDATE shops SET business_model_id=$1,allow_shortage=NULL WHERE id=$2',
      [modelRows[0].id, shopId],
    );
    const product = await item();
    const actorId = randomUUID();
    await db.query(
      "INSERT INTO users(id,email,password_hash,role,shop_id) VALUES($1,$2,'fixture','shopkeeper',$3)",
      [actorId, `${actorId}@shortage-policy.fixture.invalid`, shopId],
    );
    await post(product, 'opening', 1, { totalMinor: 80 });
    await post(product, 'reserve', 1);
    await expect(
      post(product, 'sale', 1, {
        actorId,
        shortageReason: 'Model permits shortage',
      }),
    ).rejects.toThrow('Insufficient available stock');
    await post(product, 'release', 1);
    expect(
      (
        await post(product, 'sale', 2, {
          actorId,
          shortageReason: 'Model permits shortage',
        })
      ).costMinor,
    ).toBe(160);

    await db.query('UPDATE shops SET allow_shortage=false WHERE id=$1', [
      shopId,
    ]);
    await expect(
      post(product, 'sale', 1, {
        actorId,
        shortageReason: 'Shop override blocks it',
      }),
    ).rejects.toThrow('enabled policy');
    await db.query('UPDATE shops SET allow_shortage=true WHERE id=$1', [
      shopId,
    ]);
    expect(
      (
        await post(product, 'sale', 1, {
          actorId,
          shortageReason: 'Shop override permits it',
        })
      ).costMinor,
    ).toBe(80);
  });

  it('preserves zero availability through daily reset, pauses, release, and restock', async () => {
    const online = new OnlineStock(prisma, ledger);
    const product = await item();
    const zero = (await online.config(shopId, [product])).get(product);
    expect(zero).toMatchObject({ available: 0, isPaused: false });
    await db.query(
      "UPDATE inventory_items SET paused_until=now()+interval '1 hour' WHERE product_id=$1",
      [product],
    );
    await db.query('UPDATE products SET is_out_of_stock=true WHERE id=$1', [
      product,
    ]);
    const scheduler = new SchedulerService(
      { get: jest.fn().mockReturnValue('false') } as never,
      prisma,
      null as never,
      { scheduledDomains: jest.fn().mockResolvedValue([]) } as never,
    );
    await (
      scheduler as unknown as {
        resetOutOfStockForNewKarachiDay: () => Promise<void>;
      }
    ).resetOutOfStockForNewKarachiDay();
    expect(
      await db.query('SELECT is_out_of_stock FROM products WHERE id=$1', [
        product,
      ]),
    ).toEqual([{ is_out_of_stock: false }]);
    expect((await online.config(shopId, [product])).get(product)).toMatchObject(
      {
        available: 0,
        isPaused: true,
      },
    );
    expect(
      (await online.config(shopId, [product])).get(product)?.isPaused,
    ).toBe(true);
    await db.query(
      "UPDATE inventory_items SET paused_until=now()-interval '1 second' WHERE product_id=$1",
      [product],
    );
    expect(
      (await online.config(shopId, [product])).get(product)?.isPaused,
    ).toBe(false);
    await db.query(
      'UPDATE inventory_items SET paused_indefinitely=true WHERE product_id=$1',
      [product],
    );
    expect(
      (await online.config(shopId, [product])).get(product)?.isPaused,
    ).toBe(true);
    await db.query(
      'UPDATE inventory_items SET paused_indefinitely=false WHERE product_id=$1',
      [product],
    );
    await post(product, 'purchase', 2, { totalMinor: 200 });

    const orderId = randomUUID();
    await db.query(
      "INSERT INTO orders(id,shop_id,order_number,customer_name,customer_phone,payment_method,subtotal_minor,total_minor,estimated_minutes_auto,estimated_minutes_effective) VALUES($1,$2,$3,'Test','+12025550100','cod',200,200,10,10)",
      [orderId, shopId, orderId],
    );
    const config = await online.config(shopId, [product]);
    await prisma.$transaction((tx) =>
      online.reserve(
        tx,
        shopId,
        orderId,
        [
          {
            sourceLineId: orderId,
            product: { id: product, price_minor: 100 },
            quantity: 2,
            lineTotalMinor: 200,
          },
        ],
        config,
      ),
    );
    expect(
      (await online.config(shopId, [product])).get(product)?.available,
    ).toBe(0);
    await prisma.$transaction((tx) =>
      online.transition(tx, shopId, orderId, 'rejected', null),
    );
    expect(
      (await online.config(shopId, [product])).get(product)?.available,
    ).toBe(2);
    await post(product, 'purchase', 1, { totalMinor: 130 });
    expect(
      (await online.config(shopId, [product])).get(product)?.available,
    ).toBe(3);

    const dish = await item();
    const ingredient = await item();
    await db.query(
      "UPDATE inventory_items SET cost_mode='recipe' WHERE product_id=$1",
      [dish],
    );
    await db.query(
      'INSERT INTO inventory_recipes(shop_id,product_id,ingredient_id,quantity) VALUES($1,$2,$3,3)',
      [shopId, dish, ingredient],
    );
    expect((await online.config(shopId, [dish])).get(dish)?.available).toBe(0);
  });

  it('enforces barcode and PLU uniqueness within a shop while allowing identical identifiers in another shop', async () => {
    const service = new InventoryService(prisma, ledger);
    const first = await item();
    const otherShopId = randomUUID();
    const otherCategoryId = randomUUID();
    const otherProductId = randomUUID();
    await db.query(
      "INSERT INTO shops(id,slug,name,owner_name) VALUES($1,$2,'Other inventory shop','Owner')",
      [otherShopId, `inventory-other-${otherShopId}`],
    );
    await db.query(
      "INSERT INTO categories(id,shop_id,name) VALUES($1,$2,'Other inventory')",
      [otherCategoryId, otherShopId],
    );
    await db.query(
      "INSERT INTO products(id,shop_id,category_id,name,price_minor,prep_time_minutes) VALUES($1,$2,$3,'Other item',100,0)",
      [otherProductId, otherShopId, otherCategoryId],
    );
    const input = {
      barcode: 'SHOP-SCOPED-BARCODE',
      plu: '4455',
      unit: 'piece' as const,
      kind: 'finished' as const,
      minimum: 1,
      quickQuantities: [1],
      onlineEnabled: true,
      posEnabled: true,
      posPriceMinor: 100,
      costMode: 'automatic',
      manualCostMinor: null,
      pausedUntil: null,
      pausedIndefinitely: false,
      packs: [],
      ingredients: [],
    };
    await service.save(shopId, first, input);
    await service.save(otherShopId, otherProductId, input);

    const duplicateBarcode = await item();
    await expect(
      service.save(shopId, duplicateBarcode, { ...input, plu: '4456' }),
    ).rejects.toThrow('already in use');
    const duplicatePlu = await item();
    await expect(
      service.save(shopId, duplicatePlu, {
        ...input,
        barcode: 'UNIQUE-BARCODE',
      }),
    ).rejects.toThrow('already in use');
  });

  it.each(['acceptance', 'completion'])(
    'reserves shared ingredients and handles rejection after %s policy',
    async (point) => {
      const stock = new OnlineStock(prisma, ledger);
      const ingredient = await item();
      const dish = await item();
      await db.query('UPDATE shops SET deduct_at=$1 WHERE id=$2', [
        point,
        shopId,
      ]);
      await db.query(
        "UPDATE inventory_items SET cost_mode='recipe' WHERE product_id=$1",
        [dish],
      );
      await db.query(
        'INSERT INTO inventory_recipes(shop_id,product_id,ingredient_id,quantity) VALUES($1,$2,$3,3)',
        [shopId, dish, ingredient],
      );
      const orderId = randomUUID();
      await db.query(
        "INSERT INTO orders(id,shop_id,order_number,customer_name,customer_phone,payment_method,subtotal_minor,total_minor,estimated_minutes_auto,estimated_minutes_effective) VALUES($1,$2,$3,'Test','+12025550100','cod',200,200,10,10)",
        [orderId, shopId, orderId],
      );
      await post(ingredient, 'purchase', 10, { totalMinor: 100 });
      const config = await stock.config(shopId, [dish]);
      expect(config.get(dish)?.available).toBe(3);
      await prisma.$transaction((tx) =>
        stock.reserve(
          tx,
          shopId,
          orderId,
          [
            {
              sourceLineId: orderId,
              product: { id: dish, price_minor: 100 },
              quantity: 2,
              lineTotalMinor: 200,
            },
          ],
          config,
        ),
      );
      expect((await stock.config(shopId, [dish])).get(dish)?.available).toBe(1);
      await prisma.$transaction((tx) =>
        stock.transition(tx, shopId, orderId, 'in_progress', null),
      );
      const balance = () =>
        db.query<unknown[]>(
          'SELECT on_hand::int,reserved::int,value_minor::int FROM inventory_items WHERE product_id=$1',
          [ingredient],
        );
      expect(await balance()).toEqual(
        point === 'acceptance'
          ? [{ on_hand: 4, reserved: 0, value_minor: 40 }]
          : [{ on_hand: 10, reserved: 6, value_minor: 100 }],
      );
      await expect(
        prisma.$transaction((tx) =>
          stock.transition(tx, shopId, orderId, 'rejected', null, [
            {
              sourceLineId: orderId,
              productId: dish,
              itemId: ingredient,
              quantity: 7,
            },
          ]),
        ),
      ).rejects.toThrow('exceeds');
      await prisma.$transaction((tx) =>
        stock.transition(tx, shopId, orderId, 'rejected', null, [
          {
            sourceLineId: orderId,
            productId: dish,
            itemId: ingredient,
            quantity: 2,
          },
        ]),
      );
      expect(await balance()).toEqual([
        { on_hand: 8, reserved: 0, value_minor: 80 },
      ]);
      await expect(
        prisma.$transaction((tx) =>
          stock.transition(tx, shopId, orderId, 'rejected', null),
        ),
      ).rejects.toThrow('already');
    },
  );

  it.each(['unpaid', 'confirmed', 'awaiting_confirmation'])(
    'handles concurrent expiry for %s',
    async (payment) => {
      const stock = new OnlineStock(prisma, ledger);
      const publish = jest.fn<void, [string, unknown]>();
      const service = new OrderService(
        new OrderRepository(prisma),
        null as never,
        null as never,
        null as never,
        null as never,
        new ConfigService(),
        { publish } as never,
        undefined,
        stock,
      );
      const product = await item();
      const orderId = randomUUID();
      await db.query(
        "INSERT INTO orders(id,shop_id,order_number,customer_name,customer_phone,payment_method,payment_status,subtotal_minor,total_minor,estimated_minutes_auto,estimated_minutes_effective) VALUES($1,$2,$3,'Test','+12025550100',$4,$5,200,200,10,10)",
        [
          orderId,
          shopId,
          orderId,
          payment === 'unpaid' ? 'cod' : 'online',
          payment,
        ],
      );
      await post(product, 'purchase', 2, { totalMinor: 100 });
      const config = await stock.config(shopId, [product]);
      await prisma.$transaction((tx) =>
        stock.reserve(
          tx,
          shopId,
          orderId,
          [
            {
              sourceLineId: orderId,
              product: { id: product, price_minor: 100 },
              quantity: 2,
              lineTotalMinor: 200,
            },
          ],
          config,
        ),
      );
      const expire = async () => {
        await db.query(
          "UPDATE online_stock SET expires_at=now()-interval '1 minute' WHERE order_id=$1",
          [orderId],
        );
        await Promise.all([
          service.expireReservation(),
          service.expireReservation(),
        ]);
      };
      await expire();
      expect(publish).toHaveBeenCalledTimes(payment === 'confirmed' ? 0 : 1);
      expect(
        (await stock.config(shopId, [product])).get(product)?.available,
      ).toBe(payment === 'unpaid' ? 2 : 0);
      if (payment === 'awaiting_confirmation') {
        expect(publish.mock.calls[0][0]).toBe('order.review_overdue');
        await db.query(
          "UPDATE orders SET payment_status='not_received' WHERE id=$1",
          [orderId],
        );
        await prisma.$transaction((tx) =>
          stock.paymentChanged(tx, shopId, orderId, false),
        );
        expect(await service.expireReservation()).toBe(false);
        await expire();
        expect(
          (await stock.config(shopId, [product])).get(product)?.available,
        ).toBe(2);
      }
    },
  );
});
