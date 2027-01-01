import {
  BadRequestException,
  ConflictException,
  Injectable,
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { recipeDemand } from '../inventory/inventory-math';
import { StockLedger } from '../inventory/stock-ledger';

type TableStockItemInput = {
  productId: string;
  quantity: number;
  name?: string;
  unitPriceMinor?: number;
};

type TableStockItemSnapshot = {
  productId: string;
  quantity: number;
  name: string;
  unitPriceMinor: number;
  unit: 'piece' | 'kg' | 'liter';
  costMode: 'automatic' | 'recipe' | 'manual' | 'unspecified';
  costMinor: number | null;
};

type ProductRow = {
  id: string;
  name: string;
  price_minor: number;
  unit: string | null;
  cost_mode: string | null;
  manual_cost_minor: number | null;
  ingredients: Array<{ itemId: string; quantity: number }>;
};

@Injectable()
export class TableStockService {
  constructor(private readonly stock: StockLedger) {}

  /**
   * Called inside the transaction that writes the table round. Stock and cost
   * component snapshots therefore roll back with the bill item and kitchen ticket.
   */
  async consumeTableItemsInTransaction(input: {
    tx: Prisma.TransactionClient;
    shopId: string;
    sessionId: string;
    actorId: string;
    roundKey: string;
    items: TableStockItemInput[];
  }): Promise<TableStockItemSnapshot[]> {
    const { tx, shopId, sessionId, actorId, roundKey, items } = input;
    if (!roundKey.trim() || roundKey.length > 120)
      throw new BadRequestException('A valid table round key is required');
    if (!items.length) return [];
    if (new Set(items.map((item) => item.productId)).size !== items.length)
      throw new BadRequestException('Table round contains duplicate products');
    for (const item of items) {
      if (!Number.isFinite(item.quantity) || item.quantity <= 0)
        throw new BadRequestException('Table quantities must be positive');
    }

    const ids = items.map((item) => item.productId);
    const products = await tx.$queryRaw<ProductRow[]>`
      SELECT p.id,p.name,coalesce(i.pos_price_minor,p.price_minor) AS price_minor,
        i.unit,i.cost_mode,i.manual_cost_minor,
        coalesce((SELECT jsonb_agg(jsonb_build_object('itemId',r.ingredient_id,'quantity',r.quantity)
          ORDER BY r.ingredient_id) FROM inventory_recipes r
          WHERE r.shop_id=p.shop_id AND r.product_id=p.id),'[]'::jsonb) AS ingredients
      FROM products p LEFT JOIN inventory_items i ON i.shop_id=p.shop_id AND i.product_id=p.id
      WHERE p.shop_id=${shopId}::uuid AND p.id IN (${Prisma.join(ids.map((id) => Prisma.sql`${id}::uuid`))})
        AND p.deleted_at IS NULL AND p.is_active=true`;
    const byId = new Map(products.map((product) => [product.id, product]));
    if (byId.size !== items.length)
      throw new BadRequestException(
        'One or more table products are unavailable',
      );

    const contributors = new Map<
      string,
      Array<{ sourceProductId: string; quantity: number }>
    >();
    const recipeItems = items.filter(
      (item) => byId.get(item.productId)?.cost_mode === 'recipe',
    );
    for (const item of items) {
      const product = byId.get(item.productId)!;
      if (product.cost_mode === 'automatic') {
        const units = this.toStockUnits(item.quantity, product.unit);
        const rows = contributors.get(product.id) ?? [];
        rows.push({ sourceProductId: product.id, quantity: units });
        contributors.set(product.id, rows);
      }
      if (product.cost_mode === 'recipe' && product.unit !== 'piece')
        throw new ConflictException('Recipe products must use piece units');
    }
    const demand = recipeDemand(
      recipeItems.map((item) => ({
        servings: this.toStockUnits(item.quantity, 'piece'),
        ingredients: byId.get(item.productId)!.ingredients,
      })),
    );
    for (const item of recipeItems) {
      const servings = this.toStockUnits(item.quantity, 'piece');
      for (const ingredient of byId.get(item.productId)!.ingredients) {
        const rows = contributors.get(ingredient.itemId) ?? [];
        rows.push({
          sourceProductId: item.productId,
          quantity: ingredient.quantity * servings,
        });
        contributors.set(ingredient.itemId, rows);
      }
    }
    for (const [id, quantity] of demand) {
      const contributorTotal = (contributors.get(id) ?? []).reduce(
        (sum, row) => sum + row.quantity,
        0,
      );
      if (contributorTotal !== quantity)
        throw new ConflictException(
          'Recipe stock demand could not be reconciled',
        );
    }

    const itemCosts = new Map<string, number>();
    for (const [componentId, rows] of [...contributors.entries()].sort(
      ([a], [b]) => a.localeCompare(b),
    )) {
      const quantity = rows.reduce((sum, row) => sum + row.quantity, 0);
      const pause = await tx.$queryRaw<
        Array<{ paused_indefinitely: boolean; paused_until: Date | null }>
      >`
        SELECT paused_indefinitely,paused_until FROM inventory_items
        WHERE shop_id=${shopId}::uuid AND product_id=${componentId}::uuid FOR UPDATE`;
      if (!pause.length)
        throw new ConflictException(
          'A table item or recipe ingredient is not tracked',
        );
      if (
        pause[0].paused_indefinitely ||
        (pause[0].paused_until && pause[0].paused_until > new Date())
      )
        throw new ConflictException(
          'A stock item in this table round is temporarily paused',
        );
      const posted = await this.stock.post(tx, {
        shopId,
        actorId,
        productId: componentId,
        kind: 'sale',
        quantity,
        reference: this.movementReference(sessionId, roundKey, componentId),
      });
      let allocated = 0;
      for (const [index, row] of rows.entries()) {
        const costMinor =
          index === rows.length - 1
            ? posted.costMinor - allocated
            : Math.floor((posted.costMinor * row.quantity) / quantity);
        allocated += costMinor;
        itemCosts.set(
          row.sourceProductId,
          (itemCosts.get(row.sourceProductId) ?? 0) + costMinor,
        );
        await tx.$executeRaw`
          INSERT INTO table_stock_components(shop_id,session_id,round_key,source_product_id,component_product_id,
            quantity,cost_minor,movement_id)
          VALUES(${shopId}::uuid,${sessionId}::uuid,${roundKey},${row.sourceProductId}::uuid,
            ${componentId}::uuid,${row.quantity},${costMinor},${posted.id}::uuid)`;
      }
    }

    return items.map((item) => {
      const product = byId.get(item.productId)!;
      const unit = (product.unit ?? 'piece') as TableStockItemSnapshot['unit'];
      const costMode = (product.cost_mode ??
        'unspecified') as TableStockItemSnapshot['costMode'];
      let costMinor: number | null = null;
      if (costMode === 'automatic' || costMode === 'recipe')
        costMinor = itemCosts.get(product.id) ?? 0;
      if (costMode === 'manual' && product.manual_cost_minor !== null) {
        const unitSize = unit === 'piece' ? 1 : 1000;
        const units = this.toStockUnits(item.quantity, unit);
        costMinor = Math.floor(
          (Number(product.manual_cost_minor) * units * 2 + unitSize) /
            (2 * unitSize),
        );
      }
      return {
        productId: item.productId,
        quantity: item.quantity,
        name: item.name ?? product.name,
        unitPriceMinor: item.unitPriceMinor ?? Number(product.price_minor),
        unit,
        costMode,
        costMinor,
      };
    });
  }

  /** Called only after a final share is confirmed; safe to call again from closeTable. */
  async recognizeTableSaleInTransaction(input: {
    tx: Prisma.TransactionClient;
    shopId: string;
    sessionId: string;
    actorId: string;
  }): Promise<{
    saleId: string;
    saleNumber: string;
    alreadyRecognized: boolean;
  }> {
    const { tx, shopId, sessionId, actorId } = input;
    const [session] = await tx.$queryRaw<
      Array<{
        state: string;
        sale_id: string | null;
        discount_minor: number;
        rounding_minor: number;
      }>
    >`
      SELECT state,recognized_sale_id AS sale_id,discount_minor,rounding_minor
      FROM table_sessions WHERE shop_id=${shopId}::uuid AND id=${sessionId}::uuid FOR UPDATE`;
    if (!session) throw new ConflictException('Table session was not found');
    if (session.sale_id) {
      const [existing] = await tx.$queryRaw<Array<{ sale_number: bigint }>>`
        SELECT sale_number FROM sales WHERE shop_id=${shopId}::uuid AND id=${session.sale_id}::uuid`;
      if (!existing)
        throw new ConflictException('Recognized table sale is missing');
      return {
        saleId: session.sale_id,
        saleNumber: String(existing.sale_number),
        alreadyRecognized: true,
      };
    }
    const [shares] = await tx.$queryRaw<
      Array<{ count: bigint; settled: bigint; total: bigint }>
    >`
      SELECT count(*) AS count,
        count(*) FILTER (WHERE paid_minor=total_minor AND total_minor>0) AS settled,
        coalesce(sum(total_minor),0) AS total
      FROM table_bill_splits WHERE shop_id=${shopId}::uuid AND session_id=${sessionId}::uuid`;
    if (
      Number(shares.count) === 0 ||
      Number(shares.count) !== Number(shares.settled)
    )
      throw new ConflictException(
        'Every table share must be settled before sale recognition',
      );
    const pending = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM table_share_payments WHERE shop_id=${shopId}::uuid AND session_id=${sessionId}::uuid
        AND status='pending' LIMIT 1`;
    if (pending.length)
      throw new ConflictException('A table payment is still pending');

    const billItems = await tx.$queryRaw<
      Array<{
        id: string;
        product_id: string | null;
        name: string;
        unit: string;
        cost_mode: string;
        quantity: string;
        unit_price_minor: number;
        line_total_minor: number;
        cost_minor: bigint | null;
        cancelled_quantity: string;
        recipe: Array<{ itemId: string; quantity: number }>;
      }>
    >`
      SELECT b.id,b.product_id,b.name,b.inventory_unit AS unit,b.cost_mode_snapshot AS cost_mode,
        b.quantity::text,b.unit_price_minor,b.line_total_minor,b.cost_minor_snapshot AS cost_minor,
        b.cancelled_quantity::text,
        coalesce((SELECT jsonb_agg(jsonb_build_object('itemId',c.component_product_id,
          'quantity',greatest(1,(c.quantity / greatest(1,round((b.quantity-b.cancelled_quantity)*
            CASE WHEN b.inventory_unit='piece' THEN 1 ELSE 1000 END)))::int)) ORDER BY c.component_product_id)
          FROM table_stock_components c WHERE c.shop_id=b.shop_id AND c.session_id=b.session_id
            AND c.round_key=b.round_key AND c.source_product_id=b.product_id AND c.state='consumed'),'[]'::jsonb) AS recipe
      FROM table_bill_items b WHERE b.shop_id=${shopId}::uuid AND b.session_id=${sessionId}::uuid
        AND b.quantity>b.cancelled_quantity ORDER BY b.created_at,b.id FOR UPDATE`;
    if (!billItems.length)
      throw new ConflictException(
        'A table sale requires at least one active item',
      );

    const rawSubtotal = billItems.reduce(
      (sum, item) => sum + item.line_total_minor,
      0,
    );
    const subtotalMinor =
      rawSubtotal + Math.max(0, Number(session.rounding_minor));
    const discountMinor =
      Number(session.discount_minor) +
      Math.max(0, -Number(session.rounding_minor));
    const totalMinor = subtotalMinor - discountMinor;
    if (
      discountMinor > subtotalMinor ||
      totalMinor < 0 ||
      !Number.isSafeInteger(totalMinor)
    )
      throw new ConflictException('Table bill adjustments are invalid');

    const [counter] = await tx.$queryRaw<Array<{ last_number: bigint }>>`
      INSERT INTO pos_sale_counters(shop_id,last_number) VALUES(${shopId}::uuid,1)
      ON CONFLICT(shop_id) DO UPDATE SET last_number=pos_sale_counters.last_number+1,updated_at=now()
      RETURNING last_number`;
    const saleId = randomUUID();
    const saleNumber = String(counter.last_number);
    const knownCosts = billItems.map((item) =>
      item.cost_minor === null ? null : Number(item.cost_minor),
    );
    const saleCost = knownCosts.every((cost) => cost !== null)
      ? knownCosts.reduce<number>((sum, cost) => sum + (cost ?? 0), 0)
      : null;
    await tx.$executeRaw`
      INSERT INTO sales(id,shop_id,sale_number,channel,status,subtotal_minor,discount_minor,total_minor,
        paid_minor,outstanding_minor,cost_minor,opened_by,completed_by)
      VALUES(${saleId}::uuid,${shopId}::uuid,${counter.last_number},'table','completed',${subtotalMinor},
        ${discountMinor},${totalMinor},${totalMinor},0,${saleCost},${actorId}::uuid,${actorId}::uuid)`;

    const discountParts = this.proportional(
      discountMinor,
      billItems.map((item) => item.line_total_minor),
    );
    for (const [index, item] of billItems.entries()) {
      const unit = item.unit as 'piece' | 'kg' | 'liter';
      const quantity = this.toStockUnits(
        Number(item.quantity) - Number(item.cancelled_quantity),
        unit,
      );
      const gross = item.line_total_minor;
      const lineDiscount = discountParts[index];
      await tx.$executeRaw`
        INSERT INTO sale_lines(shop_id,sale_id,product_id,product_name,unit,unit_size,quantity,
          unit_price_minor,gross_minor,discount_minor,total_minor,cost_minor,cost_mode,recipe_snapshot)
        VALUES(${shopId}::uuid,${saleId}::uuid,${item.product_id}::uuid,${item.name},${unit},
          ${unit === 'piece' ? 1 : 1000},${quantity},${item.unit_price_minor},${gross},${lineDiscount},
          ${gross - lineDiscount},${item.cost_minor},${item.cost_mode},${JSON.stringify(item.recipe)}::jsonb)`;
      await tx.$executeRaw`
        UPDATE table_bill_items SET sale_recognized_at=now()
        WHERE shop_id=${shopId}::uuid AND id=${item.id}::uuid`;
    }
    if (Number(session.rounding_minor) > 0) {
      await tx.$executeRaw`
        INSERT INTO sale_lines(shop_id,sale_id,product_id,product_name,unit,unit_size,quantity,
          unit_price_minor,gross_minor,discount_minor,total_minor,cost_minor,cost_mode,recipe_snapshot)
        VALUES(${shopId}::uuid,${saleId}::uuid,NULL,'Rounding adjustment','piece',1,1,
          ${Number(session.rounding_minor)},${Number(session.rounding_minor)},0,${Number(session.rounding_minor)},
          0,'unspecified','[]'::jsonb)`;
    }
    await tx.$executeRaw`
      INSERT INTO sale_tenders(shop_id,sale_id,kind,method,amount_minor,reference,actor_id)
      SELECT p.shop_id,${saleId}::uuid,CASE WHEN p.method='credit' THEN 'credit' ELSE 'payment' END,
        p.method,p.amount_minor,'table-payment:'||p.id::text,p.confirmed_by
      FROM table_share_payments p WHERE p.shop_id=${shopId}::uuid AND p.session_id=${sessionId}::uuid
        AND p.status='confirmed' ORDER BY p.id`;
    await tx.$executeRaw`
      UPDATE table_sessions SET recognized_sale_id=${saleId}::uuid,updated_at=now()
      WHERE shop_id=${shopId}::uuid AND id=${sessionId}::uuid AND recognized_sale_id IS NULL`;
    return { saleId, saleNumber, alreadyRecognized: false };
  }

  /** Cancel an unpaid table line. Stock was already removed at entry. */
  async cancelTableItemInTransaction(input: {
    tx: Prisma.TransactionClient;
    shopId: string;
    sessionId: string;
    billItemId: string;
    actorId: string;
    reason: string;
    disposition: 'unused' | 'wasted';
  }): Promise<{ billItemId: string; alreadyCancelled: boolean }> {
    const { tx, shopId, sessionId, billItemId, actorId, disposition } = input;
    const reason = input.reason.trim();
    if (!reason || reason.length > 500)
      throw new BadRequestException('A cancellation reason is required');
    const [item] = await tx.$queryRaw<
      Array<{
        id: string;
        round_key: string;
        product_id: string | null;
        quantity: string;
        cancelled_quantity: string;
        cancel_disposition: string | null;
        sale_recognized_at: Date | null;
      }>
    >`
      SELECT id,round_key,product_id,quantity::text,cancelled_quantity::text,
        cancel_disposition,sale_recognized_at
      FROM table_bill_items WHERE shop_id=${shopId}::uuid AND session_id=${sessionId}::uuid
        AND id=${billItemId}::uuid FOR UPDATE`;
    if (!item) throw new ConflictException('Table bill item was not found');
    if (item.sale_recognized_at)
      throw new ConflictException('Settled table items require a POS return');
    if (Number(item.cancelled_quantity) >= Number(item.quantity)) {
      if (item.cancel_disposition === disposition)
        return { billItemId, alreadyCancelled: true };
      throw new ConflictException(
        'Table item was already cancelled differently',
      );
    }

    const paidAllocation = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT x.split_id AS id FROM table_bill_split_items x
      JOIN table_bill_splits s ON s.shop_id=x.shop_id AND s.session_id=x.session_id AND s.id=x.split_id
      WHERE x.shop_id=${shopId}::uuid AND x.session_id=${sessionId}::uuid AND x.bill_item_id=${billItemId}::uuid
        AND s.paid_minor>0 LIMIT 1`;
    if (paidAllocation.length)
      throw new ConflictException(
        'Items allocated to a paid share cannot be cancelled',
      );

    const components = await tx.$queryRaw<
      Array<{
        id: string;
        component_product_id: string;
        quantity: bigint;
        cost_minor: bigint;
        state: string;
      }>
    >`
      SELECT c.id,c.component_product_id,c.quantity,c.cost_minor,c.state
      FROM table_stock_components c WHERE c.shop_id=${shopId}::uuid AND c.session_id=${sessionId}::uuid
        AND c.round_key=${item.round_key} AND c.source_product_id=${item.product_id}::uuid
        AND c.state='consumed' ORDER BY c.component_product_id FOR UPDATE`;
    if (disposition === 'unused') {
      for (const component of components) {
        const restored = await this.stock.post(tx, {
          shopId,
          productId: component.component_product_id,
          actorId,
          kind: 'restoration',
          quantity: Number(component.quantity),
          totalMinor: Number(component.cost_minor),
          reference: this.cancellationReference(
            sessionId,
            item.round_key,
            item.product_id!,
            component.component_product_id,
          ),
        });
        await tx.$executeRaw`
          UPDATE table_stock_components SET state='restored',reversal_movement_id=${restored.id}::uuid,updated_at=now()
          WHERE shop_id=${shopId}::uuid AND id=${component.id}::uuid AND state='consumed'`;
      }
    } else {
      // The entry sale movement already removed this stock. Marking these components as
      // wasted reclassifies their cost without removing a second quantity from inventory.
      await tx.$executeRaw`
        UPDATE table_stock_components SET state='wasted',updated_at=now()
        WHERE shop_id=${shopId}::uuid AND session_id=${sessionId}::uuid AND round_key=${item.round_key}
          AND source_product_id=${item.product_id}::uuid AND state='consumed'`;
    }

    const allocations = await tx.$queryRaw<
      Array<{ split_id: string; allocated_minor: number }>
    >`
      SELECT split_id,allocated_minor FROM table_bill_split_items
      WHERE shop_id=${shopId}::uuid AND session_id=${sessionId}::uuid AND bill_item_id=${billItemId}::uuid
      FOR UPDATE`;
    for (const allocation of allocations) {
      await tx.$executeRaw`
        UPDATE table_bill_splits SET total_minor=total_minor-${allocation.allocated_minor},updated_at=now()
        WHERE shop_id=${shopId}::uuid AND session_id=${sessionId}::uuid AND id=${allocation.split_id}::uuid`;
    }
    await tx.$executeRaw`
      DELETE FROM table_bill_split_items WHERE shop_id=${shopId}::uuid AND session_id=${sessionId}::uuid
        AND bill_item_id=${billItemId}::uuid`;
    await tx.$executeRaw`
      UPDATE table_bill_items SET cancelled_quantity=quantity,cancel_reason=${reason},
        cancel_disposition=${disposition},cancelled_at=now()
      WHERE shop_id=${shopId}::uuid AND session_id=${sessionId}::uuid AND id=${billItemId}::uuid`;
    return { billItemId, alreadyCancelled: false };
  }

  private toStockUnits(quantity: number, unit: string | null): number {
    const scale = unit === 'piece' || unit === null ? 1 : 1000;
    const units = Math.round(quantity * scale);
    if (
      !Number.isSafeInteger(units) ||
      units <= 0 ||
      Math.abs(units / scale - quantity) > 0.0000001
    )
      throw new BadRequestException(
        'Table quantity does not match the inventory unit precision',
      );
    return units;
  }

  private movementReference(
    sessionId: string,
    roundKey: string,
    componentProductId: string,
  ) {
    const round = createHash('sha256')
      .update(roundKey)
      .digest('hex')
      .slice(0, 32);
    return `table:${sessionId}:${round}:${componentProductId}:sale`;
  }

  private cancellationReference(
    sessionId: string,
    roundKey: string,
    sourceProductId: string,
    componentProductId: string,
  ) {
    const round = createHash('sha256')
      .update(roundKey)
      .digest('hex')
      .slice(0, 32);
    return `table:${sessionId}:${round}:${sourceProductId}:${componentProductId}:restore`;
  }

  private proportional(total: number, weights: number[]): number[] {
    if (!weights.length) return [];
    const weightTotal = weights.reduce((sum, weight) => sum + weight, 0);
    if (!weightTotal)
      return weights.map((_, index) =>
        index === weights.length - 1 ? total : 0,
      );
    let allocated = 0;
    return weights.map((weight, index) => {
      const part =
        index === weights.length - 1
          ? total - allocated
          : Math.floor((total * weight) / weightTotal);
      allocated += part;
      return part;
    });
  }
}
