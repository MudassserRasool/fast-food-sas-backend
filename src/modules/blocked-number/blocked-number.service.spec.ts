/* eslint-disable @typescript-eslint/unbound-method */
import { ForbiddenException } from '@nestjs/common';
import { BlockedNumberService } from './blocked-number.service';
import { BlockedNumberRepository } from './blocked-number.repository';

describe('BlockedNumberService', () => {
  const repository = {
    find: jest.fn(),
    list: jest.fn(),
    block: jest.fn(),
    unblock: jest.fn(),
  } as unknown as jest.Mocked<BlockedNumberRepository>;
  const service = new BlockedNumberService(repository);

  beforeEach(() => jest.clearAllMocks());

  it('normalizes phone and permits numbers that are not blocked', async () => {
    repository.find.mockResolvedValue(null);
    await expect(
      service.assertNotBlocked('shop', '03001234567'),
    ).resolves.toBeUndefined();
    expect(repository.find).toHaveBeenCalledWith(
      'shop',
      '+923001234567',
      undefined,
    );
  });

  it('returns the stored reason in a stable blocked error', async () => {
    repository.find.mockResolvedValue({ reason: 'Repeated abuse' } as never);
    try {
      await service.assertNotBlocked('shop', '+923001234567');
      fail('expected blocked number error');
    } catch (error) {
      expect(error).toBeInstanceOf(ForbiddenException);
      expect((error as ForbiddenException).getResponse()).toMatchObject({
        code: 'CUSTOMER_BLOCKED',
        message: 'Repeated abuse',
        details: { reason: 'Repeated abuse' },
      });
    }
  });

  it('requires a nonblank reason and normalizes values when blocking', async () => {
    expect(() => service.block('shop', '03001234567', '  ', 'admin')).toThrow(
      'reason',
    );
    repository.block.mockResolvedValue({} as never);
    await service.block('shop', '03001234567', '  Spam  ', 'admin');
    expect(repository.block).toHaveBeenCalledWith(
      'shop',
      '+923001234567',
      'Spam',
      'admin',
    );
  });

  it('returns paginated list data and confirms unblock', async () => {
    repository.list.mockResolvedValue([[{ id: 'blocked' }], 1] as never);
    await expect(service.list('shop', 2, 10)).resolves.toEqual({
      data: [{ id: 'blocked' }],
      meta: { page: 2, limit: 10, total: 1 },
    });
    await expect(service.unblock('shop', '03001234567')).resolves.toEqual({
      unblocked: true,
    });
    expect(repository.unblock).toHaveBeenCalledWith('shop', '+923001234567');
  });
});
