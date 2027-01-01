import {
  businessDateAt,
  businessDateBounds,
  projectDailyReport,
  type DailyReportProjectionInput,
} from './reporting-projection';

describe('report business dates', () => {
  it('uses midnight for the Kiryana default', () => {
    expect(businessDateAt(new Date('2026-12-31T18:59:59.999Z'), 0)).toBe(
      '2026-12-31',
    );
    expect(businessDateAt(new Date('2026-12-31T19:00:00.000Z'), 0)).toBe(
      '2027-01-01',
    );
  });

  it('keeps events before the 4 AM cutoff in the prior business date', () => {
    expect(businessDateAt(new Date('2026-12-31T18:59:59.999Z'), 240)).toBe(
      '2026-12-31',
    );
    expect(businessDateAt(new Date('2026-12-31T19:00:00.000Z'), 240)).toBe(
      '2026-12-31',
    );
    expect(businessDateAt(new Date('2026-12-31T23:00:00.000Z'), 240)).toBe(
      '2027-01-01',
    );
    expect(businessDateBounds('2027-01-01', 240)).toEqual({
      gte: new Date('2026-12-31T23:00:00.000Z'),
      lt: new Date('2027-01-01T23:00:00.000Z'),
    });
  });

  it('rejects invalid report ranges and cutoffs', () => {
    const base = emptyInput();
    expect(() => projectDailyReport({ ...base, from: '2026-02-30' })).toThrow(
      'from is not a valid date',
    );
    expect(() =>
      projectDailyReport({ ...base, from: '2027-01-01', to: '2026-12-31' }),
    ).toThrow('from must be on or before to');
    expect(() => projectDailyReport({ ...base, cutoffMinutes: 1440 })).toThrow(
      'cutoffMinutes must be less than 1440',
    );
  });
});

describe('daily financial report projection', () => {
  it('reconciles a late-night sale, 4 AM cutoff, return, costs, wastage, expenses and drawer counts', () => {
    const result = projectDailyReport({
      ...emptyInput(),
      sales: [
        {
          saleId: 'sale-before-cutoff',
          completedAt: new Date('2026-12-31T01:00:00+05:00'),
          lines: [
            {
              productId: 'tea',
              productName: 'Tea',
              quantity: 2,
              netRevenueMinor: 10000,
              costBasis: 'weighted',
              costMinor: 6000,
            },
          ],
        },
        {
          saleId: 'sale-at-cutoff',
          completedAt: new Date('2026-12-31T04:00:00+05:00'),
          lines: [
            {
              productId: 'rice',
              productName: 'Rice bowl',
              quantity: 1,
              netRevenueMinor: 5000,
              costBasis: 'recipe',
              costMinor: 2000,
            },
            {
              productId: 'tea',
              productName: 'Tea',
              quantity: 1,
              netRevenueMinor: 3000,
              costBasis: 'manual',
              costMinor: 1000,
            },
            {
              productId: 'unknown',
              productName: 'Uncosted snack',
              quantity: 1,
              netRevenueMinor: 2000,
              costBasis: 'unspecified',
              costMinor: null,
            },
          ],
        },
      ],
      returns: [
        {
          returnId: 'return-on-earlier-sale',
          originalSaleId: 'sale-before-cutoff',
          returnedAt: new Date('2026-12-31T02:00:00+05:00'),
          lines: [
            {
              productId: 'tea',
              productName: 'Tea',
              quantity: 1,
              revenueReversalMinor: 1000,
              costBasis: 'weighted',
              costReversalMinor: 600,
            },
          ],
        },
      ],
      wastage: [
        {
          movementId: 'waste-known',
          occurredAt: new Date('2026-12-31T02:30:00+05:00'),
          costBasis: 'weighted',
          costMinor: 500,
        },
        {
          movementId: 'waste-manual',
          occurredAt: new Date('2026-12-31T02:31:00+05:00'),
          costBasis: 'manual',
          costMinor: 200,
        },
        {
          movementId: 'waste-unknown',
          occurredAt: new Date('2026-12-31T02:32:00+05:00'),
          costBasis: 'unspecified',
          costMinor: null,
        },
      ],
      costAdjustments: [
        {
          movementId: 'shortage-cost-increase',
          occurredAt: new Date('2026-12-31T04:01:00+05:00'),
          additionalCogsMinor: 250,
        },
        {
          movementId: 'shortage-cost-reversal',
          occurredAt: new Date('2026-12-31T04:02:00+05:00'),
          additionalCogsMinor: -100,
        },
      ],
      expenses: [
        {
          expenseId: 'approved-late',
          occurredAt: new Date('2026-12-31T03:00:00+05:00'),
          amountMinor: 300,
          status: 'approved',
        },
        {
          expenseId: 'pending',
          occurredAt: new Date('2026-12-31T03:01:00+05:00'),
          amountMinor: 200,
          status: 'pending',
        },
        {
          expenseId: 'rejected',
          occurredAt: new Date('2026-12-31T03:02:00+05:00'),
          amountMinor: 900,
          status: 'rejected',
        },
        {
          expenseId: 'recovery-in-progress',
          occurredAt: new Date('2026-12-31T04:03:00+05:00'),
          amountMinor: 1200,
          recoveredAmountMinor: 450,
          status: 'recovery_required',
        },
      ],
      cashMovements: [
        {
          movementId: 'cash-sale',
          sourceReference: 'pos:sale-1',
          occurredAt: new Date('2026-12-31T04:05:00+05:00'),
          direction: 'in',
          amountMinor: 4000,
        },
        {
          movementId: 'duplicate-cash-sale',
          sourceReference: 'pos:sale-1',
          occurredAt: new Date('2026-12-31T04:05:00+05:00'),
          direction: 'in',
          amountMinor: 4000,
        },
        {
          movementId: 'cash-refund',
          sourceReference: 'pos:return-1',
          occurredAt: new Date('2026-12-31T04:10:00+05:00'),
          direction: 'out',
          amountMinor: 500,
        },
      ],
      cashReconciliations: [
        {
          shiftId: 'shift-1',
          shiftStartedAt: new Date('2026-12-31T04:00:00+05:00'),
          expectedAtCloseMinor: 1200,
          countedAtCloseMinor: 1150,
          unresolved: true,
        },
      ],
      cashHandovers: [
        {
          handoverId: 'handover-review',
          occurredAt: new Date('2026-12-31T05:00:00+05:00'),
          senderCountMinor: 2000,
          receiverCountMinor: 1900,
          status: 'review',
        },
        {
          handoverId: 'handover-awaiting',
          occurredAt: new Date('2026-12-31T06:00:00+05:00'),
          senderCountMinor: 500,
          receiverCountMinor: null,
          status: 'awaiting_receiver',
        },
      ],
    });

    expect(result.daily).toHaveLength(2);
    expect(result.daily[0]).toMatchObject({
      businessDate: '2026-12-30',
      completedSaleCount: 1,
      grossSalesMinor: 10000,
      returnReversalsMinor: 1000,
      netSalesMinor: 9000,
      weightedCostMinor: 5400,
      missingCostRevenueMinor: 0,
      profit: {
        grossProfitConfirmedMinor: 3600,
        wastageTrackedCostMinor: 500,
        wastageManualEstimateMinor: 200,
        wastageWithoutCostCount: 1,
        profitAfterWastageConfirmedMinor: 3100,
        profitAfterWastageEstimatedMinor: 2900,
        approvedExpensesMinor: 300,
        pendingExpensesMinor: 200,
        operatingProfitConfirmedMinor: 2800,
        operatingProfitEstimatedMinor: 2600,
        operatingProfitEstimateWithPendingMinor: 2400,
      },
    });
    expect(result.daily[1]).toMatchObject({
      businessDate: '2026-12-31',
      completedSaleCount: 1,
      grossSalesMinor: 10000,
      recipeCostMinor: 2000,
      manualCostEstimateMinor: 1000,
      manualCostRevenueMinor: 3000,
      missingCostRevenueMinor: 2000,
      additionalCogsMinor: 150,
      profit: {
        grossProfitConfirmedMinor: 2850,
        grossProfitEstimatedMinor: 4850,
        profitAfterWastageConfirmedMinor: 2850,
        profitAfterWastageEstimatedMinor: 4850,
        recoveryRequiredExpensesMinor: 750,
      },
      cash: {
        cashInMinor: 4000,
        cashOutMinor: 500,
        netCashMovementMinor: 3500,
        shiftsCounted: 1,
        expectedAtCloseMinor: 1200,
        countedAtCloseMinor: 1150,
        varianceMinor: -50,
        unresolvedVarianceCount: 1,
        handoverVarianceMinor: -100,
        unresolvedHandoverCount: 1,
        awaitingHandoverCount: 1,
        handoverCount: 2,
      },
    });
    expect(result.bestSellers[0]).toMatchObject({
      productId: 'tea',
      quantitySold: 3,
      quantityReturned: 1,
      netQuantity: 2,
      grossSalesMinor: 13000,
      returnReversalsMinor: 1000,
      netSalesMinor: 12000,
    });
    expect(result.totals.netSalesMinor).toBe(19000);
    expect(result.totals.profit.operatingProfitEstimateWithPendingMinor).toBe(
      2400 + 5000 - 150,
    );
  });

  it('deduplicates source records so retries do not double count sales, returns, expenses or cash', () => {
    const sale = {
      saleId: 'sale-1',
      completedAt: new Date('2026-12-31T12:00:00+05:00'),
      lines: [
        {
          productId: 'bread',
          productName: 'Bread',
          quantity: 1,
          netRevenueMinor: 1000,
          costBasis: 'weighted' as const,
          costMinor: 500,
        },
      ],
    };
    const returned = {
      returnId: 'return-1',
      originalSaleId: 'sale-1',
      returnedAt: new Date('2026-12-31T13:00:00+05:00'),
      lines: [
        {
          productId: 'bread',
          productName: 'Bread',
          quantity: 1,
          revenueReversalMinor: 1000,
          costBasis: 'weighted' as const,
          costReversalMinor: 500,
        },
      ],
    };
    const expense = {
      expenseId: 'expense-1',
      occurredAt: new Date('2026-12-31T14:00:00+05:00'),
      amountMinor: 200,
      status: 'approved' as const,
    };
    const result = projectDailyReport({
      ...emptyInput(),
      from: '2026-12-31',
      to: '2026-12-31',
      sales: [sale, sale],
      returns: [returned, returned],
      expenses: [expense, expense],
    });
    expect(result.totals.grossSalesMinor).toBe(1000);
    expect(result.totals.returnReversalsMinor).toBe(1000);
    expect(result.totals.profit.approvedExpensesMinor).toBe(200);
    expect(result.totals.profit.operatingProfitConfirmedMinor).toBe(-200);
  });
});

function emptyInput(): DailyReportProjectionInput {
  return {
    from: '2026-12-30',
    to: '2026-12-31',
    cutoffMinutes: 240,
    sales: [],
    returns: [],
    wastage: [],
    costAdjustments: [],
    expenses: [],
    cashMovements: [],
    cashReconciliations: [],
    cashHandovers: [],
  };
}
