import AdmZip from 'adm-zip';
import type { TransactionContext } from '../../core/database/transaction-context';
import { parseCsv } from './import-parser';
import { ProductImportService } from './product-import.service';
import { ProductImportRepository } from './product-import.repository';
import { ProductService } from '../product/product.service';
import { StorageService } from '../../core/storage/storage.service';
import { ImportBatch } from './entities/import-batch.entity';
import { IMPORT_COLUMNS } from './import-parser';

describe('ProductImportService', () => {
  let repository: jest.Mocked<ProductImportRepository>;
  let storage: jest.Mocked<StorageService>;
  let products: jest.Mocked<ProductService>;
  let service: ProductImportService;
  let batch: ImportBatch;
  const csv = Buffer.from(
    IMPORT_COLUMNS.join(',') +
      '\n,Burger,Fresh,350,Meals,20,false,missing.png,,,,',
  );
  beforeEach(() => {
    batch = {
      id: 'batch',
      shopId: 'shop',
      status: 'uploaded',
      csvPath: 'private/csv',
      zipPath: null,
      expiresAt: new Date(Date.now() + 60000),
    } as ImportBatch;
    repository = {
      create: jest.fn().mockResolvedValue(batch),
      find: jest.fn().mockResolvedValue(batch),
      setUpload: jest.fn().mockResolvedValue(true),
      saveValidation: jest.fn().mockResolvedValue(true),
      commit: jest.fn(),
    } as unknown as jest.Mocked<ProductImportRepository>;
    storage = {
      read: jest.fn().mockResolvedValue(csv),
      write: jest.fn().mockResolvedValue('private/new'),
      remove: jest.fn(),
    };
    products = {
      importCatalog: jest.fn().mockResolvedValue([]),
      importProduct: jest.fn(),
    } as unknown as jest.Mocked<ProductService>;
    service = new ProductImportService(repository, storage, products);
  });
  it('provides a CSV template and conversion prompt', () => {
    expect(service.template()).toContain('product_id');
    expect(service.prompt()).toContain('UTF-8');
  });
  it('creates a shop-owned batch', async () => {
    expect(await service.create('shop')).toBe(batch);
  });
  it('rejects an unknown batch', async () => {
    repository.find.mockResolvedValue(null);
    await expect(service.get('shop', 'batch')).rejects.toThrow();
  });
  it('rejects an expired batch', async () => {
    batch.expiresAt = new Date(0);
    await expect(service.get('shop', 'batch')).rejects.toThrow();
  });
  it('uploads a CSV and removes the replaced source file', async () => {
    await service.upload('shop', 'batch', 'csv', csv);
    expect(storage.remove.mock.calls).toContainEqual(['private/csv']);
  });
  it('cleans up an upload when its database update fails', async () => {
    repository.setUpload.mockResolvedValue(false);
    await expect(service.upload('shop', 'batch', 'csv', csv)).rejects.toThrow();
    expect(storage.remove.mock.calls).toContainEqual(['private/new']);
  });
  it('refuses uploads after commit', async () => {
    batch.status = 'committed';
    await expect(service.upload('shop', 'batch', 'csv', csv)).rejects.toThrow();
  });
  it('reports missing images as warnings', async () => {
    const result = await service.validate('shop', 'batch');
    expect(result.rows[0].warnings).toEqual(['Missing image: missing.png']);
    expect(result.valid).toBe(1);
  });
  it('reports invalid image signatures during validation', async () => {
    const zip = new AdmZip();
    zip.addFile('missing.png', Buffer.from('not a PNG image'));
    batch.zipPath = 'private/zip';
    storage.read.mockImplementation((path) =>
      Promise.resolve(path === 'private/zip' ? zip.toBuffer() : csv),
    );

    const result = await service.validate('shop', 'batch');

    expect(result.rows[0].errors).toContain(
      'Invalid image signature: missing.png',
    );
    expect(result.valid).toBe(0);
    expect(result.skipped).toBe(1);
  });
  it('requires a CSV before validation', async () => {
    batch.csvPath = null;
    await expect(service.validate('shop', 'batch')).rejects.toThrow();
  });
  it('rejects an upload change during validation', async () => {
    repository.saveValidation.mockResolvedValue(false);
    await expect(service.validate('shop', 'batch')).rejects.toThrow();
  });
  it('reports existing product-name conflicts', async () => {
    products.importCatalog.mockResolvedValue([
      { id: 'other', name: 'Burger' },
    ] as never);
    const result = await service.validate('shop', 'batch');
    expect(result.skipped).toBe(1);
  });
  it('requires validation before committing', async () => {
    await expect(service.commit('shop', 'batch')).rejects.toThrow();
  });
  it('replays the result of a committed batch', async () => {
    batch.status = 'committed';
    batch.result = { imported: [] };
    await expect(service.commit('shop', 'batch')).resolves.toEqual(
      batch.result,
    );
  });

  it('commits stored eligible rows and reports skipped rows', async () => {
    batch.status = 'validated';
    batch.validatedRows = parseCsv(csv);
    repository.commit.mockImplementation(async (_shop, _id, _hash, execute) =>
      execute(batch, {} as TransactionContext),
    );
    const result = await service.commit('shop', 'batch');
    expect(result).toMatchObject({
      imported: [{ row: 2, warnings: [] }],
      skipped: [],
    });
    expect(products.importProduct.mock.calls).toHaveLength(1);
  });
  it('uploads and validates a ZIP', async () => {
    const zip = new AdmZip();
    zip.addFile(
      'burger.png',
      Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0]),
    );
    await service.upload('shop', 'batch', 'zip', zip.toBuffer());
    batch.zipPath = 'private/zip';
    storage.read.mockImplementation((path) =>
      Promise.resolve(path === 'private/zip' ? zip.toBuffer() : csv),
    );
    await expect(service.validate('shop', 'batch')).resolves.toHaveProperty(
      'valid',
      1,
    );
  });
  it('removes newly written images when catalog commit fails', async () => {
    const zip = new AdmZip();
    zip.addFile(
      'missing.png',
      Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0]),
    );
    batch.status = 'validated';
    batch.zipPath = 'private/zip';
    batch.validatedRows = parseCsv(csv);
    storage.read.mockImplementation((path) =>
      Promise.resolve(path === 'private/zip' ? zip.toBuffer() : csv),
    );
    repository.commit.mockImplementation(async (_shop, _id, _hash, execute) =>
      execute(batch, {} as TransactionContext),
    );
    products.importProduct.mockRejectedValue(new Error('rollback'));
    await expect(service.commit('shop', 'batch')).rejects.toThrow('rollback');
    expect(storage.remove.mock.calls).toContainEqual(['private/new']);
  });

  it('flags unknown and repeated product IDs', async () => {
    const row =
      '10000000-0000-4000-8000-000000000001,Burger,Fresh,350,Meals,20,false,,,,,';
    storage.read.mockResolvedValue(
      Buffer.from(IMPORT_COLUMNS.join(',') + '\n' + row + '\n' + row),
    );
    const result = await service.validate('shop', 'batch');
    expect(result.rows[0].errors).toContain(
      'Product ID does not belong to an active product in this shop',
    );
    expect(result.rows[1].errors).toContain('Duplicate product ID in CSV');
  });
  it('rejects validation after a batch is committed', async () => {
    batch.status = 'committed';
    await expect(service.validate('shop', 'batch')).rejects.toThrow();
  });
  it('skips error rows when committing', async () => {
    batch.status = 'validated';
    batch.validatedRows = parseCsv(csv);
    batch.validatedRows[0].errors.push('Invalid price');
    repository.commit.mockImplementation(async (_shop, _id, _hash, execute) =>
      execute(batch, {} as TransactionContext),
    );
    await expect(service.commit('shop', 'batch')).resolves.toMatchObject({
      imported: [],
      skipped: [{ row: 2 }],
    });
    expect(products.importProduct.mock.calls).toHaveLength(0);
  });
  it('produces stable source fingerprints', () => {
    expect(service.sourceHash(csv, Buffer.alloc(0))).toBe(
      service.sourceHash(csv, Buffer.alloc(0)),
    );
  });
});
