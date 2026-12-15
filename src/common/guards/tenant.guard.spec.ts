import type { ExecutionContext } from '@nestjs/common';
import { Role } from '../constants/access';
import { TenantGuard } from './tenant.guard';

describe('TenantGuard', () => {
  const guard = new TenantGuard();
  function context(role: Role, shopId: string | null, supplied?: string) {
    const request = {
      user: { role, shopId },
      params: {},
      query: {},
      body: supplied ? { shopId: supplied } : undefined,
    };
    return {
      switchToHttp: () => ({ getRequest: () => request }),
    } as unknown as ExecutionContext;
  }

  it('allows platform administrators', () => {
    expect(guard.canActivate(context(Role.SuperAdmin, null))).toBe(true);
  });

  it('allows the authenticated tenant', () => {
    expect(guard.canActivate(context(Role.Shopkeeper, 'a', 'a'))).toBe(true);
  });

  it('allows a request without a supplied tenant', () => {
    expect(guard.canActivate(context(Role.Shopkeeper, 'a'))).toBe(true);
  });

  it('rejects another tenant', () => {
    expect(() =>
      guard.canActivate(context(Role.Shopkeeper, 'a', 'b')),
    ).toThrow();
  });

  it('rejects an identity without a tenant', () => {
    expect(() => guard.canActivate(context(Role.Shopkeeper, null))).toThrow();
  });
});
