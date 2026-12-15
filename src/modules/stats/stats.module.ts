import { Module } from '@nestjs/common';
import { StatsController } from './stats.controller';
import { StatsService } from './stats.service';
import { DatabaseModule } from '../../core/database/database.module';
import { AuthModule } from '../auth/auth.module';

@Module({
  controllers: [StatsController],
  imports: [DatabaseModule, AuthModule],
  providers: [StatsService],
})
export class StatsModule {}
