import { ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { StaffIdentityService } from './staff-identity.service';

describe('StaffIdentityService', () => {
  const db = { $queryRaw: jest.fn() };
  let service: StaffIdentityService;

  beforeEach(() => {
    db.$queryRaw.mockReset();
    service = new StaffIdentityService(db as never);
  });

  it('combines roles and lets individual deny overrides beat grants', async () => {
    db.$queryRaw
      .mockResolvedValueOnce([
        {
          role_key: 'cashier',
          permissions: ['pos.use', 'orders.read', 'discount.apply'],
        },
        { role_key: 'manager', permissions: ['orders.read', 'khata.manage'] },
      ])
      .mockResolvedValueOnce([
        { permission: 'pos.use', effect: 'deny' },
        { permission: 'inventory.adjust', effect: 'allow' },
        { permission: 'discount.apply', effect: 'deny' },
      ]);

    await expect(
      service.getStaffPermissions('staff-a', 'shop-a'),
    ).resolves.toEqual({
      roleKeys: ['cashier', 'manager'],
      permissions: ['inventory.adjust', 'khata.manage', 'orders.read'],
    });
  });

  it('returns a tenant bound actor identity and its effective permission keys', async () => {
    db.$queryRaw
      .mockResolvedValueOnce([
        {
          staff_id: 'staff-a',
          shop_id: 'shop-a',
          display_name: 'Ayesha',
          status: 'active',
          must_change_password: false,
          session_id: 'session-a',
          expires_at: new Date(Date.now() + 60000),
          revoked_at: null,
          shop_status: 'approved',
          deleted_at: null,
        },
      ])
      .mockResolvedValueOnce([
        { role_key: 'cashier', permissions: ['pos.use', 'register.use'] },
      ])
      .mockResolvedValueOnce([]);

    await expect(
      service.authenticateStaff('staff-a', 'session-a'),
    ).resolves.toMatchObject({
      actorType: 'staff',
      actorId: 'staff-a',
      staffId: 'staff-a',
      shopId: 'shop-a',
      sessionId: 'session-a',
      roleKeys: ['cashier'],
      permissions: ['pos.use', 'register.use'],
      mustChangePassword: false,
    });
  });

  it('rejects expired or revoked sessions', async () => {
    db.$queryRaw.mockResolvedValueOnce([
      {
        staff_id: 'staff-a',
        shop_id: 'shop-a',
        display_name: 'Ayesha',
        status: 'active',
        must_change_password: false,
        session_id: 'session-a',
        expires_at: new Date(Date.now() - 1000),
        revoked_at: null,
        shop_status: 'approved',
        deleted_at: null,
      },
    ]);
    await expect(
      service.authenticateStaff('staff-a', 'session-a'),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('denies staff access when the shop is suspended', async () => {
    db.$queryRaw.mockResolvedValueOnce([
      {
        staff_id: 'staff-a',
        shop_id: 'shop-a',
        display_name: 'Ayesha',
        status: 'active',
        must_change_password: false,
        session_id: 'session-a',
        expires_at: new Date(Date.now() + 60000),
        revoked_at: null,
        shop_status: 'suspended',
        deleted_at: null,
      },
    ]);
    await expect(
      service.authenticateStaff('staff-a', 'session-a'),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });
});
