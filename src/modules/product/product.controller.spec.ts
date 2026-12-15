import { ProductController } from './product.controller';
import { ProductService } from './product.service';
import { Role } from '../../common/constants/access';

describe('ProductController', () => {
  const get = jest.fn().mockResolvedValue({ id: 'product' });
  const create = jest.fn().mockResolvedValue({ id: 'product' });
  const controller = new ProductController({
    get,
    create,
  } as unknown as ProductService);
  const request = {
    user: {
      userId: 'user',
      sessionId: 'session',
      role: Role.Shopkeeper,
      shopId: 'shop',
    },
  };

  it('uses the authenticated tenant when reading a product', async () => {
    await controller.get(request, 'product');
    expect(get).toHaveBeenCalledWith('shop', 'product');
  });

  it('uses the authenticated tenant when creating a product', async () => {
    await controller.create(request, {
      name: 'Menu',
      categoryId: 'category',
      priceMinor: 100,
      prepTimeMinutes: 10,
    });
    expect(create).toHaveBeenCalledWith('shop', {
      name: 'Menu',
      categoryId: 'category',
      priceMinor: 100,
      prepTimeMinutes: 10,
    });
  });
});
