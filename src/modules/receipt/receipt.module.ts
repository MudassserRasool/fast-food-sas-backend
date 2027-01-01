import { InventoryModule } from '../inventory/inventory.module';
import { Module } from '@nestjs/common';
import { ReceiptController } from './receipt.controller';
import { ReceiptService } from './receipt.service';
import { DatabaseModule } from '../../core/database/database.module';
import { StorageModule } from '../../core/storage/storage.module';
import { AuthModule } from '../auth/auth.module';
import { ReceiptPdfAdapter, PdfKitReceiptAdapter } from './receipt-pdf.adapter';

@Module({
  controllers: [ReceiptController],
  imports: [InventoryModule, DatabaseModule, StorageModule, AuthModule],
  providers: [
    ReceiptService,
    { provide: ReceiptPdfAdapter, useClass: PdfKitReceiptAdapter },
  ],
})
export class ReceiptModule {}
