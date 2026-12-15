import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { Role } from '../constants/access';
import type { PanelIdentity } from '../../modules/auth/auth.service';

@Injectable()
export class TenantGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<{
      user: PanelIdentity;
      params: Record<string, unknown>;
      query: Record<string, unknown>;
      body?: Record<string, unknown>;
      shopId?: string;
    }>();
    if (request.user.role === Role.SuperAdmin) return true;
    const shopId = request.user.shopId;
    if (!shopId) throw new ForbiddenException('A shop is required');
    const supplied = [
      request.params.shopId,
      request.query.shopId,
      request.body?.shopId,
    ].filter((value) => value !== undefined);
    if (supplied.some((value) => value !== shopId))
      throw new ForbiddenException('Shop access denied');
    request.shopId = shopId;
    return true;
  }
}
