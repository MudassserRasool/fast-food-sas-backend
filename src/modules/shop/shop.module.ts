import { ToneModule } from '../tone/tone.module';
import { PlatformSettingsModule } from '../platform-settings/platform-settings.module';
import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../core/database/database.module';
import { AuthModule } from '../auth/auth.module';
import { ShopController } from './shop.controller';
import { ShopRepository } from './shop.repository';
import { ShopService } from './shop.service';

@Module({
  imports: [DatabaseModule, AuthModule, PlatformSettingsModule, ToneModule],
  controllers: [ShopController],
  providers: [ShopService, ShopRepository],
  exports: [ShopService],
})
export class ShopModule {}
