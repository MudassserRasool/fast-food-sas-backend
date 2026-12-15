export enum Role {
  SuperAdmin = 'super_admin',
  Shopkeeper = 'shopkeeper',
  Customer = 'customer',
}

export enum UserStatus {
  Active = 'active',
  Disabled = 'disabled',
}

export enum ShopStatus {
  Pending = 'pending',
  Approved = 'approved',
  Suspended = 'suspended',
}

export enum ErrorCode {
  InvalidCredentials = 'INVALID_CREDENTIALS',
  SessionExpired = 'SESSION_EXPIRED',
  RefreshReplay = 'REFRESH_REPLAY',
  ShopPending = 'SHOP_PENDING_APPROVAL',
  ShopSuspended = 'SHOP_SUSPENDED',
  Forbidden = 'FORBIDDEN',
}
