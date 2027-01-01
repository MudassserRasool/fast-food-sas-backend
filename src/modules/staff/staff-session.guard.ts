import {
  CanActivate,
  ExecutionContext,
  Injectable,
  ForbiddenException,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Reflector } from '@nestjs/core';
import type { StaffSessionIdentity } from './staff.types';
import { StaffIdentityService } from './staff-identity.service';
import { STAFF_PASSWORD_SETUP_ALLOWED } from './staff-password-setup.decorator';

interface StaffTokenPayload {
  sub?: string;
  sid?: string;
  kind?: string;
}

@Injectable()
export class StaffSessionGuard implements CanActivate {
  constructor(
    private readonly jwt: JwtService,
    private readonly staffIdentity: StaffIdentityService,
    private readonly reflector: Reflector,
  ) {}

  async canActivate(context: ExecutionContext) {
    const request = context.switchToHttp().getRequest<{
      headers: Record<string, string | undefined>;
      user?: StaffSessionIdentity;
    }>();
    const authorization = request.headers.authorization;
    const token = authorization?.match(/^Bearer\s+(.+)$/i)?.[1];
    if (!token) throw new UnauthorizedException('Staff access token required');
    let payload: StaffTokenPayload;
    try {
      payload = await this.jwt.verifyAsync<StaffTokenPayload>(token, {
        algorithms: ['HS256'],
        issuer: 'food-saas',
        audience: 'food-saas-panel',
      });
    } catch {
      throw new UnauthorizedException({
        code: 'SESSION_EXPIRED',
        message: 'Staff session expired. Sign in again.',
      });
    }
    if (payload.kind !== 'staff' || !payload.sub || !payload.sid) {
      throw new UnauthorizedException('Staff access token required');
    }
    request.user = await this.staffIdentity.authenticateStaff(
      payload.sub,
      payload.sid,
    );
    if (
      request.user.mustChangePassword &&
      !this.reflector.get<boolean>(
        STAFF_PASSWORD_SETUP_ALLOWED,
        context.getHandler(),
      )
    ) {
      throw new ForbiddenException({
        code: 'STAFF_PASSWORD_CHANGE_REQUIRED',
        message: 'Set a new password before using the staff panel.',
      });
    }
    return true;
  }
}
