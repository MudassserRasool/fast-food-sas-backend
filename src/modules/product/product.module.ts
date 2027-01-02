import { InventoryModule } from '../inventory/inventory.module';
import { PublicMenuController } from './public-menu.controller';
import { StorageModule } from '../../core/storage/storage.module';
import { CategoryModule } from '../category/category.module';
import { ShopModule } from '../shop/shop.module';
import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../core/database/database.module';
import { AuthModule } from '../auth/auth.module';
import { ProductController } from './product.controller';
import { ProductService } from './product.service';
import { ProductRepository } from './product.repository';
import { ShopFeatureModule } from '../shop-feature/shop-feature.module';
import { ComboResolver } from './combo-resolver.service';

@Module({
  imports: [
    StorageModule,
    DatabaseModule,
    AuthModule,
    CategoryModule,
    ShopModule,
    ShopFeatureModule,
    InventoryModule,
  ],
  controllers: [ProductController, PublicMenuController],
  providers: [ProductService, ProductRepository, ComboResolver],
  exports: [ProductService, ComboResolver],
})
export class ProductModule {}
