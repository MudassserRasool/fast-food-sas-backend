import { ForbiddenException } from '@nestjs/common';
import type { ExecutionContext } from '@nestjs/common';
import { Role } from '../../common/constants/access';
import type { PanelIdentity } from '../auth/auth.service';
import { ShopFeatureService } from '../shop-feature/shop-feature.service';
import { SupplierInventoryFeatureGuard } from './supplier-inventory-feature.guard';

function context(user: PanelIdentity): ExecutionContext {
  return {
    switchToHttp: () => ({
      getRequest: () => ({ user }),
    }),
  } as unknown as ExecutionContext;
}

describe('SupplierInventoryFeatureGuard', () => {
  it('allows shopkeepers when inventory is enabled', async () => {
    const isEnabled = jest.fn().mockResolvedValue(true);
    const features = {
      isEnabled,
    } as unknown as ShopFeatureService;
    const guard = new SupplierInventoryFeatureGuard(features);
    const user: PanelIdentity = {
      userId: 'owner',
      sessionId: 'session',
      role: Role.Shopkeeper,
      shopId: 'shop',
    };
    await expect(guard.canActivate(context(user))).resolves.toBe(true);
    expect(isEnabled).toHaveBeenCalledWith('shop', 'inventory');
  });

  it('denies supplier stock operations when inventory is disabled', async () => {
    const features = {
      isEnabled: jest.fn().mockResolvedValue(false),
    } as unknown as ShopFeatureService;
    const guard = new SupplierInventoryFeatureGuard(features);
    const user: PanelIdentity = {
      userId: 'owner',
      sessionId: 'session',
      role: Role.Shopkeeper,
      shopId: 'shop',
    };
    await expect(guard.canActivate(context(user))).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });
});
