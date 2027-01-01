import { StaffModule } from '../staff/staff.module';
import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { DatabaseModule } from '../../core/database/database.module';
import { RealtimeModule } from '../../core/realtime/realtime.module';
import { ShopFeatureModule } from '../shop-feature/shop-feature.module';
import { KhataController } from './khata.controller';
import { KhataService } from './khata.service';

@Module({
  imports: [
    StaffModule,
    DatabaseModule,
    AuthModule,
    ShopFeatureModule,
    RealtimeModule,
  ],
  controllers: [KhataController],
  providers: [KhataService],
  exports: [KhataService],
})
export class KhataModule {}
