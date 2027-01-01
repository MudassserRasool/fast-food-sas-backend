import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { CategoryService } from '../category/category.service';
import { PublicShopState } from '../../common/constants/shop-state';
import { ShopFeatureService } from '../shop-feature/shop-feature.service';
import { ShopService } from '../shop/shop.service';
import { StorageService } from '../../core/storage/storage.service';
import { OnlineStock } from '../inventory/online-stock';
import { ListProductsDto } from './dto/list-products.dto';
import { Product } from './entities/product.entity';
import { ProductRepository } from './product.repository';
import { ProductService } from './product.service';

describe('ProductService launch inventory behavior', () => {
  const product = {
    id: 'product-1',
    shopId: 'shop-1',
    categoryId: 'category-1',
    isActive: true,
    isOutOfStock: false,
  } as Product;
  const image = {
    id: 'image-1',
    filePath: 'public/shop/product/image.jpg',
  };
  let repository: jest.Mocked<ProductRepository>;
  let categories: jest.Mocked<CategoryService>;
  let shops: jest.Mocked<ShopService>;
  let features: jest.Mocked<ShopFeatureService>;
  let stock: jest.Mocked<OnlineStock>;
  let storage: jest.Mocked<StorageService>;
  let service: ProductService;

  beforeEach(() => {
    repository = {
      find: jest.fn().mockResolvedValue(product),
      list: jest.fn().mockResolvedValue([[product], 1]),
      images: jest.fn().mockResolvedValue([image]),
      imageList: jest.fn().mockResolvedValue([]),
      importCatalog: jest.fn().mockResolvedValue({ imported: 0 }),
    } as unknown as jest.Mocked<ProductRepository>;
    categories = {
      get: jest.fn().mockResolvedValue({ id: 'category-1', name: 'Meals' }),
      namesByIds: jest
        .fn()
        .mockResolvedValue([{ id: 'category-1', name: 'Meals' }]),
    } as unknown as jest.Mocked<CategoryService>;
    shops = {
      publicBySlug: jest
        .fn()
        .mockResolvedValue({ id: 'shop-1', state: PublicShopState.Open }),
    } as unknown as jest.Mocked<ShopService>;
    features = {
      isEnabled: jest.fn().mockResolvedValue(true),
    } as unknown as jest.Mocked<ShopFeatureService>;
    stock = {
      config: jest.fn().mockResolvedValue(new Map()),
    } as unknown as jest.Mocked<OnlineStock>;
    storage = {
      read: jest.fn().mockResolvedValue(Buffer.from([255, 216, 255])),
    } as unknown as jest.Mocked<StorageService>;
    service = new ProductService(
      repository,
      categories,
      shops,
      storage,
      features,
      stock,
    );
  });

  it('blocks public menus when online ordering is disabled', async () => {
    features.isEnabled.mockResolvedValue(false);

    await expect(
      service.publicMenu('shop', new ListProductsDto()),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(repository.list.mock.calls).toHaveLength(0);
  });

  it('applies stock minimums and temporary pause state to public menu items', async () => {
    stock.config.mockResolvedValue(
      new Map([
        [
          'product-1',
          {
            productId: 'product-1',
            unit: 'kg',
            costMode: 'automatic',
            manualCostMinor: null,
            minimum: 500,
            onlineEnabled: true,
            isPaused: false,
            quickQuantities: [500],
            available: 300,
          },
        ],
      ]),
    );

    const result = await service.publicMenu('shop', new ListProductsDto());

    expect(result.data[0]).toMatchObject({
      unit: 'kg',
      minimum: 500,
      available: 300,
      isOutOfStock: true,
    });
    expect(features.isEnabled.mock.calls).toContainEqual([
      'shop-1',
      'onlineOrders',
    ]);
  });

  it('marks an inventory-paused product unavailable even when stock meets its minimum', async () => {
    stock.config.mockResolvedValue(
      new Map([
        [
          'product-1',
          {
            productId: 'product-1',
            unit: 'piece',
            costMode: 'automatic',
            manualCostMinor: null,
            minimum: 1,
            onlineEnabled: true,
            isPaused: true,
            quickQuantities: [],
            available: 50,
          },
        ],
      ]),
    );

    const result = await service.publicMenu('shop', new ListProductsDto());

    expect(result.data[0].isOutOfStock).toBe(true);
  });

  it('hides product images when the item is not enabled online', async () => {
    stock.config.mockResolvedValue(
      new Map([
        [
          'product-1',
          {
            productId: 'product-1',
            unit: 'piece',
            costMode: 'automatic',
            manualCostMinor: null,
            minimum: 1,
            onlineEnabled: false,
            isPaused: false,
            quickQuantities: [],
            available: 50,
          },
        ],
      ]),
    );

    await expect(
      service.publicImage('shop', 'product-1', 'image-1'),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(storage.read.mock.calls).toHaveLength(0);
  });

  it('blocks product image reads when the online-order feature is disabled', async () => {
    features.isEnabled.mockResolvedValue(false);

    await expect(
      service.publicImage('shop', 'product-1', 'image-1'),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(repository.find.mock.calls).toHaveLength(0);
  });

  it('serves an online enabled item image after public feature and category checks', async () => {
    stock.config.mockResolvedValue(
      new Map([
        [
          'product-1',
          {
            productId: 'product-1',
            unit: 'piece',
            costMode: 'automatic',
            manualCostMinor: null,
            minimum: 1,
            onlineEnabled: true,
            isPaused: false,
            quickQuantities: [],
            available: 50,
          },
        ],
      ]),
    );

    await expect(
      service.publicImage('shop', 'product-1', 'image-1'),
    ).resolves.toEqual({
      bytes: Buffer.from([255, 216, 255]),
      mime: 'image/jpeg',
    });
    expect(categories.get.mock.calls).toContainEqual(['shop-1', 'category-1']);
    expect(features.isEnabled.mock.calls).toContainEqual([
      'shop-1',
      'onlineOrders',
    ]);
  });

  it('delegates catalog imports to the repository', async () => {
    await expect(service.importCatalog('shop-1')).resolves.toEqual({
      imported: 0,
    });
    expect(repository.importCatalog.mock.calls).toContainEqual(['shop-1']);
  });
});
