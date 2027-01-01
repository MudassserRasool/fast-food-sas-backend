import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  SetMetadata,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { isUUID } from 'class-validator';
import { Role } from '../constants/access';
import { AuthService } from '../../modules/auth/auth.service';
import { StaffIdentityService } from '../../modules/staff/staff-identity.service';
import type { StaffPermission } from '../../modules/staff/staff.constants';
import { ShopFeatureService } from '../../modules/shop-feature/shop-feature.service';

const PAYMENT_ACTION = Symbol('payment-action');
export const StaffPaymentAction = () => SetMetadata(PAYMENT_ACTION, true);
const STAFF_ACTION = Symbol('staff-action');
export const StaffAction = (...permissions: StaffPermission[]) =>
  SetMetadata(STAFF_ACTION, permissions);

@Injectable()
export class OperationalGuard implements CanActivate {
  constructor(
    private readonly jwt: JwtService,
    private readonly auth: AuthService,
    private readonly staff: StaffIdentityService,
    private readonly reflector: Reflector,
    private readonly features: ShopFeatureService,
  ) {}
  async canActivate(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest<{
      headers: { authorization?: string };
      user?: unknown;
      body?: {
        khataCustomerId?: unknown;
        creditApprovalId?: unknown;
        discount?: unknown;
        lines?: { discount?: unknown }[];
      };
    }>();
    const token = req.headers.authorization?.match(/^Bearer\s+(.+)$/i)?.[1];
    if (!token) throw new UnauthorizedException();
    let payload: { sub: string; sid: string; kind?: string };
    try {
      payload = await this.jwt.verifyAsync(token, {
        issuer: 'food-saas',
        audience: 'food-saas-panel',
        algorithms: ['HS256'],
      });
    } catch {
      throw new UnauthorizedException('Invalid or expired session');
    }
    if (!isUUID(payload.sub) || !isUUID(payload.sid))
      throw new UnauthorizedException();
    if (payload.kind === undefined) {
      const owner = await this.auth.authenticate(payload.sub, payload.sid);
      if (owner.role !== Role.Shopkeeper || !owner.shopId)
        throw new ForbiddenException();
      req.user = owner;
      return true;
    }
    if (payload.kind !== 'staff') throw new UnauthorizedException();
    const required: StaffPermission[] = this.reflector.get<boolean>(
      PAYMENT_ACTION,
      context.getHandler(),
    )
      ? [
          (req.body as { action?: string } | undefined)?.action === 'confirm'
            ? 'payments.confirm'
            : 'payments.collect',
        ]
      : this.reflector.get<StaffPermission[]>(
          STAFF_ACTION,
          context.getHandler(),
        );
    if (!required?.length)
      throw new ForbiddenException('Owner access required');
    const actor = await this.staff.authenticateStaff(payload.sub, payload.sid);
    if (
      actor.mustChangePassword ||
      !(await this.features.isEnabled(actor.shopId, 'staffAttendance'))
    )
      throw new ForbiddenException('Staff operations are unavailable');
    const permissions = new Set(required);
    if (
      req.body?.discount ||
      (Array.isArray(req.body?.lines) &&
        req.body.lines.some((line) => line?.discount))
    )
      permissions.add('discount.apply');
    if (req.body?.khataCustomerId) permissions.add('khata.read');
    if (req.body?.creditApprovalId) permissions.add('khata.manage');
    for (const permission of permissions)
      if (!actor.permissions.includes(permission))
        throw new ForbiddenException({
          code: 'STAFF_PERMISSION_DENIED',
          message: 'This action is outside your staff permissions.',
          details: { permission },
        });
    req.user = { ...actor, userId: actor.staffId };
    return true;
  }
}
