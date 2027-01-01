import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { consume } from './inventory-math';

export type StockMovementInput = {
  shopId: string;
  productId: string;
  actorId: string | null;
  kind:
    | 'opening'
    | 'purchase'
    | 'adjustment'
    | 'damage'
    | 'expiry'
    | 'sale'
    | 'customer_return'
    | 'supplier_return'
    | 'replacement'
    | 'reserve'
    | 'release'
    | 'quarantine'
    | 'unquarantine'
    | 'restoration'
    | 'waste';
  quantity: number;
  reference: string;
  totalMinor?: number;
  reason?: string;
  expiresOn?: string;
  decrease?: boolean;
  /** Only an authorized POS checkout may use the shop's shortage policy. */
  shortageReason?: string;
};

interface StockRow {
  on_hand: bigint;
  value_minor: bigint;
  reserved: bigint;
  pending_return: bigint;
  cost_mode: string;
}

@Injectable()
export class StockLedger {
  /** The caller owns the transaction. Always lock compound orders by sorted product ID. */
  async post(tx: Prisma.TransactionClient, input: StockMovementInput) {
    const { shopId, productId, quantity, kind, actorId } = input;
    const reference = input.reference.trim();
    let reason = input.reason?.trim() || null;
    let provisional: number | undefined;
    let correction: number | undefined;
    if (
      !reference ||
      reference.length > 200 ||
      !Number.isSafeInteger(quantity) ||
      quantity <= 0
    )
      throw new BadRequestException(
        'A reference and positive whole quantity are required',
      );
    if (['damage', 'expiry', 'adjustment', 'waste'].includes(kind) && !reason)
      throw new BadRequestException('Please enter a movement reason');
    const [row] = await tx.$queryRaw<StockRow[]>`
      SELECT on_hand, reserved, pending_return, value_minor, cost_mode FROM inventory_items
      WHERE shop_id=${shopId}::uuid AND product_id=${productId}::uuid FOR UPDATE`;
    if (!row) throw new NotFoundException('Inventory item not found');
    if (row.cost_mode !== 'automatic')
      throw new ConflictException('Track this item before posting stock');
    const stock = {
      quantity: Number(row.on_hand),
      valueMinor: Number(row.value_minor),
    };
    const available = Number(row.on_hand - row.reserved - row.pending_return);
    let delta = 0,
      reserved = 0,
      pending = 0,
      value = 0;
    const requireAvailable = () => {
      if (quantity > available)
        throw new ConflictException('Insufficient available stock');
    };
    switch (kind) {
      case 'reserve':
        requireAvailable();
        reserved = quantity;
        break;
      case 'release':
        if (quantity > row.reserved)
          throw new ConflictException('Not enough reserved stock');
        reserved = -quantity;
        break;
      case 'quarantine':
        requireAvailable();
        pending = quantity;
        break;
      case 'unquarantine':
        if (quantity > row.pending_return)
          throw new ConflictException('Not enough pending stock');
        pending = -quantity;
        break;
      case 'supplier_return':
        if (quantity > row.pending_return)
          throw new ConflictException('Not enough pending stock');
        pending = -quantity;
        delta = -quantity;
        break;
      case 'sale': {
        if (quantity <= available) {
          delta = -quantity;
          break;
        }
        const explanation = input.shortageReason?.trim();
        if (
          !explanation ||
          explanation.length > 500 ||
          row.reserved > 0n ||
          row.pending_return > 0n
        )
          requireAvailable();
        const [policy] = await tx.$queryRaw<{ allowed: boolean }[]>`
          SELECT coalesce(s.allow_shortage,m.allow_shortage,false) AS allowed
          FROM shops s LEFT JOIN shop_models m ON s.business_model_id=m.id
          JOIN users u ON u.shop_id=s.id AND u.id=${actorId}::uuid AND u.role='shopkeeper'
          WHERE s.id=${shopId}::uuid AND s.deleted_at IS NULL`;
        if (!policy?.allowed)
          throw new ForbiddenException(
            'Stock exceptions require the owner and an enabled policy',
          );
        reason = explanation!;
        // Preserve the current weighted cost. At zero use the most recent known receipt ratio.
        const pool =
          stock.quantity > 0
            ? stock
            : stock.quantity < 0
              ? { quantity: -stock.quantity, valueMinor: -stock.valueMinor }
              : undefined;
        const basis =
          pool ??
          (
            await tx.$queryRaw<{ quantity: number; valueMinor: number }[]>`
          SELECT quantity_delta::float8 AS quantity,value_delta_minor::float8 AS "valueMinor"
          FROM stock_movements WHERE shop_id=${shopId}::uuid AND product_id=${productId}::uuid
          AND kind IN ('purchase','opening','replacement') AND quantity_delta>0 ORDER BY created_at DESC,id DESC LIMIT 1`
          )[0];
        if (!basis)
          throw new ConflictException(
            'Record a known inventory cost before selling short',
          );
        const denominator = BigInt(basis.quantity);
        provisional = Number(
          (BigInt(basis.valueMinor) * BigInt(quantity) + denominator / 2n) /
            denominator,
        );
        if (!Number.isSafeInteger(provisional))
          throw new BadRequestException('Cost exceeds safe precision');
        delta = -quantity;
        break;
      }
      case 'waste':
      case 'damage':
      case 'expiry':
        requireAvailable();
        delta = -quantity;
        break;
      case 'adjustment':
        if (input.decrease) requireAvailable();
        delta = input.decrease ? -quantity : quantity;
        break;
      case 'opening':
        if (
          stock.quantity !== 0 ||
          (
            await tx.$queryRaw<unknown[]>`
          SELECT 1 FROM stock_movements WHERE shop_id=${shopId}::uuid AND product_id=${productId}::uuid LIMIT 1`
          ).length
        )
          throw new ConflictException(
            'Opening stock has already been established',
          );
        delta = quantity;
        break;
      case 'purchase':
      case 'replacement':
      case 'customer_return':
      case 'restoration':
        delta = quantity;
        break;
      default:
        throw new BadRequestException('Invalid movement');
    }
    if (delta < 0) value = -(provisional ?? consume(stock, quantity).costMinor);
    if (delta > 0) {
      const total = input.totalMinor;
      if (total === undefined || !Number.isSafeInteger(total) || total < 0)
        throw new BadRequestException('A non-negative total cost is required');
      value = total;
      if (stock.quantity < 0) {
        // Settle the negative pool first. Only the surplus joins available stock.
        const matched = Math.min(quantity, -stock.quantity);
        const accrued = consume(
          { quantity: -stock.quantity, valueMinor: -stock.valueMinor },
          matched,
        ).costMinor;
        const actual = consume(
          { quantity, valueMinor: total },
          matched,
        ).costMinor;
        correction = accrued - actual;
      }
    }
    if (
      !Number.isSafeInteger(stock.quantity + delta) ||
      !Number.isSafeInteger(stock.valueMinor + value)
    )
      throw new BadRequestException('Stock exceeds safe precision');
    const [created] = await tx.$queryRaw<{ id: string }[]>`
      INSERT INTO stock_movements (shop_id,product_id,kind,quantity_delta,reserved_delta,pending_delta,
          value_delta_minor,reference,actor_id,reason,expires_on)
      VALUES (${shopId}::uuid,${productId}::uuid,${kind},${delta},${reserved},${pending},
        ${value},${reference},${actorId}::uuid,${reason},${input.expiresOn ?? null}::date)
      ON CONFLICT (shop_id,product_id,kind,reference) DO NOTHING RETURNING id`;
    if (!created) throw new ConflictException('Movement already posted');
    if (correction !== undefined) {
      await tx.$executeRaw`INSERT INTO stock_movements
        (shop_id,product_id,kind,quantity_delta,value_delta_minor,reference,actor_id,reason)
        VALUES (${shopId}::uuid,${productId}::uuid,'shortage_correction',0,${correction},
          ${'receipt:' + created.id},${actorId}::uuid,'Reconcile provisional cost with incoming inventory')`;
    }
    return { id: created.id, costMinor: Math.abs(value) };
  }
}
