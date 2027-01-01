import { BadRequestException } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { StockLedger } from '../inventory/stock-ledger';
import { SupplierService } from './supplier.service';

describe('SupplierService input safeguards', () => {
  const service = new SupplierService({} as PrismaClient, {} as StockLedger);

  it('requires at least one purchase line before opening a transaction', async () => {
    await expect(
      service.createPurchase('shop', 'actor', null, {
        reference: 'cash-1',
        lines: [],
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejects duplicate products in a single purchase', async () => {
    await expect(
      service.createPurchase('shop', 'actor', null, {
        reference: 'cash-1',
        lines: [
          { productId: 'product', quantity: 1, totalMinor: 10 },
          { productId: 'product', quantity: 2, totalMinor: 20 },
        ],
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejects duplicate products in a supplier return', async () => {
    await expect(
      service.createReturn('shop', 'actor', {
        supplierId: 'supplier',
        reason: 'Damaged packaging',
        lines: [
          { productId: 'product', quantity: 1 },
          { productId: 'product', quantity: 2 },
        ],
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});
