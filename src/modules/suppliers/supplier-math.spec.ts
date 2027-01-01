import {
  allocatedClaimCost,
  allocateSupplierPayment,
  cashRefundBalanceDelta,
  creditApplied,
  settledReturnValue,
} from './supplier-math';

describe('supplier ledger arithmetic', () => {
  it('applies existing supplier advances without changing purchase cost', () => {
    expect(creditApplied(-200000, 1000000)).toBe(200000);
    expect(creditApplied(300000, 1000000)).toBe(0);
    expect(creditApplied(-200000, 100000)).toBe(100000);
  });

  it('allocates payments to oldest purchases and leaves excess as supplier credit', () => {
    expect(
      allocateSupplierPayment(1500, [
        { purchaseId: 'old', openMinor: 900 },
        { purchaseId: 'new', openMinor: 300 },
      ]),
    ).toEqual({
      allocations: [
        { purchaseId: 'old', amountMinor: 900 },
        { purchaseId: 'new', amountMinor: 300 },
      ],
      advanceMinor: 300,
    });
  });

  it('uses a cash refund to settle existing debt or credit without creating an advance', () => {
    expect(cashRefundBalanceDelta(1000, 300)).toBe(-300);
    expect(cashRefundBalanceDelta(100, 300)).toBe(-100);
    expect(cashRefundBalanceDelta(-1000, 300)).toBe(300);
    expect(cashRefundBalanceDelta(-100, 300)).toBe(100);
    expect(cashRefundBalanceDelta(0, 300)).toBe(0);
  });

  it('allocates partial returned goods with exact cumulative paisa rounding', () => {
    const costs = [0, 1, 2].map((priorQuantity) =>
      allocatedClaimCost(100, 3, priorQuantity, 1),
    );
    expect(costs).toEqual([33, 34, 33]);
    expect(costs.reduce((sum, cost) => sum + cost, 0)).toBe(100);
    expect(() => allocatedClaimCost(100, 3, 2, 2)).toThrow();
  });

  it('prevents supplier recovery from exceeding the return claim', () => {
    expect(settledReturnValue(1000, 300, 500)).toBe(200);
    expect(() => settledReturnValue(1000, 700, 301)).toThrow();
  });
});
