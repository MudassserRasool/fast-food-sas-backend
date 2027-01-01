export function expectedDrawerCash(
  openingCashMinor: number,
  cashMovementsMinor: number[],
) {
  if (!Number.isSafeInteger(openingCashMinor) || openingCashMinor < 0)
    throw new RangeError(
      'Opening cash must be a non-negative integer number of paisa',
    );
  let total = openingCashMinor;
  for (const amount of cashMovementsMinor) {
    if (!Number.isSafeInteger(amount) || amount === 0)
      throw new RangeError(
        'Cash movements must be non-zero integer amounts of paisa',
      );
    total += amount;
    if (!Number.isSafeInteger(total))
      throw new RangeError(
        'Cash drawer total is outside the safe integer range',
      );
  }
  return total;
}

export function cashDiscrepancy(
  countedCashMinor: number,
  expectedCashMinor: number,
) {
  if (!Number.isSafeInteger(countedCashMinor) || countedCashMinor < 0)
    throw new RangeError(
      'Counted cash must be a non-negative integer number of paisa',
    );
  if (!Number.isSafeInteger(expectedCashMinor))
    throw new RangeError('Expected cash must be an integer number of paisa');
  return countedCashMinor - expectedCashMinor;
}

export function waiterBalanceAfterSettlement(
  balanceMinor: number,
  receivedCashMinor: number,
) {
  if (!Number.isSafeInteger(balanceMinor) || balanceMinor < 0)
    throw new RangeError(
      'Waiter balance must be a non-negative integer number of paisa',
    );
  if (
    !Number.isSafeInteger(receivedCashMinor) ||
    receivedCashMinor < 0 ||
    receivedCashMinor > balanceMinor
  )
    throw new RangeError(
      'Verified cash must be between zero and the waiter balance',
    );
  return balanceMinor - receivedCashMinor;
}
