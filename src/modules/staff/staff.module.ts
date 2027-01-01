import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { DatabaseModule } from '../../core/database/database.module';
import { ShopFeatureModule } from '../shop-feature/shop-feature.module';
import { StaffAuthController } from './staff-auth.controller';
import { StaffController } from './staff.controller';
import { ShopStaffController } from './shop-staff.controller';
import { StaffIdentityService } from './staff-identity.service';
import { StaffSessionGuard } from './staff-session.guard';
import { StaffService } from './staff.service';

@Module({
  imports: [DatabaseModule, AuthModule, ShopFeatureModule],
  controllers: [StaffAuthController, StaffController, ShopStaffController],
  providers: [StaffIdentityService, StaffSessionGuard, StaffService],
  exports: [StaffIdentityService, StaffSessionGuard, StaffService],
})
export class StaffModule {}
