import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { DatabaseModule } from '../../core/database/database.module';
import { FeatureGuard } from '../../common/guards/feature.guard';
import {
  ShopFeatureController,
  ShopModelController,
} from './shop-feature.controller';
import { ShopFeatureService } from './shop-feature.service';

@Module({
  imports: [DatabaseModule, AuthModule],
  controllers: [ShopModelController, ShopFeatureController],
  providers: [ShopFeatureService, FeatureGuard],
  exports: [ShopFeatureService, FeatureGuard],
})
export class ShopFeatureModule {}
