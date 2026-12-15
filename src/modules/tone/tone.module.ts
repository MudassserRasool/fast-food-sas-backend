import { Module } from '@nestjs/common';
import { ToneService } from './tone.service';
import { ToneController } from './tone.controller';

import { ToneRepository } from './tone.repository';

@Module({
  controllers: [ToneController],
  providers: [ToneService, ToneRepository],
  exports: [ToneService, ToneRepository],
})
export class ToneModule {}
