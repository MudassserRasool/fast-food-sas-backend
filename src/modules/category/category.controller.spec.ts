import { CategoryController } from './category.controller';
import { CategoryService } from './category.service';
import { Role } from '../../common/constants/access';

describe('CategoryController', () => {
  const get = jest.fn().mockResolvedValue({ id: 'category' });
  const create = jest.fn().mockResolvedValue({ id: 'category' });
  const controller = new CategoryController({
    get,
    create,
  } as unknown as CategoryService);
  const request = {
    user: {
      userId: 'user',
      sessionId: 'session',
      role: Role.Shopkeeper,
      shopId: 'shop',
    },
  };

  it('uses the authenticated tenant when reading a category', async () => {
    await controller.get(request, 'category');
    expect(get).toHaveBeenCalledWith('shop', 'category');
  });

  it('uses the authenticated tenant when creating a category', async () => {
    await controller.create(request, { name: 'Menu' });
    expect(create).toHaveBeenCalledWith('shop', { name: 'Menu' });
  });
});
