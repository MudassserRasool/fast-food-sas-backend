import { BadRequestException, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { dirname, resolve, sep } from 'node:path';
import { randomUUID } from 'node:crypto';

export enum StorageVisibility {
  Public = 'public',
  Private = 'private',
}

export interface StorageWrite {
  ownerId: string;
  resourceId?: string;
  bytes: Buffer;
  extension: string;
  visibility: StorageVisibility;
}

export abstract class StorageService {
  abstract write(input: StorageWrite): Promise<string>;
  abstract read(path: string): Promise<Buffer>;
  abstract remove(path: string): Promise<void>;
}

@Injectable()
export class DiskStorageService implements StorageService {
  private readonly root: string;

  constructor(config: ConfigService) {
    this.root = resolve(config.get<string>('STORAGE_PATH') ?? './storage');
  }

  private absolute(path: string) {
    const absolute = resolve(this.root, path);
    if (!absolute.startsWith(this.root + sep))
      throw new BadRequestException('Invalid file path');
    return absolute;
  }

  async write(input: StorageWrite): Promise<string> {
    if (
      !/^[a-zA-Z0-9-]{1,64}$/.test(input.ownerId) ||
      !/^[a-z0-9]{2,5}$/.test(input.extension) ||
      (input.resourceId !== undefined &&
        !/^[a-zA-Z0-9-]{1,64}$/.test(input.resourceId))
    ) {
      throw new BadRequestException('Invalid storage filename');
    }
    if (!input.bytes.length || input.bytes.length > 10 * 1024 * 1024) {
      throw new BadRequestException(
        'File must contain between 1 byte and 10 MB',
      );
    }
    const path =
      input.visibility +
      '/' +
      input.ownerId +
      '/' +
      (input.resourceId ? input.resourceId + '/' : '') +
      randomUUID() +
      '.' +
      input.extension;
    const absolute = this.absolute(path);
    await mkdir(dirname(absolute), { recursive: true });
    await writeFile(absolute, input.bytes, { flag: 'wx', mode: 0o600 });
    return path;
  }

  read(path: string): Promise<Buffer> {
    return readFile(this.absolute(path));
  }

  async remove(path: string): Promise<void> {
    try {
      await unlink(this.absolute(path));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
}
