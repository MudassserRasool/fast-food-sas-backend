import { PaymentMethod } from './order.constants';
import { whatsappUrl } from './whatsapp-url';

const order = {
  orderNumber: 'FS-1',
  name: 'Ali & Co',
  phone: '+923001234567',
  lines: [{ name: 'Tea', quantity: 2 }],
  totalMinor: 12050,
  paymentMethod: PaymentMethod.CashOnDelivery,
  proofUrl: null,
};

it('omits the link when the shop has no WhatsApp number', () => {
  expect(whatsappUrl(null, order)).toBeNull();
});

it.each([
  [PaymentMethod.CashOnDelivery, null, 'Cash on delivery'],
  [PaymentMethod.Online, 'https://example.com/a?b=1&c=2', 'Online payment'],
] as const)(
  'formats the %s checkout link',
  (paymentMethod, proofUrl, label) => {
    const message = [
      'New FoodSaaS order FS-1',
      'Customer: Ali & Co (+923001234567)',
      '2 × Tea',
      'Total: PKR 120.50',
      'Payment method: ' + label,
      ...(proofUrl ? ['Payment proof: https://example.com/a?b=1&c=2'] : []),
    ].join('\n');
    expect(
      whatsappUrl('+92 300-1234567', { ...order, paymentMethod, proofUrl }),
    ).toBe('https://wa.me/923001234567?text=' + encodeURIComponent(message));
  },
);
