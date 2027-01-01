import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../core/database/database.module';
import { AuthModule } from '../auth/auth.module';
import { InventoryModule } from '../inventory/inventory.module';
import { ShopFeatureModule } from '../shop-feature/shop-feature.module';
import {
  SupplierController,
  SupplierPurchaseController,
} from './supplier.controller';
import { SupplierReturnController } from './supplier-return.controller';
import { SupplierService } from './supplier.service';
import { SupplierInventoryFeatureGuard } from './supplier-inventory-feature.guard';

@Module({
  imports: [DatabaseModule, AuthModule, InventoryModule, ShopFeatureModule],
  controllers: [
    SupplierController,
    SupplierPurchaseController,
    SupplierReturnController,
  ],
  providers: [SupplierService, SupplierInventoryFeatureGuard],
  exports: [SupplierService],
})
export class SupplierModule {}
