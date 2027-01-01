import { ForbiddenException } from '@nestjs/common';
import { StaffSessionGuard } from './staff-session.guard';
import { STAFF_PASSWORD_SETUP_ALLOWED } from './staff-password-setup.decorator';
import type { StaffSessionIdentity } from './staff.types';

describe('StaffSessionGuard', () => {
  const handler = {};
  const request = { headers: { authorization: 'Bearer staff-token' } };
  const context = {
    getHandler: () => handler,
    switchToHttp: () => ({ getRequest: () => request }),
  };
  const jwt = {
    verifyAsync: jest.fn().mockResolvedValue({
      sub: 'staff-a',
      sid: 'session-a',
      kind: 'staff',
    }),
  };
  const identities = { authenticateStaff: jest.fn() };
  const reflector = { get: jest.fn() };
  const identity: StaffSessionIdentity = {
    actorType: 'staff',
    actorId: 'staff-a',
    staffId: 'staff-a',
    shopId: 'shop-a',
    sessionId: 'session-a',
    displayName: 'Ayesha',
    permissions: ['attendance.self'],
    roleKeys: ['cashier'],
    mustChangePassword: false,
  };
  let guard: StaffSessionGuard;

  beforeEach(() => {
    jest.clearAllMocks();
    request.headers.authorization = 'Bearer staff-token';
    identities.authenticateStaff.mockResolvedValue(identity);
    reflector.get.mockReturnValue(false);
    guard = new StaffSessionGuard(
      jwt as never,
      identities as never,
      reflector as never,
    );
  });

  it('blocks first-login sessions from self-service routes', async () => {
    identities.authenticateStaff.mockResolvedValue({
      ...identity,
      mustChangePassword: true,
    });

    await expect(guard.canActivate(context as never)).rejects.toMatchObject({
      response: { code: 'STAFF_PASSWORD_CHANGE_REQUIRED' },
    });
    expect(reflector.get).toHaveBeenCalledWith(
      STAFF_PASSWORD_SETUP_ALLOWED,
      handler,
    );
  });

  it('allows first-login sessions through explicitly marked password setup routes', async () => {
    identities.authenticateStaff.mockResolvedValue({
      ...identity,
      mustChangePassword: true,
    });
    reflector.get.mockReturnValue(true);

    await expect(guard.canActivate(context as never)).resolves.toBe(true);
  });

  it('continues to reject an unmarked first-login route even with a valid token', async () => {
    identities.authenticateStaff.mockResolvedValue({
      ...identity,
      mustChangePassword: true,
    });

    await expect(guard.canActivate(context as never)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });
});
