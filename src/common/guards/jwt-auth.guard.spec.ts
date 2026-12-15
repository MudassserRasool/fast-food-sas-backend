import { JwtAuthGuard } from './jwt-auth.guard';

describe('JwtAuthGuard', () => {
  it('uses Passport authentication', () => {
    expect(new JwtAuthGuard()).toHaveProperty(
      'canActivate',
      expect.any(Function),
    );
  });
});
