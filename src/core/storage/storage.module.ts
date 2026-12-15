import { ShareLinkService } from './share-link.service';
import { Module } from '@nestjs/common';
import { DiskStorageService, StorageService } from './storage.service';

@Module({
  providers: [
    ShareLinkService,
    { provide: StorageService, useClass: DiskStorageService },
  ],
  exports: [StorageService, ShareLinkService],
})
export class StorageModule {}
