import type { TransactionContext } from '../../core/database/transaction-context';
import { Injectable } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { CreateCategoryDto } from './dto/create-category.dto';
import { UpdateCategoryDto } from './dto/update-category.dto';

@Injectable()
export class CategoryRepository {
  constructor(private readonly database: PrismaClient) {}

  async importCategory(
    shopId: string,
    name: string,
    context: TransactionContext,
  ) {
    const categories = context.manager.categories;
    return (
      (await categories.findFirst({
        where: {
          shopId,
          deletedAt: null,
          name: { equals: name, mode: 'insensitive' },
        },
      })) ?? categories.create({ data: { shopId, name } })
    );
  }

  list(shopId: string, page: number, limit: number) {
    const where = { shopId, deletedAt: null };
    return Promise.all([
      this.database.categories.findMany({
        where,
        orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.database.categories.count({ where }),
    ]);
  }

  find(shopId: string, id: string) {
    return this.database.categories.findFirst({
      where: { shopId, id, deletedAt: null },
    });
  }

  namesByIds(shopId: string, ids: string[]) {
    return this.database.categories.findMany({
      where: { shopId, id: { in: ids }, deletedAt: null },
      select: { id: true, name: true },
    });
  }

  create(shopId: string, input: CreateCategoryDto) {
    return this.database.categories.create({ data: { ...input, shopId } });
  }

  async update(shopId: string, id: string, input: UpdateCategoryDto) {
    await this.database.categories.updateMany({
      where: { shopId, id, deletedAt: null },
      data: input,
    });
    return this.find(shopId, id);
  }

  async remove(shopId: string, id: string) {
    await this.database.categories.updateMany({
      where: { shopId, id, deletedAt: null },
      data: { deletedAt: new Date() },
    });
  }
}
