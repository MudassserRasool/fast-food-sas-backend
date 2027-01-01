import {
  allocateMinor,
  discountMinor,
  priceQuantity,
  returnShare,
  splitReturn,
} from './pos.math';

describe('POS money math', () => {
  it('prices loose goods in whole grams and retains budget rounding', () => {
    expect(
      priceQuantity({
        amountMinor: 5000,
        priceMinor: 16000,
        unitSize: 1000,
        minimum: 1,
      }),
    ).toEqual({
      quantity: 312,
      grossMinor: 5000,
      roundingMinor: 8,
    });
    expect(() =>
      priceQuantity({
        amountMinor: 1,
        priceMinor: 800000,
        unitSize: 1000,
        minimum: 1,
      }),
    ).toThrow();
  });

  it('caps line discounts and allocates bill discounts to exact paisa', () => {
    expect(discountMinor(105, { kind: 'percent', value: 10 })).toBe(11);
    expect(discountMinor(10001, { kind: 'percent', value: 10 })).toBe(1000);
    expect(allocateMinor(5, [3, 3, 3])).toEqual([2, 2, 1]);
    expect(() => discountMinor(500, { kind: 'amount', value: 501 })).toThrow();
  });

  it('apportions original net price across partial returns without losing paisa', () => {
    const portions = [
      returnShare(100, 3, 0, 1),
      returnShare(100, 3, 1, 1),
      returnShare(100, 3, 2, 1),
    ];
    expect(portions.reduce((sum, value) => sum + value, 0)).toBe(100);
  });
});

it('clears debt before funding replacement and never refunds the same paisa twice', () => {
  expect(splitReturn(1000, 700, 800)).toEqual({
    debtAppliedMinor: 700,
    paidPartMinor: 300,
    exchangeCreditMinor: 300,
    creditAdvanceMinor: 0,
    cashRefundMinor: 0,
  });
  expect(splitReturn(1000, 700, 100, true)).toMatchObject({
    exchangeCreditMinor: 100,
    creditAdvanceMinor: 200,
    cashRefundMinor: 0,
  });
  expect(splitReturn(1000, 700, 100, false)).toMatchObject({
    exchangeCreditMinor: 100,
    creditAdvanceMinor: 0,
    cashRefundMinor: 200,
  });
});
