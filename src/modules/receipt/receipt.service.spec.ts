/* eslint-disable @typescript-eslint/unbound-method */
import { createHash } from 'node:crypto';
import type { DataSource, EntityManager } from 'typeorm';
import {
  StorageService,
  StorageVisibility,
} from '../../core/storage/storage.service';
import { ReceiptPdfAdapter } from './receipt-pdf.adapter';
import { ReceiptService } from './receipt.service';

const shopId = '10000000-0000-4000-8000-000000000001';
const orderId = '20000000-0000-4000-8000-000000000001';
const activeExpiry = new Date(Date.now() + 24 * 60 * 60 * 1000);

function orderData() {
  return {
    orderId,
    shopId,
    orderNumber: 'FS-000001',
    createdAt: new Date('2026-12-16T10:00:00.000Z'),
    customerName: 'Customer',
    customerPhone: '+923001234567',
    address: null,
    subtotalMinor: 1200,
    totalMinor: 1200,
    paymentMethod: 'cod',
    paymentStatus: 'unpaid',
    status: 'pending',
    estimatedMinutes: 15,
    revision: 4,
    shopName: 'Food Shop',
    ownerName: 'Owner',
    shopPhone: null,
    shopAddress: null,
    logo_path: null,
  };
}

function priorReceipt(overrides: Record<string, unknown> = {}) {
  return {
    id: 'receipt-id',
    shop_id: shopId,
    order_id: orderId,
    file_path: 'private/old.pdf',
    share_token_hash: 'stored-hash',
    expires_at: activeExpiry,
    revoked_at: null,
    order_revision: 3,
    generated_at: new Date('2026-12-15T10:00:00.000Z'),
    ...overrides,
  };
}

describe('ReceiptService', () => {
  let database: jest.Mocked<DataSource>;
  let manager: jest.Mocked<EntityManager>;
  let storage: jest.Mocked<StorageService>;
  let pdf: jest.Mocked<ReceiptPdfAdapter>;
  let service: ReceiptService;

  beforeEach(() => {
    manager = { query: jest.fn() } as unknown as jest.Mocked<EntityManager>;
    database = {
      query: jest.fn(),
      transaction: jest.fn(
        async (work: (manager: EntityManager) => Promise<unknown>) =>
          work(manager),
      ),
    } as unknown as jest.Mocked<DataSource>;
    storage = {
      read: jest.fn().mockResolvedValue(Buffer.from('logo')),
      write: jest.fn().mockResolvedValue('private/new.pdf'),
      remove: jest.fn().mockResolvedValue(undefined),
    };
    pdf = {
      generate: jest.fn().mockResolvedValue(Buffer.from('%PDF-1.7')),
    };
    service = new ReceiptService(database, storage, pdf);
  });

  function arrangePublish(prior: object[] = []) {
    manager.query
      .mockResolvedValueOnce([orderData()])
      .mockResolvedValueOnce([
        {
          name: 'Rice',
          quantity: 2,
          unit_price_minor: 600,
          line_total_minor: 1200,
        },
      ])
      .mockResolvedValueOnce(prior)
      .mockResolvedValueOnce([]);
  }

  it('assembles the latest order snapshot, generates a PDF, and stores only a hashed 30-day token', async () => {
    arrangePublish();
    const result = await service.generate(shopId, orderId);
    const data = pdf.generate.mock.calls[0][0];
    expect(data).toMatchObject({
      orderNumber: 'FS-000001',
      customerName: 'Customer',
      totalMinor: 1200,
      revision: 4,
      items: [{ name: 'Rice', quantity: 2, lineTotalMinor: 1200 }],
    });
    expect(storage.write).toHaveBeenCalledWith(
      expect.objectContaining({
        ownerId: shopId,
        resourceId: orderId,
        extension: 'pdf',
        visibility: StorageVisibility.Private,
      }),
    );
    const values = manager.query.mock.calls[3][1] as unknown[];
    const token = result.shareUrl?.split('/').pop();
    expect(token).toBeDefined();
    expect(values[3]).toBe(
      createHash('sha256')
        .update(token ?? '')
        .digest('hex'),
    );
    expect(values[3]).not.toBe(token);
    expect(new Date(values[4] as Date).getTime()).toBeGreaterThan(
      Date.now() + 29 * 24 * 60 * 60 * 1000,
    );
  });

  it('regenerates the PDF at the current order revision and preserves a valid share token and expiry', async () => {
    arrangePublish([priorReceipt()]);
    const result = await service.regenerate(shopId, orderId);
    expect(result.shareUrl).toBeNull();
    expect(result.orderRevision).toBe(4);
    expect(manager.query.mock.calls[3][1]).toEqual([
      'receipt-id',
      shopId,
      'private/new.pdf',
      'stored-hash',
      activeExpiry,
      4,
    ]);
    expect(storage.remove).toHaveBeenCalledWith('private/old.pdf');
  });

  it('reissues a new link when requested and invalidates the prior token hash', async () => {
    arrangePublish([priorReceipt()]);
    const result = await service.reissue(shopId, orderId);
    expect(result.shareUrl).toContain('/api/v1/public/receipts/');
    const values = manager.query.mock.calls[3][1];
    expect(values[3]).not.toBe('stored-hash');
    expect(values[3]).toBe(
      createHash('sha256')
        .update(result.shareUrl!.split('/').pop()!)
        .digest('hex'),
    );
  });

  it('rejects cross-tenant order ids before assembling a document', async () => {
    manager.query.mockResolvedValueOnce([]);
    await expect(service.generate('other-shop', orderId)).rejects.toMatchObject(
      {
        status: 404,
      },
    );
    expect(pdf.generate).not.toHaveBeenCalled();
  });

  it('rejects malformed or expired and revoked public tokens', async () => {
    await expect(service.publicPdf('short')).rejects.toMatchObject({
      status: 404,
    });
    database.query.mockResolvedValueOnce([]);
    await expect(service.publicPdf('A'.repeat(43))).rejects.toMatchObject({
      status: 404,
    });
    expect(database.query).toHaveBeenCalledWith(
      expect.stringContaining('revoked_at IS NULL AND r.expires_at>now()'),
      [createHash('sha256').update('A'.repeat(43)).digest('hex')],
    );
  });

  it('serves a PDF only through the matching valid share hash and revokes explicitly', async () => {
    database.query.mockResolvedValueOnce([
      { file_path: 'private/receipt.pdf', order_number: 'FS-000001' },
    ]);
    await expect(service.publicPdf('A'.repeat(43))).resolves.toEqual({
      bytes: Buffer.from('logo'),
      orderNumber: 'FS-000001',
    });
    database.query.mockResolvedValueOnce([
      priorReceipt({ revoked_at: new Date() }),
    ]);
    await expect(service.revoke(shopId, orderId)).resolves.toMatchObject({
      active: false,
    });
    expect(storage.remove).toHaveBeenCalledWith('private/old.pdf');
  });

  it('returns scoped receipt metadata without private storage or token fields', async () => {
    database.query.mockResolvedValueOnce([
      priorReceipt({ order_number: 'FS-000001' }),
    ]);
    await expect(service.metadata(shopId, orderId)).resolves.toMatchObject({
      orderId,
      orderNumber: 'FS-000001',
      orderRevision: 3,
      active: true,
    });
    expect(database.query.mock.calls[0][1]).toEqual([shopId, orderId]);
    database.query.mockResolvedValueOnce([]);
    await expect(service.metadata(shopId, orderId)).rejects.toMatchObject({
      status: 404,
    });
  });
});
