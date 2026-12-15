import { ProductImportController } from './product-import.controller';
import { AuthModule } from '../auth/auth.module';
import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../core/database/database.module';
import { StorageModule } from '../../core/storage/storage.module';
import { ProductModule } from '../product/product.module';
import { ProductImportService } from './product-import.service';
import { ProductImportRepository } from './product-import.repository';

@Module({
  controllers: [ProductImportController],
  imports: [AuthModule, DatabaseModule, StorageModule, ProductModule],
  providers: [ProductImportService, ProductImportRepository],
  exports: [ProductImportService],
})
export class ProductImportModule {}
