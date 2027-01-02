import {
  BadRequestException,
  ConflictException,
  Injectable,
} from '@nestjs/common';
import { Prisma, PrismaClient } from '@prisma/client';
import { linePriceMinor } from './inventory-math';
import { StockLedger } from './stock-ledger';

type Tx = Prisma.TransactionClient;
type Line = {
  sourceLineId: string;
  product: { id: string; price_minor: number };
  quantity: number;
  lineTotalMinor: number;
};
type Config = {
  productId: string;
  unit: string;
  costMode: string;
  manualCostMinor: number | null;
  minimum: number;
  onlineEnabled: boolean;
  isPaused: boolean;
  quickQuantities: number[];
  available: number | null;
};
type Part = {
  sourceLineId: string;
  productId: string;
  itemId: string;
  quantity: number;
  costMinor: number | null;
};
export type WastePart = Pick<Part, 'productId' | 'itemId' | 'quantity'> & {
  sourceLineId?: string;
};
type Hold = {
  state: 'held' | 'consumed' | 'completed' | 'released';
  deduct_at: 'acceptance' | 'completion';
};

@Injectable()
export class OnlineStock {
  constructor(
    private readonly db: PrismaClient,
    private readonly ledger: StockLedger,
  ) {}
  async lines(shopId: string, orderId: string, tx: Tx = this.db) {
    return tx.$queryRaw<
      {
        productId: string;
        sourceLineId: string;
        unit: string;
        costMode: string;
        costMinor: number | null;
        differenceMinor: number;
      }[]
    >`SELECT product_id AS "productId",source_line_id AS "sourceLineId",unit,cost_mode AS "costMode",cost_minor::float8 AS "costMinor",amount_difference_minor AS "differenceMinor" FROM online_stock_lines WHERE shop_id=${shopId}::uuid AND order_id=${orderId}::uuid ORDER BY source_line_id`;
  }
  async paymentChanged(
    tx: Tx,
    shopId: string,
    orderId: string,
    confirmed: boolean,
  ) {
    await tx.$executeRaw`UPDATE online_stock h SET expires_at=CASE WHEN ${confirmed} THEN NULL ELSE now()+make_interval(mins=>reserve_minutes) END,review_alerted_at=NULL
      FROM orders o WHERE h.shop_id=${shopId}::uuid AND h.order_id=${orderId}::uuid AND o.shop_id=h.shop_id AND o.id=h.order_id AND o.status='pending' AND h.state='held'
      `;
  }
  async config(shopId: string, ids: string[], tx: Tx = this.db) {
    if (!ids.length) return new Map<string, Config>();
    const rows = await tx.$queryRaw<
      Config[]
    >`SELECT i.product_id AS "productId",i.unit,i.minimum,i.quick_quantities AS "quickQuantities",
    i.online_enabled AS "onlineEnabled", i.cost_mode AS "costMode",i.manual_cost_minor AS "manualCostMinor",
    (i.paused_indefinitely OR coalesce(i.paused_until>now(),false)) AS "isPaused",
    CASE WHEN i.cost_mode='automatic' THEN greatest(i.on_hand-i.reserved-i.pending_return,0)
      WHEN i.cost_mode='recipe' THEN coalesce((SELECT min(CASE WHEN p.deleted_at IS NOT NULL THEN 0 ELSE greatest(a.on_hand-a.reserved-a.pending_return,0)/r.quantity END)
        FROM inventory_recipes r JOIN inventory_items a ON a.shop_id=r.shop_id AND a.product_id=r.ingredient_id
        JOIN products p ON p.id=a.product_id AND p.shop_id=a.shop_id
        WHERE r.shop_id=i.shop_id AND r.product_id=i.product_id),0) END::float8 AS available
    FROM inventory_items i WHERE i.shop_id=${shopId}::uuid AND i.product_id IN (${Prisma.join(ids.map((id) => Prisma.sql`${id}::uuid`))})`;
    return new Map(rows.map((row) => [row.productId, row]));
  }
  async reserve(
    tx: Tx,
    shopId: string,
    orderId: string,
    lines: Line[],
    config: Map<string, Config>,
  ) {
    if (!config.size) return;
    if (lines.some((line) => !line.sourceLineId))
      throw new ConflictException('Order stock source line is missing');
    const [policy] = await tx.$queryRaw<{ point: string; minutes: number }[]>`
     SELECT coalesce(s.deduct_at,m.deduct_at,'completion') point,coalesce(s.reserve_minutes,m.reserve_minutes,30) minutes
     FROM shops s LEFT JOIN shop_models m ON m.id=s.business_model_id WHERE s.id=${shopId}::uuid`;
    await tx.$executeRaw`INSERT INTO online_stock(shop_id,order_id,deduct_at,reserve_minutes,expires_at,state)
     VALUES(${shopId}::uuid,${orderId}::uuid,${policy.point},${policy.minutes},
       now()+make_interval(mins=>${policy.minutes}::int),'held')`;
    const demand: Part[] = [];
    for (const line of lines) {
      const productId = line.product.id,
        item = config.get(productId);
      const unit = item?.unit ?? 'piece',
        mode = item?.costMode ?? 'unspecified';
      const size = unit === 'piece' ? 1 : 1000;
      const manual =
        mode === 'manual' && item?.manualCostMinor != null
          ? linePriceMinor(line.quantity, item.manualCostMinor, size)
          : null;
      const difference =
        line.lineTotalMinor -
        linePriceMinor(line.quantity, line.product.price_minor, size);
      await tx.$executeRaw`INSERT INTO online_stock_lines(shop_id,order_id,source_line_id,product_id,unit,cost_mode,cost_minor,amount_difference_minor)
       VALUES(${shopId}::uuid,${orderId}::uuid,${line.sourceLineId}::uuid,${productId}::uuid,${unit},${mode},${manual},${difference})`;
      if (mode === 'automatic')
        demand.push({
          productId,
          sourceLineId: line.sourceLineId,
          itemId: productId,
          quantity: line.quantity,
          costMinor: null,
        });
      if (mode === 'recipe') {
        const parts = await tx.$queryRaw<
          { itemId: string; quantity: number }[]
        >`
        SELECT ingredient_id AS "itemId",quantity FROM inventory_recipes WHERE shop_id=${shopId}::uuid AND product_id=${productId}::uuid`;
        if (!parts.length)
          throw new ConflictException('Missing recipe ingredients');
        for (const part of parts)
          demand.push({
            productId,
            sourceLineId: line.sourceLineId,
            itemId: part.itemId,
            quantity: part.quantity * line.quantity,
            costMinor: null,
          });
      }
    }
    demand.sort(
      (a, b) =>
        a.itemId.localeCompare(b.itemId) ||
        a.productId.localeCompare(b.productId) ||
        a.sourceLineId.localeCompare(b.sourceLineId),
    );
    for (const part of demand) {
      await this.ledger.post(tx, {
        shopId,
        productId: part.itemId,
        actorId: null,
        kind: 'reserve',
        quantity: part.quantity,
        reference: orderId + '/' + part.sourceLineId,
      });
      await tx.$executeRaw`INSERT INTO online_stock_parts(shop_id,order_id,source_line_id,product_id,ingredient_id,quantity)
        VALUES(${shopId}::uuid,${orderId}::uuid,${part.sourceLineId}::uuid,${part.productId}::uuid,${part.itemId}::uuid,${part.quantity})`;
    }
  }
  parts(shopId: string, orderId: string, tx: Tx = this.db) {
    return tx.$queryRaw<(Part & { name: string; unit: string })[]>`
     SELECT d.product_id AS "productId",d.source_line_id AS "sourceLineId",d.ingredient_id AS "itemId",d.quantity::float8 AS quantity,d.cost_minor::float8 AS "costMinor",p.name,i.unit
     FROM online_stock_parts d JOIN products p ON p.id=d.ingredient_id AND p.shop_id=d.shop_id
     JOIN inventory_items i ON i.product_id=d.ingredient_id AND i.shop_id=d.shop_id
     WHERE d.shop_id=${shopId}::uuid AND d.order_id=${orderId}::uuid ORDER BY d.ingredient_id,d.product_id,d.source_line_id`;
  }
  async transition(
    tx: Tx,
    shopId: string,
    orderId: string,
    next: string,
    actorId: string | null,
    waste: WastePart[] = [],
    reason?: string,
  ) {
    const [hold] = await tx.$queryRaw<
      Hold[]
    >`SELECT state,deduct_at FROM online_stock WHERE shop_id=${shopId}::uuid AND order_id=${orderId}::uuid FOR UPDATE`;
    if (!hold) return;
    if (hold.state === 'completed' || hold.state === 'released')
      throw new ConflictException('Stock has already been settled');
    const reject = next === 'rejected',
      finish = next === 'done';
    const consume =
      hold.state === 'held' &&
      !reject &&
      (finish || hold.deduct_at === 'acceptance');
    const parts = await this.parts(shopId, orderId, tx);
    const allocations: WastePart[] = waste.map((input) => {
      const matches = parts.filter(
        (part) =>
          part.productId === input.productId &&
          part.itemId === input.itemId &&
          (!input.sourceLineId || part.sourceLineId === input.sourceLineId),
      );
      if (matches.length !== 1)
        throw new BadRequestException(
          matches.length
            ? 'Source line ID is required for an ambiguous wastage allocation'
            : 'Unknown order ingredient allocation',
        );
      return { ...input, sourceLineId: matches[0].sourceLineId };
    });
    const losses = new Map(
      allocations.map((w) => [w.sourceLineId + '/' + w.itemId, w.quantity]),
    );
    if (losses.size !== waste.length || (waste.length && !reject))
      throw new BadRequestException('Invalid wastage allocation');
    const costs = new Map<string, number>();
    for (const part of parts) {
      const { productId, itemId, quantity } = part;
      const key = part.sourceLineId + '/' + itemId;
      const lost = losses.get(key) ?? 0;
      losses.delete(key);
      if (!Number.isSafeInteger(lost) || lost < 0 || lost > quantity)
        throw new BadRequestException('Wastage exceeds order allocation');
      const base = {
        shopId,
        productId: itemId,
        actorId,
        reference: orderId + '/' + part.sourceLineId,
      };
      if (hold.state === 'held' && (reject || consume))
        await this.ledger.post(tx, { ...base, kind: 'release', quantity });
      if (consume) {
        const { costMinor } = await this.ledger.post(tx, {
          ...base,
          kind: 'sale',
          quantity,
        });
        costs.set(
          part.sourceLineId,
          (costs.get(part.sourceLineId) ?? 0) + costMinor,
        );
        await tx.$executeRaw`UPDATE online_stock_parts SET cost_minor=${costMinor} WHERE shop_id=${shopId}::uuid AND order_id=${orderId}::uuid
        AND source_line_id=${part.sourceLineId}::uuid AND ingredient_id=${itemId}::uuid`;
      }
      if (reject) {
        if (hold.state === 'consumed') {
          await this.ledger.post(tx, {
            ...base,
            kind: 'restoration',
            quantity,
            totalMinor: part.costMinor!,
          });
        }
        if (lost) {
          await this.ledger.post(tx, {
            ...base,
            kind: 'waste',
            quantity: lost,
            reason: reason || 'Rejected order',
          });
          await tx.$executeRaw`UPDATE online_stock_parts SET wasted_quantity=${lost} WHERE shop_id=${shopId}::uuid AND order_id=${orderId}::uuid
           AND source_line_id=${part.sourceLineId}::uuid AND ingredient_id=${itemId}::uuid`;
        }
      }
    }
    if (losses.size) throw new BadRequestException('Unknown order ingredient');
    for (const [sourceLineId, cost] of costs)
      await tx.$executeRaw`UPDATE online_stock_lines SET cost_minor=${cost} WHERE shop_id=${shopId}::uuid AND order_id=${orderId}::uuid AND source_line_id=${sourceLineId}::uuid`;
    const state = reject
      ? 'released'
      : finish
        ? 'completed'
        : consume
          ? 'consumed'
          : hold.state;
    await tx.$executeRaw`UPDATE online_stock SET state=${state},expires_at=NULL WHERE shop_id=${shopId}::uuid AND order_id=${orderId}::uuid`;
  }
}
