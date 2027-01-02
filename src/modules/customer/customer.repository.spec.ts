import { CustomerRepository } from './customer.repository';

describe('customer cart reconciliation', () => {
  it('refreshes catalog price and marks unavailable products without crossing shops', async () => {
    const database = {
      customer_carts: {
        findUnique: jest.fn().mockResolvedValue({
          items: [
            {
              productId: 'available',
              quantity: 2,
              name: 'Old name',
              unitPrice: 10,
              prepTimeMinutes: 5,
            },
            {
              productId: 'out',
              quantity: 1,
              name: 'Out item',
              unitPrice: 20,
              prepTimeMinutes: 5,
            },
            {
              productId: 'deleted-or-other-shop',
              quantity: 1,
              name: 'Unavailable',
              unitPrice: 30,
              prepTimeMinutes: 5,
            },
          ],
        }),
      },
      products: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'available',
            name: 'Current name',
            priceMinor: 1250,
            prepTimeMinutes: 8,
            isActive: true,
            isOutOfStock: false,
          },
          {
            id: 'out',
            name: 'Out item',
            priceMinor: 2000,
            prepTimeMinutes: 5,
            isActive: true,
            isOutOfStock: true,
          },
        ]),
      },
    };
    const subject = new CustomerRepository(database as never);
    await expect(subject.cart('shop-a', 'customer-a')).resolves.toEqual([
      {
        productId: 'available',
        quantity: 2,
        name: 'Current name',
        unitPrice: 12.5,
        prepTimeMinutes: 8,
        unavailable: false,
        previousUnitPrice: 10,
      },
      {
        productId: 'out',
        quantity: 1,
        name: 'Out item',
        unitPrice: 20,
        prepTimeMinutes: 5,
        unavailable: true,
      },
      {
        productId: 'deleted-or-other-shop',
        quantity: 1,
        name: 'Unavailable',
        unitPrice: 30,
        prepTimeMinutes: 5,
        unavailable: true,
      },
    ]);
    expect(database.products.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          shopId: 'shop-a',
          id: { in: ['available', 'out', 'deleted-or-other-shop'] },
          deletedAt: null,
        },
      }),
    );
  });

  it('preserves same-product combo variants independently in saved cart JSON', async () => {
    const items = [
      {
        productId: 'combo-product',
        quantity: 1,
        combo: { sizeId: 'regular-size', addOns: [] },
      },
      {
        productId: 'combo-product',
        quantity: 2,
        combo: {
          sizeId: 'large-size',
          addOns: [{ optionId: 'fries-option', quantity: 2 }],
        },
      },
    ];
    let savedItems: unknown;
    const upsert = jest.fn((input: { create: { items: unknown } }) => {
      savedItems = input.create.items;
      return Promise.resolve({ items });
    });
    const database = { customer_carts: { upsert } };
    const subject = new CustomerRepository(database as never);

    await expect(
      subject.saveCart('shop-a', 'customer-a', items),
    ).resolves.toEqual({ items });
    expect(upsert).toHaveBeenCalledTimes(1);
    expect(savedItems).toEqual(items);
  });
});
