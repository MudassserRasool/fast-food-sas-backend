/** Pack sizes and stock counts use grams, millilitres or individual pieces. */
function integer(value: number, minimum = 0): bigint {
  if (!Number.isSafeInteger(value) || value < minimum)
    throw new RangeError('Invalid inventory value');
  return BigInt(value);
}

function checked(value: bigint): number {
  const result = Number(value);
  if (!Number.isSafeInteger(result))
    throw new RangeError('Inventory value exceeds safe precision');
  return result;
}

function rounded(numerator: bigint, denominator: bigint): number {
  return checked((numerator + denominator / 2n) / denominator);
}

export function receivedQuantity(packs: number, size: number): number {
  return checked(integer(packs, 1) * integer(size, 1));
}

export function linePriceMinor(
  quantity: number,
  priceMinor: number,
  unitSize: 1 | 1000,
): number {
  return rounded(
    integer(quantity, 1) * integer(priceMinor),
    integer(unitSize, 1),
  );
}

export function quoteLooseSale(
  input: { amountMinor: number } | { quantity: number },
  pricePerBaseMinor: number,
  minimum = 1,
) {
  const price = integer(pricePerBaseMinor, 1);
  const quantity =
    'amountMinor' in input
      ? checked((integer(input.amountMinor, 1) * 1000n) / price)
      : input.quantity;
  if (integer(quantity, 1) < integer(minimum, 1))
    throw new RangeError('Below minimum quantity');
  const measuredMinor = linePriceMinor(quantity, pricePerBaseMinor, 1000);
  const totalMinor = 'amountMinor' in input ? input.amountMinor : measuredMinor;
  return { quantity, totalMinor, differenceMinor: totalMinor - measuredMinor };
}

/** Carry the value of a stock pool in minor units. Never round a per-gram price before multiplying. */
export interface StockPool {
  quantity: number;
  valueMinor: number;
}

export function receive(pool: StockPool, receipt: StockPool): StockPool {
  if (pool.quantity === 0 && pool.valueMinor !== 0)
    throw new RangeError('Empty stock has residual value');
  return {
    quantity: checked(integer(pool.quantity) + integer(receipt.quantity, 1)),
    valueMinor: checked(integer(pool.valueMinor) + integer(receipt.valueMinor)),
  };
}

export function consume(pool: StockPool, quantity: number) {
  const onHand = integer(pool.quantity, 1);
  const units = integer(quantity, 1);
  if (units > onHand) throw new RangeError('Insufficient stock');
  const costMinor = rounded(integer(pool.valueMinor) * units, onHand);
  return {
    costMinor,
    remaining: {
      quantity: pool.quantity - quantity,
      valueMinor: pool.valueMinor - costMinor,
    },
  };
}

export interface Ingredient {
  itemId: string;
  quantity: number;
}

export function recipeDemand(
  lines: { servings: number; ingredients: Ingredient[] }[],
) {
  const totals = new Map<string, number>();
  for (const line of lines) {
    if (!line.ingredients.length) throw new RangeError('Empty recipe');
    for (const ingredient of line.ingredients) {
      const { itemId, quantity } = ingredient;
      const demand = integer(line.servings, 1) * integer(quantity, 1);
      totals.set(itemId, checked(integer(totals.get(itemId) ?? 0) + demand));
    }
  }
  return totals;
}

export function servingsAvailable(
  ingredients: Ingredient[],
  available: ReadonlyMap<string, number>,
) {
  const needs = recipeDemand([{ servings: 1, ingredients }]);
  let limit = Number.MAX_SAFE_INTEGER;
  for (const [id, units] of needs) {
    const stock = integer(Math.max(available.get(id) ?? 0, 0));
    limit = Math.min(limit, checked(stock / integer(units, 1)));
  }
  return limit;
}
