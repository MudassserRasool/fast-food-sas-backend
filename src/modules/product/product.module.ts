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

@Module({
  imports: [
    StorageModule,
    DatabaseModule,
    AuthModule,
    CategoryModule,
    ShopModule,
  ],
  controllers: [ProductController, PublicMenuController],
  providers: [ProductService, ProductRepository],
  exports: [ProductService],
})
export class ProductModule {}
