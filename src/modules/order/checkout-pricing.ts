import { BadRequestException, ConflictException } from '@nestjs/common';
import type { CheckoutItemDto } from './dto/checkout.dto';
import { ORDER_LIMITS } from './order.constants';
import type { CheckoutProduct } from './order.repository';

export function priceCheckout(
  items: CheckoutItemDto[],
  products: CheckoutProduct[],
) {
  const productById = new Map(products.map((product) => [product.id, product]));
  const lineItems = items.map((item) => {
    const product = productById.get(item.productId);
    if (!product) throw new ConflictException('A product is unavailable');
    if (product.price_minor > ORDER_LIMITS.unitMinor)
      throw new BadRequestException(
        'Product price exceeds the 100,000 PKR limit',
      );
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
