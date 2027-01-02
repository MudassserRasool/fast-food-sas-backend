import { Injectable, NotFoundException } from '@nestjs/common';
import { Prisma, PrismaClient } from '@prisma/client';
import {
  businessDateBounds,
  type DailyReportProjectionInput,
  type ReportCostBasis,
  type ReportExpenseStatus,
  type ReportReturnProjection,
  type ReportSaleProjection,
} from './reporting-projection';

type DbAmount = bigint | number | string;

interface SaleRow {
  sale_id: string;
  channel: 'pos' | 'online' | 'table';
  completed_at: Date;
  has_completion_event: boolean;
  sale_line_id: string;
  product_id: string | null;
  unit: 'piece' | 'kg' | 'liter';
  product_name: string;
  quantity: DbAmount;
  revenue_minor: DbAmount;
  cost_minor: DbAmount | null;
  cost_mode: string;
}

interface ReturnRow {
  return_id: string;
  sale_id: string;
  returned_at: Date;
  sale_line_id: string;
  product_id: string | null;
  unit: 'piece' | 'kg' | 'liter';
  product_name: string;
  quantity: DbAmount;
  revenue_reversal_minor: DbAmount;
  cost_reversal_minor: DbAmount | null;
  cost_mode: string;
  restock: boolean;
  disposition: 'resellable' | 'supplier_claim' | 'wastage';
}

export interface PendingSupplierClaim {
  saleReturnId: string;
  saleReturnLineId: string;
  productName: string;
  claimValueMinor: number;
  supplierReturnStatus: string;
}

export interface RejectedSupplierClaim {
  saleReturnId: string;
  saleReturnLineId: string;
  productName: string;
  rejectedValueMinor: number;
}

interface PendingSupplierClaimRow {
  sale_return_id: string;
  sale_return_line_id: string;
  product_name: string;
  claim_value_minor: DbAmount;
  supplier_return_status: string | null;
  rejected_value_minor: DbAmount;
}

interface KhataReturnRow {
  transaction_id: string;
  sale_id: string | null;
  returned_at: Date;
  sale_line_id: string | null;
  product_id: string | null;
  unit: 'piece' | 'kg' | 'liter';
  product_name: string | null;
  quantity: DbAmount;
  revenue_reversal_minor: DbAmount;
  previous_return_quantity: DbAmount;
  original_quantity: DbAmount | null;
  sale_cost_minor: DbAmount | null;
  cost_mode: string | null;
  disposition: string;
}

interface WastageRow {
  movement_id: string;
  occurred_at: Date;
  cost_minor: DbAmount;
}

interface CostAdjustmentRow {
  movement_id: string;
  occurred_at: Date;
  additional_cogs_minor: DbAmount;
}

interface SupplierClaimLossRow {
  movement_id: string;
  occurred_at: Date;
  amount_minor: DbAmount;
}

interface ExpenseRow {
  id: string;
  created_at: Date;
  amount_minor: DbAmount;
  recovered_amount_minor: DbAmount;
  status: string;
}

interface CashMovementRow {
  id: string;
  kind: string;
  source_reference: string;
  created_at: Date;
  amount_minor: DbAmount;
}

interface ShiftRow {
  id: string;
  opened_at: Date;
  opening_cash_minor: DbAmount;
  expected_at_close_minor: DbAmount;
  closing_count_minor: DbAmount;
  review_status: string;
}

interface HandoverRow {
  id: string;
  created_at: Date;
  sender_count_minor: DbAmount;
  receiver_count_minor: DbAmount | null;
  status: 'awaiting_receiver' | 'review' | 'resolved';
}

interface CutoffRow {
  cutoff_minutes: number;
}

export interface LoadedDailyReport {
  input: DailyReportProjectionInput;
  missingSources: string[];
  pendingSupplierClaims: PendingSupplierClaim[];
  rejectedSupplierClaims: RejectedSupplierClaim[];
}

function safeInteger(value: DbAmount, label: string): number {
  const number = Number(value);
  if (!Number.isSafeInteger(number))
    throw new RangeError(`${label} exceeds safe integer paisa precision`);
  return number;
}

function costBasis(value: string): ReportCostBasis {
  if (value === 'automatic') return 'weighted';
  if (value === 'recipe' || value === 'manual') return value;
  return 'unspecified';
}

function expenseStatus(value: string): ReportExpenseStatus | undefined {
  if (value === 'approved') return 'approved';
  if (value === 'pending_approval') return 'pending';
  if (value === 'recovery_required') return 'recovery_required';
  if (value === 'resolved') return 'resolved';
  return undefined;
}

function saleLineProductId(
  productId: string | null,
  saleLineId: string,
): string {
  return productId ?? `unlinked:${saleLineId}`;
}

function returnedCostShare(
  totalMinor: number,
  originalQuantity: number,
  previousQuantity: number,
  returnedQuantity: number,
): number {
  if (
    !Number.isSafeInteger(totalMinor) ||
    totalMinor < 0 ||
    !Number.isSafeInteger(originalQuantity) ||
    originalQuantity <= 0 ||
    !Number.isSafeInteger(previousQuantity) ||
    previousQuantity < 0 ||
    !Number.isSafeInteger(returnedQuantity) ||
    returnedQuantity <= 0 ||
    previousQuantity + returnedQuantity > originalQuantity
  ) {
    throw new RangeError(
      'Return cost does not match the original sale line quantity',
    );
  }
  const total = BigInt(totalMinor);
  const quantity = BigInt(originalQuantity);
  const half = BigInt(Math.floor(originalQuantity / 2));
  const rounded = (units: number) => (total * BigInt(units) + half) / quantity;
  return safeInteger(
    rounded(previousQuantity + returnedQuantity) - rounded(previousQuantity),
    'Returned cost',
  );
}

@Injectable()
export class ReportingRepository {
  constructor(private readonly database: PrismaClient) {}

  async loadDailyReport(
    shopId: string,
    from: string,
    to: string,
  ): Promise<LoadedDailyReport> {
    return this.database.$transaction(
      async (tx) => {
        const cutoffRows = await tx.$queryRaw<CutoffRow[]>`
          SELECT COALESCE(s.cutoff_minutes,m.cutoff_minutes,0)::integer AS cutoff_minutes
          FROM shops s
          LEFT JOIN shop_models m ON m.id=s.business_model_id
          WHERE s.id=${shopId}::uuid AND s.deleted_at IS NULL
        `;
        const cutoff = cutoffRows[0]?.cutoff_minutes;
        if (cutoff === undefined) throw new NotFoundException('Shop not found');
        if (!Number.isSafeInteger(cutoff) || cutoff < 0 || cutoff > 1439)
          throw new RangeError('Shop reporting cutoff is invalid');
        const gte = businessDateBounds(from, cutoff).gte;
        const lt = businessDateBounds(to, cutoff).lt;

        const [
          salesRows,
          returnRows,
          khataReturnRows,
          unlinkedKhataReturnCounts,
          wastageRows,
          costAdjustmentRows,
          expenseRows,
          cashRows,
          shiftRows,
          handoverRows,
          pendingSupplierClaimRows,
          supplierClaimLossRows,
        ] = await Promise.all([
          tx.$queryRaw<SaleRow[]>`
            WITH sale_times AS (
              SELECT s.id,s.shop_id,s.channel,s.source_order_id,s.created_at,
                COALESCE(o.completed_at,s.settled_at,checkout.first_checkout_tender_at) AS completion_event_at,
                COALESCE(o.completed_at,s.settled_at,checkout.first_checkout_tender_at,s.created_at) AS completed_at,
                (o.completed_at IS NOT NULL OR s.settled_at IS NOT NULL OR checkout.first_checkout_tender_at IS NOT NULL) AS has_completion_event
              FROM sales s
              LEFT JOIN orders o ON o.id=s.source_order_id AND o.shop_id=s.shop_id
              LEFT JOIN LATERAL (
                SELECT MIN(t.created_at) AS first_checkout_tender_at
                FROM sale_tenders t
                WHERE t.shop_id=s.shop_id AND t.sale_id=s.id
                  AND t.kind IN ('payment','credit','credit_adjustment','exchange_credit')
              ) checkout ON TRUE
              WHERE s.shop_id=${shopId}::uuid
                AND s.status IN ('completed','partially_returned','returned')
            )
            SELECT st.id AS sale_id,st.channel,st.completed_at,st.has_completion_event,
              l.id AS sale_line_id,l.product_id,l.product_name,l.unit,l.quantity,l.total_minor AS revenue_minor,
              l.cost_minor,l.cost_mode
            FROM sale_times st
            JOIN sale_lines l ON l.shop_id=st.shop_id AND l.sale_id=st.id
            WHERE st.completed_at >= ${gte} AND st.completed_at < ${lt}
            ORDER BY st.completed_at,st.id,l.id
          `,
          tx.$queryRaw<ReturnRow[]>`
            SELECT r.id AS return_id,r.sale_id,r.created_at AS returned_at,l.sale_line_id,
              sl.product_id,sl.product_name,sl.unit,l.quantity,l.net_amount_minor AS revenue_reversal_minor,
              l.cost_amount_minor AS cost_reversal_minor,sl.cost_mode,l.restock,l.disposition
            FROM sale_returns r
            JOIN sale_return_lines l ON l.shop_id=r.shop_id AND l.return_id=r.id AND l.sale_id=r.sale_id
            JOIN sale_lines sl ON sl.shop_id=l.shop_id AND sl.sale_id=l.sale_id AND sl.id=l.sale_line_id
            WHERE r.shop_id=${shopId}::uuid AND r.created_at >= ${gte} AND r.created_at < ${lt}
            ORDER BY r.created_at,r.id,l.id
          `,
          tx.$queryRaw<KhataReturnRow[]>`
            WITH linked_returns AS (
              SELECT kt.id AS transaction_id,sl.sale_id,kt.created_at AS returned_at,
                sl.id AS sale_line_id,sl.product_id,sl.product_name,sl.unit,ri.quantity,
                ri.amount_minor AS revenue_reversal_minor,
                COALESCE(SUM(ri.quantity) OVER (
                  PARTITION BY ri.invoice_item_id
                  ORDER BY kt.created_at,ri.id
                  ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING
                ),0)::bigint AS previous_return_quantity,
                sl.quantity AS original_quantity,sl.cost_minor AS sale_cost_minor,
                sl.cost_mode,ri.disposition,
                pos_return.after->>'returnId' AS pos_return_id
              FROM khata_return_items ri
              JOIN khata_transactions kt ON kt.shop_id=ri.shop_id AND kt.id=ri.transaction_id
              JOIN khata_invoice_items ii ON ii.shop_id=ri.shop_id AND ii.id=ri.invoice_item_id
              JOIN sale_lines sl ON sl.shop_id=ii.shop_id AND sl.id=ii.source_sale_line_id
              LEFT JOIN LATERAL (
                SELECT al.after
                FROM audit_logs al
                WHERE al.shop_id=kt.shop_id AND al.entity_type='pos_sale'
                  AND al.action='return' AND al.entity_id=kt.id
                ORDER BY al.created_at DESC,al.id DESC LIMIT 1
              ) pos_return ON TRUE
              WHERE ri.shop_id=${shopId}::uuid AND kt.kind='return'
            )
            SELECT transaction_id,sale_id,returned_at,sale_line_id,product_id,product_name,unit,
              quantity,revenue_reversal_minor,previous_return_quantity,original_quantity,
              sale_cost_minor,cost_mode,disposition
            FROM linked_returns
            WHERE pos_return_id IS NULL AND returned_at >= ${gte} AND returned_at < ${lt}
            ORDER BY returned_at,transaction_id,sale_line_id
          `,
          tx.$queryRaw<Array<{ total: bigint }>>`
            SELECT COUNT(*)::bigint AS total
            FROM khata_return_items ri
            JOIN khata_transactions kt ON kt.shop_id=ri.shop_id AND kt.id=ri.transaction_id
            JOIN khata_invoice_items ii ON ii.shop_id=ri.shop_id AND ii.id=ri.invoice_item_id
            WHERE ri.shop_id=${shopId}::uuid AND kt.kind='return'
              AND ii.source_sale_line_id IS NULL
              AND kt.created_at >= ${gte} AND kt.created_at < ${lt}
          `,
          tx.$queryRaw<WastageRow[]>`
            SELECT movement_id,occurred_at,cost_minor FROM (
              SELECT id AS movement_id,created_at AS occurred_at,abs(value_delta_minor)::bigint AS cost_minor
              FROM stock_movements
              WHERE shop_id=${shopId}::uuid AND kind IN ('waste','damage','expiry')
                AND created_at >= ${gte} AND created_at < ${lt}
              UNION ALL
              SELECT id AS movement_id,cancelled_at AS occurred_at,cost_minor_snapshot AS cost_minor
              FROM table_bill_items
              WHERE shop_id=${shopId}::uuid AND cancel_disposition='wasted'
                AND cost_minor_snapshot IS NOT NULL AND cancelled_at >= ${gte} AND cancelled_at < ${lt}
                AND NOT EXISTS (
                  SELECT 1
                  FROM table_stock_components component
                  JOIN stock_movements movement
                    ON movement.shop_id=component.shop_id
                    AND movement.id=component.reversal_movement_id
                    AND movement.kind='waste'
                  WHERE component.shop_id=table_bill_items.shop_id
                    AND component.session_id=table_bill_items.session_id
                    AND component.round_key=table_bill_items.round_key
                    AND component.source_product_id=table_bill_items.product_id
                    AND component.state='wasted'
                )
            ) wastage ORDER BY occurred_at,movement_id
          `,
          tx.$queryRaw<CostAdjustmentRow[]>`
            SELECT id AS movement_id,created_at AS occurred_at,
              (-value_delta_minor)::bigint AS additional_cogs_minor
            FROM stock_movements
            WHERE shop_id=${shopId}::uuid AND kind='shortage_correction'
              AND created_at >= ${gte} AND created_at < ${lt}
            ORDER BY created_at,id
          `,
          tx.$queryRaw<ExpenseRow[]>`
            SELECT id,created_at,amount_minor,recovered_amount_minor,status
            FROM expenses
            WHERE shop_id=${shopId}::uuid
              AND status IN ('pending_approval','approved','recovery_required','resolved')
              AND created_at >= ${gte} AND created_at < ${lt}
            ORDER BY created_at,id
          `,
          tx.$queryRaw<CashMovementRow[]>`
            SELECT id,kind,source_reference,created_at,amount_minor
            FROM cash_movements
            WHERE shop_id=${shopId}::uuid AND kind <> 'opening'
              AND created_at >= ${gte} AND created_at < ${lt}
            ORDER BY created_at,id
          `,
          tx.$queryRaw<ShiftRow[]>`
            SELECT s.id,s.opened_at,s.opening_cash_minor,s.closing_count_minor,s.review_status,
              (s.opening_cash_minor+COALESCE(SUM(m.amount_minor) FILTER (WHERE m.kind <> 'opening'),0))::bigint AS expected_at_close_minor
            FROM cashier_shifts s
            LEFT JOIN cash_movements m ON m.shop_id=s.shop_id AND m.shift_id=s.id
            WHERE s.shop_id=${shopId}::uuid AND s.status IN ('closed','handover')
              AND s.closing_count_minor IS NOT NULL AND s.opened_at >= ${gte} AND s.opened_at < ${lt}
            GROUP BY s.id
            ORDER BY s.opened_at,s.id
          `,
          tx.$queryRaw<HandoverRow[]>`
            SELECT id,created_at,sender_count_minor,receiver_count_minor,status
            FROM cash_handovers
            WHERE shop_id=${shopId}::uuid AND created_at >= ${gte} AND created_at < ${lt}
            ORDER BY created_at,id
          `,
          tx.$queryRaw<PendingSupplierClaimRow[]>`
            SELECT r.id AS sale_return_id,l.id AS sale_return_line_id,sl.product_name,
              COALESCE(srl.claim_cost_minor,l.cost_amount_minor)::bigint AS claim_value_minor,
              sr.status AS supplier_return_status,
              COALESCE((SELECT SUM(settlement.amount_minor)
                FROM supplier_return_settlements settlement
                WHERE settlement.shop_id=l.shop_id AND settlement.line_id=srl.id
                  AND settlement.kind='rejected'),0)::bigint AS rejected_value_minor
            FROM sale_returns r
            JOIN sale_return_lines l ON l.shop_id=r.shop_id AND l.return_id=r.id
            JOIN sale_lines sl ON sl.shop_id=l.shop_id AND sl.id=l.sale_line_id
            LEFT JOIN supplier_return_lines srl
              ON srl.shop_id=l.shop_id AND srl.sale_return_line_id=l.id
            LEFT JOIN supplier_returns sr
              ON sr.shop_id=srl.shop_id AND sr.id=srl.return_id
            WHERE r.shop_id=${shopId}::uuid AND l.disposition='supplier_claim'
              AND r.created_at >= ${gte} AND r.created_at < ${lt}
            ORDER BY r.created_at,r.id,l.id
          `,
          tx.$queryRaw<SupplierClaimLossRow[]>`
            SELECT settlement.id AS movement_id,settlement.created_at AS occurred_at,
              settlement.amount_minor
            FROM supplier_return_settlements settlement
            JOIN supplier_return_lines supplier_line
              ON supplier_line.shop_id=settlement.shop_id
              AND supplier_line.id=settlement.line_id
            JOIN sale_return_lines sale_line
              ON sale_line.shop_id=supplier_line.shop_id
              AND sale_line.id=supplier_line.sale_return_line_id
            WHERE settlement.shop_id=${shopId}::uuid AND settlement.kind='rejected'
              AND sale_line.disposition='supplier_claim'
              AND settlement.created_at >= ${gte} AND settlement.created_at < ${lt}
            ORDER BY settlement.created_at,settlement.id
          `,
        ]);

        const sales = new Map<string, ReportSaleProjection>();
        const missingSources: string[] = [];
        for (const row of salesRows) {
          if (
            row.channel === 'pos' &&
            !row.has_completion_event &&
            !missingSources.includes('POS sales without a checkout tender')
          )
            missingSources.push('POS sales without a checkout tender');
          const sale = sales.get(row.sale_id) ?? {
            saleId: row.sale_id,
            completedAt: row.completed_at,
            lines: [],
          };
          sale.lines.push({
            productId: saleLineProductId(row.product_id, row.sale_line_id),
            productName: row.product_name,
            unit: row.unit,
            quantity: safeInteger(row.quantity, 'Sale quantity'),
            netRevenueMinor: safeInteger(row.revenue_minor, 'Sale revenue'),
            costBasis: costBasis(row.cost_mode),
            costMinor:
              row.cost_minor === null
                ? null
                : safeInteger(row.cost_minor, 'Sale line cost'),
          });
          sales.set(row.sale_id, sale);
        }

        const returns = new Map<string, ReportReturnProjection>();
        for (const row of returnRows) {
          const returned = returns.get(row.return_id) ?? {
            returnId: row.return_id,
            originalSaleId: row.sale_id,
            returnedAt: row.returned_at,
            lines: [],
          };
          returned.lines.push({
            productId: saleLineProductId(row.product_id, row.sale_line_id),
            productName: row.product_name,
            unit: row.unit,
            quantity: safeInteger(row.quantity, 'Return quantity'),
            revenueReversalMinor: safeInteger(
              row.revenue_reversal_minor,
              'Return revenue',
            ),
            costBasis: costBasis(row.cost_mode),
            costReversalMinor:
              row.cost_reversal_minor === null
                ? null
                : row.disposition === 'resellable' && row.restock
                  ? safeInteger(row.cost_reversal_minor, 'Return cost')
                  : 0,
          });
          returns.set(row.return_id, returned);
        }

        for (const row of khataReturnRows) {
          if (
            !row.sale_id ||
            !row.sale_line_id ||
            !row.product_name ||
            !row.cost_mode
          )
            continue;
          const quantity = safeInteger(row.quantity, 'Khata return quantity');
          const originalQuantity = safeInteger(
            row.original_quantity!,
            'Original sale quantity',
          );
          const previousQuantity = safeInteger(
            row.previous_return_quantity,
            'Earlier Khata return quantity',
          );
          const saleCost =
            row.sale_cost_minor === null
              ? null
              : safeInteger(row.sale_cost_minor, 'Original sale line cost');
          let costReversalMinor: number | null = null;
          if (saleCost !== null) {
            if (row.disposition === 'resellable') {
              try {
                costReversalMinor = returnedCostShare(
                  saleCost,
                  originalQuantity,
                  previousQuantity,
                  quantity,
                );
              } catch {
                missingSources.push(
                  'Khata return quantity does not reconcile to its sale line',
                );
              }
            } else {
              costReversalMinor = 0;
            }
          }
          const returnId = `khata:${row.transaction_id}`;
          const returned = returns.get(returnId) ?? {
            returnId,
            originalSaleId: row.sale_id,
            returnedAt: row.returned_at,
            lines: [],
          };
          returned.lines.push({
            productId: saleLineProductId(row.product_id, row.sale_line_id),
            productName: row.product_name,
            unit: row.unit,
            quantity,
            revenueReversalMinor: safeInteger(
              row.revenue_reversal_minor,
              'Khata return value',
            ),
            costBasis: costBasis(row.cost_mode),
            costReversalMinor,
          });
          returns.set(returnId, returned);
        }

        const expenses = expenseRows.flatMap((row) => {
          const status = expenseStatus(row.status);
          if (!status) return [];
          return [
            {
              expenseId: row.id,
              occurredAt: row.created_at,
              amountMinor: safeInteger(row.amount_minor, 'Expense amount'),
              recoveredAmountMinor: safeInteger(
                row.recovered_amount_minor,
                'Recovered expense amount',
              ),
              status,
            },
          ];
        });
        if (
          expenseRows.some(
            (row) =>
              row.status === 'resolved' &&
              Number(row.recovered_amount_minor) < Number(row.amount_minor),
          )
        )
          missingSources.push(
            'resolved expenses without full recovery evidence',
          );
        if (Number(unlinkedKhataReturnCounts[0]?.total ?? 0n) > 0)
          missingSources.push('Khata returns without a linked sale line');

        return {
          input: {
            from,
            to,
            cutoffMinutes: cutoff,
            sales: Array.from(sales.values()),
            returns: Array.from(returns.values()),
            wastage: wastageRows.map((row) => ({
              movementId: row.movement_id,
              occurredAt: row.occurred_at,
              costBasis: 'weighted' as const,
              costMinor: safeInteger(row.cost_minor, 'Wastage cost'),
            })),
            costAdjustments: [
              ...costAdjustmentRows.map((row) => ({
                movementId: row.movement_id,
                occurredAt: row.occurred_at,
                additionalCogsMinor: safeInteger(
                  row.additional_cogs_minor,
                  'Additional COGS adjustment',
                ),
              })),
              ...supplierClaimLossRows.map((row) => ({
                movementId: `supplier-rejected-claim:${row.movement_id}`,
                occurredAt: row.occurred_at,
                additionalCogsMinor: safeInteger(
                  row.amount_minor,
                  'Rejected supplier claim loss',
                ),
              })),
            ],
            expenses,
            cashMovements: cashRows.map((row) => {
              const amount = safeInteger(row.amount_minor, 'Cash movement');
              return {
                movementId: row.id,
                sourceReference: `${row.kind}:${row.source_reference}`,
                occurredAt: row.created_at,
                direction: amount < 0 ? ('out' as const) : ('in' as const),
                amountMinor: Math.abs(amount),
              };
            }),
            cashReconciliations: shiftRows.map((row) => ({
              shiftId: row.id,
              shiftStartedAt: row.opened_at,
              expectedAtCloseMinor: safeInteger(
                row.expected_at_close_minor,
                'Expected close cash',
              ),
              countedAtCloseMinor: safeInteger(
                row.closing_count_minor,
                'Counted close cash',
              ),
              unresolved: row.review_status === 'pending',
            })),
            cashHandovers: handoverRows.map((row) => ({
              handoverId: row.id,
              occurredAt: row.created_at,
              senderCountMinor: safeInteger(
                row.sender_count_minor,
                'Sender handover count',
              ),
              receiverCountMinor:
                row.receiver_count_minor === null
                  ? null
                  : safeInteger(
                      row.receiver_count_minor,
                      'Receiver handover count',
                    ),
              status: row.status,
            })),
          },
          missingSources,
          pendingSupplierClaims: pendingSupplierClaimRows
            .filter(
              (row) =>
                row.supplier_return_status === null ||
                row.supplier_return_status !== 'settled',
            )
            .map((row) => ({
              saleReturnId: row.sale_return_id,
              saleReturnLineId: row.sale_return_line_id,
              productName: row.product_name,
              claimValueMinor: safeInteger(
                row.claim_value_minor,
                'Pending supplier claim value',
              ),
              supplierReturnStatus:
                row.supplier_return_status ?? 'awaiting_supplier_intake',
            })),
          rejectedSupplierClaims: pendingSupplierClaimRows
            .filter((row) => Number(row.rejected_value_minor) > 0)
            .map((row) => ({
              saleReturnId: row.sale_return_id,
              saleReturnLineId: row.sale_return_line_id,
              productName: row.product_name,
              rejectedValueMinor: safeInteger(
                row.rejected_value_minor,
                'Rejected supplier claim value',
              ),
            })),
        };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
  }
}
