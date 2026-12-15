import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { DatabaseService } from './core/database/database.service';

@Injectable()
export class AppService {
  constructor(private readonly database: DatabaseService) {}

  async health(): Promise<{ status: 'ready' }> {
    try {
      await this.database.check();
      return { status: 'ready' };
    } catch {
      throw new ServiceUnavailableException('Database is unavailable');
    }
  }
}
