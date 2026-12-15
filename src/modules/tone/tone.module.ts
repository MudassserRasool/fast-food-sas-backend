import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../core/database/database.module';
import { StorageModule } from '../../core/storage/storage.module';
import { AuthModule } from '../auth/auth.module';
import { ToneController } from './tone.controller';
import { ToneService } from './tone.service';
import { ToneRepository } from './tone.repository';

@Module({
  imports: [DatabaseModule, StorageModule, AuthModule],
  controllers: [ToneController],
  providers: [ToneService, ToneRepository],
  exports: [ToneService],
})
export class ToneModule {}
