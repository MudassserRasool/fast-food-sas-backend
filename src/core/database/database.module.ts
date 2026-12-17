import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaClient } from '@prisma/client';
import { DatabaseService } from './database.service';

@Module({
  providers: [
    {
      provide: PrismaClient,
      inject: [ConfigService],
      useFactory: async (config: ConfigService) => {
        const client = new PrismaClient({
          datasourceUrl: config.getOrThrow<string>('DATABASE_URL'),
          transactionOptions: { timeout: 30000, maxWait: 5000 },
        });
        await client.$connect();
        return client;
      },
    },
    DatabaseService,
  ],
  exports: [DatabaseService, PrismaClient],
})
export class DatabaseModule {}
