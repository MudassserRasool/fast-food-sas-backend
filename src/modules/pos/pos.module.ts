import { StaffModule } from '../staff/staff.module';
import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { InventoryModule } from '../inventory/inventory.module';
import { KhataModule } from '../khata/khata.module';
import { RegisterModule } from '../register/register.module';
import { KitchenModule } from '../kitchen/kitchen.module';
import { ShopFeatureModule } from '../shop-feature/shop-feature.module';
import { SupplierModule } from '../suppliers/supplier.module';
import { DatabaseModule } from '../../core/database/database.module';
import { PosController } from './pos.controller';
import { PosRepository } from './pos.repository';
import { PosService } from './pos.service';

@Module({
  imports: [
    StaffModule,
    DatabaseModule,
    AuthModule,
    ShopFeatureModule,
    InventoryModule,
    KhataModule,
    RegisterModule,
    KitchenModule,
    SupplierModule,
  ],
  controllers: [PosController],
  providers: [PosService, PosRepository],
  exports: [PosService, PosRepository],
})
export class PosModule {}
