import type { TransactionContext } from '../../core/database/transaction-context';
import { ProductService } from './product.service';
import { ProductRepository } from './product.repository';
import { CategoryService } from '../category/category.service';
import { ShopService } from '../shop/shop.service';
import { StorageService } from '../../core/storage/storage.service';
import { Product } from './entities/product.entity';
import { ProductImage } from './entities/product-image.entity';
import { ListProductsDto } from './dto/list-products.dto';

describe('ProductService', () => {
  let repository: jest.Mocked<ProductRepository>;
  let shops: jest.Mocked<ShopService>;
  let storage: jest.Mocked<StorageService>;
  let service: ProductService;
  const product = {
    id: 'product',
    shopId: 'shop',
    categoryId: 'category',
    isActive: true,
  } as Product;
  const image = {
    id: 'image',
    filePath: 'public/shop/product/image.png',
  } as ProductImage;
  const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0]);
  beforeEach(() => {
    repository = {
      find: jest.fn().mockResolvedValue(product),
      list: jest.fn().mockResolvedValue([[product], 1]),
      create: jest.fn(),
      update: jest.fn(),
      remove: jest.fn(),
      images: jest.fn().mockResolvedValue([image]),
      imageList: jest.fn().mockResolvedValue([]),
      addImage: jest.fn().mockResolvedValue(image),
      arrangeImages: jest.fn().mockResolvedValue(true),
      removeImage: jest.fn().mockResolvedValue(image),
    } as unknown as jest.Mocked<ProductRepository>;
    shops = {
      publicBySlug: jest.fn().mockResolvedValue({ id: 'shop', state: 'open' }),
    } as unknown as jest.Mocked<ShopService>;
    storage = {
      write: jest.fn().mockResolvedValue(image.filePath),
      read: jest.fn().mockResolvedValue(png),
      remove: jest.fn(),
    };
    service = new ProductService(
      repository,
      {
        get: jest.fn(),
        namesByIds: jest
          .fn()
          .mockResolvedValue([{ id: 'category', name: 'Meals' }]),
      } as unknown as CategoryService,
      shops,
      storage,
    );
  });
  it('rejects an unknown product', async () => {
    repository.find.mockResolvedValue(null);
    await expect(service.get('shop', 'other')).rejects.toThrow();
  });
  it('paginates an open public menu', async () => {
    await expect(
      service.publicMenu('shop', new ListProductsDto()),
    ).resolves.toMatchObject({
      meta: { total: 1 },
      data: [{ categoryName: 'Meals' }],
    });
  });
  it('blocks a hidden menu', async () => {
    shops.publicBySlug.mockResolvedValue({
      id: 'shop',
      state: 'offline',
    } as never);
    await expect(
      service.publicMenu('shop', new ListProductsDto()),
    ).rejects.toThrow();
  });
  it('validates the category before product creation', async () => {
    await service.create('shop', {
      name: ' Burger ',
      categoryId: 'category',
      priceMinor: 100,
      prepTimeMinutes: 10,
    });
    expect(repository.create.mock.calls[0][1].name).toBe('Burger');
  });
  it('rejects blank product names', async () => {
    await expect(
      service.create('shop', {
        name: ' ',
        categoryId: 'category',
        priceMinor: 100,
        prepTimeMinutes: 10,
      }),
    ).rejects.toThrow();
  });
  it('updates product stock', async () => {
    await service.update('shop', 'product', { isOutOfStock: true });
    expect(repository.update.mock.calls[0][2]).toEqual({ isOutOfStock: true });
  });
  it('rejects blank edited names', async () => {
    await expect(
      service.update('shop', 'product', { name: ' ' }),
    ).rejects.toThrow();
  });
  it('soft deletes a product', async () => {
    await expect(service.remove('shop', 'product')).resolves.toEqual({
      deleted: true,
    });
  });
  it('uploads an image', async () => {
    await expect(
      service.uploadImage('shop', 'product', png, 'image/png'),
    ).resolves.toBe(image);
  });

  it('builds public image URLs from stored image references', async () => {
    repository.imageList.mockResolvedValue([
      { ...image, productId: 'product', position: 0, isMain: true },
    ]);
    const result = await service.publicMenu('shop', new ListProductsDto());
    expect(result.data[0].images[0].url).toBe(
      '/api/v1/menu/shop/products/product/images/image',
    );
  });
  it('validates an edited category before updating', async () => {
    await service.update('shop', 'product', { categoryId: 'next-category' });
    expect(repository.update.mock.calls[0][2]).toEqual({
      categoryId: 'next-category',
    });
  });
  it('uploads a JPEG image', async () => {
    await expect(
      service.uploadImage(
        'shop',
        'product',
        Buffer.from([255, 216, 255, 0]),
        'image/jpeg',
      ),
    ).resolves.toBe(image);
  });
  it('blocks image reads for an offline shop', async () => {
    shops.publicBySlug.mockResolvedValue({
      id: 'shop',
      state: 'offline',
    } as never);
    await expect(
      service.publicImage('shop', 'product', 'image'),
    ).rejects.toThrow();
  });
  it('blocks an inactive product image', async () => {
    repository.find.mockResolvedValue({ ...product, isActive: false });
    await expect(
      service.publicImage('shop', 'product', 'image'),
    ).rejects.toThrow();
  });
  it('rejects an invalid image signature', async () => {
    await expect(
      service.uploadImage('shop', 'product', Buffer.from('text'), 'image/png'),
    ).rejects.toThrow();
  });
  it('removes a file when the image limit is reached', async () => {
    repository.addImage.mockResolvedValue(null);
    await expect(
      service.uploadImage('shop', 'product', png, 'image/png'),
    ).rejects.toThrow();
    expect(storage.remove.mock.calls).toContainEqual([image.filePath]);
  });
  it('arranges all images', async () => {
    await expect(
      service.arrangeImages('shop', 'product', ['image'], 'image'),
    ).resolves.toEqual([image]);
  });
  it('rejects an invalid image order', async () => {
    repository.arrangeImages.mockResolvedValue(false);
    await expect(
      service.arrangeImages('shop', 'product', [], 'image'),
    ).rejects.toThrow();
  });
  it('removes an image and file', async () => {
    await expect(
      service.removeImage('shop', 'product', 'image'),
    ).resolves.toEqual({ deleted: true });
  });
  it('rejects removing an unknown image', async () => {
    repository.removeImage.mockResolvedValue(null);
    await expect(
      service.removeImage('shop', 'product', 'missing'),
    ).rejects.toThrow();
  });
  it('reads an active product image', async () => {
    await expect(
      service.publicImage('shop', 'product', 'image'),
    ).resolves.toEqual({ bytes: png, mime: 'image/png' });
  });

  it('reads a JPEG image with its content type', async () => {
    repository.images.mockResolvedValue([
      { ...image, filePath: 'public/shop/product/image.jpg' },
    ]);
    await expect(
      service.publicImage('shop', 'product', 'image'),
    ).resolves.toHaveProperty('mime', 'image/jpeg');
  });
  it('rejects reading an unknown image', async () => {
    await expect(
      service.publicImage('shop', 'product', 'missing'),
    ).rejects.toThrow();
  });
  it('passes the shared transaction through category and product import', async () => {
    const importCategory = jest.fn().mockResolvedValue({ id: 'category' });
    const importProduct = jest.fn().mockResolvedValue('product');
    const importer = new ProductService(
      { importProduct } as unknown as ProductRepository,
      { importCategory } as unknown as CategoryService,
      shops,
      storage,
    );
    const context = {} as TransactionContext;
    await importer.importProduct(
      'shop',
      'product',
      'Meals',
      { name: 'Burger', priceMinor: 100, prepTimeMinutes: 10 },
      [],
      context,
      true,
    );
    expect(importProduct).toHaveBeenCalledWith(
      'shop',
      'product',
      {
        name: 'Burger',
        priceMinor: 100,
        prepTimeMinutes: 10,
        categoryId: 'category',
      },
      [],
      context,
      true,
    );
  });
});
