import { ConfigService } from '@nestjs/config';
import { AuthService } from '../auth.service';
import { PanelJwtStrategy } from './panel-jwt.strategy';

describe('PanelJwtStrategy', () => {
  it('validates the token subject against the active session', async () => {
    const authenticate = jest.fn().mockResolvedValue({ userId: 'user' });
    const auth = { authenticate } as unknown as AuthService;
    const strategy = new PanelJwtStrategy(
      new ConfigService({ JWT_SECRET: 'fixture-secret' }),
      auth,
    );
    await expect(
      strategy.validate({ sub: 'user', sid: 'session' }),
    ).resolves.toEqual({ userId: 'user' });
    expect(authenticate).toHaveBeenCalledWith('user', 'session');
  });
});
