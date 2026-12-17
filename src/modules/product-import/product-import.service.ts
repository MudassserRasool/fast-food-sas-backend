import { retryWriteConflict } from '../../core/database/transaction-context';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { ProductImportRepository } from './product-import.repository';
import {
  StorageService,
  StorageVisibility,
} from '../../core/storage/storage.service';
import { ProductService } from '../product/product.service';
import { IMPORT_COLUMNS, parseCsv, readZip } from './import-parser';

@Injectable()
export class ProductImportService {
  constructor(
    private readonly repository: ProductImportRepository,
    private readonly storage: StorageService,
    private readonly products: ProductService,
  ) {}

  template() {
    return IMPORT_COLUMNS.join(',') + '\n';
  }

  prompt() {
    return (
      'Convert the supplied menu into UTF-8 CSV using these exact columns: ' +
      IMPORT_COLUMNS.join(',') +
      '. Keep product_id blank for new products. Use PKR decimal prices, whole preparation minutes, and true or false for is_out_of_stock. Supply PNG or JPEG images in a separate ZIP with filenames matching image_1 through image_5. Flag uncertain menu details for human review.'
    );
  }

  create(shopId: string) {
    return this.repository.create(shopId);
  }

  async get(shopId: string, id: string) {
    const batch = await this.repository.find(shopId, id);
    if (!batch) throw new NotFoundException('Import batch not found');
    if (batch.expiresAt <= new Date())
      throw new ConflictException('Import batch expired');
    return batch;
  }

  async upload(shopId: string, id: string, kind: 'csv' | 'zip', bytes: Buffer) {
    const batch = await this.get(shopId, id);
    if (batch.status === 'committed')
      throw new ConflictException('Import already committed');
    if (kind === 'csv') parseCsv(bytes);
    else readZip(bytes);
    const path = await this.storage.write({
      ownerId: shopId,
      resourceId: id,
      extension: kind,
      visibility: StorageVisibility.Private,
      bytes,
    });
    try {
      if (!(await this.repository.setUpload(shopId, id, kind, path)))
        throw new ConflictException('Import changed or expired');
    } catch (error) {
      await this.storage.remove(path);
      throw error;
    }
    const previous = kind === 'csv' ? batch.csvPath : batch.zipPath;
    if (previous) await this.storage.remove(previous);
    return this.get(shopId, id);
  }

  async validate(shopId: string, id: string) {
    const batch = await this.get(shopId, id);
    if (!batch.csvPath) throw new BadRequestException('Upload a CSV first');
    if (batch.status === 'committed')
      throw new ConflictException('Import already committed');
    const csv = await this.storage.read(batch.csvPath);
    const zip = batch.zipPath
      ? await this.storage.read(batch.zipPath)
      : Buffer.alloc(0);
    const images = batch.zipPath ? readZip(zip) : new Map<string, Buffer>();
    const rows = parseCsv(csv);
    const catalog = await this.products.importCatalog(shopId);
    const byId = new Map(catalog.map((product) => [product.id, product]));
    const usedIds = new Set<string>();
    for (const row of rows) {
      if (row.productId) {
        if (!byId.has(row.productId))
          row.errors.push(
            'Product ID does not belong to an active product in this shop',
          );
        if (usedIds.has(row.productId))
          row.errors.push('Duplicate product ID in CSV');
        usedIds.add(row.productId);
      }
      if (
        catalog.some(
          (product) =>
            product.name.toLocaleLowerCase('en') ===
              row.name.toLocaleLowerCase('en') && product.id !== row.productId,
        )
      ) {
        row.errors.push('Duplicate product name in shop');
      }
      for (const filename of row.images) {
        if (!images.has(filename))
          row.warnings.push('Missing image: ' + filename);
      }
    }
    const sourceHash = this.sourceHash(csv, zip);
    if (
      !(await this.repository.saveValidation(
        shopId,
        id,
        sourceHash,
        rows,
        batch.csvPath,
        batch.zipPath,
      ))
    ) {
      throw new ConflictException(
        'Uploads changed during validation. Validate again',
      );
    }
    return {
      batchId: id,
      rows,
      valid: rows.filter((row) => row.errors.length === 0).length,
      skipped: rows.filter((row) => row.errors.length > 0).length,
    };
  }

  async commit(shopId: string, id: string) {
    const batch = await this.get(shopId, id);
    if (batch.status === 'committed') return batch.result;
    if (!batch.csvPath || batch.status !== 'validated')
      throw new ConflictException('Validate the batch before committing');
    const csv = await this.storage.read(batch.csvPath);
    const zip = batch.zipPath
      ? await this.storage.read(batch.zipPath)
      : Buffer.alloc(0);
    const images = batch.zipPath ? readZip(zip) : new Map<string, Buffer>();
    return retryWriteConflict(async () => {
      const written: string[] = [];
      try {
        return await this.repository.commit(
          shopId,
          id,
          this.sourceHash(csv, zip),
          async (locked, context) => {
            const imported: {
              row: number;
              productId: string;
              warnings: string[];
            }[] = [];
            const skipped = (locked.validatedRows ?? []).filter(
              (row) => row.errors.length > 0,
            );
            for (const row of locked.validatedRows ?? []) {
              if (row.errors.length) continue;
              const productId = row.productId ?? randomUUID();
              const paths: string[] = [];
              for (const filename of row.images) {
                const bytes = images.get(filename);
                if (!bytes) continue;
                const png = bytes
                  .subarray(0, 8)
                  .equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
                const jpeg =
                  bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
                if (!png && !jpeg)
                  throw new BadRequestException(
                    'Invalid image signature: ' + filename,
                  );
                const path = await this.storage.write({
                  ownerId: shopId,
                  resourceId: productId,
                  visibility: StorageVisibility.Public,
                  extension: png ? 'png' : 'jpg',
                  bytes,
                });
                written.push(path);
                paths.push(path);
              }
              await this.products.importProduct(
                shopId,
                productId,
                row.category,
                {
                  name: row.name,
                  description: row.description,
                  priceMinor: row.priceMinor,
                  prepTimeMinutes: row.prepTimeMinutes,
                  isOutOfStock: row.isOutOfStock,
                },
                paths,
                context,
                Boolean(row.productId),
              );
              imported.push({
                row: row.row,
                productId,
                warnings: row.warnings,
              });
            }
            return { imported, skipped };
          },
        );
      } catch (error) {
        await Promise.all(written.map((path) => this.storage.remove(path)));
        throw error;
      }
    });
  }

  sourceHash(csv: Buffer, zip: Buffer) {
    return createHash('sha256')
      .update(csv)
      .update(Buffer.from([0]))
      .update(zip)
      .digest('hex');
  }
}
