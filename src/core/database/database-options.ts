import { PunchReplacements1765800030000 } from './migrations/1765800030000-punch-replacements';
import { StaffAttendanceAcceptance1765800032000 } from './migrations/1765800032000-staff-attendance-acceptance';
import { StaffBreakRecovery1765800040000 } from './migrations/1765800040000-staff-break-recovery';
import { TableCancellationRequests1765800033000 } from './migrations/1765800033000-table-cancellation-requests';
import { PosReturnSupplierIntake1765800034000 } from './migrations/1765800034000-pos-return-supplier-intake';
import { PosReturnDisposition1765800035000 } from './migrations/1765800035000-pos-return-disposition';
import { OrderPayments1765800036000 } from './migrations/1765800036000-order-payments';
import { TableStockReservations1765800042000 } from './migrations/1765800042000-table-stock-reservations';
import { PosRunningBillSettlement1765800043000 } from './migrations/1765800043000-pos-running-bill-settlement';
import { PosRunningBillSettlementBackfill1765800044000 } from './migrations/1765800044000-pos-running-bill-settlement-backfill';
import { FastFoodPickup1765800045000 } from './migrations/1765800045000-fast-food-pickup';
import { ProductCombos1765800046000 } from './migrations/1765800046000-product-combos';
import { StaffDefaultRoles1765800047000 } from './migrations/1765800047000-staff-default-roles';
import { PosRunningBills1765800041000 } from './migrations/1765800041000-pos-running-bills';
import { TableDeposits1765800037000 } from './migrations/1765800037000-table-deposits';
import { TableItemServing1765800039000 } from './migrations/1765800039000-table-item-serving';
import { TableCancellation1765800029000 } from './migrations/1765800029000-table-cancellation';
import { PosReturnRetry1765800028000 } from './migrations/1765800028000-pos-return-retry';
import { PosDiscountLimit1765800027000 } from './migrations/1765800027000-pos-discount-limit';
import { KhataApprovals1765800025000 } from './migrations/1765800025000-khata-approvals';
import { PosCustomer1765800026000 } from './migrations/1765800026000-pos-customer';
import { TableStock1765800024000 } from './migrations/1765800024000-table-stock';
import { OperationalActors1765800023000 } from './migrations/1765800023000-operational-actors';
import { PosKhataLinks1765800022000 } from './migrations/1765800022000-pos-khata-links';
import { Register1765800021000 } from './migrations/1765800021000-register';
import { Kitchen1765800020000 } from './migrations/1765800020000-kitchen';
import { Staff1765800019000 } from './migrations/1765800019000-staff';
import { Khata1765800018000 } from './migrations/1765800018000-khata';
import { Pos1765800017000 } from './migrations/1765800017000-pos';
import { Suppliers1765800016000 } from './migrations/1765800016000-suppliers';
import { OnlineStock1765800015500 } from './migrations/1765800015500-online-stock';
import { Inventory1765800015000 } from './migrations/1765800015000-inventory';
import { ImportBatch } from '../../modules/product-import/entities/import-batch.entity';
import { OrderCounter } from '../../modules/order/entities/order-counter.entity';
import { IdempotencyRecord } from '../../modules/order/entities/idempotency-record.entity';
import { CheckoutUpload } from '../../modules/order/entities/checkout-upload.entity';
import { ImportBatches1765800005000 } from './migrations/1765800005000-import-batches';
import { CustomerAuth1765800006000 } from './migrations/1765800006000-customer-auth';
import { Orders1765800007000 } from './migrations/1765800007000-orders';
import { RefreshSession } from '../../modules/auth/entities/refresh-session.entity';
import { PasswordReset } from '../../modules/auth/entities/password-reset.entity';
import { PanelSessions1765800002000 } from './migrations/1765800002000-panel-sessions';
import { Tone } from '../../modules/tone/entities/tone.entity';
import { Shop } from '../../modules/shop/entities/shop.entity';
import { PlatformSettings } from '../../modules/platform-settings/entities/platform-settings.entity';
import { User } from '../../modules/user/entities/user.entity';
import { Customer } from '../../modules/customer/entities/customer.entity';
import { CustomerSession } from '../../modules/customer/entities/customer-session.entity';
import { OtpRequestEntity } from '../../modules/otp/otp-request.entity';
import { BlockedNumber } from '../../modules/blocked-number/entities/blocked-number.entity';
import { Category } from '../../modules/category/entities/category.entity';
import { Product } from '../../modules/product/entities/product.entity';
import { ProductImage } from '../../modules/product/entities/product-image.entity';
import { Order } from '../../modules/order/entities/order.entity';
import { OrderItem } from '../../modules/order/entities/order-item.entity';
import { Receipt } from '../../modules/receipt/entities/receipt.entity';
import { AuditLog } from '../../modules/user/entities/audit-log.entity';
import { validateEnvironment } from '../../config/environment';
import { Foundation1765800000000 } from './migrations/1765800000000-foundation';
import { CoreSchema1765800001000 } from './migrations/1765800001000-core-schema';
import { OrderPerformanceIndexes1765800008000 } from './migrations/1765800008000-order-performance-indexes';

import { ShopkeeperPasswordSetup1765800009000 } from './migrations/1765800009000-shopkeeper-password-setup';
import { StorefrontTheme1765800010000 } from './migrations/1765800010000-storefront-theme';
import { PansariStoreTheme1765800011000 } from './migrations/1765800011000-pansari-store-theme';
import { ShopDomains1765800012000 } from './migrations/1765800012000-shop-domains';
import { CustomerCarts1765800013000 } from './migrations/1765800013000-customer-carts';
import { ShopFeatureControls1765800014000 } from './migrations/1765800014000-shop-feature-controls';

export function databaseOptions(env: Record<string, unknown>) {
  return {
    type: 'postgres' as const,
    url: validateEnvironment(env).DATABASE_URL,
    entities: [
      ImportBatch,
      OrderCounter,
      IdempotencyRecord,
      CheckoutUpload,
      RefreshSession,
      PasswordReset,
      Tone,
      Shop,
      PlatformSettings,
      User,
      Customer,
      CustomerSession,
      OtpRequestEntity,
      BlockedNumber,
      Category,
      Product,
      ProductImage,
      Order,
      OrderItem,
      Receipt,
      AuditLog,
    ],
    migrations: [
      Foundation1765800000000,
      CoreSchema1765800001000,
      PanelSessions1765800002000,
      ImportBatches1765800005000,
      CustomerAuth1765800006000,
      Orders1765800007000,
      OrderPerformanceIndexes1765800008000,
      ShopkeeperPasswordSetup1765800009000,
      StorefrontTheme1765800010000,
      PansariStoreTheme1765800011000,
      ShopDomains1765800012000,
      CustomerCarts1765800013000,
      ShopFeatureControls1765800014000,
      Inventory1765800015000,
      OnlineStock1765800015500,
      Suppliers1765800016000,
      Pos1765800017000,
      Khata1765800018000,
      Staff1765800019000,
      Kitchen1765800020000,
      Register1765800021000,
      PosKhataLinks1765800022000,
      OperationalActors1765800023000,
      TableStock1765800024000,
      KhataApprovals1765800025000,
      PosCustomer1765800026000,
      PosDiscountLimit1765800027000,
      PosReturnRetry1765800028000,
      TableCancellation1765800029000,
      PunchReplacements1765800030000,
      StaffAttendanceAcceptance1765800032000,
      StaffBreakRecovery1765800040000,
      TableCancellationRequests1765800033000,
      PosReturnSupplierIntake1765800034000,
      PosReturnDisposition1765800035000,
      OrderPayments1765800036000,
      TableDeposits1765800037000,
      TableItemServing1765800039000,
      PosRunningBills1765800041000,
      TableStockReservations1765800042000,
      PosRunningBillSettlement1765800043000,
      PosRunningBillSettlementBackfill1765800044000,
      FastFoodPickup1765800045000,
      ProductCombos1765800046000,
      StaffDefaultRoles1765800047000,
    ],
    synchronize: false,
    extra: {
      connectionTimeoutMillis: 1500,
      query_timeout: 30000,
      statement_timeout: 30000,
    },
  };
}
