import { Role } from '../../common/constants/access';
import { ROLES_KEY } from '../../common/decorators/roles.decorator';
import { ShopStaffController } from './shop-staff.controller';

describe('ShopStaffController access metadata', () => {
  it('keeps staff administration and review routes owner-only', () => {
    expect(Reflect.getMetadata(ROLES_KEY, ShopStaffController)).toEqual([
      Role.Shopkeeper,
    ]);
  });
});
