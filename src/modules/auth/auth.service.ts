import { MailerService } from '../../core/mailer/mailer.service';
import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { compare, hash } from 'bcrypt';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import {
  ErrorCode,
  Role,
  ShopStatus,
  UserStatus,
} from '../../common/constants/access';
import { AuthRepository } from './auth.repository';
import { User } from '../user/entities/user.entity';
import { RealtimeService } from '../../core/realtime/realtime.service';

export interface PanelIdentity {
  userId: string;
  sessionId: string;
  role: Role;
  shopId: string | null;
}

@Injectable()
export class AuthService {
  constructor(
    private readonly repository: AuthRepository,
    private readonly jwt: JwtService,
    private readonly mailer: MailerService,
    private readonly realtime: RealtimeService,
  ) {}

  private digest(token: string) {
    return createHash('sha256').update(token).digest('hex');
  }

  private async assertAllowed(user: User | null): Promise<User> {
    if (!user || user.status !== UserStatus.Active) {
      throw new UnauthorizedException({
        code: ErrorCode.InvalidCredentials,
        message: 'Invalid credentials',
      });
    }
    if (user.role === Role.Shopkeeper) {
      const shop = user.shopId
        ? await this.repository.findShop(user.shopId)
        : null;
      if (!shop || shop.status === ShopStatus.Suspended) {
        await this.repository.revokeUser(user.id);
        this.realtime.disconnectUser(user.id);
        throw new ForbiddenException({
          code: ErrorCode.ShopSuspended,
          message: 'Shop is suspended',
          details: { reason: shop?.suspensionReason },
        });
      }
      if (shop.status === ShopStatus.Pending) {
        throw new ForbiddenException({
          code: ErrorCode.ShopPending,
          message: 'Shop is awaiting approval',
        });
      }
    }
    return user;
  }

  private async tokens(user: User, sessionId: string, refreshToken: string) {
    return {
      accessToken: await this.jwt.signAsync({ sub: user.id, sid: sessionId }),
      refreshToken,
      expiresIn: 900,
      user: {
        id: user.id,
        email: user.email,
        role: user.role,
        shopId: user.shopId,
      },
    };
  }

  async login(email: string, password: string) {
    const user = await this.repository.findUserByEmail(
      email.trim().toLowerCase(),
    );
    if (!user || !(await compare(password, user.passwordHash))) {
      throw new UnauthorizedException({
        code: ErrorCode.InvalidCredentials,
        message: 'Invalid credentials',
      });
    }
    await this.assertAllowed(user);
    const refreshToken = randomBytes(32).toString('base64url');
    const session = await this.repository.createSession(
      user.id,
      randomUUID(),
      this.digest(refreshToken),
      new Date(Date.now() + 7 * 86400000),
    );
    return this.tokens(user, session.id, refreshToken);
  }

  async refresh(refreshToken: string) {
    const nextToken = randomBytes(32).toString('base64url');
    const rotated = await this.repository.rotate(
      this.digest(refreshToken),
      this.digest(nextToken),
    );
    if (!rotated.session) {
      throw new UnauthorizedException({
        code: rotated.replay
          ? ErrorCode.RefreshReplay
          : ErrorCode.SessionExpired,
        message: 'Session expired. Sign in again.',
      });
    }
    const user = await this.assertAllowed(
      await this.repository.findUser(rotated.session.user_id),
    );
    return this.tokens(user, rotated.session.id, nextToken);
  }

  async authenticate(
    userId: string,
    sessionId: string,
  ): Promise<PanelIdentity> {
    const session = await this.repository.findSession(sessionId);
    if (
      !session ||
      session.user_id !== userId ||
      session.revoked_at ||
      session.expires_at <= new Date()
    ) {
      throw new UnauthorizedException({
        code: ErrorCode.SessionExpired,
        message: 'Session expired',
      });
    }
    const user = await this.assertAllowed(
      await this.repository.findUser(userId),
    );
    return { userId, sessionId, role: user.role, shopId: user.shopId };
  }

  async ownProfile(identity: PanelIdentity) {
    const user = await this.assertAllowed(
      await this.repository.findUser(identity.userId),
    );
    return {
      id: user.id,
      email: user.email,
      role: user.role,
      shopId: user.shopId,
    };
  }

  async updateOwnProfile(identity: PanelIdentity, name: string) {
    await this.assertAllowed(await this.repository.findUser(identity.userId));
    if (!identity.shopId) throw new ForbiddenException('A shop is required');
    await this.repository.updateShopName(identity.shopId, name.trim());
    return this.repository.findShop(identity.shopId);
  }

  async issueShopkeeperSetup(shopId: string, email: string) {
    const user = await this.repository.findUserByEmail(
      email.trim().toLowerCase(),
    );
    if (
      user?.role !== Role.Shopkeeper ||
      user.shopId !== shopId ||
      user.status !== UserStatus.Active
    ) {
      throw new NotFoundException(
        'No active shopkeeper uses that email for this shop.',
      );
    }

    const code = randomBytes(32).toString('base64url');
    const created = await this.repository.createPasswordReset(
      user.id,
      this.digest(code),
      user.passwordSetupAdminId,
    );
    if (!created) {
      throw new ConflictException(
        'The shopkeeper account changed. Try generating a new code.',
      );
    }
    return { code };
  }

  async requestPasswordReset(email: string) {
    const user = await this.repository.findUserByEmail(
      email.trim().toLowerCase(),
    );
    if (user?.status === UserStatus.Active && !user.passwordSetupAdminId) {
      const token = randomBytes(32).toString('base64url');
      if (
        await this.repository.createPasswordReset(user.id, this.digest(token))
      ) {
        await this.mailer.sendPasswordReset(user.email, token);
      }
    }
    return {
      message:
        'If the account is eligible, a password reset email will be sent.',
    };
  }

  async resetPassword(token: string, password: string) {
    const changed = await this.repository.consumePasswordReset(
      this.digest(token),
      await hash(password, 12),
    );
    if (!changed)
      throw new UnauthorizedException(
        'This setup code or reset link is invalid, expired, or already used.',
      );
    return { passwordChanged: true };
  }

  async logout(identity: PanelIdentity) {
    await this.repository.revokeUser(identity.userId);
    this.realtime.disconnectUser(identity.userId);
    return { loggedOut: true };
  }
}
