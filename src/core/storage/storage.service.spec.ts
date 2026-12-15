import { ConfigService } from '@nestjs/config';
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { DiskStorageService, StorageVisibility } from './storage.service';

jest.mock('node:fs/promises', () => ({
  mkdir: jest.fn(),
  readFile: jest.fn(),
  unlink: jest.fn(),
  writeFile: jest.fn(),
}));

describe('DiskStorageService', () => {
  const service = new DiskStorageService(
    new ConfigService({ STORAGE_PATH: '/fixture/storage' }),
  );
  const valid = {
    ownerId: 'shop',
    extension: 'png',
    visibility: StorageVisibility.Public,
    bytes: Buffer.from('image'),
  };

  it('writes a generated filename under the configured root', async () => {
    expect(await service.write(valid)).toMatch(
      /^public\/shop\/[a-f0-9-]+\.png$/,
    );
    expect(jest.mocked(mkdir).mock.calls).toHaveLength(1);
    expect(jest.mocked(writeFile).mock.calls).toHaveLength(1);
  });

  it('writes into a product subfolder', async () => {
    expect(await service.write({ ...valid, resourceId: 'product' })).toMatch(
      /^public\/shop\/product\//,
    );
  });
  it('rejects a traversal resource ID', async () => {
    await expect(
      service.write({ ...valid, resourceId: '../product' }),
    ).rejects.toThrow();
  });
  it('rejects traversal in a filename', async () => {
    await expect(
      service.write({ ...valid, ownerId: '../shop' }),
    ).rejects.toThrow();
  });

  it('rejects an empty file', async () => {
    await expect(
      service.write({ ...valid, bytes: Buffer.alloc(0) }),
    ).rejects.toThrow();
  });

  it('rejects oversized files', async () => {
    await expect(
      service.write({ ...valid, bytes: Buffer.alloc(10 * 1024 * 1024 + 1) }),
    ).rejects.toThrow();
  });

  it('rejects a path outside storage', () => {
    expect(() => service.read('../secret')).toThrow();
  });

  it('reads an authorized storage path', async () => {
    jest.mocked(readFile).mockResolvedValueOnce(Buffer.from('content'));
    await expect(service.read('public/shop/image.png')).resolves.toEqual(
      Buffer.from('content'),
    );
  });

  it('ignores removal of an already removed file', async () => {
    jest.mocked(unlink).mockRejectedValueOnce({ code: 'ENOENT' });
    await expect(
      service.remove('public/shop/image.png'),
    ).resolves.toBeUndefined();
  });

  it('propagates a storage failure', async () => {
    jest.mocked(unlink).mockRejectedValueOnce(new Error('disk failure'));
    await expect(service.remove('public/shop/image.png')).rejects.toThrow(
      'disk failure',
    );
  });
});
