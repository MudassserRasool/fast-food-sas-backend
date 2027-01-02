import type { ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { OperationalGuard } from '../../common/guards/operational.guard';
import { OrderController } from './order.controller';

const staffId = '22222222-2222-4222-8222-222222222222';
const sessionId = '33333333-3333-4333-8333-333333333333';
const shopId = '44444444-4444-4444-8444-444444444444';

function paymentRequestContext(): ExecutionContext {
  return {
    switchToHttp: () => ({
      getRequest: () => ({
        headers: { authorization: 'Bearer staff-token' },
        body: { action: 'confirm' },
      }),
    }),
    getHandler: () =>
      Reflect.get(
        OrderController.prototype,
        'recordPayment',
      ) as unknown as () => void,
  } as unknown as ExecutionContext;
}

function guardFor(permissions: string[]) {
  return new OperationalGuard(
    {
      verifyAsync: jest.fn().mockResolvedValue({
        sub: staffId,
        sid: sessionId,
        kind: 'staff',
      }),
    } as unknown as JwtService,
    {} as never,
    {
      authenticateStaff: jest.fn().mockResolvedValue({
        staffId,
        shopId,
        mustChangePassword: false,
        permissions,
      }),
    } as never,
    new Reflector(),
    { isEnabled: jest.fn().mockResolvedValue(true) } as never,
  );
}

describe('OrderController payment recording access', () => {
  it('requires payments.confirm even when a staff request includes action confirm', async () => {
    await expect(
      guardFor(['payments.collect']).canActivate(paymentRequestContext()),
    ).rejects.toMatchObject({
      response: {
        code: 'STAFF_PERMISSION_DENIED',
        details: { permission: 'payments.confirm' },
      },
    });
    await expect(
      guardFor(['payments.confirm']).canActivate(paymentRequestContext()),
    ).resolves.toBe(true);
  });
});
