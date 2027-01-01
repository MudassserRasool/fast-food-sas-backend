export const STAFF_PERMISSION_KEYS = [
  'orders.read',
  'orders.manage',
  'orders.create',
  'pos.use',
  'payments.collect',
  'payments.confirm',
  'discount.apply',
  'kitchen.view',
  'kitchen.update',
  'inventory.view',
  'inventory.adjust',
  'tables.view',
  'tables.manage',
  'register.use',
  'khata.read',
  'khata.manage',
  'expenses.submit',
  'attendance.self',
  'leave.apply',
] as const;

export type StaffPermission = (typeof STAFF_PERMISSION_KEYS)[number];

export const STAFF_ROLE_KEYS = [
  'manager',
  'cashier',
  'waiter',
  'kitchen',
] as const;

export type StaffRoleKey = (typeof STAFF_ROLE_KEYS)[number] | 'custom';

export const STAFF_TIME_ZONE = 'Asia/Karachi';
export const STAFF_SESSION_SECONDS = 12 * 60 * 60;
