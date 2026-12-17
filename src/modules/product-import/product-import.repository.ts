import type { TransactionContext } from '../../core/database/transaction-context';
import { ConflictException } from '@nestjs/common';
import { Injectable } from '@nestjs/common';
import { PrismaClient, Prisma } from '@prisma/client';
import { ImportBatch } from './entities/import-batch.entity';
import type { ImportRow } from './import-parser';

@Injectable()
export class ProductImportRepository {
  constructor(private readonly database: PrismaClient) {}

  async commit(
    shopId: string,
    id: string,
    sourceHash: string,
    execute: (
      batch: ImportBatch,
      context: TransactionContext,
    ) => Promise<Record<string, unknown>>,
  ) {
    return this.database.$transaction(
      async (manager) => {
        const batch = (await manager.import_batches.findFirstOrThrow({
          where: { shopId, id },
        })) as ImportBatch;
        if (batch.status === 'committed') return batch.result;
        if (
          batch.expiresAt <= new Date() ||
          batch.status !== 'validated' ||
          batch.sourceHash !== sourceHash
        )
          throw new ConflictException(
            'Import changed or expired. Validate again',
          );
        const result = await execute(batch, { manager });
        await manager.import_batches.update({
          where: { id, shopId },
          data: {
            status: 'committed',
            committedAt: new Date(),
            result: result as Prisma.InputJsonObject,
          },
        });
        return result;
      },
      { isolationLevel: 'Serializable', timeout: 120000 },
    );
  }

  create(shopId: string) {
    return this.database.import_batches.create({
      data: { shopId },
    }) as Promise<ImportBatch>;
  }

  find(shopId: string, id: string) {
    return this.database.import_batches.findFirst({
      where: { id, shopId },
    }) as Promise<ImportBatch | null>;
  }

  async setUpload(
    shopId: string,
    id: string,
    kind: 'csv' | 'zip',
    path: string,
  ) {
    const result = await this.database.import_batches.updateMany({
      where: {
        id,
        shopId,
        status: { not: 'committed' },
        expiresAt: { gt: new Date() },
      },
      data: {
        ...(kind === 'csv' ? { csvPath: path } : { zipPath: path }),
        sourceHash: null,
        validationReport: Prisma.DbNull,
        validatedRows: Prisma.DbNull,
        status: 'uploaded',
      },
    });
    return result.count === 1;
  }

  async saveValidation(
    shopId: string,
    id: string,
    sourceHash: string,
    rows: ImportRow[],
    csvPath: string,
    zipPath: string | null,
  ) {
    const report = rows.map((row) => ({ ...row }));
    const result = await this.database.import_batches.updateMany({
      where: {
        id,
        shopId,
        csvPath,
        zipPath,
        status: { not: 'committed' },
        expiresAt: { gt: new Date() },
      },
      data: {
        sourceHash,
        validatedRows: report,
        validationReport: report,
        status: 'validated',
      },
    });
    return result.count === 1;
  }
}
