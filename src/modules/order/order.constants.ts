export enum OrderStatus {
  Pending = 'pending',
  InProgress = 'in_progress',
  Done = 'done',
  Rejected = 'rejected',
}

export enum PaymentStatus {
  Unpaid = 'unpaid',
  AwaitingConfirmation = 'awaiting_confirmation',
  Confirmed = 'confirmed',
  NotReceived = 'not_received',
}

export enum PaymentMethod {
  Online = 'online',
  CashOnDelivery = 'cod',
}

export const ORDER_LIMITS = {
  lines: 50,
  quantityPerLine: 99,
  unitMinor: 10_000_000,
  totalMinor: 1_000_000_000,
  idempotencyTtlHours: 24,
  guestCredentialDays: 30,
  proofLinkHours: 24,
  uploadTtlHours: 24,
} as const;
