import { Module } from '@nestjs/common';
import { BlockedNumberService } from './blocked-number.service';
import { BlockedNumberController } from './blocked-number.controller';

import { BlockedNumberRepository } from './blocked-number.repository';

@Module({
  controllers: [BlockedNumberController],
  providers: [BlockedNumberService, BlockedNumberRepository],
  exports: [BlockedNumberService, BlockedNumberRepository],
})
export class BlockedNumberModule {}
