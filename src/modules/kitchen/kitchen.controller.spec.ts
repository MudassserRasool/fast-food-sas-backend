import 'reflect-metadata';
import { TableController } from './kitchen.controller';

describe('KitchenController waiter permission matrix', () => {
  const required = (method: string) => {
    const handler = Object.getOwnPropertyDescriptor(
      TableController.prototype,
      method,
    )?.value as object | undefined;
    if (!handler) return null;
    const actionKey = (Reflect.getMetadataKeys(handler) as unknown[]).find(
      (key): key is symbol =>
        typeof key === 'symbol' && key.description === 'staff-action',
    );
    return actionKey
      ? (Reflect.getMetadata(actionKey, handler) as unknown)
      : null;
  };

  it.each([
    ['transfer', ['tables.manage']],
    ['merge', ['tables.manage']],
    ['splits', ['tables.manage']],
    ['adjustTableBill', ['tables.manage', 'discount.apply']],
    ['requestTableItemCancellation', ['tables.manage']],
    ['serveTableItem', ['tables.manage']],
    ['payShare', ['tables.manage', 'payments.collect']],
    ['tableDeposit', ['tables.manage', 'payments.collect']],
    ['confirmTableDeposit', ['payments.confirm']],
    ['confirmSharePayment', ['payments.confirm']],
  ] as const)('requires %s permissions', (method, permissions) => {
    expect(required(method)).toEqual(permissions);
  });

  it('requires table management for direct cancellation and keeps refunds owner-only', () => {
    expect(required('cancelTableItem')).toEqual(['tables.manage']);
    expect(required('refundTableDeposit')).toBeNull();
  });
});
