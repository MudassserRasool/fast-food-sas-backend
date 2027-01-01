import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Role } from '../constants/access';
import type { PanelIdentity } from '../../modules/auth/auth.service';
import { REQUIRED_SHOP_FEATURE } from '../decorators/requires-feature.decorator';
import type { ShopFeature } from '../../modules/shop-feature/shop-feature.constants';
import { ShopFeatureService } from '../../modules/shop-feature/shop-feature.service';

@Injectable()
export class FeatureGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly features: ShopFeatureService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const feature = this.reflector.getAllAndOverride<ShopFeature>(
      REQUIRED_SHOP_FEATURE,
      [context.getHandler(), context.getClass()],
    );
    if (!feature) return true;

    const request = context.switchToHttp().getRequest<{
      user?: PanelIdentity;
    }>();
    if (request.user?.role === Role.SuperAdmin) return true;
    const shopId = request.user?.shopId;
    if (!shopId) throw new ForbiddenException('A shop is required');
    if (!(await this.features.isEnabled(shopId, feature))) {
      throw new ForbiddenException({
        code: 'SHOP_FEATURE_DISABLED',
        message: 'This feature is not enabled for the shop',
        details: { feature },
      });
    }
    return true;
  }
}
