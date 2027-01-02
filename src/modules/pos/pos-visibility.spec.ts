import { staffReceipt } from './pos-visibility.interceptor';

it('hides cost and recipe data across sale, history and raw receipt rows without mutating owner data', () => {
  const createdAt = new Date();
  const sale = {
    createdAt,
    totalMinor: 35000,
    costMinor: 12500,
    approvalReason: 'manager',
  };
  const lines = [
    {
      quantity: 1,
      cost_minor: 12500,
      manual_cost_minor: 11000,
      recipe_snapshot: [{ itemId: 'bun' }],
    },
  ];
  expect(
    staffReceipt({
      data: [sale],
      lines,
      runningBillCancellation: {
        disposition: 'wasted',
        wasted_cost_minor: 900,
      },
      catalog: { manualCostMinor: 800 },
    }),
  ).toEqual({
    data: [{ createdAt, totalMinor: 35000 }],
    lines: [{ quantity: 1 }],
    runningBillCancellation: { disposition: 'wasted' },
    catalog: {},
  });
  expect(sale.costMinor).toBe(12500);
  expect(lines[0].recipe_snapshot).toHaveLength(1);
});
