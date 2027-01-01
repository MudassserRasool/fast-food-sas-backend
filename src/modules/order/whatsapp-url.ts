import { PaymentMethod } from './order.constants';

export function whatsappUrl(
  phone: string | null,
  order: {
    orderNumber: string;
    name: string;
    phone: string;
    paymentMethod: PaymentMethod;
    lines: { name: string; quantity: number; unit?: string }[];
    totalMinor: number;
    proofUrl: string | null;
  },
) {
  if (!phone) return null;
  const message = [
    `New FoodSaaS order ${order.orderNumber}`,
    `Customer: ${order.name} (${order.phone})`,
    ...order.lines.map(
      (line) =>
        `${line.quantity}${line.unit === 'kg' ? ' g' : line.unit === 'liter' ? ' ml' : ''} × ${line.name}`,
    ),
    `Total: PKR ${(order.totalMinor / 100).toFixed(2)}`,
    `Payment method: ${order.paymentMethod === PaymentMethod.Online ? 'Online payment' : 'Cash on delivery'}`,
    ...(order.proofUrl ? [`Payment proof: ${order.proofUrl}`] : []),
  ].join('\n');
  return `https://wa.me/${phone.replace(/\D/g, '')}?text=${encodeURIComponent(message)}`;
}
