import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { Role } from '../../common/constants/access';
import type { PanelIdentity } from '../auth/auth.service';
import { ShopFeature } from '../shop-feature/shop-feature.constants';
import { ShopFeatureService } from '../shop-feature/shop-feature.service';

@Injectable()
export class SupplierInventoryFeatureGuard implements CanActivate {
  constructor(private readonly features: ShopFeatureService) {}

  async canActivate(context: ExecutionContext) {
    const request = context.switchToHttp().getRequest<{
      user?: PanelIdentity;
    }>();
    if (request.user?.role === Role.SuperAdmin) return true;
    const shopId = request.user?.shopId;
    if (!shopId) throw new ForbiddenException('A shop is required');
    if (!(await this.features.isEnabled(shopId, ShopFeature.inventory)))
      throw new ForbiddenException({
        code: 'SHOP_FEATURE_DISABLED',
        message: 'This feature is not enabled for the shop',
        details: { feature: ShopFeature.inventory },
      });
    return true;
  }
}
