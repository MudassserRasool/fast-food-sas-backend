import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { ShopFeatureModule } from '../shop-feature/shop-feature.module';
import { DatabaseModule } from '../../core/database/database.module';
import { ReportingController } from './reporting.controller';
import { ReportingRepository } from './reporting.repository';
import { ReportingService } from './reporting.service';

@Module({
  imports: [DatabaseModule, AuthModule, ShopFeatureModule],
  controllers: [ReportingController],
  providers: [ReportingRepository, ReportingService],
  exports: [ReportingService],
})
export class ReportingModule {}
