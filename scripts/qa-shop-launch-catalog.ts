import { PrismaClient } from '@prisma/client';
import { StockLedger } from '../src/modules/inventory/stock-ledger';

async function seedCatalog() {
  const url = new URL(process.env.DATABASE_URL ?? '');
  if (
    !['127.0.0.1', 'localhost'].includes(url.hostname) ||
    url.port !== '5543' ||
    url.pathname !== '/shop_launch_qa'
  )
    throw new Error('Expected isolated shop launch QA');
  const db = new PrismaClient({ datasourceUrl: url.href });
  const ledger = new StockLedger();
  try {
    await db.$transaction(async (tx) => {
      for (const fast of [true, false]) {
        const shopId =
          'a1000000-0000-4000-8000-00000000000' + (fast ? '1' : '2');
        const owner = await tx.users.findFirstOrThrow({
          where: {
            shopId,
            role: 'shopkeeper',
            shops: { slug: fast ? 'qa-fast-food' : 'qa-kiryana' },
          },
        });
        const categoryId =
          'a2000000-0000-4000-8000-00000000000' + (fast ? '1' : '2');
        if (await tx.categories.findUnique({ where: { id: categoryId } }))
          continue;
        await tx.categories.create({
          data: { id: categoryId, shopId, name: fast ? 'Burgers' : 'Pantry' },
        });
        const add = async (
          code: string,
          name: string,
          unit: string,
          price: number,
          quantity: number,
          cost: number,
          raw = false,
        ) => {
          const item = await tx.products.create({
            data: {
              shopId,
              categoryId,
              name,
              priceMinor: price,
              prepTimeMinutes: fast ? 10 : 1,
            },
          });
          const measured = unit !== 'piece';
          await tx.$executeRaw`INSERT INTO inventory_items(shop_id,product_id,barcode,plu,unit,kind,minimum,quick_quantities,online_enabled,pos_enabled,pos_price_minor,cost_mode)
            VALUES(${shopId}::uuid,${item.id}::uuid,${'QA' + code},${code},${unit},${raw ? 'raw' : 'finished'},${measured ? 100 : 1},
              ${measured ? [250, 500, 1000] : [1, 2, 3]}::int[],${!raw},${!raw},${price},${quantity ? 'automatic' : 'recipe'})`;
          if (quantity)
            await ledger.post(tx, {
              shopId,
              productId: item.id,
              actorId: owner.id,
              kind: 'opening',
              quantity,
              totalMinor: cost,
              reference: 'QA-opening-' + code,
            });
          return item.id;
        };
        if (fast) {
          const bun = await add(
            '101',
            'Burger bun',
            'piece',
            2000,
            40,
            80000,
            true,
          );
          const patty = await add(
            '102',
            'Chicken patty',
            'piece',
            15000,
            30,
            450000,
            true,
          );
          const burger = await add(
            '103',
            'Chicken burger',
            'piece',
            35000,
            0,
            0,
          );
          for (const ingredient of [bun, patty])
            await tx.$executeRaw`INSERT INTO inventory_recipes(shop_id,product_id,ingredient_id,quantity) VALUES(${shopId}::uuid,${burger}::uuid,${ingredient}::uuid,1)`;
        } else {
          await add('201', 'Basmati rice', 'kg', 16000, 20000, 240000);
          await add('202', 'Cooking oil', 'liter', 60000, 10000, 500000);
        }
        await add('301', 'Mineral water', 'piece', 10000, 24, 192000);
      }
    });
  } finally {
    await db.$disconnect();
  }
}
void seedCatalog();
