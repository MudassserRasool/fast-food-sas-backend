import { DataSource } from 'typeorm';
import { DatabaseService } from './database.service';

describe('DatabaseService', () => {
  const database = { query: jest.fn(), destroy: jest.fn() };
  const service = new DatabaseService(database as unknown as DataSource);

  it('checks the connection', async () => {
    await service.check();
    expect(database.query).toHaveBeenCalledWith('SELECT 1');
  });

  it('closes the connection on shutdown', async () => {
    await service.onApplicationShutdown();
    expect(database.destroy).toHaveBeenCalledTimes(1);
  });
});
