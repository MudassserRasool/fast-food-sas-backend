import type { ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { OperationalGuard } from '../../common/guards/operational.guard';
import { Role } from '../../common/constants/access';
import { KhataController } from './khata.controller';

const ownerId = '11111111-1111-4111-8111-111111111111';
const staffId = '22222222-2222-4222-8222-222222222222';
const sessionId = '33333333-3333-4333-8333-333333333333';
const shopId = '44444444-4444-4444-8444-444444444444';

type HandlerFn = (...args: never[]) => unknown;

function handler(name: string): HandlerFn {
  return Reflect.get(KhataController.prototype, name) as HandlerFn;
}

function requestContext(
  handlerRef: HandlerFn,
  token: string,
): ExecutionContext {
  return {
    switchToHttp: () => ({
      getRequest: () => ({ headers: { authorization: `Bearer ${token}` } }),
    }),
    getHandler: () => handlerRef,
  } as unknown as ExecutionContext;
}

function guardFor(
  payload: Record<string, string>,
  staffPermissions: string[] = [],
) {
  const jwt = {
    verifyAsync: jest.fn().mockResolvedValue(payload),
  };
  const auth = {
    authenticate: jest.fn().mockResolvedValue({
      userId: ownerId,
      shopId,
      role: Role.Shopkeeper,
    }),
  };
  const staff = {
    authenticateStaff: jest.fn().mockResolvedValue({
      staffId,
      shopId,
      mustChangePassword: false,
      permissions: staffPermissions,
    }),
  };
  const features = { isEnabled: jest.fn().mockResolvedValue(true) };
  return new OperationalGuard(
    jwt as unknown as JwtService,
    auth as never,
    staff as never,
    new Reflector(),
    features as never,
  );
}

describe('Khata operational route access', () => {
  it('denies staff sessions from owner merge and remote credit decisions', async () => {
    const staffGuard = guardFor({
      sub: staffId,
      sid: sessionId,
      kind: 'staff',
    });
    await expect(
      staffGuard.canActivate(
        requestContext(handler('approveMerge'), 'staff-token'),
      ),
    ).rejects.toThrow('Owner access required');
    await expect(
      staffGuard.canActivate(
        requestContext(handler('approveCredit'), 'staff-token'),
      ),
    ).rejects.toThrow('Owner access required');

    const ownerGuard = guardFor({ sub: ownerId, sid: sessionId });
    await expect(
      ownerGuard.canActivate(
        requestContext(handler('approveMerge'), 'owner-token'),
      ),
    ).resolves.toBe(true);
    await expect(
      ownerGuard.canActivate(
        requestContext(handler('approveCredit'), 'owner-token'),
      ),
    ).resolves.toBe(true);
  });

  it('allows a staff session with Khata manage permission to use the PIN route', async () => {
    const guard = guardFor({ sub: staffId, sid: sessionId, kind: 'staff' }, [
      'khata.manage',
    ]);
    await expect(
      guard.canActivate(
        requestContext(handler('approveCreditWithPin'), 'staff-token'),
      ),
    ).resolves.toBe(true);
  });
});
