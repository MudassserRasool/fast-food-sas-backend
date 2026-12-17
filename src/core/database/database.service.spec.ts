import type { PrismaClient } from '@prisma/client';
import { DatabaseService } from './database.service';

describe('DatabaseService', () => {
  const database = {
    foundation: { findFirst: jest.fn() },
    $disconnect: jest.fn(),
  };
  const service = new DatabaseService(database as unknown as PrismaClient);

  it('checks the connection', async () => {
    await service.check();
    expect(database.foundation.findFirst).toHaveBeenCalledWith({
      select: { id: true },
    });
  });

  it('closes the connection on shutdown', async () => {
    await service.onApplicationShutdown();
    expect(database.$disconnect).toHaveBeenCalledTimes(1);
  });
  it('bounds a stalled readiness check', async () => {
    jest.useFakeTimers();
    database.foundation.findFirst.mockImplementationOnce(
      () => new Promise(() => {}),
    );
    try {
      const result = expect(service.check()).rejects.toThrow('timed out');
      await jest.advanceTimersByTimeAsync(1500);
      await result;
    } finally {
      jest.useRealTimers();
    }
  });
});
