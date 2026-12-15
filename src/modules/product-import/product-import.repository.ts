import type { TransactionContext } from '../../core/database/transaction-context';
import { ConflictException } from '@nestjs/common';
import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { ImportBatch } from './entities/import-batch.entity';
import type { ImportRow } from './import-parser';

@Injectable()
export class ProductImportRepository {
  constructor(private readonly database: DataSource) {}

  async commit(
    shopId: string,
    id: string,
    sourceHash: string,
    execute: (
      batch: ImportBatch,
      context: TransactionContext,
    ) => Promise<Record<string, unknown>>,
  ) {
    return this.database.transaction(async (manager) => {
      await manager.query('SELECT id FROM shops WHERE id = $1 FOR UPDATE', [
        shopId,
      ]);
      const repository = manager.getRepository(ImportBatch);
      const batch = await repository.findOneOrFail({
        where: { id, shopId },
        lock: { mode: 'pessimistic_write' },
      });
      if (batch.status === 'committed') return batch.result;
      if (
        batch.expiresAt <= new Date() ||
        batch.status !== 'validated' ||
        batch.sourceHash !== sourceHash
      ) {
        throw new ConflictException(
          'Import changed or expired. Validate again',
        );
      }
      const result = await execute(batch, { manager });
      await repository.save({
        ...batch,
        status: 'committed',
        committedAt: new Date(),
        result,
      });
      return result;
    });
  }

  create(shopId: string) {
    return this.database.getRepository(ImportBatch).save({ shopId });
  }

  find(shopId: string, id: string) {
    return this.database.getRepository(ImportBatch).findOneBy({ id, shopId });
  }

  async setUpload(
    shopId: string,
    id: string,
    kind: 'csv' | 'zip',
    path: string,
  ) {
    const result = await this.database
      .getRepository(ImportBatch)
      .createQueryBuilder()
      .update()
      .set({
        ...(kind === 'csv' ? { csvPath: path } : { zipPath: path }),
        sourceHash: null,
        validationReport: null,
        validatedRows: null,
        status: 'uploaded',
      })
      .where(
        'id = :id AND shop_id = :shopId AND status <> :committed AND expires_at > now()',
        { id, shopId, committed: 'committed' },
      )
      .execute();
    return result.affected === 1;
  }

  async saveValidation(
    shopId: string,
    id: string,
    sourceHash: string,
    rows: ImportRow[],
    csvPath: string,
    zipPath: string | null,
  ) {
    const result = await this.database
      .getRepository(ImportBatch)
      .createQueryBuilder()
      .update()
      .set({
        sourceHash,
        validatedRows: rows,
        validationReport: rows,
        status: 'validated',
      })
      .where(
        'id = :id AND shop_id = :shopId AND csv_path = :csvPath AND zip_path IS NOT DISTINCT FROM :zipPath AND status <> :committed AND expires_at > now()',
        { id, shopId, csvPath, zipPath, committed: 'committed' },
      )
      .execute();
    return result.affected === 1;
  }
}
