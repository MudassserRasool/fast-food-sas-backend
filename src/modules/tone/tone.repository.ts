import { serializable } from '../../core/database/transaction-context';
import { Injectable } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';

@Injectable()
export class ToneRepository {
  constructor(private readonly database: PrismaClient) {}

  list() {
    return this.database.tones.findMany({ orderBy: { name: 'asc' } });
  }

  find(id: string) {
    return this.database.tones.findUnique({ where: { id } });
  }

  create(name: string, filePath: string) {
    return this.database.tones.create({ data: { name, filePath } });
  }

  async rename(id: string, name: string) {
    return this.database.tones.update({ where: { id }, data: { name } });
  }

  async deleteWithReplacement(
    id: string,
    replacementId?: string,
  ): Promise<boolean> {
    return serializable(this.database, async (tx) => {
      if (
        replacementId &&
        (replacementId === id ||
          !(await tx.tones.findUnique({ where: { id: replacementId } })))
      )
        return false;
      const where = { notificationToneId: id };
      if (!replacementId && (await tx.shops.count({ where }))) return false;
      if (replacementId)
        await tx.shops.updateMany({
          where,
          data: { notificationToneId: replacementId },
        });
      await tx.tones.deleteMany({ where: { id } });
      return true;
    });
  }
}
