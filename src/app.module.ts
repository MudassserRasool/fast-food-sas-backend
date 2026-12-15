import { Module } from '@nestjs/common';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { DatabaseModule } from './core/database/database.module';
import { CacheModule } from './core/cache/cache.module';
import { LoggingModule } from './core/logging/logging.module';
import { MailerModule } from './core/mailer/mailer.module';
import { SchedulerModule } from './core/scheduler/scheduler.module';
import { StorageModule } from './core/storage/storage.module';
import { RealtimeModule } from './core/realtime/realtime.module';
import { AuthModule } from './modules/auth/auth.module';
import { UserModule } from './modules/user/user.module';
import { CustomerModule } from './modules/customer/customer.module';
import { OtpModule } from './modules/otp/otp.module';
import { BlockedNumberModule } from './modules/blocked-number/blocked-number.module';
import { ShopModule } from './modules/shop/shop.module';
import { PlatformSettingsModule } from './modules/platform-settings/platform-settings.module';
import { ToneModule } from './modules/tone/tone.module';
import { CategoryModule } from './modules/category/category.module';
import { ProductModule } from './modules/product/product.module';
import { ProductImportModule } from './modules/product-import/product-import.module';
import { OrderModule } from './modules/order/order.module';
import { ReceiptModule } from './modules/receipt/receipt.module';
import { StatsModule } from './modules/stats/stats.module';
import { TwilioModule } from './integrations/twilio/twilio.module';
import { WhatsappModule } from './integrations/whatsapp/whatsapp.module';

@Module({
  imports: [DatabaseModule, CacheModule, LoggingModule, MailerModule, SchedulerModule, StorageModule, RealtimeModule, AuthModule, UserModule, CustomerModule, OtpModule, BlockedNumberModule, ShopModule, PlatformSettingsModule, ToneModule, CategoryModule, ProductModule, ProductImportModule, OrderModule, ReceiptModule, StatsModule, TwilioModule, WhatsappModule],
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule {}
