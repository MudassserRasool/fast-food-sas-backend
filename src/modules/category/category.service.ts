import type { TransactionContext } from '../../core/database/transaction-context';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { CategoryRepository } from './category.repository';
import { CreateCategoryDto } from './dto/create-category.dto';
import { UpdateCategoryDto } from './dto/update-category.dto';

@Injectable()
export class CategoryService {
  constructor(private readonly repository: CategoryRepository) {}

  importCategory(shopId: string, name: string, context: TransactionContext) {
    return this.repository.importCategory(shopId, name, context);
  }

  async list(shopId: string, page: number, limit: number) {
    const [data, total] = await this.repository.list(shopId, page, limit);
    return { data, meta: { page, limit, total } };
  }

  async get(shopId: string, id: string) {
    const category = await this.repository.find(shopId, id);
    if (!category) throw new NotFoundException('Category not found');
    return category;
  }

  namesByIds(shopId: string, ids: string[]) {
    return this.repository.namesByIds(shopId, ids);
  }

  create(shopId: string, input: CreateCategoryDto) {
    if (!input.name.trim())
      throw new BadRequestException('Category name is required');
    return this.repository.create(shopId, {
      ...input,
      name: input.name.trim(),
    });
  }

  async update(shopId: string, id: string, input: UpdateCategoryDto) {
    await this.get(shopId, id);
    if (input.name !== undefined && !input.name.trim())
      throw new BadRequestException('Category name is required');
    return this.repository.update(shopId, id, {
      ...input,
      ...(input.name === undefined ? {} : { name: input.name.trim() }),
    });
  }

  async remove(shopId: string, id: string) {
    await this.get(shopId, id);
    try {
      await this.repository.remove(shopId, id);
    } catch (error) {
      if ((error as { code?: string }).code === '23514')
        throw new ConflictException(
          'Move active products before deleting this category',
        );
      throw error;
    }
    return { deleted: true };
  }
}
