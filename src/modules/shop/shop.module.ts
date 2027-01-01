import { ToneModule } from '../tone/tone.module';
import { PlatformSettingsModule } from '../platform-settings/platform-settings.module';
import { Module } from '@nestjs/common';
import { StorageModule } from '../../core/storage/storage.module';
import { DatabaseModule } from '../../core/database/database.module';
import { AuthModule } from '../auth/auth.module';
import { ShopController } from './shop.controller';
import { ShopRepository } from './shop.repository';
import { ShopService } from './shop.service';
import { RealtimeModule } from '../../core/realtime/realtime.module';

@Module({
  imports: [
    DatabaseModule,
    StorageModule,
    AuthModule,
    PlatformSettingsModule,
    ToneModule,
    RealtimeModule,
  ],
  controllers: [ShopController],
  providers: [ShopService, ShopRepository],
  exports: [ShopService, ShopRepository],
})
export class ShopModule {}
