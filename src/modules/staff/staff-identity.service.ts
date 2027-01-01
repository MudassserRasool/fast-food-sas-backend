import {
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { STAFF_PERMISSION_KEYS, type StaffPermission } from './staff.constants';
import type { StaffSessionIdentity } from './staff.types';

interface StaffIdentityRow {
  staff_id: string;
  shop_id: string;
  display_name: string;
  status: 'active' | 'disabled';
  must_change_password: boolean;
  session_id: string;
  expires_at: Date;
  revoked_at: Date | null;
  shop_status: string;
  deleted_at: Date | null;
}

@Injectable()
export class StaffIdentityService {
  constructor(private readonly db: PrismaClient) {}

  async getStaffPermissions(staffId: string, shopId: string) {
    const [roles, overrides] = await Promise.all([
      this.db.$queryRaw<{ role_key: string; permissions: string[] }[]>`
        SELECT r.role_key, r.permissions
        FROM staff_account_roles ar
        JOIN staff_roles r ON r.id = ar.role_id AND r.shop_id = ar.shop_id
        WHERE ar.staff_id = ${staffId}::uuid AND ar.shop_id = ${shopId}::uuid
        ORDER BY r.role_key`,
      this.db.$queryRaw<{ permission: string; effect: string }[]>`
        SELECT permission, effect FROM staff_permission_overrides
        WHERE staff_id = ${staffId}::uuid AND shop_id = ${shopId}::uuid`,
    ]);
    const allowed = new Set<string>(roles.flatMap((role) => role.permissions));
    const roleKeys = roles.map((role) => role.role_key);
    for (const override of overrides) {
      if (override.effect === 'deny') allowed.delete(override.permission);
      else allowed.add(override.permission);
    }
    return {
      roleKeys,
      permissions: [...allowed]
        .filter((permission): permission is StaffPermission =>
          STAFF_PERMISSION_KEYS.includes(permission as StaffPermission),
        )
        .sort(),
    };
  }

  async authenticateStaff(
    staffId: string,
    sessionId: string,
  ): Promise<StaffSessionIdentity> {
    const [row] = await this.db.$queryRaw<StaffIdentityRow[]>`
      SELECT a.id AS staff_id, a.shop_id, a.display_name, a.status,
        a.must_change_password, s.id AS session_id, s.expires_at, s.revoked_at,
        sh.status AS shop_status, sh.deleted_at
      FROM staff_sessions s
      JOIN staff_accounts a ON a.id = s.staff_id AND a.shop_id = s.shop_id
      JOIN shops sh ON sh.id = a.shop_id
      WHERE s.id = ${sessionId}::uuid AND s.staff_id = ${staffId}::uuid
      LIMIT 1`;
    if (!row || row.revoked_at || row.expires_at <= new Date()) {
      throw new UnauthorizedException({
        code: 'SESSION_EXPIRED',
        message: 'Staff session expired. Sign in again.',
      });
    }
    if (row.status !== 'active') {
      throw new UnauthorizedException({
        code: 'STAFF_DISABLED',
        message: 'This staff account is disabled.',
      });
    }
    if (row.deleted_at || row.shop_status !== 'approved') {
      throw new ForbiddenException({
        code:
          row.shop_status === 'suspended'
            ? 'SHOP_SUSPENDED'
            : 'SHOP_UNAVAILABLE',
        message: 'This shop is not available for staff sign in.',
      });
    }
    const effective = await this.getStaffPermissions(row.staff_id, row.shop_id);
    return {
      actorType: 'staff',
      actorId: row.staff_id,
      staffId: row.staff_id,
      shopId: row.shop_id,
      sessionId: row.session_id,
      displayName: row.display_name,
      roleKeys: effective.roleKeys,
      permissions: effective.permissions,
      mustChangePassword: row.must_change_password,
    };
  }

  getStaffSession(staffId: string, sessionId: string) {
    return this.authenticateStaff(staffId, sessionId);
  }

  async hasStaffPermission(
    identity: StaffSessionIdentity,
    permission: StaffPermission,
  ) {
    const effective = await this.getStaffPermissions(
      identity.staffId,
      identity.shopId,
    );
    return effective.permissions.includes(permission);
  }

  async assertStaffPermission(
    identity: StaffSessionIdentity,
    permission: StaffPermission,
  ) {
    if (!(await this.hasStaffPermission(identity, permission))) {
      throw new ForbiddenException({
        code: 'STAFF_PERMISSION_DENIED',
        message: 'Your staff role does not allow this action.',
        details: { permission },
      });
    }
  }
}
