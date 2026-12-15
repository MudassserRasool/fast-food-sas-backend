import { AuthController } from './auth.controller';
import { AuthService, PanelIdentity } from './auth.service';
import { Role } from '../../common/constants/access';

describe('AuthController', () => {
  const identity: PanelIdentity = {
    userId: 'user',
    sessionId: 'session',
    role: Role.Shopkeeper,
    shopId: 'shop',
  };
  const methods = [
    'login',
    'refresh',
    'ownProfile',
    'updateOwnProfile',
    'requestPasswordReset',
    'resetPassword',
    'logout',
  ] as const;
  const service = Object.fromEntries(
    methods.map((method) => [
      method,
      jest.fn().mockResolvedValue({ ok: true }),
    ]),
  ) as unknown as jest.Mocked<AuthService>;
  const controller = new AuthController(service);

  it.each([
    [
      'login',
      () =>
        controller.login({ email: 'a@fixture.invalid', password: 'password' }),
    ],
    ['refresh', () => controller.refresh({ refreshToken: 'token' })],
    ['ownProfile', () => controller.ownProfile({ user: identity })],
    ['ownProfile', () => controller.adminSession({ user: identity })],
    [
      'updateOwnProfile',
      () => controller.updateOwnProfile({ user: identity }, { name: 'Shop' }),
    ],
    [
      'requestPasswordReset',
      () => controller.requestReset({ email: 'a@fixture.invalid' }),
    ],
    [
      'resetPassword',
      () =>
        controller.resetPassword({ token: 'token', password: 'new-password' }),
    ],
    ['logout', () => controller.logout({ user: identity })],
  ] as const)('returns the %s service result', async (_method, action) => {
    await expect(action()).resolves.toEqual({ ok: true });
  });
});
