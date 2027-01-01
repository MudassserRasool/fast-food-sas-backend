export type ReportCostBasis = 'weighted' | 'recipe' | 'manual' | 'unspecified';
export type ReportExpenseStatus =
  'approved' | 'pending' | 'recovery_required' | 'resolved' | 'rejected';

export interface ReportSaleLineProjection {
  productId: string;
  productName: string;
  unit?: 'piece' | 'kg' | 'liter';
  quantity: number;
  netRevenueMinor: number;
  costBasis: ReportCostBasis;
  costMinor: number | null;
}

export interface ReportSaleProjection {
  saleId: string;
  completedAt: Date;
  lines: ReportSaleLineProjection[];
}

export interface ReportReturnLineProjection {
  productId: string;
  productName: string;
  unit?: 'piece' | 'kg' | 'liter';
  quantity: number;
  revenueReversalMinor: number;
  costBasis: ReportCostBasis;
  costReversalMinor: number | null;
}

export interface ReportReturnProjection {
  returnId: string;
  originalSaleId: string;
  returnedAt: Date;
  lines: ReportReturnLineProjection[];
}

export interface ReportWastageProjection {
  movementId: string;
  occurredAt: Date;
  costBasis: ReportCostBasis;
  costMinor: number | null;
}

export interface ReportCostAdjustmentProjection {
  movementId: string;
  occurredAt: Date;
  additionalCogsMinor: number;
}

export interface ReportExpenseProjection {
  expenseId: string;
  occurredAt: Date;
  amountMinor: number;
  status: ReportExpenseStatus;
  recoveredAmountMinor?: number;
}

export interface ReportCashMovementProjection {
  movementId: string;
  sourceReference: string;
  occurredAt: Date;
  direction: 'in' | 'out';
  amountMinor: number;
}

export interface ReportCashReconciliationProjection {
  shiftId: string;
  shiftStartedAt: Date;
  expectedAtCloseMinor: number;
  countedAtCloseMinor: number | null;
  unresolved: boolean;
}

export interface ReportCashHandoverProjection {
  handoverId: string;
  occurredAt: Date;
  senderCountMinor: number;
  receiverCountMinor: number | null;
  status: 'awaiting_receiver' | 'review' | 'resolved';
}

export interface DailyReportProjectionInput {
  from: string;
  to: string;
  cutoffMinutes: number;
  sales: ReportSaleProjection[];
  returns: ReportReturnProjection[];
  wastage: ReportWastageProjection[];
  costAdjustments: ReportCostAdjustmentProjection[];
  expenses: ReportExpenseProjection[];
  cashMovements: ReportCashMovementProjection[];
  cashReconciliations: ReportCashReconciliationProjection[];
  cashHandovers: ReportCashHandoverProjection[];
}

export interface ReportCashTotals {
  cashInMinor: number;
  cashOutMinor: number;
  netCashMovementMinor: number;
  shiftsCounted: number;
  expectedAtCloseMinor: number;
  countedAtCloseMinor: number;
  varianceMinor: number;
  unresolvedVarianceCount: number;
  handoverCount: number;
  handoverVarianceMinor: number;
  unresolvedHandoverCount: number;
  awaitingHandoverCount: number;
}

export interface ReportProfitTotals {
  grossProfitConfirmedMinor: number;
  grossProfitEstimatedMinor: number;
  wastageTrackedCostMinor: number;
  wastageManualEstimateMinor: number;
  wastageWithoutCostCount: number;
  profitAfterWastageConfirmedMinor: number;
  profitAfterWastageEstimatedMinor: number;
  approvedExpensesMinor: number;
  pendingExpensesMinor: number;
  recoveryRequiredExpensesMinor: number;
  operatingProfitConfirmedMinor: number;
  operatingProfitEstimatedMinor: number;
  operatingProfitEstimateWithPendingMinor: number;
}

export interface ReportFinancialTotals {
  completedSaleCount: number;
  grossSalesMinor: number;
  returnReversalsMinor: number;
  netSalesMinor: number;
  weightedCostMinor: number;
  recipeCostMinor: number;
  manualCostEstimateMinor: number;
  weightedRecipeRevenueMinor: number;
  manualCostRevenueMinor: number;
  missingCostRevenueMinor: number;
  additionalCogsMinor: number;
  profit: ReportProfitTotals;
  cash: ReportCashTotals;
}

export interface DailyReportDay extends ReportFinancialTotals {
  businessDate: string;
}

export interface ReportBestSeller {
  productId: string;
  productName: string;
  unit?: 'piece' | 'kg' | 'liter';
  quantitySold: number;
  quantityReturned: number;
  netQuantity: number;
  grossSalesMinor: number;
  returnReversalsMinor: number;
  netSalesMinor: number;
}

export interface DailyReportProjection {
  range: {
    from: string;
    to: string;
    timezone: 'Asia/Karachi';
    cutoffMinutes: number;
  };
  totals: ReportFinancialTotals;
  daily: DailyReportDay[];
  bestSellers: ReportBestSeller[];
}

const MINUTES_PER_DAY = 24 * 60;
const KARACHI_TIME = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Karachi',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});

function assertInteger(value: number, label: string, minimum = 0): number {
  if (!Number.isSafeInteger(value) || value < minimum) {
    throw new RangeError(
      `${label} must be a safe integer of at least ${minimum}`,
    );
  }
  return value;
}

function assertDate(value: Date, label: string): number {
  const timestamp = value.getTime();
  if (!Number.isFinite(timestamp))
    throw new RangeError(`${label} must be a valid date`);
  return timestamp;
}

function validateBusinessDate(value: string, label: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new RangeError(`${label} must use YYYY-MM-DD`);
  }
  const timestamp = Date.parse(`${value}T00:00:00.000Z`);
  if (
    !Number.isFinite(timestamp) ||
    new Date(timestamp).toISOString().slice(0, 10) !== value
  ) {
    throw new RangeError(`${label} is not a valid date`);
  }
  return value;
}

function nextBusinessDate(value: string): string {
  const timestamp = Date.parse(`${value}T00:00:00.000Z`) + 24 * 60 * 60 * 1000;
  return new Date(timestamp).toISOString().slice(0, 10);
}

function karachiParts(timestamp: Date) {
  const parts = KARACHI_TIME.formatToParts(timestamp);
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    Number(parts.find((entry) => entry.type === type)?.value);
  return {
    year: part('year'),
    month: part('month'),
    day: part('day'),
    hour: part('hour'),
    minute: part('minute'),
    second: part('second'),
  };
}

function karachiWallTimeToInstant(
  businessDate: string,
  minuteOfDay: number,
): Date {
  const [year, month, day] = businessDate.split('-').map(Number);
  const wallClockUtc = Date.UTC(
    year,
    month - 1,
    day,
    Math.floor(minuteOfDay / 60),
    minuteOfDay % 60,
  );
  let instant = wallClockUtc;
  for (let pass = 0; pass < 2; pass++) {
    const local = karachiParts(new Date(instant));
    const representedAsUtc = Date.UTC(
      local.year,
      local.month - 1,
      local.day,
      local.hour,
      local.minute,
      local.second,
    );
    instant = wallClockUtc - (representedAsUtc - instant);
  }
  return new Date(instant);
}

function emptyCash(): ReportCashTotals {
  return {
    cashInMinor: 0,
    cashOutMinor: 0,
    netCashMovementMinor: 0,
    shiftsCounted: 0,
    expectedAtCloseMinor: 0,
    countedAtCloseMinor: 0,
    varianceMinor: 0,
    unresolvedVarianceCount: 0,
    handoverCount: 0,
    handoverVarianceMinor: 0,
    unresolvedHandoverCount: 0,
    awaitingHandoverCount: 0,
  };
}

function emptyProfit(): ReportProfitTotals {
  return {
    grossProfitConfirmedMinor: 0,
    grossProfitEstimatedMinor: 0,
    wastageTrackedCostMinor: 0,
    wastageManualEstimateMinor: 0,
    wastageWithoutCostCount: 0,
    profitAfterWastageConfirmedMinor: 0,
    profitAfterWastageEstimatedMinor: 0,
    approvedExpensesMinor: 0,
    pendingExpensesMinor: 0,
    recoveryRequiredExpensesMinor: 0,
    operatingProfitConfirmedMinor: 0,
    operatingProfitEstimatedMinor: 0,
    operatingProfitEstimateWithPendingMinor: 0,
  };
}

function emptyTotals(): ReportFinancialTotals {
  return {
    completedSaleCount: 0,
    grossSalesMinor: 0,
    returnReversalsMinor: 0,
    netSalesMinor: 0,
    weightedCostMinor: 0,
    recipeCostMinor: 0,
    manualCostEstimateMinor: 0,
    weightedRecipeRevenueMinor: 0,
    manualCostRevenueMinor: 0,
    missingCostRevenueMinor: 0,
    additionalCogsMinor: 0,
    profit: emptyProfit(),
    cash: emptyCash(),
  };
}

function add<T extends object>(target: T, key: keyof T, amount: number): void {
  const values = target as Record<keyof T, number | undefined>;
  const result = (values[key] ?? 0) + amount;
  if (!Number.isSafeInteger(result))
    throw new RangeError('Report total exceeds safe integer precision');
  values[key] = result;
}

function checkedValue(value: number, label: string): number {
  if (!Number.isSafeInteger(value))
    throw new RangeError(`${label} exceeds safe integer precision`);
  return value;
}

/** Return the Karachi business date for a timestamp and a local cutoff minute. */
export function businessDateAt(timestamp: Date, cutoffMinutes: number): string {
  const instant = assertDate(timestamp, 'timestamp');
  assertInteger(cutoffMinutes, 'cutoffMinutes');
  if (cutoffMinutes >= MINUTES_PER_DAY)
    throw new RangeError('cutoffMinutes must be less than 1440');
  const local = karachiParts(new Date(instant));
  const localDate = `${local.year.toString().padStart(4, '0')}-${local.month
    .toString()
    .padStart(2, '0')}-${local.day.toString().padStart(2, '0')}`;
  const localMinute = local.hour * 60 + local.minute;
  if (localMinute >= cutoffMinutes) return localDate;
  return new Date(
    Date.parse(`${localDate}T00:00:00.000Z`) - 24 * 60 * 60 * 1000,
  )
    .toISOString()
    .slice(0, 10);
}

/** Calendar bounds for a business-date label, represented as UTC instants. */
export function businessDateBounds(
  businessDate: string,
  cutoffMinutes: number,
) {
  const date = validateBusinessDate(businessDate, 'businessDate');
  assertInteger(cutoffMinutes, 'cutoffMinutes');
  if (cutoffMinutes >= MINUTES_PER_DAY)
    throw new RangeError('cutoffMinutes must be less than 1440');
  return {
    gte: karachiWallTimeToInstant(date, cutoffMinutes),
    lt: karachiWallTimeToInstant(nextBusinessDate(date), cutoffMinutes),
  };
}

function selectedDay(
  days: Map<string, DailyReportDay>,
  timestamp: Date,
  cutoffMinutes: number,
  from: string,
  to: string,
): DailyReportDay | undefined {
  const businessDate = businessDateAt(timestamp, cutoffMinutes);
  if (businessDate < from || businessDate > to) return undefined;
  return days.get(businessDate);
}

function validateSaleLine(line: ReportSaleLineProjection): void {
  assertInteger(line.quantity, 'sale quantity', 1);
  assertInteger(line.netRevenueMinor, 'sale revenue');
  if (line.costMinor !== null) assertInteger(line.costMinor, 'sale cost');
}

function validateReturnLine(line: ReportReturnLineProjection): void {
  assertInteger(line.quantity, 'return quantity', 1);
  assertInteger(line.revenueReversalMinor, 'return revenue reversal');
  if (line.costReversalMinor !== null)
    assertInteger(line.costReversalMinor, 'return cost reversal');
}

function validateWastage(row: ReportWastageProjection): void {
  if (row.costMinor !== null) assertInteger(row.costMinor, 'wastage cost');
}

function validateExpense(row: ReportExpenseProjection): void {
  assertInteger(row.amountMinor, 'expense amount');
  const recovered = row.recoveredAmountMinor ?? 0;
  if (assertInteger(recovered, 'recovered expense amount') > row.amountMinor) {
    throw new RangeError('recovered expense amount cannot exceed the expense');
  }
}

function validateCashMovement(row: ReportCashMovementProjection): void {
  assertInteger(row.amountMinor, 'cash movement amount');
}

function validateCashReconciliation(
  row: ReportCashReconciliationProjection,
): void {
  assertInteger(row.expectedAtCloseMinor, 'expected close cash');
  if (row.countedAtCloseMinor !== null)
    assertInteger(row.countedAtCloseMinor, 'counted close cash');
}

function applySaleCost(
  day: DailyReportDay,
  line: ReportSaleLineProjection,
): void {
  const profit = day.profit;
  if (line.costBasis === 'weighted' || line.costBasis === 'recipe') {
    add(day, 'weightedRecipeRevenueMinor', line.netRevenueMinor);
    if (line.costMinor === null) {
      add(day, 'missingCostRevenueMinor', line.netRevenueMinor);
      return;
    }
    add(
      day,
      line.costBasis === 'weighted' ? 'weightedCostMinor' : 'recipeCostMinor',
      line.costMinor,
    );
    add(
      profit,
      'grossProfitConfirmedMinor',
      line.netRevenueMinor - line.costMinor,
    );
    add(
      profit,
      'grossProfitEstimatedMinor',
      line.netRevenueMinor - line.costMinor,
    );
    return;
  }
  if (line.costBasis === 'manual') {
    if (line.costMinor === null) {
      add(day, 'missingCostRevenueMinor', line.netRevenueMinor);
      return;
    }
    add(day, 'manualCostRevenueMinor', line.netRevenueMinor);
    add(day, 'manualCostEstimateMinor', line.costMinor);
    add(
      profit,
      'grossProfitEstimatedMinor',
      line.netRevenueMinor - line.costMinor,
    );
    return;
  }
  add(day, 'missingCostRevenueMinor', line.netRevenueMinor);
}

function applyReturn(
  day: DailyReportDay,
  line: ReportReturnLineProjection,
): void {
  add(day, 'returnReversalsMinor', line.revenueReversalMinor);
  if (line.costBasis === 'weighted' || line.costBasis === 'recipe') {
    add(day, 'weightedRecipeRevenueMinor', -line.revenueReversalMinor);
    if (line.costReversalMinor === null) {
      add(day, 'missingCostRevenueMinor', -line.revenueReversalMinor);
      return;
    }
    add(
      day,
      line.costBasis === 'weighted' ? 'weightedCostMinor' : 'recipeCostMinor',
      -line.costReversalMinor,
    );
    add(
      day.profit,
      'grossProfitConfirmedMinor',
      line.costReversalMinor - line.revenueReversalMinor,
    );
    add(
      day.profit,
      'grossProfitEstimatedMinor',
      line.costReversalMinor - line.revenueReversalMinor,
    );
    return;
  }
  if (line.costBasis === 'manual') {
    if (line.costReversalMinor === null) {
      add(day, 'missingCostRevenueMinor', -line.revenueReversalMinor);
      return;
    }
    add(day, 'manualCostRevenueMinor', -line.revenueReversalMinor);
    add(day, 'manualCostEstimateMinor', -line.costReversalMinor);
    add(
      day.profit,
      'grossProfitEstimatedMinor',
      line.costReversalMinor - line.revenueReversalMinor,
    );
    return;
  }
  add(day, 'missingCostRevenueMinor', -line.revenueReversalMinor);
}

function finishDay(day: DailyReportDay): void {
  day.netSalesMinor = checkedValue(
    day.grossSalesMinor - day.returnReversalsMinor,
    'Net sales',
  );
  const profit = day.profit;
  profit.profitAfterWastageConfirmedMinor = checkedValue(
    profit.grossProfitConfirmedMinor - profit.wastageTrackedCostMinor,
    'Confirmed profit after wastage',
  );
  profit.profitAfterWastageEstimatedMinor = checkedValue(
    profit.grossProfitEstimatedMinor -
      profit.wastageTrackedCostMinor -
      profit.wastageManualEstimateMinor,
    'Estimated profit after wastage',
  );
  profit.operatingProfitConfirmedMinor = checkedValue(
    profit.profitAfterWastageConfirmedMinor - profit.approvedExpensesMinor,
    'Confirmed operating profit',
  );
  profit.operatingProfitEstimatedMinor = checkedValue(
    profit.profitAfterWastageEstimatedMinor - profit.approvedExpensesMinor,
    'Estimated operating profit',
  );
  profit.operatingProfitEstimateWithPendingMinor = checkedValue(
    profit.operatingProfitEstimatedMinor - profit.pendingExpensesMinor,
    'Operating profit with pending expenses',
  );
  day.cash.netCashMovementMinor = checkedValue(
    day.cash.cashInMinor - day.cash.cashOutMinor,
    'Net cash movement',
  );
}

function sumTotals(days: DailyReportDay[]): ReportFinancialTotals {
  const totals = emptyTotals();
  for (const day of days) {
    for (const key of [
      'completedSaleCount',
      'grossSalesMinor',
      'returnReversalsMinor',
      'netSalesMinor',
      'weightedCostMinor',
      'recipeCostMinor',
      'manualCostEstimateMinor',
      'weightedRecipeRevenueMinor',
      'manualCostRevenueMinor',
      'missingCostRevenueMinor',
      'additionalCogsMinor',
    ] as const)
      add(totals, key, day[key]);
    for (const key of [
      'grossProfitConfirmedMinor',
      'grossProfitEstimatedMinor',
      'wastageTrackedCostMinor',
      'wastageManualEstimateMinor',
      'wastageWithoutCostCount',
      'profitAfterWastageConfirmedMinor',
      'profitAfterWastageEstimatedMinor',
      'approvedExpensesMinor',
      'pendingExpensesMinor',
      'recoveryRequiredExpensesMinor',
      'operatingProfitConfirmedMinor',
      'operatingProfitEstimatedMinor',
      'operatingProfitEstimateWithPendingMinor',
    ] as const)
      add(totals.profit, key, day.profit[key]);
    for (const key of [
      'cashInMinor',
      'cashOutMinor',
      'netCashMovementMinor',
      'shiftsCounted',
      'expectedAtCloseMinor',
      'countedAtCloseMinor',
      'varianceMinor',
      'unresolvedVarianceCount',
      'handoverCount',
      'handoverVarianceMinor',
      'unresolvedHandoverCount',
      'awaitingHandoverCount',
    ] as const)
      add(totals.cash, key, day.cash[key]);
  }
  return totals;
}

/** Reconcile source projections by Karachi business date without mutating source records. */
export function projectDailyReport(
  input: DailyReportProjectionInput,
): DailyReportProjection {
  const from = validateBusinessDate(input.from, 'from');
  const to = validateBusinessDate(input.to, 'to');
  if (from > to) throw new RangeError('from must be on or before to');
  assertInteger(input.cutoffMinutes, 'cutoffMinutes');
  if (input.cutoffMinutes >= MINUTES_PER_DAY)
    throw new RangeError('cutoffMinutes must be less than 1440');

  const days = new Map<string, DailyReportDay>();
  for (let date = from; date <= to; date = nextBusinessDate(date)) {
    days.set(date, { businessDate: date, ...emptyTotals() });
  }
  const bestSellers = new Map<string, ReportBestSeller>();
  const seenSales = new Set<string>();
  const seenReturns = new Set<string>();
  const seenWastage = new Set<string>();
  const seenExpenses = new Set<string>();

  for (const sale of input.sales) {
    assertDate(sale.completedAt, 'sale.completedAt');
    if (seenSales.has(sale.saleId)) continue;
    seenSales.add(sale.saleId);
    const day = selectedDay(
      days,
      sale.completedAt,
      input.cutoffMinutes,
      from,
      to,
    );
    if (!day) continue;
    day.completedSaleCount = checkedValue(
      day.completedSaleCount + 1,
      'Completed sale count',
    );
    for (const line of sale.lines) {
      validateSaleLine(line);
      add(day, 'grossSalesMinor', line.netRevenueMinor);
      applySaleCost(day, line);
      const key = `${line.productId}:${line.unit ?? 'piece'}`;
      const product = bestSellers.get(key) ?? {
        productId: line.productId,
        unit: line.unit ?? 'piece',
        productName: line.productName,
        quantitySold: 0,
        quantityReturned: 0,
        netQuantity: 0,
        grossSalesMinor: 0,
        returnReversalsMinor: 0,
        netSalesMinor: 0,
      };
      product.quantitySold = checkedValue(
        product.quantitySold + line.quantity,
        'Best seller quantity',
      );
      product.grossSalesMinor = checkedValue(
        product.grossSalesMinor + line.netRevenueMinor,
        'Best seller sales',
      );
      bestSellers.set(key, product);
    }
  }

  for (const returned of input.returns) {
    assertDate(returned.returnedAt, 'return.returnedAt');
    if (seenReturns.has(returned.returnId)) continue;
    seenReturns.add(returned.returnId);
    const day = selectedDay(
      days,
      returned.returnedAt,
      input.cutoffMinutes,
      from,
      to,
    );
    if (!day) continue;
    for (const line of returned.lines) {
      validateReturnLine(line);
      applyReturn(day, line);
      const key = `${line.productId}:${line.unit ?? 'piece'}`;
      const product = bestSellers.get(key) ?? {
        productId: line.productId,
        unit: line.unit ?? 'piece',
        productName: line.productName,
        quantitySold: 0,
        quantityReturned: 0,
        netQuantity: 0,
        grossSalesMinor: 0,
        returnReversalsMinor: 0,
        netSalesMinor: 0,
      };
      product.quantityReturned = checkedValue(
        product.quantityReturned + line.quantity,
        'Returned product quantity',
      );
      product.returnReversalsMinor = checkedValue(
        product.returnReversalsMinor + line.revenueReversalMinor,
        'Best seller returns',
      );
      bestSellers.set(key, product);
    }
  }

  for (const row of input.wastage) {
    assertDate(row.occurredAt, 'wastage.occurredAt');
    if (seenWastage.has(row.movementId)) continue;
    seenWastage.add(row.movementId);
    validateWastage(row);
    const day = selectedDay(
      days,
      row.occurredAt,
      input.cutoffMinutes,
      from,
      to,
    );
    if (!day) continue;
    if (row.costMinor === null || row.costBasis === 'unspecified') {
      add(day.profit, 'wastageWithoutCostCount', 1);
    } else if (row.costBasis === 'manual') {
      add(day.profit, 'wastageManualEstimateMinor', row.costMinor);
    } else {
      add(day.profit, 'wastageTrackedCostMinor', row.costMinor);
    }
  }

  const seenCostAdjustments = new Set<string>();
  for (const row of input.costAdjustments) {
    assertDate(row.occurredAt, 'costAdjustment.occurredAt');
    if (!Number.isSafeInteger(row.additionalCogsMinor))
      throw new RangeError('additional COGS must be a safe signed integer');
    if (seenCostAdjustments.has(row.movementId)) continue;
    seenCostAdjustments.add(row.movementId);
    const day = selectedDay(
      days,
      row.occurredAt,
      input.cutoffMinutes,
      from,
      to,
    );
    if (!day) continue;
    add(day, 'additionalCogsMinor', row.additionalCogsMinor);
    add(day.profit, 'grossProfitConfirmedMinor', -row.additionalCogsMinor);
    add(day.profit, 'grossProfitEstimatedMinor', -row.additionalCogsMinor);
  }

  for (const row of input.expenses) {
    assertDate(row.occurredAt, 'expense.occurredAt');
    if (seenExpenses.has(row.expenseId)) continue;
    seenExpenses.add(row.expenseId);
    validateExpense(row);
    const day = selectedDay(
      days,
      row.occurredAt,
      input.cutoffMinutes,
      from,
      to,
    );
    if (!day) continue;
    if (row.status === 'approved')
      add(day.profit, 'approvedExpensesMinor', row.amountMinor);
    if (row.status === 'pending')
      add(day.profit, 'pendingExpensesMinor', row.amountMinor);
    if (row.status === 'recovery_required')
      add(
        day.profit,
        'recoveryRequiredExpensesMinor',
        row.amountMinor - (row.recoveredAmountMinor ?? 0),
      );
  }

  const seenCashMovements = new Set<string>();
  for (const movement of input.cashMovements) {
    assertDate(movement.occurredAt, 'cashMovement.occurredAt');
    validateCashMovement(movement);
    const key = movement.sourceReference;
    if (seenCashMovements.has(key)) continue;
    seenCashMovements.add(key);
    const day = selectedDay(
      days,
      movement.occurredAt,
      input.cutoffMinutes,
      from,
      to,
    );
    if (!day) continue;
    add(
      day.cash,
      movement.direction === 'in' ? 'cashInMinor' : 'cashOutMinor',
      movement.amountMinor,
    );
  }

  const seenShifts = new Set<string>();
  for (const row of input.cashReconciliations) {
    assertDate(row.shiftStartedAt, 'cashReconciliation.shiftStartedAt');
    validateCashReconciliation(row);
    if (seenShifts.has(row.shiftId)) continue;
    seenShifts.add(row.shiftId);
    const day = selectedDay(
      days,
      row.shiftStartedAt,
      input.cutoffMinutes,
      from,
      to,
    );
    if (!day || row.countedAtCloseMinor === null) continue;
    add(day.cash, 'shiftsCounted', 1);
    add(day.cash, 'expectedAtCloseMinor', row.expectedAtCloseMinor);
    add(day.cash, 'countedAtCloseMinor', row.countedAtCloseMinor);
    add(
      day.cash,
      'varianceMinor',
      row.countedAtCloseMinor - row.expectedAtCloseMinor,
    );
    if (
      row.unresolved &&
      row.countedAtCloseMinor !== row.expectedAtCloseMinor
    ) {
      add(day.cash, 'unresolvedVarianceCount', 1);
    }
  }

  const seenHandovers = new Set<string>();
  for (const row of input.cashHandovers) {
    assertDate(row.occurredAt, 'cashHandover.occurredAt');
    assertInteger(row.senderCountMinor, 'handover sender count');
    if (row.receiverCountMinor !== null)
      assertInteger(row.receiverCountMinor, 'handover receiver count');
    if (seenHandovers.has(row.handoverId)) continue;
    seenHandovers.add(row.handoverId);
    const day = selectedDay(
      days,
      row.occurredAt,
      input.cutoffMinutes,
      from,
      to,
    );
    if (!day) continue;
    add(day.cash, 'handoverCount', 1);
    if (row.receiverCountMinor === null) {
      add(day.cash, 'awaitingHandoverCount', 1);
    } else {
      add(
        day.cash,
        'handoverVarianceMinor',
        row.receiverCountMinor - row.senderCountMinor,
      );
      if (row.status === 'review') add(day.cash, 'unresolvedHandoverCount', 1);
    }
  }

  const daily = Array.from(days.values());
  for (const day of daily) finishDay(day);
  for (const item of bestSellers.values()) {
    item.netQuantity = checkedValue(
      item.quantitySold - item.quantityReturned,
      'Best seller net quantity',
    );
    item.netSalesMinor = checkedValue(
      item.grossSalesMinor - item.returnReversalsMinor,
      'Best seller net sales',
    );
  }
  const rankedBestSellers = Array.from(bestSellers.values()).sort(
    (left, right) =>
      right.netSalesMinor - left.netSalesMinor ||
      right.netQuantity - left.netQuantity ||
      left.productName.localeCompare(right.productName),
  );

  return {
    range: {
      from,
      to,
      timezone: 'Asia/Karachi',
      cutoffMinutes: input.cutoffMinutes,
    },
    totals: sumTotals(daily),
    daily,
    bestSellers: rankedBestSellers,
  };
}
