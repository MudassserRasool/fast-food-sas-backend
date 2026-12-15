import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../core/database/database.module';
import { AuthModule } from '../auth/auth.module';
import { BlockedNumberController } from './blocked-number.controller';
import { BlockedNumberService } from './blocked-number.service';
import { BlockedNumberRepository } from './blocked-number.repository';

@Module({
  imports: [DatabaseModule, AuthModule],
  controllers: [BlockedNumberController],
  providers: [BlockedNumberService, BlockedNumberRepository],
  exports: [BlockedNumberService],
})
export class BlockedNumberModule {}
