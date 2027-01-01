import { TableStockService } from '../pos/table-stock.service';
import { InventoryModule } from '../inventory/inventory.module';
import { StaffModule } from '../staff/staff.module';
import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { DatabaseModule } from '../../core/database/database.module';
import { RealtimeModule } from '../../core/realtime/realtime.module';
import { ShopFeatureModule } from '../shop-feature/shop-feature.module';
import { RegisterModule } from '../register/register.module';
import { KhataModule } from '../khata/khata.module';
import { KitchenController, TableController } from './kitchen.controller';
import { KitchenService } from './kitchen.service';

@Module({
  imports: [
    StaffModule,
    InventoryModule,
    DatabaseModule,
    AuthModule,
    RealtimeModule,
    ShopFeatureModule,
    RegisterModule,
    KhataModule,
  ],
  controllers: [KitchenController, TableController],
  providers: [TableStockService, KitchenService],
  exports: [KitchenService],
})
export class KitchenModule {}
