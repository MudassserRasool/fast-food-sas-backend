import { JwtService } from '@nestjs/jwt';
import { hash } from 'bcrypt';
import { AuthService } from './auth.service';
import { AuthRepository, PanelSession } from './auth.repository';
import { MailerService } from '../../core/mailer/mailer.service';
import { Role, UserStatus, ShopStatus } from '../../common/constants/access';
import { User } from '../user/entities/user.entity';
import { Shop } from '../shop/entities/shop.entity';

describe('AuthService', () => {
  let repository: jest.Mocked<AuthRepository>;
  let jwt: jest.Mocked<JwtService>;
  let mailer: jest.Mocked<MailerService>;
  let service: AuthService;
  let user: User;
  const session = {
    id: 'session',
    user_id: 'user',
    family_id: 'family',
    expires_at: new Date(Date.now() + 60000),
    consumed_at: null,
    revoked_at: null,
  } as PanelSession;

  beforeEach(async () => {
    repository = {
      findUserByEmail: jest.fn(),
      findUser: jest.fn(),
      findShop: jest.fn(),
      createSession: jest.fn(),
      findSession: jest.fn(),
      revokeUser: jest.fn(),
      rotate: jest.fn(),
      updateShopName: jest.fn(),
      createPasswordReset: jest.fn().mockResolvedValue(true),
      consumePasswordReset: jest.fn(),
    } as unknown as jest.Mocked<AuthRepository>;
    jwt = {
      signAsync: jest.fn().mockResolvedValue('access'),
    } as unknown as jest.Mocked<JwtService>;
    mailer = {
      sendPasswordReset: jest.fn(),
    } as unknown as jest.Mocked<MailerService>;
    service = new AuthService(repository, jwt, mailer, {
      disconnectUser: jest.fn(),
    } as never);
    user = {
      id: 'user',
      email: 'panel@fixture.invalid',
      passwordHash: await hash('password', 4),
      role: Role.Shopkeeper,
      status: UserStatus.Active,
      shopId: 'shop',
    } as User;
    repository.findUserByEmail.mockResolvedValue(user);
    repository.findUser.mockResolvedValue(user);
    repository.findShop.mockResolvedValue({
      status: ShopStatus.Approved,
    } as Shop);
    repository.createSession.mockResolvedValue(session);
    repository.findSession.mockResolvedValue(session);
  });

  it('issues tokens after valid login', async () => {
    expect(await service.login(user.email, 'password')).toMatchObject({
      accessToken: 'access',
      expiresIn: 900,
    });
  });

  it('rejects an unknown account', async () => {
    repository.findUserByEmail.mockResolvedValue(null);
    await expect(service.login(user.email, 'password')).rejects.toThrow();
  });

  it('rejects the wrong password', async () => {
    await expect(service.login(user.email, 'wrong')).rejects.toThrow();
  });

  it('rejects a disabled account', async () => {
    user.status = UserStatus.Disabled;
    await expect(service.login(user.email, 'password')).rejects.toThrow();
  });

  it('rejects a pending shop', async () => {
    repository.findShop.mockResolvedValue({
      status: ShopStatus.Pending,
    } as Shop);
    await expect(service.login(user.email, 'password')).rejects.toThrow();
  });

  it('revokes sessions for a suspended shop', async () => {
    repository.findShop.mockResolvedValue({
      status: ShopStatus.Suspended,
    } as Shop);
    await expect(service.login(user.email, 'password')).rejects.toThrow();
    expect(repository.revokeUser.mock.calls).toContainEqual([user.id]);
  });

  it('allows a super admin without a shop', async () => {
    user.role = Role.SuperAdmin;
    user.shopId = null;
    await expect(service.login(user.email, 'password')).resolves.toHaveProperty(
      'accessToken',
    );
  });

  it('rotates a refresh token', async () => {
    repository.rotate.mockResolvedValue({ session, replay: false });
    await expect(service.refresh('refresh')).resolves.toHaveProperty(
      'refreshToken',
    );
  });

  it.each([false, true])(
    'rejects an invalid refresh with replay %s',
    async (replay) => {
      repository.rotate.mockResolvedValue({ replay });
      await expect(service.refresh('refresh')).rejects.toThrow();
    },
  );

  it('authenticates a valid session', async () => {
    await expect(
      service.authenticate('user', 'session'),
    ).resolves.toMatchObject({ shopId: 'shop' });
  });

  it('rejects a missing session', async () => {
    repository.findSession.mockResolvedValue(undefined);
    await expect(service.authenticate('user', 'session')).rejects.toThrow();
  });

  it('returns only public profile fields', async () => {
    expect(
      await service.ownProfile({
        userId: 'user',
        sessionId: 'session',
        role: Role.Shopkeeper,
        shopId: 'shop',
      }),
    ).not.toHaveProperty('passwordHash');
  });

  it('updates the authenticated shop profile', async () => {
    await service.updateOwnProfile(
      {
        userId: 'user',
        sessionId: 'session',
        role: Role.Shopkeeper,
        shopId: 'shop',
      },
      ' Name ',
    );
    expect(repository.updateShopName.mock.calls).toContainEqual([
      'shop',
      'Name',
    ]);
  });

  it('sends a reset token through the mailer', async () => {
    await service.requestPasswordReset(user.email);
    expect(mailer.sendPasswordReset.mock.calls).toContainEqual([
      user.email,
      expect.any(String),
    ]);
  });

  it('issues a setup code for a shopkeeper in the specified shop without sending email', async () => {
    user.passwordSetupAdminId = 'admin';

    const setup = await service.issueShopkeeperSetup('shop', user.email);
    expect(setup.code).toEqual(expect.any(String));

    expect(repository.createPasswordReset.mock.calls).toContainEqual([
      user.id,
      expect.any(String),
      'admin',
    ]);
    expect(mailer.sendPasswordReset.mock.calls).toHaveLength(0);
  });

  it('rejects setup code generation for a shopkeeper in another shop', async () => {
    await expect(
      service.issueShopkeeperSetup('other-shop', user.email),
    ).rejects.toThrow('No active shopkeeper uses that email for this shop.');
    expect(repository.createPasswordReset.mock.calls).toHaveLength(0);
  });

  it('keeps first-time setup out of the email reset flow', async () => {
    user.passwordSetupAdminId = 'admin';
    await service.requestPasswordReset(user.email);
    expect(repository.createPasswordReset.mock.calls).toHaveLength(0);
    expect(mailer.sendPasswordReset.mock.calls).toHaveLength(0);
  });

  it('gives an unknown account the same reset response', async () => {
    const known = await service.requestPasswordReset(user.email);
    repository.findUserByEmail.mockResolvedValue(null);
    expect(await service.requestPasswordReset(user.email)).toEqual(known);
  });

  it('completes a valid reset', async () => {
    repository.consumePasswordReset.mockResolvedValue(true);
    await expect(
      service.resetPassword('token', 'new-password'),
    ).resolves.toEqual({ passwordChanged: true });
  });

  it('rejects an expired reset', async () => {
    repository.consumePasswordReset.mockResolvedValue(false);
    await expect(
      service.resetPassword('token', 'new-password'),
    ).rejects.toThrow();
  });

  it('revokes sessions on logout', async () => {
    await service.logout({
      userId: 'user',
      sessionId: 'session',
      role: Role.Shopkeeper,
      shopId: 'shop',
    });
    expect(repository.revokeUser.mock.calls).toContainEqual(['user']);
  });
});
