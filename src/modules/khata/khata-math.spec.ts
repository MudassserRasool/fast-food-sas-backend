import {
  allocateOldestFirst,
  creditSaleFingerprint,
  creditPosition,
  returnedNetAmount,
} from './khata-math';

describe('Khata arithmetic', () => {
  it('uses an advance before checking a sale against its credit limit', () => {
    expect(
      creditPosition({
        outstandingMinor: 0,
        advanceMinor: 5000,
        creditLimitMinor: 3000,
        creditAmountMinor: 7000,
        applyAdvance: true,
      }),
    ).toEqual({
      advanceAppliedMinor: 5000,
      projectedBalanceMinor: 2000,
      outstandingMinor: 2000,
      advanceMinor: 0,
      overLimitMinor: 0,
    });
  });

  it('keeps outstanding debt and advances separate when a sale opts out', () => {
    expect(
      creditPosition({
        outstandingMinor: 1000,
        advanceMinor: 5000,
        creditLimitMinor: 5000,
        creditAmountMinor: 7000,
        applyAdvance: false,
      }),
    ).toEqual({
      advanceAppliedMinor: 0,
      projectedBalanceMinor: 3000,
      outstandingMinor: 8000,
      advanceMinor: 5000,
      overLimitMinor: 3000,
    });
  });

  it('allocates a collection oldest-first and keeps excess as advance', () => {
    expect(
      allocateOldestFirst(
        [
          { id: 'old', dueMinor: 1200 },
          { id: 'new', dueMinor: 900 },
        ],
        3000,
      ),
    ).toEqual({
      allocations: [
        { invoiceId: 'old', amountMinor: 1200 },
        { invoiceId: 'new', amountMinor: 900 },
      ],
      unallocatedMinor: 900,
    });
  });

  it('returns all original net value across repeated partial returns', () => {
    const first = returnedNetAmount(100, 3, 0, 1);
    const second = returnedNetAmount(100, 3, 1, 1);
    const final = returnedNetAmount(100, 3, 2, 1);
    expect([first, second, final]).toEqual([33, 34, 33]);
    expect(first + second + final).toBe(100);
  });

  it('binds one-sale approval to the invoice snapshot', () => {
    const first = creditSaleFingerprint({
      invoiceRef: 'POS-1',
      totalMinor: 3000,
      collectedMinor: 500,
      items: [
        { productId: 'a', name: 'Apple', quantity: 1, netMinor: 1000 },
        { productId: 'b', name: 'Bread', quantity: 2, netMinor: 2000 },
      ],
    });
    const sameBill = creditSaleFingerprint({
      invoiceRef: 'POS-2',
      totalMinor: 3000,
      collectedMinor: 500,
      items: [
        { productId: 'b', name: 'Bread', quantity: 2, netMinor: 2000 },
        { productId: 'a', name: 'Apple', quantity: 1, netMinor: 1000 },
      ],
    });
    const changedBill = creditSaleFingerprint({
      invoiceRef: 'POS-1',
      totalMinor: 3000,
      collectedMinor: 500,
      items: [{ productId: 'a', name: 'Apple', quantity: 3, netMinor: 3000 }],
    });
    expect(sameBill).toBe(first);
    expect(changedBill).not.toBe(first);
  });
});
