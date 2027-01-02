import { OnlineStock } from '../inventory/online-stock';
import type { TransactionContext } from '../../core/database/transaction-context';
import {
  StorageService,
  StorageVisibility,
} from '../../core/storage/storage.service';
import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { ProductRepository } from './product.repository';
import { CategoryService } from '../category/category.service';
import { ShopService } from '../shop/shop.service';
import { ListProductsDto } from './dto/list-products.dto';
import { CreateProductDto } from './dto/create-product.dto';
import { UpdateProductDto } from './dto/update-product.dto';
import { PublicShopState } from '../../common/constants/shop-state';
import { ShopFeatureService } from '../shop-feature/shop-feature.service';
import { ComboResolver } from './combo-resolver.service';

@Injectable()
export class ProductService {
  constructor(
    private readonly repository: ProductRepository,
    private readonly categories: CategoryService,
    private readonly shops: ShopService,
    private readonly storage: StorageService,
    @Optional() private readonly shopFeatures?: ShopFeatureService,
    @Optional() private readonly stock?: OnlineStock,
    @Optional() private readonly combos?: ComboResolver,
  ) {}

  async importProduct(
    shopId: string,
    id: string,
    categoryName: string,
    input: Omit<CreateProductDto, 'categoryId'>,
    paths: string[],
    context: TransactionContext,
    mustExist = false,
  ) {
    const category = await this.categories.importCategory(
      shopId,
      categoryName,
      context,
    );
    return this.repository.importProduct(
      shopId,
      id,
      { ...input, categoryId: category.id },
      paths,
      context,
      mustExist,
    );
  }

  importCatalog(shopId: string) {
    return this.repository.importCatalog(shopId);
  }

  async get(shopId: string, id: string) {
    const product = await this.repository.find(shopId, id);
    if (!product) throw new NotFoundException('Product not found');
    return { ...product, images: await this.repository.images(shopId, id) };
  }

  async list(shopId: string, input: ListProductsDto, publicMenu = false) {
    const [data, total] = await this.repository.list(shopId, input, publicMenu);
    const images = await this.repository.imageList(
      shopId,
      data.map((product) => product.id),
    );
    return {
      data: data.map((product) => ({
        ...product,
        images: images
          .filter((image) => image.productId === product.id)
          .map(({ id, position, isMain }) => ({ id, position, isMain })),
      })),
      meta: { page: input.page, limit: input.limit, total },
    };
  }

  async publicMenu(slug: string, input: ListProductsDto) {
    const shop = await this.shops.publicBySlug(slug);
    if (
      this.shopFeatures &&
      !(await this.shopFeatures.isEnabled(shop.id, 'onlineOrders'))
    )
      throw new ForbiddenException(
        'Online ordering is not enabled for this shop',
      );
    if (
      ![PublicShopState.Open, PublicShopState.BlockCheckout].includes(
        shop.state,
      )
    ) {
      throw new ForbiddenException('This menu is currently unavailable');
    }
    const result = await this.list(shop.id, input, true);
    const categories = await this.categories.namesByIds(shop.id, [
      ...new Set(result.data.map((product) => product.categoryId)),
    ]);
    const categoryNames = new Map(
      categories.map((category) => [category.id, category.name]),
    );
    const images = await this.repository.imageList(
      shop.id,
      result.data.map((product) => product.id),
    );
    const config = await this.stock?.config(
      shop.id,
      result.data.map((p) => p.id),
    );
    const combos = await this.combos?.publicCatalog(
      shop.id,
      result.data.map((product) => product.id),
    );
    return {
      ...result,
      data: result.data.map((product) => {
        const item = config?.get(product.id);
        return {
          ...product,
          ...(combos?.has(product.id)
            ? { combo: combos.get(product.id) }
            : {}),
          unit: item?.unit ?? 'piece',
          minimum: item?.minimum ?? 1,
          quickQuantities: item?.quickQuantities ?? [],
          available: item?.available ?? null,
          isOutOfStock:
            product.isOutOfStock ||
            (!!item &&
              (item.isPaused ||
                (item.available !== null && item.available < item.minimum))) ||
            (combos?.has(product.id) && !combos.get(product.id)?.available),
          categoryName: categoryNames.get(product.categoryId) ?? '',
          images: images
            .filter((image) => image.productId === product.id)
            .map((image) => ({
              id: image.id,
              position: image.position,
              isMain: image.isMain,
              url:
                '/api/v1/menu/' +
                encodeURIComponent(slug) +
                '/products/' +
                product.id +
                '/images/' +
                image.id,
            })),
        };
      }),
    };
  }

  async create(shopId: string, input: CreateProductDto) {
    await this.categories.get(shopId, input.categoryId);
    if (!input.name.trim())
      throw new BadRequestException('Product name is required');
    return this.repository.create(shopId, {
      ...input,
      name: input.name.trim(),
    });
  }

  async update(shopId: string, id: string, input: UpdateProductDto) {
    await this.get(shopId, id);
    if (input.categoryId) await this.categories.get(shopId, input.categoryId);
    if (input.name !== undefined && !input.name.trim())
      throw new BadRequestException('Product name is required');
    return this.repository.update(shopId, id, input);
  }

  async uploadImage(
    shopId: string,
    productId: string,
    bytes: Buffer,
    mime: string,
  ) {
    await this.get(shopId, productId);
    const png = bytes
      .subarray(0, 8)
      .equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    const jpeg = bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
    if (
      !((png && mime === 'image/png') || (jpeg && mime === 'image/jpeg')) ||
      bytes.length > 5 * 1024 * 1024
    ) {
      throw new BadRequestException(
        'Upload a PNG or JPEG image of at most 5 MB',
      );
    }
    const path = await this.storage.write({
      ownerId: shopId,
      resourceId: productId,
      extension: png ? 'png' : 'jpg',
      bytes,
      visibility: StorageVisibility.Public,
    });
    try {
      const image = await this.repository.addImage(shopId, productId, path);
      if (!image)
        throw new BadRequestException('A product can have at most five images');
      return image;
    } catch (error) {
      await this.storage.remove(path);
      throw error;
    }
  }

  async arrangeImages(
    shopId: string,
    productId: string,
    ids: string[],
    mainId: string,
  ) {
    await this.get(shopId, productId);
    if (!(await this.repository.arrangeImages(shopId, productId, ids, mainId)))
      throw new BadRequestException(
        'Provide every image exactly once and select a main image',
      );
    return this.repository.images(shopId, productId);
  }

  async removeImage(shopId: string, productId: string, imageId: string) {
    await this.get(shopId, productId);
    const image = await this.repository.removeImage(shopId, productId, imageId);
    if (!image) throw new NotFoundException('Image not found');
    await this.storage.remove(image.filePath);
    return { deleted: true };
  }

  async publicImage(slug: string, productId: string, imageId: string) {
    const shop = await this.shops.publicBySlug(slug);
    if (
      this.shopFeatures &&
      !(await this.shopFeatures.isEnabled(shop.id, 'onlineOrders'))
    )
      throw new ForbiddenException(
        'Online ordering is not enabled for this shop',
      );
    if (
      ![PublicShopState.Open, PublicShopState.BlockCheckout].includes(
        shop.state,
      )
    )
      throw new ForbiddenException('This menu is currently unavailable');
    const product = await this.get(shop.id, productId);
    if (
      !product.isActive ||
      (await this.stock?.config(shop.id, [productId]))?.get(productId)
        ?.onlineEnabled === false
    )
      throw new NotFoundException('Product not found');
    await this.categories.get(shop.id, product.categoryId);
    const images = await this.repository.images(shop.id, productId);
    const image = images.find((candidate) => candidate.id === imageId);
    if (!image) throw new NotFoundException('Image not found');
    return {
      bytes: await this.storage.read(image.filePath),
      mime: image.filePath.endsWith('.png') ? 'image/png' : 'image/jpeg',
    };
  }

  async remove(shopId: string, id: string) {
    await this.get(shopId, id);
    await this.repository.remove(shopId, id);
    return { deleted: true };
  }
}
