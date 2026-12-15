import { ShopStatus } from '../constants/access';
import { PublicShopState, SuspensionMode } from '../constants/shop-state';

export function resolveShopState(
  status: ShopStatus,
  override: SuspensionMode | null,
  platformDefault: SuspensionMode,
): PublicShopState {
  if (status === ShopStatus.Approved) return PublicShopState.Open;
  if (status === ShopStatus.Pending) return PublicShopState.Pending;
  return (override ?? platformDefault) as unknown as PublicShopState;
}
