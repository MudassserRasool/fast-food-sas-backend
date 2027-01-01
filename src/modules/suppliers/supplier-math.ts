export interface OpenPurchase {
  purchaseId: string;
  openMinor: number;
}

function safe(value: number, minimum = 0): bigint {
  if (!Number.isSafeInteger(value) || value < minimum)
    throw new RangeError('Invalid supplier amount');
  return BigInt(value);
}

function asNumber(value: bigint): number {
  const result = Number(value);
  if (!Number.isSafeInteger(result))
    throw new RangeError('Supplier amount exceeds safe precision');
  return result;
}

function rounded(numerator: bigint, denominator: bigint): bigint {
  return (numerator + denominator / 2n) / denominator;
}

/** Claim cost allocated by cumulative rounding, so partial returns conserve line cost. */
export function allocatedClaimCost(
  totalMinor: number,
  totalQuantity: number,
  priorQuantity: number,
  quantity: number,
): number {
  const total = safe(totalMinor);
  const size = safe(totalQuantity, 1);
  const offset = safe(priorQuantity);
  const units = safe(quantity, 1);
  if (offset + units > size) throw new RangeError('Quantity exceeds claim');
  return asNumber(
    rounded(total * (offset + units), size) - rounded(total * offset, size),
  );
}

/** Supplier balances are positive when the shop owes money and negative for credit. */
export function creditApplied(balanceMinor: number, purchaseMinor: number) {
  const balance = safe(balanceMinor, -Number.MAX_SAFE_INTEGER);
  const purchase = safe(purchaseMinor);
  return asNumber(
    purchase < -balance && balance < 0n
      ? purchase
      : balance < 0n
        ? -balance
        : 0n,
  );
}

/** Cash refunds settle existing supplier debt or credit without creating a new advance. */
export function cashRefundBalanceDelta(
  balanceMinor: number,
  refundMinor: number,
): number {
  const balance = safe(balanceMinor, -Number.MAX_SAFE_INTEGER);
  const refund = safe(refundMinor, 1);
  if (balance > 0n) {
    const applied = refund < balance ? refund : balance;
    return -asNumber(applied);
  }
  if (balance < 0n) {
    const availableCredit = -balance;
    const applied = refund < availableCredit ? refund : availableCredit;
    return asNumber(applied);
  }
  return 0;
}

export function allocateSupplierPayment(
  amountMinor: number,
  purchases: readonly OpenPurchase[],
) {
  let remaining = safe(amountMinor, 1);
  const allocations: { purchaseId: string; amountMinor: number }[] = [];
  for (const purchase of purchases) {
    const due = safe(purchase.openMinor);
    const amount = remaining < due ? remaining : due;
    if (amount > 0n) {
      allocations.push({
        purchaseId: purchase.purchaseId,
        amountMinor: asNumber(amount),
      });
      remaining -= amount;
    }
  }
  return { allocations, advanceMinor: asNumber(remaining) };
}

export function settledReturnValue(
  claimCostMinor: number,
  replacementAndLossMinor: number,
  refundsAndCreditsMinor: number,
) {
  const claim = safe(claimCostMinor);
  const physical = safe(replacementAndLossMinor);
  const money = safe(refundsAndCreditsMinor);
  if (physical + money > claim)
    throw new RangeError('Supplier return settlement exceeds claim value');
  return asNumber(claim - physical - money);
}
