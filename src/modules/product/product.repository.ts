import type { TransactionContext } from '../../core/database/transaction-context';
import { ProductImage } from './entities/product-image.entity';
import { Injectable } from '@nestjs/common';
import { DataSource, In } from 'typeorm';
import { Product } from './entities/product.entity';
import { Category } from '../category/entities/category.entity';
import { ListProductsDto } from './dto/list-products.dto';
import { CreateProductDto } from './dto/create-product.dto';
import { UpdateProductDto } from './dto/update-product.dto';

@Injectable()
export class ProductRepository {
  constructor(private readonly database: DataSource) {}

  async list(shopId: string, input: ListProductsDto, publicMenu = false) {
    const query = this.database
      .getRepository(Product)
      .createQueryBuilder('product')
      .innerJoin(
        Category,
        'category',
        'category.id = product.category_id AND category.shop_id = product.shop_id AND category.deleted_at IS NULL',
      )
      .where('product.shop_id = :shopId', { shopId });
    if (publicMenu) query.andWhere('product.is_active = true');
    if (input.categoryId)
      query.andWhere('product.category_id = :categoryId', {
        categoryId: input.categoryId,
      });
    if (input.search)
      query.andWhere('product.name ILIKE :search', {
        search: '%' + input.search + '%',
      });
    const sort = {
      name: 'product.name',
      price: 'product.price_minor',
      newest: 'product.created_at',
    }[input.sort];
    const [products, total] = await query
      .orderBy(sort, input.sort === 'newest' ? 'DESC' : 'ASC')
      .addOrderBy('product.id', 'ASC')
      .skip((input.page - 1) * input.limit)
      .take(input.limit)
      .getManyAndCount();
    const categoryIds = [
      ...new Set(products.map((product) => product.categoryId)),
    ];
    const categories = categoryIds.length
      ? await this.database.getRepository(Category).findBy({
          shopId,
          id: In(categoryIds),
        })
      : [];
    const names = new Map(
      categories.map((category) => [category.id, category.name]),
    );
    return [
      products.map((product) => ({
        ...product,
        categoryName: names.get(product.categoryId) ?? null,
      })),
      total,
    ] as const;
  }

  async importProduct(
    shopId: string,
    id: string,
    input: CreateProductDto,
    paths: string[],
    context: TransactionContext,
    mustExist = false,
  ) {
    const repository = context.manager.getRepository(Product);
    const existing = await repository.findOneBy({ id, shopId });
    if (mustExist && !existing)
      throw new Error('Product changed since validation. Validate again');
    const duplicate = await repository
      .createQueryBuilder('product')
      .where(
        'product.shop_id = :shopId AND lower(product.name) = lower(:name) AND product.id <> :id',
        { shopId, name: input.name, id },
      )
      .getOne();
    if (duplicate)
      throw new Error('Catalog changed since validation. Validate again');
    if (existing) await repository.update({ id, shopId }, input);
    else await repository.insert({ ...input, id, shopId });
    const imageRepository = context.manager.getRepository(ProductImage);
    const images = await imageRepository.find({
      where: { shopId, productId: id },
    });
    if (images.length + paths.length > 5)
      throw new Error('Imported product would exceed five images');
    let position =
      images.reduce((maximum, image) => Math.max(maximum, image.position), -1) +
      1;
    for (const filePath of paths) {
      await imageRepository.insert({
        shopId,
        productId: id,
        filePath,
        position,
        isMain: position === 0,
      });
      position++;
    }
    return id;
  }

  importCatalog(shopId: string) {
    return this.database.getRepository(Product).find({ where: { shopId } });
  }

  find(shopId: string, id: string) {
    return this.database.getRepository(Product).findOneBy({ id, shopId });
  }

  create(shopId: string, input: CreateProductDto) {
    return this.database.getRepository(Product).save({ ...input, shopId });
  }

  async update(shopId: string, id: string, input: UpdateProductDto) {
    await this.database.getRepository(Product).update({ id, shopId }, input);
    return this.find(shopId, id);
  }

  imageList(shopId: string, productIds: string[]) {
    if (!productIds.length) return Promise.resolve([]);
    return this.database.getRepository(ProductImage).find({
      where: { shopId, productId: In(productIds) },
      order: { position: 'ASC' },
    });
  }

  images(shopId: string, productId: string) {
    return this.database
      .getRepository(ProductImage)
      .find({ where: { shopId, productId }, order: { position: 'ASC' } });
  }

  async addImage(shopId: string, productId: string, filePath: string) {
    return this.database.transaction(async (manager) => {
      await manager.getRepository(Product).findOneOrFail({
        where: { id: productId, shopId },
        lock: { mode: 'pessimistic_write' },
      });
      const images = await manager
        .getRepository(ProductImage)
        .find({ where: { shopId, productId } });
      if (images.length >= 5) return null;
      const position =
        images.reduce(
          (maximum, image) => Math.max(maximum, image.position),
          -1,
        ) + 1;
      return manager.getRepository(ProductImage).save({
        shopId,
        productId,
        filePath,
        position,
        isMain: images.length === 0,
      });
    });
  }

  async arrangeImages(
    shopId: string,
    productId: string,
    ids: string[],
    mainId: string,
  ) {
    return this.database.transaction(async (manager) => {
      await manager.getRepository(Product).findOneOrFail({
        where: { id: productId, shopId },
        lock: { mode: 'pessimistic_write' },
      });
      const repository = manager.getRepository(ProductImage);
      const images = await repository.find({ where: { shopId, productId } });
      if (
        images.length !== ids.length ||
        new Set(ids).size !== ids.length ||
        !ids.includes(mainId) ||
        images.some((image) => !ids.includes(image.id))
      )
        return false;
      await manager.query(
        'UPDATE product_images SET position = position + 1000000, is_main = false WHERE shop_id = $1 AND product_id = $2',
        [shopId, productId],
      );
      for (const [position, id] of ids.entries()) {
        await repository.update(
          { id, shopId, productId },
          { position, isMain: id === mainId },
        );
      }
      return true;
    });
  }

  async removeImage(shopId: string, productId: string, imageId: string) {
    return this.database.transaction(async (manager) => {
      await manager.getRepository(Product).findOneOrFail({
        where: { id: productId, shopId },
        lock: { mode: 'pessimistic_write' },
      });
      const repository = manager.getRepository(ProductImage);
      const image = await repository.findOneBy({
        id: imageId,
        shopId,
        productId,
      });
      if (!image) return null;
      await repository.delete({ id: imageId, shopId, productId });
      if (image.isMain) {
        const replacement = await repository.findOne({
          where: { shopId, productId },
          order: { position: 'ASC' },
        });
        if (replacement)
          await repository.update(
            { id: replacement.id, shopId, productId },
            { isMain: true },
          );
      }
      return image;
    });
  }

  async remove(shopId: string, id: string) {
    await this.database.getRepository(Product).softDelete({ id, shopId });
  }
}
