import type { ExecutionContext } from '@nestjs/common';
import { UnauthorizedException } from '@nestjs/common';
import { OptionalCustomerAuthGuard } from './optional-customer-auth.guard';

describe('OptionalCustomerAuthGuard', () => {
  const guard = new OptionalCustomerAuthGuard();
  const requestContext = (authorization?: string) =>
    ({
      switchToHttp: () => ({
        getRequest: () => ({ headers: { authorization } }),
      }),
    }) as unknown as ExecutionContext;

  it('allows requests without customer credentials', () => {
    expect(guard.canActivate(requestContext())).toBe(true);
  });

  it('delegates requests with credentials to Passport', () => {
    const parent = Object.getPrototypeOf(
      OptionalCustomerAuthGuard.prototype,
    ) as { canActivate: (context: ExecutionContext) => boolean };
    const activate = jest.spyOn(parent, 'canActivate').mockReturnValue(true);
    expect(guard.canActivate(requestContext('Bearer customer-token'))).toBe(
      true,
    );
    expect(activate).toHaveBeenCalled();
    activate.mockRestore();
  });

  it('propagates authentication failures and rejects missing users', () => {
    const error = new UnauthorizedException();
    expect(() => guard.handleRequest(error, undefined)).toThrow(error);
    expect(() => guard.handleRequest(null, undefined)).toThrow(
      UnauthorizedException,
    );
    expect(guard.handleRequest(null, { customerId: 'customer' })).toEqual({
      customerId: 'customer',
    });
  });
});
