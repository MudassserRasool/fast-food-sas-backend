import { PosModule } from '../../modules/pos/pos.module';
import { Module } from '@nestjs/common';
import { SchedulerService } from './scheduler.service';
import { DatabaseModule } from '../database/database.module';
import { OrderModule } from '../../modules/order/order.module';
import { ShopModule } from '../../modules/shop/shop.module';

@Module({
  providers: [SchedulerService],
  imports: [PosModule, DatabaseModule, OrderModule, ShopModule],
})
export class SchedulerModule {}
