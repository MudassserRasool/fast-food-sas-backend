import type { ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Role } from '../constants/access';
import { RolesGuard } from './roles.guard';

describe('RolesGuard', () => {
  it.each([
    [Role.SuperAdmin, Role.SuperAdmin, true],
    [Role.Shopkeeper, Role.SuperAdmin, false],
    [Role.Customer, Role.Shopkeeper, false],
    [Role.Shopkeeper, Role.Shopkeeper, true],
  ])('checks role %s against %s', (actual, required, allowed) => {
    const reflector = new Reflector();
    jest.spyOn(reflector, 'getAllAndOverride').mockReturnValue([required]);
    const context = {
      getHandler: () => undefined,
      getClass: () => undefined,
      switchToHttp: () => ({ getRequest: () => ({ user: { role: actual } }) }),
    } as unknown as ExecutionContext;
    expect(new RolesGuard(reflector).canActivate(context)).toBe(allowed);
  });

  it('allows an endpoint without role metadata', () => {
    const reflector = new Reflector();
    jest.spyOn(reflector, 'getAllAndOverride').mockReturnValue(undefined);
    const context = {
      getHandler: () => undefined,
      getClass: () => undefined,
      switchToHttp: () => ({ getRequest: () => ({}) }),
    } as unknown as ExecutionContext;
    expect(new RolesGuard(reflector).canActivate(context)).toBe(true);
  });
});
