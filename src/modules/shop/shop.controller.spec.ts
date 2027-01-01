import { ShopController } from './shop.controller';
import { ShopService } from './shop.service';
import { ROLES_KEY } from '../../common/decorators/roles.decorator';
import { Role } from '../../common/constants/access';
import { OwnShopDto } from './dto/own-shop.dto';
import { UpdateShopDto } from './dto/update-shop.dto';
import { validate } from 'class-validator';

describe('ShopController', () => {
  const publicBySlug = jest.fn().mockResolvedValue({ state: 'open' });
  const publicByDomain = jest.fn().mockResolvedValue({ state: 'open' });
  const transition = jest.fn().mockResolvedValue({ status: 'suspended' });
  const update = jest.fn().mockResolvedValue({ storeTheme: 'pansari' });
  const controller = new ShopController({
    publicBySlug,
    publicByDomain,
    transition,
    update,
  } as unknown as ShopService);

  it('resolves the requested storefront slug', async () => {
    await controller.publicSlug('shop');
    expect(publicBySlug).toHaveBeenCalledWith('shop');
  });

  it('resolves the requested storefront domain', async () => {
    await controller.publicDomain('shop.example.com');
    expect(publicByDomain).toHaveBeenCalledWith('shop.example.com');
  });

  it('does not allow shopkeepers to submit a storefront theme', async () => {
    const input = Object.assign(new OwnShopDto(), { storeTheme: 'pansari' });
    const errors = await validate(input, {
      whitelist: true,
      forbidNonWhitelisted: true,
    });
    expect(errors.some((error) => error.property === 'storeTheme')).toBe(true);
  });

  it('accepts Pansari for an admin theme update', async () => {
    const input = Object.assign(new UpdateShopDto(), { storeTheme: 'pansari' });
    const errors = await validate(input, {
      whitelist: true,
      forbidNonWhitelisted: true,
    });
    expect(errors).toHaveLength(0);
    await controller.update('shop-id', input);
    expect(update).toHaveBeenCalledWith('shop-id', input);
  });

  it('rejects unknown storefront theme values', async () => {
    const input = Object.assign(new UpdateShopDto(), { storeTheme: 'unknown' });
    const errors = await validate(input, {
      whitelist: true,
      forbidNonWhitelisted: true,
    });
    expect(errors.some((error) => error.property === 'storeTheme')).toBe(true);
  });

  it('restricts storefront theme updates to super admins', () => {
    expect(
      Reflect.getMetadata(
        ROLES_KEY,
        Reflect.get(ShopController.prototype, 'update'),
      ),
    ).toEqual([Role.SuperAdmin]);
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
