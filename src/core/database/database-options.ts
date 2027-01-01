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
      ShopFeatureControls1765800014000,
    ],
    synchronize: false,
    extra: {
      connectionTimeoutMillis: 1500,
      query_timeout: 30000,
      statement_timeout: 30000,
    },
  };
}
