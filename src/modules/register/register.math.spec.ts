import {
  cashDiscrepancy,
  expectedDrawerCash,
  waiterBalanceAfterSettlement,
} from './register.math';

describe('register cash arithmetic', () => {
  it('adds signed movements to the counted opening cash', () => {
    expect(expectedDrawerCash(10000, [4250, -250, 900])).toBe(14900);
  });

  it('reports over and short counts as signed differences', () => {
    expect(cashDiscrepancy(1500, 1700)).toBe(-200);
    expect(cashDiscrepancy(1850, 1700)).toBe(150);
  });

  it('leaves an unpaid balance when the cashier verifies less than the waiter declared', () => {
    expect(waiterBalanceAfterSettlement(9000, 6500)).toBe(2500);
  });

  it('rejects a waiter cash settlement larger than the outstanding balance', () => {
    expect(() => waiterBalanceAfterSettlement(9000, 9001)).toThrow(RangeError);
  });

  it('rejects fractional paisa or negative opening cash', () => {
    expect(() => expectedDrawerCash(-1, [])).toThrow(RangeError);
    expect(() => expectedDrawerCash(100, [0.5])).toThrow(RangeError);
  });
});
