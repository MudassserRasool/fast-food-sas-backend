import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { serializable } from '../../core/database/transaction-context';
import type { PaginationDto } from '../../common/dto/pagination.dto';
import type { ItemDto, MovementDto } from './inventory.dto';
import { StockLedger } from './stock-ledger';

const itemColumns = Prisma.sql`
 i.product_id AS "productId",p.name AS "productName",i.barcode,i.plu,i.unit,i.kind,i.minimum,
 i.quick_quantities AS "quickQuantities",i.low_stock AS "lowStock",i.online_enabled AS "onlineEnabled",
 i.pos_enabled AS "posEnabled",i.pos_price_minor AS "posPriceMinor",i.cost_mode AS "costMode",
 i.manual_cost_minor AS "manualCostMinor",i.paused_until AS "pausedUntil",
 i.paused_indefinitely AS "pausedIndefinitely",i.on_hand::float8 AS "onHand",i.reserved::float8 AS reserved,
 i.pending_return::float8 AS "pendingReturn",i.value_minor::float8 AS "valueMinor",i.updated_at AS "updatedAt",
 coalesce((SELECT jsonb_agg(jsonb_build_object('name',a.name,'units',a.units) ORDER BY a.name)
 FROM inventory_packs a WHERE a.shop_id=i.shop_id AND a.product_id=i.product_id),'[]') AS packs,
 coalesce((SELECT jsonb_agg(jsonb_build_object('itemId',a.ingredient_id,'quantity',a.quantity) ORDER BY a.ingredient_id)
 FROM inventory_recipes a WHERE a.shop_id=i.shop_id AND a.product_id=i.product_id),'[]') AS ingredients`;
const movementColumns = Prisma.sql`m.id,m.product_id AS "productId",p.name AS "productName",m.kind,
 m.quantity_delta::float8 AS "quantityDelta",m.reserved_delta::float8 AS "reservedDelta",m.pending_delta::float8 AS "pendingDelta",
 m.value_delta_minor::float8 AS "valueDeltaMinor",m.reference,m.actor_id AS "actorId",m.reason,
 m.expires_on::text AS "expiresOn",m.created_at AS "createdAt"`;

@Injectable()
export class InventoryService {
  constructor(
    private readonly db: PrismaClient,
    private readonly ledger: StockLedger,
  ) {}
  private async page(
    shopId: string,
    { page, limit }: PaginationDto,
    items: boolean,
  ) {
    const from = items
      ? Prisma.sql`FROM inventory_items i JOIN products p ON p.shop_id=i.shop_id AND p.id=i.product_id
    WHERE i.shop_id=${shopId}::uuid AND p.deleted_at IS NULL`
      : Prisma.sql`FROM stock_movements m JOIN products p ON p.shop_id=m.shop_id AND p.id=m.product_id WHERE m.shop_id=${shopId}::uuid`;
    const order = items
      ? Prisma.sql`p.name,p.id`
      : Prisma.sql`m.created_at DESC,m.id DESC`;
    const [data, [count]] = await this.db.$transaction(
      [
        this.db.$queryRaw<
          Record<string, unknown>[]
        >`SELECT ${items ? itemColumns : movementColumns} ${from} ORDER BY ${order} LIMIT ${limit} OFFSET ${(page - 1) * limit}`,
        this.db.$queryRaw<
          { total: number }[]
        >`SELECT count(*)::int AS total ${from}`,
      ],
      { isolationLevel: 'RepeatableRead' },
    );
    return { data, meta: { page, limit, total: count.total } };
  }
  items(shopId: string, page: PaginationDto) {
    return this.page(shopId, page, true);
  }
  movements(shopId: string, page: PaginationDto) {
    return this.page(shopId, page, false);
  }

  async save(shopId: string, id: string, input: ItemDto) {
    const {
      unit,
      kind,
      costMode,
      packs,
      ingredients,
      minimum,
      quickQuantities,
    } = input;
    if (kind === 'raw' && (input.onlineEnabled || input.posEnabled))
      throw new BadRequestException('Raw materials cannot be listed for sale');
    if (
      (costMode === 'recipe') !== ingredients.length > 0 ||
      (costMode === 'recipe' && unit !== 'piece')
    )
      throw new BadRequestException(
        'Recipes require a piece unit and at least one ingredient',
      );
    if ((costMode === 'manual') !== (input.manualCostMinor != null))
      throw new BadRequestException('Enter cost only for manual costing');
    if (quickQuantities.some((q) => q < minimum))
      throw new BadRequestException('Quick quantities must meet the minimum');
    if (
      new Set(packs.map((p) => p.name.trim().toLowerCase())).size !==
        packs.length ||
      new Set(ingredients.map((i) => i.itemId.toLowerCase())).size !==
        ingredients.length
    )
      throw new BadRequestException('Duplicate package or ingredient');
    try {
      return await serializable(this.db, async (tx) => {
        const product = await tx.products.findFirst({
          where: { id, shopId, deletedAt: null },
          select: { id: true },
        });
        if (!product) throw new NotFoundException('Product not found');
        const [old] = await tx.$queryRaw<
          { unit: string; barcode: string; plu: string; cost_mode: string }[]
        >`
        SELECT unit,barcode,plu,cost_mode FROM inventory_items WHERE shop_id=${shopId}::uuid AND product_id=${id}::uuid FOR UPDATE`;
        if (old && (old.unit !== unit || old.cost_mode !== costMode)) {
          const [status] = await tx.$queryRaw<
            { linked: boolean; stocked: boolean; posted: boolean }[]
          >`
          SELECT EXISTS(SELECT FROM inventory_recipes WHERE shop_id=${shopId}::uuid AND ingredient_id=${id}::uuid) linked,
          EXISTS(SELECT FROM inventory_items WHERE shop_id=${shopId}::uuid AND product_id=${id}::uuid AND (on_hand<>0 OR value_minor<>0)) stocked,
          EXISTS(SELECT FROM stock_movements WHERE shop_id=${shopId}::uuid AND product_id=${id}::uuid) posted`;
          if (
            status.linked ||
            status.stocked ||
            (old.unit !== unit && status.posted)
          )
            throw new ConflictException(
              'This item has stock, unit history or dependent recipes',
            );
        }
        if (ingredients.length) {
          const rows = await tx.$queryRaw<
            unknown[]
          >`SELECT i.product_id FROM inventory_items i JOIN products p
         ON p.id=i.product_id AND p.shop_id=i.shop_id WHERE i.shop_id=${shopId}::uuid AND p.deleted_at IS NULL
         AND i.product_id<>${id}::uuid AND i.cost_mode='automatic'
         AND i.product_id IN (${Prisma.join(ingredients.map((i) => Prisma.sql`${i.itemId}::uuid`))}) ORDER BY i.product_id FOR SHARE OF i`;
          if (rows.length !== ingredients.length)
            throw new BadRequestException(
              'Choose tracked ingredients from this shop',
            );
        }
        const barcode =
          input.barcode?.trim() ||
          old?.barcode ||
          'IN' + randomUUID().replaceAll('-', '').slice(0, 16).toUpperCase();
        let plu = input.plu || old?.plu;
        if (!plu) {
          const [next] = await tx.$queryRaw<
            { code: string }[]
          >`SELECT n::text AS code FROM generate_series(101, (SELECT count(*)::int + 101 FROM inventory_items WHERE shop_id=${shopId}::uuid)) n
          WHERE NOT EXISTS(SELECT FROM inventory_items WHERE shop_id=${shopId}::uuid AND plu=n::text) LIMIT 1`;
          plu = next.code;
        }
        await tx.$executeRaw`INSERT INTO inventory_items(shop_id,product_id,barcode,plu,unit,kind,minimum,quick_quantities,low_stock,
        online_enabled,pos_enabled,pos_price_minor,cost_mode,manual_cost_minor,paused_until,paused_indefinitely)
        VALUES(${shopId}::uuid,${id}::uuid,${barcode},${plu},${unit},${kind},${minimum},${quickQuantities}::integer[],${input.lowStock ?? null},
         ${input.onlineEnabled},${input.posEnabled},${input.posPriceMinor},${costMode},${input.manualCostMinor ?? null},${input.pausedUntil ?? null}::timestamptz,${input.pausedIndefinitely})
        ON CONFLICT(shop_id,product_id) DO UPDATE SET barcode=excluded.barcode,plu=excluded.plu,unit=excluded.unit,kind=excluded.kind,
        minimum=excluded.minimum,quick_quantities=excluded.quick_quantities,low_stock=excluded.low_stock,online_enabled=excluded.online_enabled,
        pos_enabled=excluded.pos_enabled,pos_price_minor=excluded.pos_price_minor,cost_mode=excluded.cost_mode,manual_cost_minor=excluded.manual_cost_minor,
        paused_until=excluded.paused_until,paused_indefinitely=excluded.paused_indefinitely,updated_at=now()`;
        await tx.$executeRaw`DELETE FROM inventory_packs WHERE shop_id=${shopId}::uuid AND product_id=${id}::uuid`;
        await tx.$executeRaw`DELETE FROM inventory_recipes WHERE shop_id=${shopId}::uuid AND product_id=${id}::uuid`;
        if (packs.length)
          await tx.$executeRaw`INSERT INTO inventory_packs(shop_id,product_id,name,units) VALUES
        ${Prisma.join(packs.map((p) => Prisma.sql`(${shopId}::uuid,${id}::uuid,${p.name.trim()},${p.units})`))}`;
        if (ingredients.length)
          await tx.$executeRaw`INSERT INTO inventory_recipes(shop_id,product_id,ingredient_id,quantity) VALUES
        ${Prisma.join(ingredients.map((i) => Prisma.sql`(${shopId}::uuid,${id}::uuid,${i.itemId}::uuid,${i.quantity})`))}`;
        const [item] = await tx.$queryRaw<
          Record<string, unknown>[]
        >`SELECT ${itemColumns} FROM inventory_items i JOIN products p ON p.id=i.product_id
       AND p.shop_id=i.shop_id WHERE i.shop_id=${shopId}::uuid AND i.product_id=${id}::uuid`;
        return item;
      });
    } catch (e) {
      if (
        e instanceof Prisma.PrismaClientKnownRequestError &&
        e.meta?.code === '23505'
      )
        throw new ConflictException('Barcode or short code already in use');
      throw e;
    }
  }

  post(shopId: string, actorId: string, input: MovementDto) {
    const { productId, quantityDelta, kind, reason, expiresOn, reference } =
      input;
    if ((kind === 'purchase' || kind === 'opening') && quantityDelta <= 0)
      throw new BadRequestException('Receipt must add stock');
    if ((kind === 'damage' || kind === 'expiry') && quantityDelta >= 0)
      throw new BadRequestException('Write-off must remove stock');
    return serializable(this.db, async (tx) => {
      const posted = await this.ledger.post(tx, {
        shopId,
        actorId,
        productId,
        kind,
        quantity: Math.abs(quantityDelta),
        decrease: quantityDelta < 0,
        totalMinor: input.valueDeltaMinor,
        reason,
        expiresOn,
        reference,
      });
      const [movement] = await tx.$queryRaw<
        Record<string, unknown>[]
      >`SELECT ${movementColumns} FROM stock_movements m JOIN products p
       ON p.id=m.product_id AND p.shop_id=m.shop_id WHERE m.id=${posted.id}::uuid AND m.shop_id=${shopId}::uuid`;
      return movement;
    });
  }
}
