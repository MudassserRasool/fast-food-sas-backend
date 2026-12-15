import { Injectable, OnApplicationShutdown } from '@nestjs/common';
import { DataSource } from 'typeorm';

@Injectable()
export class DatabaseService implements OnApplicationShutdown {
  constructor(private readonly database: DataSource) {}

  async check(): Promise<void> {
    await this.database.query('SELECT 1');
  }

  async onApplicationShutdown(): Promise<void> {
    await this.database.destroy();
  }
}
