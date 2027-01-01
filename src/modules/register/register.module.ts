import { StaffModule } from '../staff/staff.module';
import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../core/database/database.module';
import { StorageModule } from '../../core/storage/storage.module';
import { AuthModule } from '../auth/auth.module';
import { ShopFeatureModule } from '../shop-feature/shop-feature.module';
import {
  ExpenseController,
  RegisterController,
  WaiterBalanceController,
  WaiterHandoverController,
} from './register.controller';
import {
  RegisterService,
  RegisterTransactionsService,
} from './register.service';

@Module({
  imports: [
    StaffModule,
    DatabaseModule,
    StorageModule,
    AuthModule,
    ShopFeatureModule,
  ],
  controllers: [
    RegisterController,
    ExpenseController,
    WaiterBalanceController,
    WaiterHandoverController,
  ],
  providers: [RegisterService, RegisterTransactionsService],
  exports: [RegisterService, RegisterTransactionsService],
})
export class RegisterModule {}
