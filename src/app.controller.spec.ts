import { ServiceUnavailableException } from '@nestjs/common';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { DatabaseService } from './core/database/database.service';

describe('health', () => {
  const database: jest.Mocked<DatabaseService> = {
    check: jest.fn(),
    onApplicationShutdown: jest.fn(),
  } as unknown as jest.Mocked<DatabaseService>;
  const service = new AppService(database);

  it('reports readiness when the database is available', async () => {
    database.check.mockResolvedValueOnce(undefined);
    await expect(new AppController(service).health()).resolves.toEqual({
      status: 'ready',
    });
  });

  it('reports unavailability when the database check fails', async () => {
    database.check.mockRejectedValueOnce(new Error('offline'));
    await expect(service.health()).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
  });
});
