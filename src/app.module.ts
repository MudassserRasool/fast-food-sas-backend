import { ReportingModule } from './modules/reporting/reporting.module';
import { KitchenModule } from './modules/kitchen/kitchen.module';
import { StaffModule } from './modules/staff/staff.module';
import { PosModule } from './modules/pos/pos.module';
import { RegisterModule } from './modules/register/register.module';
import { KhataModule } from './modules/khata/khata.module';
import { SupplierModule } from './modules/suppliers/supplier.module';
import { InventoryModule } from './modules/inventory/inventory.module';
import { ProductImportModule } from './modules/product-import/product-import.module';
import { ProductModule } from './modules/product/product.module';
import { CategoryModule } from './modules/category/category.module';
import { ShopModule } from './modules/shop/shop.module';
import { ToneModule } from './modules/tone/tone.module';
import { PlatformSettingsModule } from './modules/platform-settings/platform-settings.module';
import { AuthModule } from './modules/auth/auth.module';
import { APP_GUARD } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { validateApplicationEnvironment } from './config/environment';
import { DatabaseModule } from './core/database/database.module';
import { BlockedNumberModule } from './modules/blocked-number/blocked-number.module';
import { CustomerModule } from './modules/customer/customer.module';
import { OtpModule } from './modules/otp/otp.module';
import { OrderModule } from './modules/order/order.module';
import { RealtimeModule } from './core/realtime/realtime.module';
import { ReceiptModule } from './modules/receipt/receipt.module';
import { StatsModule } from './modules/stats/stats.module';
import { SchedulerModule } from './core/scheduler/scheduler.module';
import { ShopFeatureModule } from './modules/shop-feature/shop-feature.module';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      validate: validateApplicationEnvironment,
    }),
    DatabaseModule,
    AuthModule,
    ShopModule,
    ShopFeatureModule,
    InventoryModule,
    SupplierModule,
    KhataModule,
    RegisterModule,
    PosModule,
    StaffModule,
    KitchenModule,
    ReportingModule,
    CategoryModule,
    ProductModule,
    ProductImportModule,
    BlockedNumberModule,
    CustomerModule,
    OtpModule,
    OrderModule,
    RealtimeModule,
    ReceiptModule,
    StatsModule,
    SchedulerModule,
    ToneModule,
    PlatformSettingsModule,
    ThrottlerModule.forRoot([{ ttl: 60000, limit: 60 }]),
  ],
  controllers: [AppController],
  providers: [AppService, { provide: APP_GUARD, useClass: ThrottlerGuard }],
})
export class AppModule {}
