import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import { DatabaseService } from './database.service';
import { databaseOptions } from './database-options';

@Module({
  providers: [
    {
      provide: DataSource,
      inject: [ConfigService],
      useFactory: (config: ConfigService) =>
        new DataSource(
          databaseOptions({
            DATABASE_URL: config.getOrThrow<string>('DATABASE_URL'),
            OTP_ENCRYPTION_KEY: config.getOrThrow<string>('OTP_ENCRYPTION_KEY'),
            IDEMPOTENCY_ENCRYPTION_KEY: config.getOrThrow<string>(
              'IDEMPOTENCY_ENCRYPTION_KEY',
            ),
          }),
        ).initialize(),
    },
    DatabaseService,
  ],
  exports: [DatabaseService, DataSource],
})
export class DatabaseModule {}
