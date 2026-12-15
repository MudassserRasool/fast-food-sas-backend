import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { Category } from './entities/category.entity';
import { CreateCategoryDto } from './dto/create-category.dto';
import { UpdateCategoryDto } from './dto/update-category.dto';

@Injectable()
export class CategoryRepository {
  constructor(private readonly database: DataSource) {}

  list(shopId: string, page: number, limit: number) {
    return this.database.getRepository(Category).findAndCount({
      where: { shopId },
      order: { sortOrder: 'ASC', name: 'ASC' },
      skip: (page - 1) * limit,
      take: limit,
    });
  }

  find(shopId: string, id: string) {
    return this.database.getRepository(Category).findOneBy({ id, shopId });
  }

  create(shopId: string, input: CreateCategoryDto) {
    return this.database.getRepository(Category).save({ ...input, shopId });
  }

  async update(shopId: string, id: string, input: UpdateCategoryDto) {
    await this.database.getRepository(Category).update({ id, shopId }, input);
    return this.find(shopId, id);
  }

  async remove(shopId: string, id: string) {
    await this.database.getRepository(Category).softDelete({ id, shopId });
  }
}
