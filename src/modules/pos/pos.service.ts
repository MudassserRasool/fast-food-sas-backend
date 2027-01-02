import { isUUID } from 'class-validator';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, PrismaClient } from '@prisma/client';
import { createHash, randomUUID } from 'node:crypto';
import { StockLedger } from '../inventory/stock-ledger';
import { recipeDemand, servingsAvailable } from '../inventory/inventory-math';
import { KhataService } from '../khata/khata.service';
import type { CreateCreditSaleInput } from '../khata/dto/khata.dto';
import { RegisterService } from '../register/register.service';
import { KitchenService } from '../kitchen/kitchen.service';
import { SupplierService } from '../suppliers/supplier.service';
import { ShopFeatureService } from '../shop-feature/shop-feature.service';
import {
  CreatePosSaleDto,
  ExchangePosSaleDto,
  PosLineDto,
  ReturnPosSaleDto,
  UpdatePosSettingsDto,
} from './dto/pos.dto';
import { PosRepository } from './pos.repository';
import { allocatePickupToken } from '../order/pickup-token';
import {
  allocateMinor,
  discountMinor,
  priceQuantity,
  returnShare,
  splitReturn,
} from './pos.math';

type SqlClient = Prisma.TransactionClient;
type RecipePart = { itemId: string; quantity: number };
type SaleLine = {
  id: string;
  productId: string;
  productName: string;
  barcode: string | null;
  plu: string | null;
  unit: 'piece' | 'kg' | 'liter';
  unitSize: 1 | 1000;
  quantity: number;
  unitPriceMinor: number;
  grossMinor: number;
  discountMinor: number;
  totalMinor: number;
  roundingMinor: number;
  costMinor: number | null;
  returnedQuantity: number;
  unitCostMinor: number | null;
  costMode: 'automatic' | 'recipe' | 'manual' | 'unspecified';
  recipe: RecipePart[];
};
type ProductRow = {
  id: string;
  name: string;
  price_minor: number;
  barcode: string | null;
  plu: string | null;
  unit: string | null;
  minimum: number | null;
  cost_mode: string | null;
  pos_enabled: boolean | null;
  pos_price_minor: number | null;
  manual_cost_minor: number | null;
};
type ReturnItem = {
  saleLineId: string;
  quantity: number;
  restock: boolean;
  disposition: 'resellable' | 'supplier_claim' | 'wastage';
  reason?: string;
  netMinor: number;
  costMinor: number | null;
  saleLine: SaleLine;
};

function digest(value: string) {
  return createHash('sha256').update(value).digest('hex');
}

function safeMinor(value: number | bigint | string, label = 'Money') {
  const result = Number(value);
  if (!Number.isSafeInteger(result) || result < 0)
    throw new BadRequestException(
      `${label} exceeds safe integer paisa precision`,
    );
  return result;
}

function recipeParts(value: unknown): RecipePart[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((part) => {
    if (
      !part ||
      typeof part !== 'object' ||
      typeof (part as Record<string, unknown>).itemId !== 'string' ||
      !Number.isSafeInteger((part as Record<string, unknown>).quantity)
    )
      return [];
    return [
      {
        itemId: String((part as Record<string, unknown>).itemId),
        quantity: Number((part as Record<string, unknown>).quantity),
      },
    ];
  });
}

function proportional(total: number, weights: number[]) {
  const sum = weights.reduce((value, weight) => value + BigInt(weight), 0n);
  if (!sum || !total) return weights.map(() => 0);
  const shares = weights.map((weight) => BigInt(total) * BigInt(weight));
  const values = shares.map((share) => Number(share / sum));
  let remainder = total - values.reduce((value, amount) => value + amount, 0);
  const order = shares
    .map((share, index) => ({ index, remainder: share % sum }))
    .sort((a, b) =>
      a.remainder === b.remainder
        ? a.index - b.index
        : a.remainder > b.remainder
          ? -1
          : 1,
    );
  for (const item of order) {
    if (!remainder) break;
    values[item.index] += 1;
    remainder -= 1;
  }
  return values;
}

@Injectable()
export class PosService {
  constructor(
    private readonly database: PrismaClient,
    private readonly repository: PosRepository,
    private readonly stock: StockLedger,
    private readonly khata: KhataService,
    private readonly register: RegisterService,
    private readonly kitchen: KitchenService,
    private readonly suppliers: SupplierService,
    private readonly features: ShopFeatureService,
  ) {}

  async listItems(shopId: string, q = '', limit = 100) {
    const rows = await this.repository.catalog(
      shopId,
      q.trim().slice(0, 100),
      Math.min(Math.max(limit, 1), 200),
    );
    const recipeIds = rows
      .filter((row) => row.cost_mode === 'recipe')
      .map((row) => row.product_id);
    const recipeStock = new Map<string, number>();
    if (recipeIds.length) {
      const recipes = await this.database.$queryRaw<
        Array<{
          product_id: string;
          ingredient_id: string;
          quantity: number;
          available: bigint;
        }>
      >`
        SELECT r.product_id,r.ingredient_id,r.quantity,
          CASE WHEN i.paused_indefinitely OR i.paused_until>now() THEN 0
            ELSE greatest(i.on_hand-i.reserved-i.pending_return,0) END AS available
        FROM inventory_recipes r JOIN inventory_items i ON i.shop_id=r.shop_id AND i.product_id=r.ingredient_id
        WHERE r.shop_id=${shopId}::uuid AND r.product_id=ANY(${recipeIds}::uuid[])
        ORDER BY r.product_id,r.ingredient_id`;
      const byProduct = new Map<string, RecipePart[]>();
      const stockByItem = new Map<string, number>();
      for (const recipe of recipes) {
        const parts = byProduct.get(recipe.product_id) ?? [];
        parts.push({ itemId: recipe.ingredient_id, quantity: recipe.quantity });
        byProduct.set(recipe.product_id, parts);
        stockByItem.set(recipe.ingredient_id, Number(recipe.available));
      }
      for (const [id, parts] of byProduct)
        recipeStock.set(id, servingsAvailable(parts, stockByItem));
    }
    return rows.map((row) => ({
      productId: row.product_id,
      name: row.product_name,
      barcode: row.barcode,
      plu: row.plu,
      unit: row.unit ?? 'piece',
      minimum: row.minimum ?? 1,
      priceMinor: row.pos_price_minor ?? row.product_price_minor,
      costMode: row.cost_mode ?? 'unspecified',
      available:
        row.cost_mode === 'recipe'
          ? (recipeStock.get(row.product_id) ?? 0)
          : row.available === null
            ? null
            : Number(row.available),
    }));
  }

  async listHeldBills(shopId: string, page = 1, limit = 50) {
    await this.releaseExpiredReservations(shopId);
    return this.repository.list(shopId, page, limit, true);
  }

  async listSales(shopId: string, page = 1, limit = 30) {
    return this.repository.list(shopId, page, limit, false);
  }

  async settings(shopId: string, tx: SqlClient = this.database) {
    const [settings] = await tx.$queryRaw<
      Array<{
        holdMinutes: number;
        returnWindowDays: number;
        staffDiscountPercent: number;
        belowCost: string;
        allowShortage: boolean;
      }>
    >`
      SELECT coalesce(s.hold_minutes,m.hold_minutes,15) AS "holdMinutes",
        coalesce(p.staff_discount_percent,0) AS "staffDiscountPercent",
        coalesce(p.return_window_days,7) AS "returnWindowDays",
        coalesce(s.below_cost,m.below_cost,'approval') AS "belowCost",
        coalesce(s.allow_shortage,m.allow_shortage,false) AS "allowShortage"
      FROM shops s LEFT JOIN shop_models m ON m.id=s.business_model_id
      LEFT JOIN pos_settings p ON p.shop_id=s.id WHERE s.id=${shopId}::uuid`;
    if (!settings) throw new NotFoundException('Shop not found');
    return {
      ...settings,
      requireBelowCostReason: settings.belowCost === 'approval',
    };
  }

  async updateSettings(
    shopId: string,
    actorId: string,
    input: UpdatePosSettingsDto,
  ) {
    if (input.returnWindowDays == null)
      throw new BadRequestException('Choose the return window');
    return this.repository.transaction(async (tx) => {
      const before = await this.settings(shopId, tx);
      await tx.$executeRaw`INSERT INTO pos_settings(shop_id,return_window_days,staff_discount_percent) VALUES(${shopId}::uuid,${input.returnWindowDays},${input.staffDiscountPercent ?? before.staffDiscountPercent})
        ON CONFLICT(shop_id) DO UPDATE SET return_window_days=excluded.return_window_days,staff_discount_percent=excluded.staff_discount_percent,updated_at=now()`;
      const after = await this.settings(shopId, tx);
      await this.writeAudit(tx, shopId, actorId, 'settings_updated', shopId, {
        before,
        after,
      });
      return after;
    });
  }

  async getSale(shopId: string, saleId: string) {
    const result = await this.repository.detail(shopId, saleId);
    if (!result) throw new NotFoundException('Sale not found');
    return result;
  }

  async transitionPickupStatus(
    shopId: string,
    actorId: string,
    saleId: string,
    pickupStatus: 'ready' | 'collected',
  ) {
    await this.repository.transaction(async (tx) => {
      const sale = await this.repository.sale(tx, shopId, saleId, true);
      if (!sale) throw new NotFoundException('Sale not found');
      if (sale.fulfillment_mode !== 'takeaway' || !sale.pickup_token)
        throw new ConflictException('This sale has no pickup token');
      if (sale.pickup_status === pickupStatus) return;
      const prepared = sale.status === 'running' || sale.status === 'completed';
      const allowed =
        prepared &&
        ((sale.pickup_status === 'waiting' && pickupStatus === 'ready') ||
          (sale.pickup_status === 'ready' && pickupStatus === 'collected'));
      if (!allowed)
        throw new ConflictException(
          'Pickup status transition is not allowed for this sale',
        );
      await tx.$executeRaw`
        UPDATE sales SET pickup_status=${pickupStatus},updated_at=now()
        WHERE shop_id=${shopId}::uuid AND id=${saleId}::uuid
          AND fulfillment_mode='takeaway' AND pickup_token IS NOT NULL`;
      await this.writeAudit(
        tx,
        shopId,
        actorId,
        'pickup_status_changed',
        saleId,
        {
          previousPickupStatus: sale.pickup_status,
          pickupStatus,
        },
        'pos_sale',
      );
    });
    return this.getSale(shopId, saleId);
  }

  async createHeldBill(
    shopId: string,
    actorId: string,
    key: string,
    input: CreatePosSaleDto,
  ) {
    const saleId = await this.repository.transaction(async (tx) => {
      const canonicalInput = await this.canonicalPosInput(tx, shopId, input);
      const existing = await this.claimIdempotency(
        tx,
        shopId,
        key,
        'hold',
        canonicalInput,
      );
      if (existing) return existing;
      if (canonicalInput.tenders?.length)
        throw new BadRequestException(
          'Add payment when the held bill is checked out',
        );
      const record = await this.createSaleRecord(
        tx,
        shopId,
        actorId,
        canonicalInput,
        true,
      );
      await this.postStock(
        tx,
        shopId,
        actorId,
        record.saleId,
        record.lines,
        'reserve',
        1,
      );
      await tx.$executeRaw`
        UPDATE sales SET reservation_active=true,reservation_generation=1
        WHERE shop_id=${shopId}::uuid AND id=${record.saleId}::uuid`;
      await this.finishIdempotency(tx, shopId, key, record.saleId);
      return record.saleId;
    });
    return this.getSale(shopId, saleId);
  }

  async resumeHeldBill(shopId: string, actorId: string, saleId: string) {
    await this.releaseExpiredReservations(shopId);
    await this.repository.transaction(async (tx) => {
      const sale = await this.repository.sale(tx, shopId, saleId, true);
      if (!sale || sale.status !== 'held')
        throw new NotFoundException('Held bill not found');
      if (sale.reservation_active) return;
      const lines = await this.loadSaleLines(tx, shopId, saleId);
      const generation = sale.reservation_generation + 1;
      await this.postStock(
        tx,
        shopId,
        actorId,
        saleId,
        lines,
        'reserve',
        generation,
      );
      await tx.$executeRaw`
        UPDATE sales SET reservation_active=true,reservation_generation=${generation},held_until=now()+
          ((SELECT coalesce(s.hold_minutes,m.hold_minutes,15) FROM shops s LEFT JOIN shop_models m ON m.id=s.business_model_id WHERE s.id=${shopId}::uuid) * interval '1 minute'),
          updated_at=now() WHERE shop_id=${shopId}::uuid AND id=${saleId}::uuid AND status='held'`;
    });
    return this.getSale(shopId, saleId);
  }

  async cancelHeldBill(shopId: string, actorId: string, saleId: string) {
    return this.repository.transaction(async (tx) => {
      const sale = await this.repository.sale(tx, shopId, saleId, true);
      if (!sale || sale.status !== 'held')
        throw new NotFoundException('Held bill not found');
      if (sale.reservation_active) {
        const lines = await this.loadSaleLines(tx, shopId, saleId);
        await this.postStock(
          tx,
          shopId,
          actorId,
          saleId,
          lines,
          'release',
          sale.reservation_generation,
        );
      }
      await tx.$executeRaw`
        UPDATE sales SET status='cancelled',reservation_active=false,held_until=NULL,updated_at=now()
        WHERE shop_id=${shopId}::uuid AND id=${saleId}::uuid`;
      return { id: saleId, status: 'cancelled' };
    });
  }

  async listRunningBills(shopId: string, page = 1, limit = 50) {
    const safePage = Number.isInteger(page) && page > 0 ? page : 1;
    const safeLimit = Number.isInteger(limit)
      ? Math.min(Math.max(limit, 1), 100)
      : 50;
    return this.repository.listRunning(shopId, safePage, safeLimit);
  }

  async createRunningBill(
    shopId: string,
    actorId: string,
    key: string,
    input: CreatePosSaleDto,
  ) {
    if (input.khataCustomerId || input.creditApprovalId)
      throw new BadRequestException(
        'Running bills cannot use Khata customer credit or credit approvals',
      );
    const saleId = await this.repository.transaction(async (tx) => {
      const canonicalInput = await this.canonicalPosInput(tx, shopId, input);
      const existing = await this.claimIdempotency(
        tx,
        shopId,
        key,
        'running-create',
        canonicalInput,
      );
      if (existing) return existing;
      const record = await this.createSaleRecord(
        tx,
        shopId,
        actorId,
        canonicalInput,
        false,
      );
      await this.finishSale(
        tx,
        shopId,
        actorId,
        record.saleId,
        input,
        undefined,
        false,
        0,
        {
          allowCredit: false,
          runningStart: true,
        },
      );
      const [started] = await tx.$queryRaw<
        Array<{ paid_minor: bigint; outstanding_minor: bigint }>
      >`
        SELECT paid_minor,outstanding_minor FROM sales
        WHERE shop_id=${shopId}::uuid AND id=${record.saleId}::uuid`;
      await this.writeAudit(
        tx,
        shopId,
        actorId,
        'running_bill_started',
        record.saleId,
        {
          totalMinor: record.totalMinor,
          depositMinor: safeMinor(started.paid_minor),
          runningBalanceMinor: safeMinor(started.outstanding_minor),
        },
      );
      await this.finishIdempotency(tx, shopId, key, record.saleId);
      return record.saleId;
    });
    return this.getSale(shopId, saleId);
  }

  async settleRunningBill(
    shopId: string,
    actorId: string,
    saleId: string,
    key: string,
    input: Pick<CreatePosSaleDto, 'tenders'>,
  ) {
    const savedId = await this.repository.transaction(async (tx) => {
      const existing = await this.claimIdempotency(
        tx,
        shopId,
        key,
        'running-settlement',
        { saleId, input },
      );
      if (existing) return existing;
      const sale = await this.repository.sale(tx, shopId, saleId, true);
      if (!sale || sale.status !== 'running')
        throw new NotFoundException('Running bill not found');
      const priorPaidMinor = safeMinor(sale.paid_minor);
      const tenderTotal = (input.tenders ?? []).reduce(
        (sum, tender) => sum + tender.amountMinor,
        0,
      );
      const dueMinor = safeMinor(sale.total_minor) - priorPaidMinor;
      if (!Number.isSafeInteger(tenderTotal) || tenderTotal > dueMinor)
        throw new BadRequestException(
          'Settlement cannot exceed the running bill balance',
        );
      if (tenderTotal === 0 && dueMinor > 0)
        throw new BadRequestException(
          'Add a payment before settling the running bill',
        );
      if (tenderTotal === dueMinor) {
        await this.finishSale(
          tx,
          shopId,
          actorId,
          saleId,
          input,
          undefined,
          false,
          0,
          {
            allowCredit: false,
            priorPaidMinor,
            stockAlreadyPosted: true,
            enqueueKitchen: false,
          },
        );
      } else {
        await this.recordRunningTenders(
          tx,
          shopId,
          actorId,
          saleId,
          input.tenders ?? [],
        );
        await tx.$executeRaw`
          UPDATE sales SET paid_minor=${priorPaidMinor + tenderTotal},
            outstanding_minor=${dueMinor - tenderTotal},updated_at=now()
          WHERE shop_id=${shopId}::uuid AND id=${saleId}::uuid AND status='running'`;
        await this.writeAudit(
          tx,
          shopId,
          actorId,
          'running_bill_partial_settlement',
          saleId,
          {
            paidMinor: priorPaidMinor + tenderTotal,
            outstandingMinor: dueMinor - tenderTotal,
            settlementMinor: tenderTotal,
          },
        );
      }
      await this.finishIdempotency(tx, shopId, key, saleId);
      return saleId;
    });
    return this.getSale(shopId, savedId);
  }

  async cancelRunningBill(
    shopId: string,
    actorId: string,
    saleId: string,
    key: string,
    input: {
      reason: string;
      disposition: 'unused' | 'wasted';
      refundMethod?: 'cash' | 'online' | 'qr';
    },
  ) {
    const reason = input.reason.trim();
    if (!reason || reason.length > 500)
      throw new BadRequestException('A cancellation reason is required');
    const result = await this.repository.transaction(async (tx) => {
      const existing = await this.claimIdempotency(
        tx,
        shopId,
        key,
        'running-cancel',
        {
          saleId,
          input,
        },
      );
      if (existing) {
        const [prior] = await tx.$queryRaw<Array<{ refunded_minor: bigint }>>`
          SELECT refunded_minor FROM pos_running_bill_cancellations
          WHERE shop_id=${shopId}::uuid AND sale_id=${saleId}::uuid`;
        return {
          id: existing,
          status: 'cancelled',
          refundedMinor: safeMinor(prior?.refunded_minor ?? 0n),
        };
      }
      const sale = await this.repository.sale(tx, shopId, saleId, true);
      if (!sale || sale.status !== 'running')
        throw new NotFoundException('Running bill not found');
      const paidMinor = safeMinor(sale.paid_minor);
      if (paidMinor > 0 && !input.refundMethod)
        throw new BadRequestException('Choose a refund method for the deposit');
      const movements = await tx.$queryRaw<
        Array<{
          id: string;
          product_id: string;
          quantity_delta: bigint;
          value_delta_minor: bigint;
        }>
      >`
        SELECT id,product_id,quantity_delta,value_delta_minor FROM stock_movements
        WHERE shop_id=${shopId}::uuid AND kind='sale' AND reference=${`pos:${saleId}:sale`}
        ORDER BY product_id,id`;
      const originalCostMinor = movements.reduce(
        (sum, movement) =>
          sum +
          safeMinor(
            movement.value_delta_minor < 0n
              ? -movement.value_delta_minor
              : movement.value_delta_minor,
          ),
        0,
      );
      if (input.disposition === 'unused')
        for (const movement of movements)
          if (movement.quantity_delta < 0n)
            await this.stock.post(tx, {
              shopId,
              productId: movement.product_id,
              actorId,
              kind: 'customer_return',
              quantity: safeMinor(-movement.quantity_delta),
              totalMinor: safeMinor(
                movement.value_delta_minor < 0n
                  ? -movement.value_delta_minor
                  : movement.value_delta_minor,
              ),
              reference: `pos:${saleId}:running-cancel:${movement.id}`,
              reason,
            });
      const lines = await this.loadSaleLines(tx, shopId, saleId);
      if (lines.length && (await this.features.kitchenEnabled(shopId, tx)))
        await this.kitchen.cancelSourceItems(
          shopId,
          'pos',
          saleId,
          lines.map((line) => line.id),
          reason,
          actorId,
          tx,
        );
      if (paidMinor > 0) {
        const refund = await this.insertTender(
          tx,
          shopId,
          saleId,
          'refund',
          input.refundMethod!,
          paidMinor,
          `${saleId}:running-cancel-refund`,
          actorId,
          reason,
        );
        if (input.refundMethod === 'cash') {
          const shiftId = await this.openShift(tx, shopId, actorId);
          await this.register.recordCashRefund(
            { manager: tx },
            {
              shopId,
              shiftId,
              actorId,
              amountMinor: paidMinor,
              sourceReference: `pos-running-cancel:${refund.id}`,
              reason,
            },
          );
        }
      }
      await tx.$executeRaw`
        INSERT INTO pos_running_bill_cancellations
          (shop_id,sale_id,actor_id,disposition,reason,refund_method,refunded_minor,wasted_cost_minor)
        VALUES (${shopId}::uuid,${saleId}::uuid,${actorId}::uuid,${input.disposition},${reason},
          ${paidMinor > 0 ? input.refundMethod! : null},${paidMinor},${input.disposition === 'wasted' ? originalCostMinor : 0})`;
      await tx.$executeRaw`
        UPDATE sales SET status='cancelled',paid_minor=0,outstanding_minor=0,
          held_until=NULL,reservation_active=false,
          pickup_status=CASE WHEN pickup_token IS NULL THEN NULL ELSE 'cancelled' END,
          updated_at=now()
        WHERE shop_id=${shopId}::uuid AND id=${saleId}::uuid AND status='running'`;
      await this.writeAudit(
        tx,
        shopId,
        actorId,
        'running_bill_cancelled',
        saleId,
        {
          reason,
          disposition: input.disposition,
          refundedMinor: paidMinor,
          refundMethod: input.refundMethod ?? null,
          wastedCostMinor:
            input.disposition === 'wasted' ? originalCostMinor : 0,
        },
      );
      await this.finishIdempotency(tx, shopId, key, saleId);
      return { id: saleId, status: 'cancelled', refundedMinor: paidMinor };
    });
    return result;
  }

  async checkoutImmediate(
    shopId: string,
    actorId: string,
    key: string,
    input: CreatePosSaleDto,
    allowCredit = true,
  ) {
    const saleId = await this.repository.transaction(async (tx) => {
      const canonicalInput = await this.canonicalPosInput(tx, shopId, input);
      const existing = await this.claimIdempotency(
        tx,
        shopId,
        key,
        'checkout',
        canonicalInput,
      );
      if (existing) return existing;
      const record = await this.createSaleRecord(
        tx,
        shopId,
        actorId,
        canonicalInput,
        false,
      );
      await this.finishSale(
        tx,
        shopId,
        actorId,
        record.saleId,
        input,
        undefined,
        false,
        0,
        { allowCredit },
      );
      await this.finishIdempotency(tx, shopId, key, record.saleId);
      return record.saleId;
    });
    return this.getSale(shopId, saleId);
  }

  async checkoutHeld(
    shopId: string,
    actorId: string,
    saleId: string,
    key: string,
    input: Pick<
      CreatePosSaleDto,
      | 'tenders'
      | 'applyAdvance'
      | 'belowCostApprovalReason'
      | 'creditApprovalId'
      | 'shortageReason'
    >,
    allowCredit = true,
  ) {
    await this.releaseExpiredReservations(shopId);
    const saleKeyInput = { saleId, input };
    const savedId = await this.repository.transaction(async (tx) => {
      const existing = await this.claimIdempotency(
        tx,
        shopId,
        key,
        'held-checkout',
        saleKeyInput,
      );
      if (existing) return existing;
      const sale = await this.repository.sale(tx, shopId, saleId, true);
      if (!sale || sale.status !== 'held')
        throw new NotFoundException('Held bill not found');
      const lines = await this.loadSaleLines(tx, shopId, saleId);
      await this.finishSale(
        tx,
        shopId,
        actorId,
        saleId,
        input,
        lines,
        sale.reservation_active,
        0,
        { allowCredit },
      );
      await this.finishIdempotency(tx, shopId, key, saleId);
      return saleId;
    });
    return this.getSale(shopId, savedId);
  }

  async returnSale(
    shopId: string,
    actorId: string,
    saleId: string,
    input: ReturnPosSaleDto,
    key: string,
  ) {
    const result = await this.repository.transaction(async (tx) => {
      const existing = await this.claimIdempotency(tx, shopId, key, 'return', {
        saleId,
        actorId,
        input,
      });
      const keyHash = digest(key.trim());
      if (existing) {
        const [prior] = await tx.$queryRaw<
          Array<{
            return_result: Awaited<ReturnType<PosService['returnWithin']>>;
          }>
        >`
          SELECT return_result FROM pos_idempotency
          WHERE shop_id=${shopId}::uuid AND key_hash=${keyHash}`;
        if (!prior?.return_result)
          throw new ConflictException('Return receipt unavailable');
        return prior.return_result;
      }
      const receipt = await this.returnWithin(
        tx,
        shopId,
        actorId,
        saleId,
        input,
      );
      await tx.$executeRaw`UPDATE pos_idempotency SET sale_id=${saleId}::uuid,
        return_result=${JSON.stringify(receipt)}::jsonb WHERE shop_id=${shopId}::uuid AND key_hash=${keyHash}`;
      return receipt;
    });
    return { ...result, sale: await this.getSale(shopId, saleId) };
  }

  async exchange(
    shopId: string,
    actorId: string,
    saleId: string,
    key: string,
    input: ExchangePosSaleDto,
  ) {
    const replacementInput: CreatePosSaleDto = {
      lines: input.replacementLines,
      customerId: input.customerId,
      tenders: input.tenders,
      creditApprovalId: input.creditApprovalId,
      belowCostApprovalReason: input.belowCostApprovalReason,
      applyAdvance: true,
    };
    const result = await this.repository.transaction(async (tx) => {
      const existing = await this.claimIdempotency(
        tx,
        shopId,
        key,
        'exchange',
        { saleId, input },
      );
      if (existing)
        return {
          sourceSaleId: saleId,
          replacementSaleId: existing,
          return: null,
        };
      const source = await this.repository.sale(tx, shopId, saleId, true);
      if (!source) throw new NotFoundException('Original sale not found');
      replacementInput.customerId =
        input.customerId ?? source.customer_id ?? undefined;
      if (!replacementInput.customerId)
        replacementInput.khataCustomerId =
          source.khata_customer_id ?? undefined;
      const replacement = await this.createSaleRecord(
        tx,
        shopId,
        actorId,
        replacementInput,
        false,
        saleId,
      );
      const returned = await this.returnWithin(
        tx,
        shopId,
        actorId,
        saleId,
        input,
        replacement.totalMinor,
      );
      await this.finishSale(
        tx,
        shopId,
        actorId,
        replacement.saleId,
        replacementInput,
        replacement.lines,
        false,
        returned.exchangeCreditMinor,
        {},
      );
      await this.finishIdempotency(tx, shopId, key, replacement.saleId);
      return {
        sourceSaleId: saleId,
        replacementSaleId: replacement.saleId,
        return: returned,
      };
    });
    return {
      ...result,
      sourceSale: await this.getSale(shopId, saleId),
      replacementSale: await this.getSale(shopId, result.replacementSaleId),
    };
  }

  async collect(
    shopId: string,
    actorId: string,
    customerId: string,
    amountMinor: number,
    method: 'cash' | 'online' | 'qr',
  ) {
    if (!(await this.features.isEnabled(shopId, 'customerKhata')))
      throw new ForbiddenException(
        'Customer Khata is not enabled for this shop',
      );
    if (!Number.isSafeInteger(amountMinor) || amountMinor <= 0)
      throw new BadRequestException(
        'Collection must be a positive whole number of paisa',
      );
    const result = await this.repository.transaction(async (tx) => {
      const accountId = await this.khataAccountForProfile(
        tx,
        shopId,
        customerId,
        true,
      );
      const invoices = await tx.$queryRaw<
        Array<{ id: string; external_ref: string; due_minor: bigint }>
      >`
        SELECT i.id,i.external_ref,GREATEST(i.total_minor-COALESCE(sum(a.amount_minor),0),0)::bigint AS due_minor
        FROM khata_invoices i LEFT JOIN khata_invoice_allocations a ON a.shop_id=i.shop_id AND a.invoice_id=i.id
        WHERE i.shop_id=${shopId}::uuid AND i.customer_id=${accountId}::uuid
        GROUP BY i.id HAVING GREATEST(i.total_minor-COALESCE(sum(a.amount_minor),0),0)>0
        ORDER BY i.created_at,i.id`;
      const plan = this.allocateCollection(invoices, amountMinor);
      const allocated = plan.reduce((sum, item) => sum + item.amountMinor, 0);
      const rows = await tx.$queryRaw<Array<{ id: string }>>`
        INSERT INTO khata_transactions
          (shop_id,customer_id,source_customer_id,kind,side,amount_minor,reason,actor_id)
        VALUES (${shopId}::uuid,${accountId}::uuid,${accountId}::uuid,'collection','credit',
          ${amountMinor},'POS customer collection',${actorId}::uuid) RETURNING id`;
      const transactionId = rows[0].id;
      for (const item of plan) {
        await tx.$executeRaw`
          INSERT INTO khata_invoice_allocations (shop_id,transaction_id,invoice_id,amount_minor)
          VALUES (${shopId}::uuid,${transactionId}::uuid,${item.invoiceId}::uuid,${item.amountMinor})`;
        const invoice = invoices.find((row) => row.id === item.invoiceId);
        if (invoice) {
          const saleId = String(invoice.external_ref).replace(/^pos-sale:/, '');
          if (!isUUID(saleId)) continue;
          await tx.$executeRaw`
            UPDATE sales SET outstanding_minor=greatest(outstanding_minor-${item.amountMinor},0),
              paid_minor=paid_minor+${item.amountMinor},updated_at=now()
            WHERE shop_id=${shopId}::uuid AND id=${saleId}::uuid`;
          await tx.$executeRaw`
            INSERT INTO sale_tenders (shop_id,sale_id,kind,method,amount_minor,reference,actor_id)
            SELECT ${shopId}::uuid,${saleId}::uuid,'collection',${method},${item.amountMinor},
              ${transactionId},${actorId}::uuid WHERE EXISTS (
                SELECT 1 FROM sales WHERE shop_id=${shopId}::uuid AND id=${saleId}::uuid)
            ON CONFLICT (shop_id,sale_id,kind,reference) DO NOTHING`;
        }
      }
      await tx.$executeRaw`
        UPDATE khata_customers SET balance_minor=balance_minor-${amountMinor},
          outstanding_minor=outstanding_minor-${allocated},
          advance_minor=advance_minor+${amountMinor - allocated},
          ledger_version=ledger_version+1,updated_at=now()
        WHERE shop_id=${shopId}::uuid AND id=${accountId}::uuid`;
      await this.writeAudit(tx, shopId, actorId, 'collection', transactionId, {
        customerId: accountId,
        amountMinor,
        allocations: plan,
      });
      if (method === 'cash') {
        const shiftId = await this.openShift(tx, shopId, actorId);
        await this.register.recordKhataCashCollection(
          { manager: tx },
          {
            shopId,
            shiftId,
            actorId,
            amountMinor,
            sourceReference: `pos-khata:${transactionId}`,
          },
        );
      }
      return {
        transactionId,
        customerId: accountId,
        amountMinor,
        method,
        allocations: plan,
        advanceCreatedMinor:
          amountMinor - plan.reduce((sum, item) => sum + item.amountMinor, 0),
      };
    });
    return result;
  }

  async recordOnlineCompletion(input: {
    shopId: string;
    orderId: string;
    actorId: string | null;
    transaction?: Prisma.TransactionClient;
    lines?: Array<{
      productId: string;
      unit: string;
      costMinor: number | null;
      costMode: string;
    }>;
  }) {
    const work = async (tx: Prisma.TransactionClient) => {
      const existing = await this.repository.saleByOrder(
        tx,
        input.shopId,
        input.orderId,
      );
      if (existing) return existing.id;
      const orders = await tx.$queryRaw<
        Array<{
          id: string;
          customer_id: string | null;
          customer_name: string;
          customer_phone: string;
          subtotal_minor: number;
          total_minor: number;
          payment_status: string;
        }>
      >`
        SELECT id,customer_id,customer_name,customer_phone,subtotal_minor,total_minor,payment_status
        FROM orders WHERE shop_id=${input.shopId}::uuid AND id=${input.orderId}::uuid AND status='done' FOR UPDATE`;
      const order = orders[0];
      if (!order)
        throw new NotFoundException('Completed online order not found');
      const orderLines = await tx.$queryRaw<
        Array<{
          id: string;
          product_id: string | null;
          name: string;
          unit_price_minor: number;
          quantity: number;
          line_total_minor: number;
        }>
      >`
        SELECT id,product_id,name,unit_price_minor,quantity,line_total_minor FROM order_items
        WHERE shop_id=${input.shopId}::uuid AND order_id=${input.orderId}::uuid ORDER BY id`;
      const costs = new Map(
        (input.lines ?? []).map((line) => [line.productId, line]),
      );
      const counter = await this.nextSaleNumber(tx, input.shopId);
      const saleId = randomUUID();
      const paid = order.payment_status === 'confirmed' ? order.total_minor : 0;
      await tx.$executeRaw`
        INSERT INTO sales (id,shop_id,sale_number,channel,source_order_id,customer_id,customer_name,
          customer_phone,status,subtotal_minor,discount_minor,total_minor,paid_minor,outstanding_minor,
          opened_by,completed_by)
        VALUES (${saleId}::uuid,${input.shopId}::uuid,${counter},'online',${input.orderId}::uuid,
          ${order.customer_id}::uuid,${order.customer_name},${order.customer_phone},'completed',
          ${order.subtotal_minor},${order.subtotal_minor - order.total_minor},${order.total_minor},
          ${paid},${order.total_minor - paid},${input.actorId}::uuid,${input.actorId}::uuid)`;
      for (const item of orderLines) {
        const detail = item.product_id ? costs.get(item.product_id) : undefined;
        const unit =
          detail?.unit === 'kg' || detail?.unit === 'liter'
            ? detail.unit
            : 'piece';
        const unitSize = unit === 'piece' ? 1 : 1000;
        await tx.$executeRaw`
          INSERT INTO sale_lines (shop_id,sale_id,product_id,product_name,unit,unit_size,quantity,
            unit_price_minor,gross_minor,total_minor,cost_minor,cost_mode)
          VALUES (${input.shopId}::uuid,${saleId}::uuid,${item.product_id}::uuid,${item.name},${unit},
            ${unitSize},${item.quantity},${item.unit_price_minor},${item.line_total_minor},
            ${item.line_total_minor},${detail?.costMinor ?? null},
            ${detail?.costMode ?? 'unspecified'})`;
      }
      return saleId;
    };
    return input.transaction
      ? work(input.transaction)
      : this.repository.transaction(work);
  }

  async releaseExpiredReservations(shopId: string) {
    await this.repository.transaction(async (tx) => {
      const expired = await tx.$queryRaw<
        Array<{ id: string; reservation_generation: number }>
      >`
        SELECT id,reservation_generation FROM sales WHERE shop_id=${shopId}::uuid AND status='held'
          AND reservation_active=true AND held_until<=now() ORDER BY id FOR UPDATE SKIP LOCKED`;
      for (const sale of expired) {
        const lines = await this.loadSaleLines(tx, shopId, sale.id);
        await this.postStock(
          tx,
          shopId,
          null,
          sale.id,
          lines,
          'release',
          sale.reservation_generation,
        );
        await tx.$executeRaw`
          UPDATE sales SET reservation_active=false,held_until=NULL,updated_at=now()
          WHERE shop_id=${shopId}::uuid AND id=${sale.id}::uuid AND status='held'`;
      }
    });
  }

  private async returnWithin(
    tx: SqlClient,
    shopId: string,
    actorId: string,
    saleId: string,
    input: ReturnPosSaleDto,
    exchangeTotalMinor?: number,
  ) {
    const sale = await this.repository.sale(tx, shopId, saleId, true);
    if (!sale || !['completed', 'partially_returned'].includes(sale.status))
      throw new NotFoundException('Completed sale not found');
    const settings = await tx.$queryRaw<Array<{ return_window_days: number }>>`
      SELECT coalesce((SELECT return_window_days FROM pos_settings WHERE shop_id=${shopId}::uuid),7) AS return_window_days`;
    const age = Date.now() - sale.created_at.getTime();
    const windowDays = Number(settings[0]?.return_window_days ?? 7);
    if (age > windowDays * 86400000 && !input.approvalReason?.trim())
      throw new ForbiddenException({
        code: 'RETURN_APPROVAL_REQUIRED',
        message: 'Owner approval reason is required after the return window',
      });
    const lines = await this.loadSaleLines(tx, shopId, saleId);
    const byId = new Map(lines.map((line) => [line.id, line]));
    if (
      new Set(input.lines.map((line) => line.saleLineId)).size !==
      input.lines.length
    )
      throw new BadRequestException('Choose each returned invoice line once');
    const returnItems: ReturnItem[] = input.lines.map((request) => {
      const line = byId.get(request.saleLineId);
      if (!line)
        throw new NotFoundException(
          'A returned line does not belong to this sale',
        );
      if (line.returnedQuantity + request.quantity > line.quantity)
        throw new ConflictException(
          'Return quantity exceeds the unreturned invoice quantity',
        );
      if (request.restock && line.costMode !== 'automatic')
        throw new BadRequestException(
          'Only individually tracked finished goods can be restocked',
        );
      const disposition =
        request.disposition ?? (request.restock ? 'resellable' : 'wastage');
      if (disposition === 'supplier_claim' && !request.supplierId)
        throw new BadRequestException(
          'Choose a supplier for the supplier claim',
        );
      if (disposition === 'resellable' && !request.restock)
        throw new BadRequestException(
          'Resellable disposition must restock inventory',
        );
      const netMinor = returnShare(
        line.totalMinor,
        line.quantity,
        line.returnedQuantity,
        request.quantity,
      );
      const costMinor =
        line.costMinor === null
          ? null
          : returnShare(
              line.costMinor,
              line.quantity,
              line.returnedQuantity,
              request.quantity,
            );
      return {
        saleLineId: line.id,
        quantity: request.quantity,
        restock: request.restock || disposition === 'supplier_claim',
        disposition,
        reason: request.reason?.trim(),
        netMinor,
        costMinor,
        saleLine: line,
      };
    });
    const totalMinor = returnItems.reduce(
      (sum, item) => sum + item.netMinor,
      0,
    );
    if (!totalMinor)
      throw new BadRequestException(
        'The selected return has no refundable value',
      );
    const {
      debtAppliedMinor,
      paidPartMinor,
      exchangeCreditMinor,
      creditAdvanceMinor,
      cashRefundMinor,
    } = splitReturn(
      totalMinor,
      safeMinor(sale.outstanding_minor),
      exchangeTotalMinor,
      input.refundMethod === 'credit',
    );
    const khataCreditMinor = debtAppliedMinor + creditAdvanceMinor;
    if (cashRefundMinor > 0 && !input.refundMethod)
      throw new BadRequestException(
        'Choose a refund method for the amount paid back to the customer',
      );
    if (khataCreditMinor > 0 && !sale.customer_id && !sale.khata_customer_id)
      throw new BadRequestException(
        'A saved customer with a Khata profile is required for account credit',
      );
    if (
      khataCreditMinor > 0 &&
      !(await this.features.isEnabled(shopId, 'customerKhata'))
    )
      throw new ForbiddenException(
        'Customer Khata is not enabled for this shop',
      );
    const sequence = await tx.$queryRaw<Array<{ next_number: bigint }>>`
      SELECT (coalesce(max(return_number),0)+1)::bigint AS next_number
      FROM sale_returns WHERE shop_id=${shopId}::uuid AND sale_id=${saleId}::uuid`;
    const returnId = randomUUID();
    await tx.$executeRaw`
      INSERT INTO sale_returns (id,shop_id,sale_id,return_number,total_minor,credit_applied_minor,
        refund_minor,reason,actor_id)
      VALUES (${returnId}::uuid,${shopId}::uuid,${saleId}::uuid,${sequence[0].next_number},
        ${totalMinor},${debtAppliedMinor},${cashRefundMinor},${input.reason.trim()},${actorId}::uuid)`;
    for (const item of returnItems) {
      const returnLine = await tx.$queryRaw<Array<{ id: string }>>`
        INSERT INTO sale_return_lines (shop_id,sale_id,return_id,sale_line_id,quantity,
          net_amount_minor,cost_amount_minor,restock,reason,disposition)
        VALUES (${shopId}::uuid,${saleId}::uuid,${returnId}::uuid,${item.saleLineId}::uuid,
          ${item.quantity},${item.netMinor},${item.costMinor},${item.restock},${item.reason ?? null},${item.disposition}) RETURNING id`;
      await tx.$executeRaw`
        UPDATE sale_lines SET returned_quantity=returned_quantity+${item.quantity}
        WHERE shop_id=${shopId}::uuid AND id=${item.saleLineId}::uuid`;
      if (item.restock) {
        await this.stock.post(tx, {
          shopId,
          productId: item.saleLine.productId,
          actorId,
          kind: 'customer_return',
          quantity: item.quantity,
          totalMinor: item.costMinor ?? 0,
          reference: `pos:return:${returnId}`,
        });
      }
      if (item.disposition === 'supplier_claim') {
        const request = input.lines.find(
          (line) => line.saleLineId === item.saleLineId,
        );
        if (!request?.supplierId)
          throw new BadRequestException(
            'Choose a supplier for the supplier claim',
          );
        await this.suppliers.intakePosReturn(tx, {
          shopId,
          actorId,
          saleReturnLineId: returnLine[0].id,
          productId: item.saleLine.productId,
          quantity: item.quantity,
          originalCostMinor: item.costMinor ?? 0,
          supplierId: request.supplierId,
          purchaseId: request.purchaseId,
          reason: item.reason ?? input.reason,
        });
      }
    }
    if (khataCreditMinor > 0)
      await this.postKhataReturn(
        tx,
        shopId,
        actorId,
        saleId,
        returnId,
        returnItems,
        debtAppliedMinor,
        khataCreditMinor,
        input.reason.trim(),
      );
    if (debtAppliedMinor > 0)
      await this.insertTender(
        tx,
        shopId,
        saleId,
        'credit_adjustment',
        'credit',
        debtAppliedMinor,
        `${returnId}:debt`,
        actorId,
        input.reason,
      );
    if (creditAdvanceMinor > 0)
      await this.insertTender(
        tx,
        shopId,
        saleId,
        'credit_adjustment',
        'credit',
        creditAdvanceMinor,
        `${returnId}:advance`,
        actorId,
        input.reason,
      );
    if (exchangeCreditMinor > 0)
      await this.insertTender(
        tx,
        shopId,
        saleId,
        'exchange_credit',
        'credit',
        exchangeCreditMinor,
        `${returnId}:exchange`,
        actorId,
        input.reason,
      );
    if (cashRefundMinor > 0) {
      const refund = await this.insertTender(
        tx,
        shopId,
        saleId,
        'refund',
        input.refundMethod!,
        cashRefundMinor,
        `${returnId}:refund`,
        actorId,
        input.reason,
      );
      if (input.refundMethod === 'cash') {
        const shiftId = await this.openShift(tx, shopId, actorId);
        await this.register.recordCashRefund(
          { manager: tx },
          {
            shopId,
            shiftId,
            actorId,
            amountMinor: cashRefundMinor,
            sourceReference: `pos-return:${refund.id}`,
            reason: input.reason,
          },
        );
      }
    }
    const fullyReturned =
      returnItems.every(
        (item) =>
          item.saleLine.returnedQuantity + item.quantity ===
          item.saleLine.quantity,
      ) &&
      lines.every((line) => {
        const requested = returnItems.find(
          (item) => item.saleLineId === line.id,
        );
        return (
          line.returnedQuantity + (requested?.quantity ?? 0) === line.quantity
        );
      });
    await tx.$executeRaw`
      UPDATE sales SET status=${fullyReturned ? 'returned' : 'partially_returned'},
        paid_minor=greatest(paid_minor-${paidPartMinor},0),
        outstanding_minor=greatest(outstanding_minor-${debtAppliedMinor},0),updated_at=now()
      WHERE shop_id=${shopId}::uuid AND id=${saleId}::uuid`;
    await this.writeAudit(tx, shopId, actorId, 'return', returnId, {
      saleId,
      totalMinor,
      debtAppliedMinor,
      cashRefundMinor,
      creditAdvanceMinor,
      exchangeCreditMinor,
      reason: input.reason.trim(),
      approvalReason: input.approvalReason?.trim() ?? null,
    });
    return {
      id: returnId,
      saleId,
      totalMinor,
      debtAppliedMinor,
      cashRefundMinor,
      creditAdvanceMinor,
      exchangeCreditMinor,
      status: fullyReturned ? 'returned' : 'partially_returned',
    };
  }

  private async postKhataReturn(
    tx: SqlClient,
    shopId: string,
    actorId: string,
    saleId: string,
    returnId: string,
    items: ReturnItem[],
    debtAppliedMinor: number,
    creditMinor: number,
    reason: string,
  ) {
    const invoices = await tx.$queryRaw<
      Array<{ id: string; customer_id: string }>
    >`
      SELECT id,customer_id FROM khata_invoices WHERE shop_id=${shopId}::uuid
        AND external_ref=${saleId} FOR UPDATE`;
    const invoice = invoices[0];
    let accountId: string;
    if (invoice) {
      accountId = invoice.customer_id;
    } else {
      const sale = await this.repository.sale(tx, shopId, saleId, true);
      if (!sale?.customer_id && !sale?.khata_customer_id)
        throw new BadRequestException(
          'Link a Khata profile before crediting this return',
        );
      accountId =
        sale.khata_customer_id ??
        (await this.khataAccountForProfile(
          tx,
          shopId,
          sale.customer_id!,
          true,
        ));
    }
    const account = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM khata_customers WHERE shop_id=${shopId}::uuid AND id=${accountId}::uuid FOR UPDATE`;
    if (!account[0]) throw new NotFoundException('Khata account not found');
    let transactionId: string | null = null;
    if (creditMinor > 0) {
      const posted = await tx.$queryRaw<Array<{ id: string }>>`
        INSERT INTO khata_transactions
          (shop_id,customer_id,source_customer_id,kind,side,amount_minor,reference_type,reference_id,reason,actor_id)
        VALUES (${shopId}::uuid,${accountId}::uuid,${accountId}::uuid,'return','credit',${creditMinor},
          ${invoice ? 'invoice' : 'sale_return'},${invoice?.id ?? returnId}::uuid,${reason},${actorId}::uuid)
        RETURNING id`;
      transactionId = posted[0].id;
      if (invoice && debtAppliedMinor > 0)
        await tx.$executeRaw`
          INSERT INTO khata_invoice_allocations (shop_id,transaction_id,invoice_id,amount_minor)
          VALUES (${shopId}::uuid,${transactionId}::uuid,${invoice.id}::uuid,${debtAppliedMinor})`;
      await tx.$executeRaw`
        UPDATE khata_customers SET balance_minor=balance_minor-${creditMinor},
          outstanding_minor=outstanding_minor-${debtAppliedMinor},
          advance_minor=advance_minor+${creditMinor - debtAppliedMinor},
          ledger_version=ledger_version+1,updated_at=now()
        WHERE shop_id=${shopId}::uuid AND id=${accountId}::uuid`;
    }
    if (invoice && transactionId) {
      const amounts = proportional(
        debtAppliedMinor,
        items.map((item) => item.netMinor),
      );
      for (const [index, item] of items.entries()) {
        const invoiceItems = await tx.$queryRaw<
          Array<{ id: string; quantity: number; returned_quantity: number }>
        >`
          SELECT id,quantity,returned_quantity FROM khata_invoice_items
          WHERE shop_id=${shopId}::uuid AND invoice_id=${invoice.id}::uuid
            AND source_sale_line_id=${item.saleLineId}::uuid FOR UPDATE`;
        const invoiceItem = invoiceItems[0];
        if (!invoiceItem) continue;
        if (
          invoiceItem.returned_quantity + item.quantity >
          invoiceItem.quantity
        )
          throw new ConflictException(
            'Khata invoice return quantity exceeds the original line',
          );
        await tx.$executeRaw`
          UPDATE khata_invoice_items SET returned_quantity=returned_quantity+${item.quantity}
          WHERE shop_id=${shopId}::uuid AND id=${invoiceItem.id}::uuid`;
        await tx.$executeRaw`
          INSERT INTO khata_return_items (shop_id,transaction_id,invoice_item_id,quantity,amount_minor,disposition)
          VALUES (${shopId}::uuid,${transactionId}::uuid,${invoiceItem.id}::uuid,${item.quantity},
            ${amounts[index] ?? 0},${item.restock ? 'resellable' : 'wastage'})`;
      }
    }
    if (transactionId)
      await this.writeAudit(tx, shopId, actorId, 'return', transactionId, {
        saleId,
        returnId,
        creditMinor,
        debtAppliedMinor,
        reason,
      });
  }

  private async createSaleRecord(
    tx: SqlClient,
    shopId: string,
    actorId: string,
    input: CreatePosSaleDto,
    held: boolean,
    originSaleId?: string,
  ) {
    const canonicalInput = await this.canonicalPosInput(tx, shopId, input);
    const fulfillmentMode = canonicalInput.fulfillmentMode ?? null;
    const lines = await this.buildSaleLines(tx, shopId, input.lines);
    const subtotal = lines.reduce((sum, line) => sum + line.grossMinor, 0);
    if (!Number.isSafeInteger(subtotal))
      throw new BadRequestException(
        'Sale subtotal exceeds safe integer paisa precision',
      );
    const afterLineDiscount = lines.map(
      (line) => line.grossMinor - line.discountMinor,
    );
    const afterLineDiscountTotal = afterLineDiscount.reduce(
      (sum, value) => sum + value,
      0,
    );
    if (!Number.isSafeInteger(afterLineDiscountTotal))
      throw new BadRequestException(
        'Sale discount base exceeds safe integer paisa precision',
      );
    const billDiscount = discountMinor(afterLineDiscountTotal, input.discount);
    const allocated = allocateMinor(billDiscount, afterLineDiscount);
    for (const [index, line] of lines.entries()) {
      line.discountMinor += allocated[index];
      line.totalMinor = line.grossMinor - line.discountMinor;
    }
    const discount = lines.reduce((sum, line) => sum + line.discountMinor, 0);
    const total = subtotal - discount;
    for (const value of [subtotal, discount, total])
      if (!Number.isSafeInteger(value) || value < 0)
        throw new BadRequestException(
          'Sale total exceeds safe integer paisa precision',
        );
    if (input.customerId && input.khataCustomerId)
      throw new BadRequestException('Choose only one customer profile');
    if (
      input.khataCustomerId &&
      !(await this.features.isEnabled(shopId, 'customerKhata'))
    )
      throw new ForbiddenException('Customer Khata is disabled');
    const offline = input.khataCustomerId
      ? (
          await tx.$queryRaw<
            Array<{ name: string; phone_e164: string | null }>
          >`
      SELECT name,phone_e164 FROM khata_customers WHERE shop_id=${shopId}::uuid
      AND id=${input.khataCustomerId}::uuid AND merged_into_id IS NULL FOR SHARE`
        )[0]
      : null;
    if (input.khataCustomerId && !offline)
      throw new NotFoundException('Khata customer not found');
    const customer = input.customerId
      ? await this.customerSnapshot(tx, shopId, input.customerId)
      : offline;
    const saleId = randomUUID();
    const saleNumber = await this.nextSaleNumber(tx, shopId);
    await tx.$executeRaw`
      INSERT INTO sales (id,shop_id,sale_number,channel,fulfillment_mode,customer_id,khata_customer_id,customer_name,customer_phone,
        origin_sale_id,status,subtotal_minor,discount_minor,total_minor,approval_reason,held_until,reservation_active,opened_by)
      VALUES (${saleId}::uuid,${shopId}::uuid,${saleNumber},'pos',${fulfillmentMode},${input.customerId ?? null}::uuid,${input.khataCustomerId ?? null}::uuid,
        ${customer?.name ?? null},${customer?.phone_e164 ?? null},${originSaleId ?? null}::uuid,
        ${held ? 'held' : 'completed'},${subtotal},${discount},${total},
        ${input.belowCostApprovalReason?.trim() || null},
        CASE WHEN ${held} THEN now()+((SELECT coalesce(s.hold_minutes,m.hold_minutes,15) FROM shops s LEFT JOIN shop_models m ON m.id=s.business_model_id WHERE s.id=${shopId}::uuid)*interval '1 minute') ELSE NULL END,
        ${held},${actorId}::uuid)`;
    for (const line of lines) {
      const inserted = await tx.$queryRaw<Array<{ id: string }>>`
        INSERT INTO sale_lines (shop_id,sale_id,product_id,product_name,barcode,plu,unit,unit_size,
          quantity,unit_price_minor,gross_minor,discount_minor,total_minor,rounding_minor,cost_mode,
          unit_cost_minor,recipe_snapshot)
        VALUES (${shopId}::uuid,${saleId}::uuid,${line.productId}::uuid,${line.productName},
          ${line.barcode},${line.plu},${line.unit},${line.unitSize},${line.quantity},
          ${line.unitPriceMinor},${line.grossMinor},${line.discountMinor},${line.totalMinor},
          ${line.roundingMinor},${line.costMode},${line.unitCostMinor},${JSON.stringify(line.recipe)}::jsonb)
        RETURNING id`;
      line.id = inserted[0].id;
    }
    return { saleId, lines, totalMinor: total };
  }

  private async canonicalPosInput(
    tx: SqlClient,
    shopId: string,
    input: CreatePosSaleDto,
  ): Promise<CreatePosSaleDto> {
    const [shop] = await tx.$queryRaw<Array<{ model_key: string | null }>>`
      SELECT m.key AS model_key FROM shops s
      LEFT JOIN shop_models m ON m.id=s.business_model_id WHERE s.id=${shopId}::uuid`;
    const fastFood = shop?.model_key === 'fast_food';
    if (!fastFood && input.fulfillmentMode === 'takeaway')
      throw new BadRequestException(
        'Pickup fulfillment is only available for Fast Food shops',
      );
    if (fastFood && input.fulfillmentMode === 'delivery')
      throw new BadRequestException(
        'Fast Food counter sales use takeaway pickup',
      );
    return { ...input, fulfillmentMode: fastFood ? 'takeaway' : undefined };
  }

  private async buildSaleLines(
    tx: SqlClient,
    shopId: string,
    requested: PosLineDto[],
  ): Promise<SaleLine[]> {
    if (!requested.length || requested.length > 100)
      throw new BadRequestException('A sale must have 1 to 100 lines');
    const ids = requested.map((line) => line.productId);
    if (new Set(ids).size !== ids.length)
      throw new BadRequestException(
        'Add each product once and change its quantity in the cart',
      );
    const products = await tx.$queryRaw<ProductRow[]>`
      SELECT p.id,p.name,p.price_minor,i.barcode,i.plu,i.unit,i.minimum,i.cost_mode,i.pos_enabled,
        i.pos_price_minor,i.manual_cost_minor
      FROM products p JOIN categories c ON c.id=p.category_id AND c.shop_id=p.shop_id AND c.deleted_at IS NULL
      LEFT JOIN inventory_items i ON i.shop_id=p.shop_id AND i.product_id=p.id
      WHERE p.shop_id=${shopId}::uuid AND p.id=ANY(${ids}::uuid[])
        AND p.deleted_at IS NULL AND p.is_active AND (i.product_id IS NULL OR i.pos_enabled)
      ORDER BY p.id`;
    const byId = new Map(products.map((product) => [product.id, product]));
    if (byId.size !== new Set(ids).size)
      throw new ConflictException(
        'One or more products are no longer available for POS',
      );
    const recipeRows = await tx.$queryRaw<
      Array<{ product_id: string; ingredient_id: string; quantity: number }>
    >`
      SELECT product_id,ingredient_id,quantity FROM inventory_recipes
      WHERE shop_id=${shopId}::uuid AND product_id=ANY(${ids}::uuid[])
      ORDER BY product_id,ingredient_id`;
    const recipes = new Map<string, RecipePart[]>();
    for (const row of recipeRows) {
      const parts = recipes.get(row.product_id) ?? [];
      parts.push({ itemId: row.ingredient_id, quantity: row.quantity });
      recipes.set(row.product_id, parts);
    }
    return requested.map((line) => {
      const product = byId.get(line.productId)!;
      const unit = (product.unit ?? 'piece') as SaleLine['unit'];
      const unitSize = unit === 'piece' ? 1 : 1000;
      const priceMinor = product.pos_price_minor ?? product.price_minor;
      const priced = priceQuantity({
        quantity: line.quantity,
        amountMinor: line.amountMinor,
        priceMinor,
        unitSize,
        minimum: product.minimum ?? 1,
      });
      const costMode = (product.cost_mode ??
        'unspecified') as SaleLine['costMode'];
      const recipe = recipes.get(product.id) ?? [];
      if (costMode === 'recipe' && !recipe.length)
        throw new ConflictException(
          `${product.name} has no recipe ingredients`,
        );
      if (costMode !== 'recipe' && recipe.length)
        throw new ConflictException(
          `${product.name} recipe is not enabled in inventory`,
        );
      return {
        id: '',
        productId: product.id,
        productName: product.name,
        barcode: product.barcode,
        plu: product.plu,
        unit,
        unitSize,
        quantity: priced.quantity,
        unitPriceMinor: priceMinor,
        grossMinor: priced.grossMinor,
        discountMinor: discountMinor(priced.grossMinor, line.discount),
        totalMinor:
          priced.grossMinor - discountMinor(priced.grossMinor, line.discount),
        roundingMinor: priced.roundingMinor,
        costMinor: null,
        unitCostMinor: product.manual_cost_minor,
        costMode,
        recipe,
        returnedQuantity: 0,
      };
    });
  }

  private async finishSale(
    tx: SqlClient,
    shopId: string,
    actorId: string,
    saleId: string,
    input: Pick<
      CreatePosSaleDto,
      | 'tenders'
      | 'applyAdvance'
      | 'belowCostApprovalReason'
      | 'creditApprovalId'
      | 'shortageReason'
    >,
    savedLines?: SaleLine[],
    reservationActive = false,
    exchangeCreditMinor = 0,
    options: {
      allowCredit?: boolean;
      priorPaidMinor?: number;
      stockAlreadyPosted?: boolean;
      enqueueKitchen?: boolean;
      runningStart?: boolean;
    } = {},
  ) {
    const sale = await this.repository.sale(tx, shopId, saleId, true);
    if (!sale) throw new NotFoundException('Sale not found');
    const lines = savedLines ?? (await this.loadSaleLines(tx, shopId, saleId));
    if (reservationActive)
      await this.postStock(
        tx,
        shopId,
        actorId,
        saleId,
        lines,
        'release',
        sale.reservation_generation,
      );
    const inventoryCost = options.stockAlreadyPosted
      ? { lineCosts: lines.map((line) => line.costMinor) }
      : await this.postStock(
          tx,
          shopId,
          actorId,
          saleId,
          lines,
          'sale',
          0,
          input.shortageReason,
        );
    const total = safeMinor(sale.total_minor, 'Sale total');
    const tenderTotal = (input.tenders ?? []).reduce(
      (sum, tender) => sum + tender.amountMinor,
      0,
    );
    const priorPaidMinor = options.priorPaidMinor ?? 0;
    if (
      !Number.isSafeInteger(tenderTotal) ||
      priorPaidMinor + tenderTotal + exchangeCreditMinor > total
    )
      throw new BadRequestException(
        'Tenders and exchange credit cannot exceed the sale total',
      );
    const creditAmount = options.runningStart
      ? 0
      : total - priorPaidMinor - tenderTotal - exchangeCreditMinor;
    if (creditAmount > 0 && options.allowCredit === false)
      throw new ForbiddenException(
        'Customer credit requires Khata management permission',
      );
    if (creditAmount > 0 && !sale.customer_id && !sale.khata_customer_id)
      throw new BadRequestException(
        'Save a customer profile before placing a balance on Khata',
      );
    const lineCosts = inventoryCost.lineCosts;
    const allocatedPickup =
      sale.fulfillment_mode === 'takeaway' && !sale.pickup_token
        ? await allocatePickupToken(tx, shopId)
        : null;
    const pickupToken = allocatedPickup?.token ?? sale.pickup_token;
    const pickupBusinessDate =
      allocatedPickup?.businessDate ??
      sale.pickup_business_date?.toISOString().slice(0, 10) ??
      null;
    const pickupNumber = allocatedPickup?.number ?? sale.pickup_number;
    const pickupStatus = pickupToken ? (sale.pickup_status ?? 'waiting') : null;
    const belowCost = lines.some(
      (line, index) =>
        lineCosts[index] !== null && lineCosts[index] > line.totalMinor,
    );
    const approvalReason =
      input.belowCostApprovalReason?.trim() || sale.approval_reason;
    const settings = await this.settings(shopId, tx);
    // Apply one cap to the combined line and bill reductions, including held bills.
    const overDiscountLimit =
      BigInt(sale.discount_minor) * 100n >
      BigInt(sale.subtotal_minor) * BigInt(settings.staffDiscountPercent ?? 0);
    if (overDiscountLimit) {
      const [owner] = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM users WHERE shop_id=${shopId}::uuid AND id=${actorId}::uuid AND role='shopkeeper'`;
      if (!owner)
        throw new ForbiddenException({
          code: 'DISCOUNT_OWNER_REQUIRED',
          message:
            'Hold this bill for owner checkout. The combined discount exceeds the staff limit.',
        });
    }
    if (belowCost && settings.belowCost === 'block')
      throw new ForbiddenException('Sales below cost are disabled');
    if (belowCost && settings.belowCost === 'approval') {
      const [owner] = await tx.$queryRaw<
        { id: string }[]
      >`SELECT id FROM users WHERE id=${actorId}::uuid AND shop_id=${shopId}::uuid AND role='shopkeeper'`;
      if (!owner || !input.belowCostApprovalReason?.trim())
        throw new ForbiddenException({
          code: 'OWNER_APPROVAL_REQUIRED',
          message: 'An owner must confirm the below-cost sale with a reason',
        });
    }
    for (const [index, line] of lines.entries()) {
      await tx.$executeRaw`
        UPDATE sale_lines SET cost_minor=${lineCosts[index]} WHERE shop_id=${shopId}::uuid AND id=${line.id}::uuid`;
    }
    if (
      options.enqueueKitchen !== false &&
      (await this.features.kitchenEnabled(shopId, tx))
    ) {
      const requirement = await this.kitchen.paymentRequirement(
        shopId,
        'pos',
        total,
        tx,
      );
      if (tenderTotal < requirement.requiredAdvanceMinor)
        throw new ConflictException({
          code: 'KITCHEN_PAYMENT_REQUIRED',
          message:
            'Collect the required advance before sending this sale to kitchen',
          requiredAdvanceMinor: requirement.requiredAdvanceMinor,
        });
      await this.kitchen.enqueueItems(
        {
          shopId,
          sourceType: 'pos',
          sourceId: saleId,
          roundKey: 'initial',
          actorId,
          items: lines.map((line) => ({
            sourceItemId: line.id,
            productId: line.productId,
            name: line.productName,
            quantity: line.quantity,
          })),
        },
        tx,
      );
    }
    let advanceApplied = 0;
    let outstanding = options.runningStart
      ? total - priorPaidMinor - tenderTotal
      : creditAmount;
    let accountId: string | null = null;
    if (creditAmount > 0) {
      if (!(await this.features.isEnabled(shopId, 'customerKhata')))
        throw new ForbiddenException(
          'Customer Khata is not enabled for this shop',
        );
      accountId =
        sale.khata_customer_id ??
        (await this.khataAccountForProfile(
          tx,
          shopId,
          sale.customer_id!,
          false,
        ));
      const inputItems = lines.map((line) => ({
        productId: line.productId,
        name: line.productName,
        quantity: line.quantity,
        netMinor: line.totalMinor,
      }));
      const creditInput: CreateCreditSaleInput = {
        shopId,
        customerId: accountId,
        invoiceRef: saleId,
        items: inputItems,
        totalMinor: total,
        collectedMinor: tenderTotal + exchangeCreditMinor,
        actorId,
        applyAdvance: input.applyAdvance !== false,
        creditApprovalId: input.creditApprovalId,
      };
      const posted = await this.khata.recordCreditSaleInTransaction(
        { manager: tx },
        creditInput,
      );
      advanceApplied = posted.advanceAppliedMinor;
      outstanding = posted.amountDueMinor;
      for (const line of lines) {
        const invoiceItems = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT id FROM khata_invoice_items WHERE shop_id=${shopId}::uuid
            AND invoice_id=${posted.invoiceId}::uuid AND product_id=${line.productId}::uuid`;
        if (invoiceItems[0])
          await tx.$executeRaw`
          UPDATE khata_invoice_items SET source_sale_line_id=${line.id}::uuid
          WHERE shop_id=${shopId}::uuid AND id=${invoiceItems[0].id}::uuid`;
      }
      await this.insertTender(
        tx,
        shopId,
        saleId,
        'credit',
        'credit',
        creditAmount,
        `${saleId}:credit`,
        actorId,
      );
      if (advanceApplied > 0)
        await this.insertTender(
          tx,
          shopId,
          saleId,
          'credit_adjustment',
          'credit',
          advanceApplied,
          `${saleId}:advance`,
          actorId,
          'Customer advance applied',
        );
    }
    if (exchangeCreditMinor > 0)
      await this.insertTender(
        tx,
        shopId,
        saleId,
        'exchange_credit',
        'credit',
        exchangeCreditMinor,
        `${saleId}:exchange`,
        actorId,
      );
    await this.recordRunningTenders(
      tx,
      shopId,
      actorId,
      saleId,
      input.tenders ?? [],
    );
    const paid =
      priorPaidMinor + tenderTotal + exchangeCreditMinor + advanceApplied;
    const totalCost = lineCosts.every((cost) => cost !== null)
      ? lineCosts.reduce((sum, cost) => sum + (cost ?? 0), 0)
      : null;
    await tx.$executeRaw`
      UPDATE sales SET status=${options.runningStart ? 'running' : 'completed'},held_until=NULL,reservation_active=false,
        paid_minor=${paid},outstanding_minor=${outstanding},cost_minor=${totalCost},
        pickup_token=${pickupToken},pickup_business_date=${pickupBusinessDate}::date,
        pickup_number=${pickupNumber},pickup_status=${pickupStatus},
        approval_reason=${approvalReason},completed_by=${options.runningStart ? null : actorId}::uuid,
        settled_at=CASE WHEN ${options.runningStart} THEN NULL ELSE COALESCE(settled_at,now()) END,
        updated_at=now()
      WHERE shop_id=${shopId}::uuid AND id=${saleId}::uuid`;
    if (safeMinor(sale.discount_minor) > 0)
      await this.writeAudit(tx, shopId, actorId, 'discount_applied', saleId, {
        discountMinor: safeMinor(sale.discount_minor),
        staffDiscountPercent: settings.staffDiscountPercent,
        ownerException: overDiscountLimit,
        lines: lines
          .filter((line) => line.discountMinor > 0)
          .map((line) => ({
            saleLineId: line.id,
            productId: line.productId,
            amountMinor: line.discountMinor,
          })),
      });
    if (belowCost)
      await this.writeAudit(
        tx,
        shopId,
        actorId,
        settings.belowCost === 'warn'
          ? 'below_cost_warning'
          : 'below_cost_approved',
        saleId,
        {
          reason: approvalReason,
          lines: lines
            .map((line, index) => ({
              saleLineId: line.id,
              costMinor: lineCosts[index],
              saleMinor: line.totalMinor,
            }))
            .filter(
              (line) =>
                line.costMinor !== null && line.costMinor > line.saleMinor,
            ),
        },
      );
  }

  private async postStock(
    tx: SqlClient,
    shopId: string,
    actorId: string | null,
    saleId: string,
    lines: SaleLine[],
    action: 'reserve' | 'release' | 'sale',
    reservationGeneration = 0,
    shortageReason?: string,
  ) {
    const direct = new Map<string, number>();
    const recipes = lines.filter((line) => line.costMode === 'recipe');
    for (const line of lines) {
      if (line.costMode !== 'automatic') continue;
      direct.set(
        line.productId,
        (direct.get(line.productId) ?? 0) + line.quantity,
      );
    }
    const demand = recipeDemand(
      recipes.map((line) => ({
        servings: line.quantity,
        ingredients: line.recipe,
      })),
    );
    const all = new Map(direct);
    for (const [id, quantity] of demand)
      all.set(id, (all.get(id) ?? 0) + quantity);
    const allocatedCosts = new Map<string, number>();
    for (const [productId, quantity] of [...all.entries()].sort(([a], [b]) =>
      a.localeCompare(b),
    )) {
      if (action !== 'release') {
        const pauses = await tx.$queryRaw<
          Array<{ paused_indefinitely: boolean; paused_until: Date | null }>
        >`
          SELECT paused_indefinitely,paused_until FROM inventory_items
          WHERE shop_id=${shopId}::uuid AND product_id=${productId}::uuid FOR UPDATE`;
        if (
          pauses[0]?.paused_indefinitely ||
          (pauses[0]?.paused_until && pauses[0].paused_until > new Date())
        )
          throw new ConflictException(
            'A stock item in this bill is temporarily paused',
          );
      }
      const result = await this.stock.post(tx, {
        shopId,
        productId,
        actorId,
        kind: action,
        quantity,
        shortageReason,
        reference:
          action === 'sale'
            ? `pos:${saleId}:sale`
            : `pos:${saleId}:${action}:hold-${reservationGeneration}`,
      });
      if (action === 'sale') {
        const usage = lines.map((line) =>
          line.costMode === 'recipe'
            ? line.quantity *
              line.recipe.reduce(
                (sum, part) =>
                  sum + (part.itemId === productId ? part.quantity : 0),
                0,
              )
            : line.costMode === 'automatic' && line.productId === productId
              ? line.quantity
              : 0,
        );
        const portions = proportional(result.costMinor, usage);
        for (const [index, line] of lines.entries()) {
          if (usage[index])
            allocatedCosts.set(
              line.id,
              (allocatedCosts.get(line.id) ?? 0) + portions[index],
            );
        }
      }
    }
    const lineCosts = lines.map((line) => {
      if (line.costMode === 'automatic')
        return allocatedCosts.get(line.id) ?? 0;
      if (line.costMode === 'recipe') return allocatedCosts.get(line.id) ?? 0;
      if (line.costMode === 'manual' && line.unitCostMinor !== null)
        return Number(
          (BigInt(line.unitCostMinor) * BigInt(line.quantity) * 2n +
            BigInt(line.unitSize)) /
            (2n * BigInt(line.unitSize)),
        );
      return null;
    });
    return { lineCosts };
  }

  private async loadSaleLines(
    tx: SqlClient,
    shopId: string,
    saleId: string,
  ): Promise<SaleLine[]> {
    const rows = await tx.$queryRaw<Array<Record<string, unknown>>>`
      SELECT id,product_id,product_name,barcode,plu,unit,unit_size,quantity,unit_price_minor,
        gross_minor,discount_minor,total_minor,rounding_minor,cost_minor,unit_cost_minor,cost_mode,
        returned_quantity,recipe_snapshot
      FROM sale_lines WHERE shop_id=${shopId}::uuid AND sale_id=${saleId}::uuid ORDER BY id`;
    return rows.map((row) => ({
      id: String(row.id),
      productId: String(row.product_id),
      productName: String(row.product_name),
      barcode: typeof row.barcode === 'string' ? row.barcode : null,
      plu: typeof row.plu === 'string' ? row.plu : null,
      unit: String(row.unit) as SaleLine['unit'],
      unitSize: Number(row.unit_size) as 1 | 1000,
      quantity: Number(row.quantity),
      unitPriceMinor: Number(row.unit_price_minor),
      grossMinor: safeMinor(row.gross_minor as bigint),
      discountMinor: safeMinor(row.discount_minor as bigint),
      totalMinor: safeMinor(row.total_minor as bigint),
      roundingMinor: Number(row.rounding_minor),
      costMinor:
        row.cost_minor === null ? null : safeMinor(row.cost_minor as bigint),
      returnedQuantity: Number(row.returned_quantity),
      unitCostMinor:
        row.unit_cost_minor === null ? null : Number(row.unit_cost_minor),
      costMode: String(row.cost_mode) as SaleLine['costMode'],
      recipe: recipeParts(row.recipe_snapshot),
    }));
  }

  private async claimIdempotency(
    tx: SqlClient,
    shopId: string,
    key: string,
    operation: string,
    body: unknown,
  ) {
    const clean = key.trim();
    if (!clean || clean.length > 200)
      throw new BadRequestException('A valid Idempotency-Key is required');
    const keyHash = digest(clean);
    const requestHash = digest(JSON.stringify({ operation, body }));
    const inserted = await tx.$queryRaw<Array<{ key_hash: string }>>`
      INSERT INTO pos_idempotency (shop_id,key_hash,request_hash)
      VALUES (${shopId}::uuid,${keyHash},${requestHash}) ON CONFLICT DO NOTHING RETURNING key_hash`;
    if (inserted.length) return null;
    const existing = await tx.$queryRaw<
      Array<{ request_hash: string; sale_id: string | null }>
    >`
      SELECT request_hash,sale_id FROM pos_idempotency WHERE shop_id=${shopId}::uuid AND key_hash=${keyHash} FOR UPDATE`;
    if (!existing[0] || existing[0].request_hash !== requestHash)
      throw new ConflictException(
        'Idempotency key was already used for a different POS request',
      );
    if (!existing[0].sale_id)
      throw new ConflictException(
        'The matching POS request is still being processed',
      );
    return existing[0].sale_id;
  }

  private async finishIdempotency(
    tx: SqlClient,
    shopId: string,
    key: string,
    saleId: string,
  ) {
    await tx.$executeRaw`
      UPDATE pos_idempotency SET sale_id=${saleId}::uuid
      WHERE shop_id=${shopId}::uuid AND key_hash=${digest(key.trim())}`;
  }

  private async nextSaleNumber(tx: SqlClient, shopId: string) {
    const rows = await tx.$queryRaw<Array<{ last_number: bigint }>>`
      INSERT INTO pos_sale_counters (shop_id,last_number) VALUES (${shopId}::uuid,1)
      ON CONFLICT (shop_id) DO UPDATE SET last_number=pos_sale_counters.last_number+1,updated_at=now()
      RETURNING last_number`;
    return rows[0].last_number;
  }

  private async customerSnapshot(
    tx: SqlClient,
    shopId: string,
    customerId: string,
  ) {
    const rows = await tx.$queryRaw<
      Array<{ name: string; phone_e164: string }>
    >`
      SELECT name,phone_e164 FROM customers WHERE shop_id=${shopId}::uuid
        AND id=${customerId}::uuid AND deleted_at IS NULL FOR SHARE`;
    if (!rows[0]) throw new NotFoundException('Customer profile not found');
    return rows[0];
  }

  private async khataAccountForProfile(
    tx: SqlClient,
    shopId: string,
    customerId: string,
    lock: boolean,
  ) {
    const rows = lock
      ? await tx.$queryRaw<
          Array<{ id: string; merged_into_id: string | null }>
        >`
          SELECT id,merged_into_id FROM khata_customers WHERE shop_id=${shopId}::uuid
            AND customer_id=${customerId}::uuid FOR UPDATE`
      : await tx.$queryRaw<
          Array<{ id: string; merged_into_id: string | null }>
        >`
          SELECT id,merged_into_id FROM khata_customers WHERE shop_id=${shopId}::uuid
            AND customer_id=${customerId}::uuid`;
    let current = rows[0];
    if (!current)
      throw new BadRequestException(
        'Link this saved customer to a Khata profile before using credit',
      );
    const seen = new Set<string>();
    while (current.merged_into_id) {
      if (seen.has(current.id))
        throw new ConflictException('Khata customer merge chain is invalid');
      seen.add(current.id);
      const next = await tx.$queryRaw<
        Array<{ id: string; merged_into_id: string | null }>
      >`
        SELECT id,merged_into_id FROM khata_customers WHERE shop_id=${shopId}::uuid
          AND id=${current.merged_into_id}::uuid FOR UPDATE`;
      if (!next[0])
        throw new NotFoundException('Linked Khata customer was not found');
      current = next[0];
    }
    return current.id;
  }

  private async insertTender(
    tx: SqlClient,
    shopId: string,
    saleId: string,
    kind: string,
    method: string,
    amountMinor: number,
    reference: string,
    actorId: string,
    reason?: string,
  ) {
    const rows = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO sale_tenders (shop_id,sale_id,kind,method,amount_minor,reference,reason,actor_id)
      VALUES (${shopId}::uuid,${saleId}::uuid,${kind},${method},${amountMinor},${reference},
        ${reason ?? null},${actorId}::uuid) RETURNING id`;
    return rows[0];
  }

  private async recordRunningTenders(
    tx: SqlClient,
    shopId: string,
    actorId: string,
    saleId: string,
    tenders: NonNullable<CreatePosSaleDto['tenders']>,
  ) {
    for (const tender of tenders) {
      const inserted = await this.insertTender(
        tx,
        shopId,
        saleId,
        'payment',
        tender.method,
        tender.amountMinor,
        randomUUID(),
        actorId,
      );
      if (tender.method === 'cash') {
        const shiftId = await this.openShift(tx, shopId, actorId);
        await this.register.recordSaleCash(
          { manager: tx },
          {
            shopId,
            shiftId,
            actorId,
            amountMinor: tender.amountMinor,
            sourceReference: `pos-sale:${saleId}:tender:${inserted.id}`,
          },
        );
      }
    }
  }

  private async openShift(tx: SqlClient, shopId: string, actorId: string) {
    const rows = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT s.id FROM cashier_shifts s JOIN cash_registers r
        ON r.id=s.register_id AND r.shop_id=s.shop_id AND r.is_active=true
      WHERE s.shop_id=${shopId}::uuid AND s.cashier_id=${actorId}::uuid AND s.status='open'
      ORDER BY s.opened_at DESC,s.id LIMIT 1 FOR UPDATE OF s`;
    if (!rows[0])
      throw new ConflictException(
        'Open a cashier register shift before taking or returning cash',
      );
    return rows[0].id;
  }

  private async writeAudit(
    tx: SqlClient,
    shopId: string,
    actorId: string,
    action: string,
    entityId: string,
    after: unknown,
    entityType = 'pos_sale',
  ) {
    await tx.$executeRaw`
      INSERT INTO audit_logs (shop_id,actor_type,actor_id,action,entity_type,entity_id,after)
      VALUES (${shopId}::uuid,'user',${actorId}::uuid,${action},${entityType},${entityId}::uuid,${JSON.stringify(after)}::jsonb)`;
  }

  private allocateCollection(
    invoices: Array<{ id: string; due_minor: bigint }>,
    amountMinor: number,
  ) {
    let remaining = amountMinor;
    const allocations: Array<{ invoiceId: string; amountMinor: number }> = [];
    for (const invoice of invoices) {
      if (!remaining) break;
      const due = safeMinor(invoice.due_minor, 'Khata invoice due');
      const amount = Math.min(remaining, due);
      if (amount)
        allocations.push({ invoiceId: invoice.id, amountMinor: amount });
      remaining -= amount;
    }
    return allocations;
  }
}
