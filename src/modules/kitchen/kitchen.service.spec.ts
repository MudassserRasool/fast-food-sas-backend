import { BadRequestException } from '@nestjs/common';
import type { PrismaClient } from '@prisma/client';
import { KitchenService } from './kitchen.service';
import type { CreateBillSplitsDto } from './dto/kitchen.dto';

describe('KitchenService bill split and payment policy', () => {
  const queryRaw = jest.fn();
  const service = new KitchenService(
    { $queryRaw: queryRaw } as unknown as PrismaClient,
    { publish: jest.fn() } as never,
    {} as never,
    {} as never,
    {} as never,
  );
  const calculateSplit = (
    input: CreateBillSplitsDto,
    items: Array<Record<string, unknown>>,
    totalMinor: number,
  ) =>
    (
      service as unknown as {
        calculateSplit: (
          input: CreateBillSplitsDto,
          items: Array<Record<string, unknown>>,
          totalMinor: number,
        ) => Array<{
          label: string;
          totalMinor: number;
          items: Array<{
            billItemId: string;
            quantity: number;
            allocatedMinor: number;
          }>;
        }>;
      }
    ).calculateSplit(input, items, totalMinor);

  beforeEach(() => queryRaw.mockReset());

  it('distributes equal shares so the final paisa is accounted for', () => {
    const shares = calculateSplit(
      {
        method: 'equal',
        shares: [
          { label: 'A', amountMinor: 0 },
          { label: 'B', amountMinor: 0 },
          { label: 'C', amountMinor: 0 },
        ],
      },
      [],
      101,
    );
    expect(shares.map((share) => share.totalMinor)).toEqual([34, 34, 33]);
    expect(shares.reduce((sum, share) => sum + share.totalMinor, 0)).toBe(101);
  });

  it('rejects custom shares that do not reconcile to the bill total', () => {
    expect(() =>
      calculateSplit(
        {
          method: 'custom',
          shares: [
            { label: 'A', amountMinor: 400 },
            { label: 'B', amountMinor: 599 },
          ],
        },
        [],
        1000,
      ),
    ).toThrow(BadRequestException);
  });

  it('allocates shared item portions and cents exactly once', () => {
    const shares = calculateSplit(
      {
        method: 'by_item',
        shares: [
          {
            label: 'A',
            amountMinor: 0,
            items: [{ billItemId: 'item-1', quantity: 0.75 }],
          },
          {
            label: 'B',
            amountMinor: 0,
            items: [{ billItemId: 'item-1', quantity: 1.25 }],
          },
        ],
      },
      [{ id: 'item-1', quantity: 2, lineTotalMinor: 1000 }],
      999,
    );
    expect(shares.map((share) => share.totalMinor)).toEqual([375, 624]);
    expect(shares.reduce((sum, share) => sum + share.totalMinor, 0)).toBe(999);
  });

  it('resolves partial advance amounts with integer half-up rounding', async () => {
    queryRaw.mockResolvedValue([
      { timing: 'partial_advance', advance_percent: 20 },
    ]);
    await expect(
      service.paymentRequirement('shop', 'pos', 1003),
    ).resolves.toEqual({
      timing: 'partial_advance',
      advancePercent: 20,
      requiredAdvanceMinor: 201,
    });
  });
});
