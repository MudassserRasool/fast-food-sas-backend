import { priceCheckout } from './checkout-pricing';
describe('online measurement policies', () => {
  const products = [
    {
      id: 'a',
      name: 'Sugar',
      price_minor: 16000,
      prep_time_minutes: 0,
      description: null,
    },
  ];
  const stock = {
    unit: 'kg',
    available: 5000,
    onlineEnabled: true,
    isPaused: false,
    minimum: 100,
  };
  function price(quantity: number, amountMinor?: number, config = stock) {
    return priceCheckout(
      [{ productId: 'a', quantity, amountMinor }],
      products,
      new Map([['a', config]]),
    ).subtotalMinor;
  }
  it('keeps the requested price and validates server-calculated quantity', () => {
    expect(price(5000)).toBe(80000);
    expect(price(312, 5000)).toBe(5000);
    expect(() => price(400, 5000)).toThrow('price changed');
    expect(() => price(99)).toThrow('minimum');
  });
  it('protects disabled, paused, sold out and ordinary piece products', () => {
    expect(() => price(5001)).toThrow('unavailable');
    expect(() =>
      price(100, undefined, { ...stock, onlineEnabled: false }),
    ).toThrow('unavailable');
    expect(() => price(100, undefined, { ...stock, isPaused: true })).toThrow(
      'unavailable',
    );
    expect(() =>
      priceCheckout([{ productId: 'a', quantity: 100 }], products),
    ).toThrow('piece');
    expect(() =>
      priceCheckout(
        [{ productId: 'a', quantity: 1, amountMinor: 1 }],
        products,
      ),
    ).toThrow('piece');
  });
});
