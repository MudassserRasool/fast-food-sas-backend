import { quoteLooseSale } from '../inventory/inventory-math';
import { BadRequestException, ConflictException } from '@nestjs/common';
import type { CheckoutItemDto } from './dto/checkout.dto';
import { ORDER_LIMITS } from './order.constants';
import type { CheckoutProduct } from './order.repository';

export function priceCheckout(
  items: CheckoutItemDto[],
  products: CheckoutProduct[],
  stock?: ReadonlyMap<
    string,
    {
      unit: string;
      minimum: number;
      available: number | null;
      onlineEnabled: boolean;
      isPaused: boolean;
    }
  >,
) {
  const productById = new Map(products.map((product) => [product.id, product]));
  const lineItems = items.map((item) => {
    const product = productById.get(item.productId);
    if (!product) throw new ConflictException('A product is unavailable');
    if (product.price_minor > ORDER_LIMITS.unitMinor)
      throw new BadRequestException(
        'Product price exceeds the 100,000 PKR limit',
      );
    const config = stock?.get(product.id);
    if (
      config &&
      (!config.onlineEnabled ||
        config.isPaused ||
        (config.available !== null && config.available < item.quantity))
    )
      throw new ConflictException(
        'A product is unavailable in the requested quantity',
      );
    if (
      !Number.isSafeInteger(item.quantity) ||
      item.quantity < (config?.minimum ?? 1)
    )
      throw new BadRequestException(
        'Invalid quantity or below product minimum',
      );
    if (config && config.unit !== 'piece') {
      try {
        const quote = quoteLooseSale(
          item.amountMinor != null
            ? { amountMinor: item.amountMinor }
            : { quantity: item.quantity },
          product.price_minor,
          config.minimum,
        );
        if (quote.quantity !== item.quantity)
          throw new ConflictException(
            'The price changed. Refresh the quantity.',
          );
        return {
          product,
          quantity: quote.quantity,
          lineTotalMinor: quote.totalMinor,
        };
      } catch (error) {
        if (error instanceof RangeError)
          throw new BadRequestException('Invalid measured quantity or price');
        throw error;
      }
    }
    if (
      item.amountMinor != null ||
      item.quantity > ORDER_LIMITS.quantityPerLine
    )
      throw new BadRequestException('Invalid piece quantity or price override');
    return {
      product,
      quantity: item.quantity,
      lineTotalMinor: product.price_minor * item.quantity,
    };
  });
  const subtotalMinor = lineItems.reduce(
    (total, item) => total + item.lineTotalMinor,
    0,
  );
  if (
    !Number.isSafeInteger(subtotalMinor) ||
    subtotalMinor > ORDER_LIMITS.totalMinor
  )
    throw new BadRequestException(
      'Order total exceeds the 10,000,000 PKR limit',
    );
  const estimateMinutes = Math.max(
    ...lineItems.map(({ product }) => product.prep_time_minutes),
  );
  return { lineItems, subtotalMinor, estimateMinutes };
}
