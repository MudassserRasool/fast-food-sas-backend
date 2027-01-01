import { Module } from '@nestjs/common';
import { OrderService } from './order.service';
import { OrderController } from './order.controller';
import { OrderRepository } from './order.repository';
import { DatabaseModule } from '../../core/database/database.module';
import { StorageModule } from '../../core/storage/storage.module';
import { AuthModule } from '../auth/auth.module';
import { CustomerModule } from '../customer/customer.module';
import { BlockedNumberModule } from '../blocked-number/blocked-number.module';
import { RealtimeModule } from '../../core/realtime/realtime.module';
import { ShopFeatureModule } from '../shop-feature/shop-feature.module';

@Module({
  imports: [
    DatabaseModule,
    StorageModule,
    AuthModule,
    CustomerModule,
    BlockedNumberModule,
    RealtimeModule,
    ShopFeatureModule,
  ],
  controllers: [OrderController],
  providers: [OrderService, OrderRepository],
  exports: [OrderService, OrderRepository],
})
export class OrderModule {}
