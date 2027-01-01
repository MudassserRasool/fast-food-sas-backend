import { BadRequestException } from '@nestjs/common';
import { linePriceMinor, quoteLooseSale } from '../inventory/inventory-math';

export interface SaleDiscount {
  kind: 'amount' | 'percent';
  value: number;
}

export function discountMinor(baseMinor: number, discount?: SaleDiscount) {
  if (!discount) return 0;
  if (!Number.isSafeInteger(baseMinor) || baseMinor < 0)
    throw new BadRequestException('Invalid discount base');
  if (!Number.isSafeInteger(discount.value) || discount.value < 0)
    throw new BadRequestException(
      'Discount must be a non-negative whole amount',
    );
  if (discount.kind === 'percent') {
    if (discount.value > 100)
      throw new BadRequestException('Discount cannot exceed 100 percent');
    return Number((BigInt(baseMinor) * BigInt(discount.value) + 50n) / 100n);
  }
  if (discount.kind !== 'amount' || discount.value > baseMinor)
    throw new BadRequestException('Discount cannot exceed the line value');
  return discount.value;
}

/** Allocate a fixed bill discount exactly, with residual paisa assigned by largest remainder. */
export function allocateMinor(totalMinor: number, weights: number[]): number[] {
  if (
    !Number.isSafeInteger(totalMinor) ||
    totalMinor < 0 ||
    weights.some((weight) => !Number.isSafeInteger(weight) || weight < 0)
  )
    throw new BadRequestException('Invalid amount allocation');
  const weightTotal = weights.reduce((sum, weight) => sum + BigInt(weight), 0n);
  if (!weightTotal) return weights.map(() => 0);
  if (BigInt(totalMinor) > weightTotal)
    throw new BadRequestException('Allocation exceeds the line values');
  const shares = weights.map((weight) => BigInt(totalMinor) * BigInt(weight));
  const allocated = shares.map((share) => Number(share / weightTotal));
  let remainder =
    totalMinor - allocated.reduce((sum, amount) => sum + amount, 0);
  const ranking = shares
    .map((share, index) => ({ index, remainder: share % weightTotal }))
    .sort((a, b) =>
      a.remainder === b.remainder
        ? a.index - b.index
        : a.remainder > b.remainder
          ? -1
          : 1,
    );
  for (const { index } of ranking) {
    if (!remainder) break;
    if (allocated[index] < weights[index]) {
      allocated[index] += 1;
      remainder -= 1;
    }
  }
  return allocated;
}

export function priceQuantity(input: {
  quantity?: number;
  amountMinor?: number;
  priceMinor: number;
  unitSize: 1 | 1000;
  minimum: number;
}) {
  if ((input.quantity === undefined) === (input.amountMinor === undefined))
    throw new BadRequestException(
      'Provide a quantity or an amount, but not both',
    );
  try {
    if (input.amountMinor !== undefined) {
      if (input.unitSize !== 1000)
        throw new BadRequestException(
          'Amount entry is only available for loose goods',
        );
      const quote = quoteLooseSale(
        { amountMinor: input.amountMinor },
        input.priceMinor,
        input.minimum,
      );
      return {
        quantity: quote.quantity,
        grossMinor: quote.totalMinor,
        roundingMinor: quote.differenceMinor,
      };
    }
    const quantity = input.quantity!;
    if (!Number.isSafeInteger(quantity) || quantity < input.minimum)
      throw new BadRequestException('Quantity is below the minimum');
    return {
      quantity,
      grossMinor: linePriceMinor(quantity, input.priceMinor, input.unitSize),
      roundingMinor: 0,
    };
  } catch (error) {
    if (error instanceof BadRequestException) throw error;
    if (error instanceof RangeError)
      throw new BadRequestException(error.message);
    throw error;
  }
}

export function returnShare(
  totalMinor: number,
  quantity: number,
  start: number,
  count: number,
) {
  if (
    !Number.isSafeInteger(totalMinor) ||
    totalMinor < 0 ||
    !Number.isSafeInteger(quantity) ||
    quantity <= 0 ||
    !Number.isSafeInteger(start) ||
    start < 0 ||
    !Number.isSafeInteger(count) ||
    count <= 0 ||
    start + count > quantity
  )
    throw new BadRequestException('Invalid return quantity');
  const roundedShare = (units: number) =>
    Number(
      (BigInt(totalMinor) * BigInt(units) * 2n + BigInt(quantity)) /
        (2n * BigInt(quantity)),
    );
  return roundedShare(start + count) - roundedShare(start);
}

// Only the amount originally paid can fund a replacement or a refund.
export function splitReturn(
  totalMinor: number,
  outstandingMinor: number,
  replacementMinor = 0,
  refundToAdvance = false,
) {
  const debtAppliedMinor = Math.min(totalMinor, outstandingMinor);
  const paidPartMinor = totalMinor - debtAppliedMinor;
  const exchangeCreditMinor = Math.min(paidPartMinor, replacementMinor);
  const remainder = paidPartMinor - exchangeCreditMinor;
  return {
    debtAppliedMinor,
    paidPartMinor,
    exchangeCreditMinor,
    creditAdvanceMinor: refundToAdvance ? remainder : 0,
    cashRefundMinor: refundToAdvance ? 0 : remainder,
  };
}
