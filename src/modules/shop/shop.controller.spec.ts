import { ShopController } from './shop.controller';
import { ShopService } from './shop.service';
import { ROLES_KEY } from '../../common/decorators/roles.decorator';
import { Role } from '../../common/constants/access';

describe('ShopController', () => {
  const publicBySlug = jest.fn().mockResolvedValue({ state: 'open' });
  const publicByDomain = jest.fn().mockResolvedValue({ state: 'open' });
  const transition = jest.fn().mockResolvedValue({ status: 'suspended' });
  const controller = new ShopController({
    publicBySlug,
    publicByDomain,
    transition,
  } as unknown as ShopService);

  it('resolves the requested storefront slug', async () => {
    await controller.publicSlug('shop');
    expect(publicBySlug).toHaveBeenCalledWith('shop');
  });

  it('resolves the requested storefront domain', async () => {
    await controller.publicDomain('shop.example.com');
    expect(publicByDomain).toHaveBeenCalledWith('shop.example.com');
  });

  it('restricts shop reload to super admins', () => {
    expect(
      Reflect.getMetadata(
        ROLES_KEY,
        Reflect.get(ShopController.prototype, 'reload'),
      ),
    ).toEqual([Role.SuperAdmin]);
  });

  it('passes the authenticated actor to a status change', async () => {
    await controller.transition(
      'shop',
      { action: 'suspend', reason: 'Review' },
      {
        user: {
          userId: 'admin',
          sessionId: 'session',
          role: Role.SuperAdmin,
          shopId: null,
        },
      },
    );
    expect(transition).toHaveBeenCalledWith(
      'shop',
      'suspend',
      'Review',
      'admin',
    );
  });
});
