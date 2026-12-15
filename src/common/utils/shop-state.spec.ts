import { ShopStatus } from '../constants/access';
import { PublicShopState, SuspensionMode } from '../constants/shop-state';
import { resolveShopState } from './shop-state';

describe('shop state', () => {
  it.each(Object.values(SuspensionMode))(
    'opens an approved shop under default %s',
    (mode) => {
      expect(resolveShopState(ShopStatus.Approved, null, mode)).toBe(
        PublicShopState.Open,
      );
    },
  );

  it.each(Object.values(SuspensionMode))(
    'keeps a pending shop closed under default %s',
    (mode) => {
      expect(resolveShopState(ShopStatus.Pending, null, mode)).toBe(
        PublicShopState.Pending,
      );
    },
  );

  it.each(Object.values(SuspensionMode))(
    'uses suspended shop override %s',
    (mode) => {
      expect(
        resolveShopState(
          ShopStatus.Suspended,
          mode,
          SuspensionMode.BlockCheckout,
        ),
      ).toBe(mode);
    },
  );

  it.each(Object.values(SuspensionMode))(
    'uses platform suspension default %s',
    (mode) => {
      expect(resolveShopState(ShopStatus.Suspended, null, mode)).toBe(mode);
    },
  );
});
