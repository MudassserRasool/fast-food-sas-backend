import { createHash } from 'node:crypto';

export interface OpenInvoice {
  id: string;
  dueMinor: number;
}

function safeMinor(value: number): number {
  if (!Number.isSafeInteger(value) || value < 0)
    throw new RangeError('Money amounts must be non-negative integer paisa');
  return value;
}

export function creditPosition(input: {
  outstandingMinor: number;
  advanceMinor: number;
  creditLimitMinor: number;
  creditAmountMinor: number;
  applyAdvance: boolean;
}) {
  const outstanding = safeMinor(input.outstandingMinor);
  const advance = safeMinor(input.advanceMinor);
  const limit = safeMinor(input.creditLimitMinor);
  const credit = safeMinor(input.creditAmountMinor);
  const advanceApplied = input.applyAdvance ? Math.min(advance, credit) : 0;
  const projectedOutstanding = outstanding + credit - advanceApplied;
  const projectedAdvance = advance - advanceApplied;
  const projectedBalance = projectedOutstanding - projectedAdvance;
  return {
    advanceAppliedMinor: advanceApplied,
    projectedBalanceMinor: projectedBalance,
    outstandingMinor: projectedOutstanding,
    advanceMinor: projectedAdvance,
    overLimitMinor: Math.max(0, projectedOutstanding - limit),
  };
}

export function allocateOldestFirst(
  invoices: OpenInvoice[],
  amountMinor: number,
) {
  let remaining = safeMinor(amountMinor);
  const allocations: Array<{ invoiceId: string; amountMinor: number }> = [];
  for (const invoice of invoices) {
    const due = safeMinor(invoice.dueMinor);
    if (due === 0 || remaining === 0) continue;
    const amount = Math.min(due, remaining);
    allocations.push({ invoiceId: invoice.id, amountMinor: amount });
    remaining -= amount;
  }
  return { allocations, unallocatedMinor: remaining };
}

export function returnedNetAmount(
  lineNetMinor: number,
  originalQuantity: number,
  returnedBefore: number,
  returningNow: number,
) {
  const lineNet = safeMinor(lineNetMinor);
  if (
    !Number.isSafeInteger(originalQuantity) ||
    originalQuantity < 1 ||
    !Number.isSafeInteger(returnedBefore) ||
    returnedBefore < 0 ||
    !Number.isSafeInteger(returningNow) ||
    returningNow < 1 ||
    returnedBefore + returningNow > originalQuantity
  )
    throw new RangeError(
      'Return quantity exceeds the unreturned invoice quantity',
    );
  const roundedCumulative = (quantity: number) =>
    Number(
      (BigInt(lineNet) * BigInt(quantity) * 2n + BigInt(originalQuantity)) /
        (2n * BigInt(originalQuantity)),
    );
  return (
    roundedCumulative(returnedBefore + returningNow) -
    roundedCumulative(returnedBefore)
  );
}

export function creditSaleFingerprint(input: {
  invoiceRef: string;
  totalMinor: number;
  collectedMinor: number;
  items: Array<{
    productId?: string;
    name: string;
    quantity: number;
    netMinor: number;
  }>;
  applyAdvance?: boolean;
}) {
  const items = input.items
    .map((item) => ({
      productId: item.productId ?? null,
      name: item.name.trim(),
      quantity: item.quantity,
      netMinor: item.netMinor,
    }))
    .sort((left, right) =>
      JSON.stringify(left).localeCompare(JSON.stringify(right)),
    );
  const snapshot = JSON.stringify({
    totalMinor: input.totalMinor,
    collectedMinor: input.collectedMinor,
    applyAdvance: input.applyAdvance !== false,
    items,
  });
  return createHash('sha256').update(snapshot).digest('hex');
}
