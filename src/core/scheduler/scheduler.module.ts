import { Module } from '@nestjs/common';
import { SchedulerService } from './scheduler.service';
import { DatabaseModule } from '../database/database.module';
import { OrderModule } from '../../modules/order/order.module';

@Module({
  providers: [SchedulerService],
  imports: [DatabaseModule, OrderModule],
})
export class SchedulerModule {}
