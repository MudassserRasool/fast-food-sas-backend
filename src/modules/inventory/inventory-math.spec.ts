import {
  consume,
  linePriceMinor,
  quoteLooseSale,
  receive,
  receivedQuantity,
  recipeDemand,
  servingsAvailable,
} from './inventory-math';

describe('inventory arithmetic', () => {
  it('rounds a budget down to whole grams while retaining the requested price', () => {
    expect(quoteLooseSale({ amountMinor: 5000 }, 16000)).toEqual({
      quantity: 312,
      totalMinor: 5000,
      differenceMinor: 8,
    });
    expect(quoteLooseSale({ quantity: 35 }, 16000)).toEqual({
      quantity: 35,
      totalMinor: 560,
      differenceMinor: 0,
    });
    expect(linePriceMinor(1, 1500, 1000)).toBe(2);
    expect(linePriceMinor(5, 1500, 1)).toBe(7500);
  });
  it('rejects sub-unit, below-minimum, invalid and unsafe amounts', () => {
    expect(() => quoteLooseSale({ amountMinor: 500 }, 800000)).toThrow();
    expect(() => quoteLooseSale({ amountMinor: 5000 }, 16000, 313)).toThrow();
    expect(() => quoteLooseSale({ amountMinor: 1 }, 0)).toThrow();
    expect(() => receivedQuantity(Number.MAX_SAFE_INTEGER, 2)).toThrow();
    expect(() => receivedQuantity(1.5, 2)).toThrow();
  });
  it('averages receipts by quantity and conserves cost down to the last unit', () => {
    expect(receivedQuantity(10, 24)).toBe(240);
    const pool = receive(
      { quantity: 10000, valueMinor: 150000 },
      { quantity: 10000, valueMinor: 170000 },
    );
    expect(consume(pool, 5000).costMinor).toBe(80000);
    const first = consume({ quantity: 3, valueMinor: 100 }, 1);
    expect(first.costMinor + consume(first.remaining, 2).costMinor).toBe(100);
    expect(() => consume(pool, 20001)).toThrow();
    expect(() => receive({ quantity: 0, valueMinor: 1 }, pool)).toThrow();
  });
  it('combines ingredient requirements before limiting servings', () => {
    const ingredients = [
      { itemId: 'bun', quantity: 1 },
      { itemId: 'chicken', quantity: 120 },
      { itemId: 'chicken', quantity: 30 },
    ];
    expect(
      servingsAvailable(
        ingredients,
        new Map([
          ['bun', 10],
          ['chicken', 299],
        ]),
      ),
    ).toBe(1);
    expect(servingsAvailable(ingredients, new Map())).toBe(0);
    expect(
      recipeDemand([
        { servings: 2, ingredients },
        { servings: 1, ingredients },
      ]).get('chicken'),
    ).toBe(450);
    expect(() => recipeDemand([{ servings: 1, ingredients: [] }])).toThrow();
  });
});
