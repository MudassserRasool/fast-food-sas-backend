import { serializable } from '../../core/database/transaction-context';
import type { TransactionContext } from '../../core/database/transaction-context';
import { Injectable } from '@nestjs/common';
import { PrismaClient, Prisma } from '@prisma/client';
import { ListProductsDto } from './dto/list-products.dto';
import { CreateProductDto } from './dto/create-product.dto';
import { UpdateProductDto } from './dto/update-product.dto';

@Injectable()
export class ProductRepository {
  constructor(private readonly database: PrismaClient) {}

  async list(shopId: string, input: ListProductsDto, publicMenu = false) {
    const { page, limit } = input;
    const sort: Prisma.productsOrderByWithRelationInput =
      input.sort === 'newest'
        ? { createdAt: 'desc' }
        : input.sort === 'price'
          ? { priceMinor: 'asc' }
          : { name: 'asc' };
    const hidden = publicMenu
      ? await this.database.$queryRaw<
          { product_id: string }[]
        >`SELECT product_id FROM inventory_items WHERE shop_id=${shopId}::uuid AND NOT online_enabled`
      : [];
    const where = {
      id: hidden.length
        ? { notIn: hidden.map((p) => p.product_id) }
        : undefined,
      shopId,
      deletedAt: null,
      categories: { deletedAt: null },
      isActive: publicMenu ? true : undefined,
      categoryId: input.categoryId,
      name: input.search
        ? { contains: input.search, mode: 'insensitive' as const }
        : undefined,
    };
    return Promise.all([
      this.database.products.findMany({
        where,
        orderBy: [sort, { id: 'asc' }],
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.database.products.count({ where }),
    ]);
  }

  async importProduct(
    shopId: string,
    id: string,
    input: CreateProductDto,
    paths: string[],
    context: TransactionContext,
    mustExist = false,
  ) {
    const repository = context.manager.products;
    const existing = await repository.findFirst({
      where: { id, shopId, deletedAt: null },
    });
    if (mustExist && !existing)
      throw new Error('Product changed since validation. Validate again');
    const duplicate = await repository.findFirst({
      where: {
        shopId,
        deletedAt: null,
        id: { not: id },
        name: { equals: input.name, mode: 'insensitive' },
      },
    });
    if (duplicate)
      throw new Error('Catalog changed since validation. Validate again');
    if (existing)
      await repository.update({
        where: { id, shopId, deletedAt: null },
        data: input,
      });
    else await repository.create({ data: { ...input, id, shopId } });
    const imageRepository = context.manager.product_images;
    const images = await imageRepository.findMany({
      where: { shopId, productId: id },
    });
    if (images.length + paths.length > 5)
      throw new Error('Imported product would exceed five images');
    let position =
      images.reduce((maximum, image) => Math.max(maximum, image.position), -1) +
      1;
    for (const filePath of paths) {
      await imageRepository.create({
        data: {
          shopId,
          productId: id,
          filePath,
          position,
          isMain: position === 0,
        },
      });
      position++;
    }
    return id;
  }

  importCatalog(shopId: string) {
    return this.database.products.findMany({
      where: { shopId, deletedAt: null },
    });
  }

  find(shopId: string, id: string) {
    return this.database.products.findFirst({
      where: { shopId, id, deletedAt: null },
    });
  }

  create(shopId: string, input: CreateProductDto) {
    return this.database.products.create({ data: { ...input, shopId } });
  }

  async update(shopId: string, id: string, input: UpdateProductDto) {
    await this.database.products.updateMany({
      where: { shopId, id, deletedAt: null },
      data: input,
    });
    return this.find(shopId, id);
  }

  imageList(shopId: string, productIds: string[]) {
    return this.database.product_images.findMany({
      where: { shopId, productId: { in: productIds } },
      orderBy: { position: 'asc' },
    });
  }

  images(shopId: string, productId: string) {
    return this.imageList(shopId, [productId]);
  }

  async addImage(shopId: string, productId: string, filePath: string) {
    return serializable(this.database, async (manager) => {
      await manager.products.findFirstOrThrow({
        where: { id: productId, shopId, deletedAt: null },
      });
      const images = await manager.product_images.findMany({
        where: { shopId, productId },
      });
      if (images.length >= 5) return null;
      const position =
        images.reduce(
          (maximum, image) => Math.max(maximum, image.position),
          -1,
        ) + 1;
      return manager.product_images.create({
        data: {
          shopId,
          productId,
          filePath,
          position,
          isMain: images.length === 0,
        },
      });
    });
  }

  async arrangeImages(
    shopId: string,
    productId: string,
    ids: string[],
    mainId: string,
  ) {
    return serializable(this.database, async (manager) => {
      await manager.products.findFirstOrThrow({
        where: { id: productId, shopId, deletedAt: null },
      });
      const repository = manager.product_images;
      const images = await repository.findMany({
        where: { shopId, productId },
      });
      if (
        images.length !== ids.length ||
        new Set(ids).size !== ids.length ||
        !ids.includes(mainId) ||
        images.some((image) => !ids.includes(image.id))
      )
        return false;
      await repository.updateMany({
        where: { shopId, productId },
        data: { position: { increment: 1000000 }, isMain: false },
      });
      for (const [position, id] of ids.entries()) {
        await repository.update({
          where: { id, shopId, productId },
          data: { position, isMain: id === mainId },
        });
      }
      return true;
    });
  }

  async removeImage(shopId: string, productId: string, imageId: string) {
    return serializable(this.database, async (manager) => {
      await manager.products.findFirstOrThrow({
        where: { id: productId, shopId, deletedAt: null },
      });
      const repository = manager.product_images;
      const image = await repository.findFirst({
        where: { id: imageId, shopId, productId },
      });
      if (!image) return null;
      await repository.delete({ where: { id: imageId, shopId, productId } });
      if (image.isMain) {
        const replacement = await repository.findFirst({
          where: { shopId, productId },
          orderBy: { position: 'asc' },
        });
        if (replacement)
          await repository.update({
            where: { id: replacement.id, shopId, productId },
            data: { isMain: true },
          });
      }
      return image;
    });
  }

  async remove(shopId: string, id: string) {
    await this.database.products.updateMany({
      where: { shopId, id, deletedAt: null },
      data: { deletedAt: new Date() },
    });
  }
}
