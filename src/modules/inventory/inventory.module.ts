import { StaffModule } from '../staff/staff.module';
import { OnlineStock } from './online-stock';
import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../core/database/database.module';
import { AuthModule } from '../auth/auth.module';
import { ShopFeatureModule } from '../shop-feature/shop-feature.module';
import { InventoryController } from './inventory.controller';
import { InventoryService } from './inventory.service';
import { StockLedger } from './stock-ledger';

@Module({
  imports: [StaffModule, DatabaseModule, AuthModule, ShopFeatureModule],
  controllers: [InventoryController],
  providers: [StockLedger, InventoryService, OnlineStock],
  exports: [StockLedger, InventoryService, OnlineStock],
})
export class InventoryModule {}
