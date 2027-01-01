import { SetMetadata } from '@nestjs/common';
import type { ShopFeature } from '../../modules/shop-feature/shop-feature.constants';

export const REQUIRED_SHOP_FEATURE = 'required_shop_feature';

export const RequiresFeature = (feature: ShopFeature) =>
  SetMetadata(REQUIRED_SHOP_FEATURE, feature);
