/* eslint-disable @typescript-eslint/unbound-method */
import { createHash } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import {
  StorageService,
  StorageVisibility,
} from '../../core/storage/storage.service';
import { ReceiptPdfAdapter } from './receipt-pdf.adapter';
import { ReceiptService } from './receipt.service';

const shopId = '10000000-0000-4000-8000-000000000001';
const orderId = '20000000-0000-4000-8000-000000000001';
const activeExpiry = new Date(Date.now() + 24 * 60 * 60 * 1000);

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
  const order = jest.fn(),
    receipt = jest.fn(),
    upsert = jest.fn<unknown, [unknown]>(),
    revoke = jest.fn();
  let storage: jest.Mocked<StorageService>;
  let pdf: jest.Mocked<ReceiptPdfAdapter>;
  let service: ReceiptService;

  beforeEach(() => {
    jest.clearAllMocks();
    const manager = {
      orders: { findFirst: order },
      receipts: { findFirst: receipt, upsert, updateManyAndReturn: revoke },
    };
    const database = {
      ...manager,
      $transaction: (work: (tx: typeof manager) => unknown) => work(manager),
    } as unknown as PrismaClient;
    storage = {
      read: jest.fn().mockResolvedValue(Buffer.from('logo')),
      write: jest.fn().mockResolvedValue('private/new.pdf'),
      remove: jest.fn().mockResolvedValue(undefined),
    };
    pdf = {
      generate: jest.fn().mockResolvedValue(Buffer.from('%PDF-1.7')),
    };
    service = new ReceiptService(database, storage, pdf, {
      lines: jest.fn().mockResolvedValue([{ productId: 'rice', unit: 'g' }]),
    } as never);
  });

  function arrangePublish(prior: object[] = []) {
    order.mockResolvedValueOnce({
      order_number: 'FS-000001',
      customer_name: 'Customer',
      total_minor: 1200,
      revision: 4,
      shops: { name: 'Food Shop' },
      order_items: [
        {
          product_id: 'rice',
          name: 'Rice',
          quantity: 2,
          unit_price_minor: 600,
          line_total_minor: 1200,
        },
      ],
    });
    receipt.mockResolvedValueOnce(prior[0] ?? null);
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
      items: [{ name: 'Rice', unit: 'g', quantity: 2, lineTotalMinor: 1200 }],
    });
    expect(storage.write).toHaveBeenCalledWith(
      expect.objectContaining({
        ownerId: shopId,
        resourceId: orderId,
        extension: 'pdf',
        visibility: StorageVisibility.Private,
      }),
    );
    const values = (
      upsert.mock.calls[0][0] as {
        create: { share_token_hash: string; expires_at: Date };
      }
    ).create;
    const token = result.shareUrl?.split('/').pop();
    expect(token).toBeDefined();
    expect(values.share_token_hash).toBe(
      createHash('sha256')
        .update(token ?? '')
        .digest('hex'),
    );
    expect(values.share_token_hash).not.toBe(token);
    expect(new Date(values.expires_at).getTime()).toBeGreaterThan(
      Date.now() + 29 * 24 * 60 * 60 * 1000,
    );
  });

  it('regenerates the PDF at the current order revision and preserves a valid share token and expiry', async () => {
    arrangePublish([priorReceipt()]);
    const result = await service.regenerate(shopId, orderId);
    expect(result.shareUrl).toBeNull();
    expect(result.orderRevision).toBe(4);
    expect(upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { order_id: orderId },
        update: expect.objectContaining({
          file_path: 'private/new.pdf',
          share_token_hash: 'stored-hash',
          expires_at: activeExpiry,
          order_revision: 4,
        }) as unknown,
      }),
    );
    expect(storage.remove).toHaveBeenCalledWith('private/old.pdf');
  });

  it('reissues a new link when requested and invalidates the prior token hash', async () => {
    arrangePublish([priorReceipt()]);
    const result = await service.reissue(shopId, orderId);
    expect(result.shareUrl).toContain('/api/v1/public/receipts/');
    const values = (
      upsert.mock.calls[0][0] as {
        create: { share_token_hash: string; expires_at: Date };
      }
    ).create;
    expect(values.share_token_hash).not.toBe('stored-hash');
    expect(values.share_token_hash).toBe(
      createHash('sha256')
        .update(result.shareUrl!.split('/').pop()!)
        .digest('hex'),
    );
  });

  it('rejects cross-tenant order ids before assembling a document', async () => {
    order.mockResolvedValueOnce(null);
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
    receipt.mockResolvedValueOnce(null);
    await expect(service.publicPdf('A'.repeat(43))).rejects.toMatchObject({
      status: 404,
    });
    expect(receipt).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          revoked_at: null,
          expires_at: { gt: expect.any(Date) as unknown },
          share_token_hash: createHash('sha256')
            .update('A'.repeat(43))
            .digest('hex'),
        },
      }),
    );
  });

  it('serves a PDF only through the matching valid share hash and revokes explicitly', async () => {
    receipt.mockResolvedValueOnce({
      file_path: 'private/receipt.pdf',
      orders: { order_number: 'FS-000001' },
    });
    await expect(service.publicPdf('A'.repeat(43))).resolves.toEqual({
      bytes: Buffer.from('logo'),
      orderNumber: 'FS-000001',
    });
    revoke.mockResolvedValueOnce([priorReceipt({ revoked_at: new Date() })]);
    await expect(service.revoke(shopId, orderId)).resolves.toMatchObject({
      active: false,
    });
    expect(storage.remove).toHaveBeenCalledWith('private/old.pdf');
  });

  it('returns scoped receipt metadata without private storage or token fields', async () => {
    receipt.mockResolvedValueOnce(
      priorReceipt({ orders: { order_number: 'FS-000001' } }),
    );
    await expect(service.metadata(shopId, orderId)).resolves.toMatchObject({
      orderId,
      orderNumber: 'FS-000001',
      orderRevision: 3,
      active: true,
    });
    expect(receipt).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { shop_id: shopId, order_id: orderId },
      }),
    );
    receipt.mockResolvedValueOnce(null);
    await expect(service.metadata(shopId, orderId)).rejects.toMatchObject({
      status: 404,
    });
  });
});
