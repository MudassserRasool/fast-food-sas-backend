import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Prisma, PrismaClient } from '@prisma/client';
import { compare, hash } from 'bcrypt';
import { randomBytes } from 'node:crypto';
import {
  STAFF_PERMISSION_KEYS,
  STAFF_SESSION_SECONDS,
  type StaffPermission,
} from './staff.constants';
import { StaffIdentityService } from './staff-identity.service';
import type { StaffSessionIdentity, StaffAccountSummary } from './staff.types';
import {
  calculateBreakSplit,
  calculateLeaveBalance,
  haversineMeters,
  karachiDateKey,
  karachiMidnightUtc,
  monthWindow,
  minutesBetween,
  nextKarachiDate,
  pairPunchIntervals,
  scheduleMinutesForRange,
  type StaffScheduleShape,
} from './staff-math';
import type {
  BreakDecisionDto,
  CorrectionDecisionDto,
  CorrectionRequestDto,
  CreateLeaveTypeDto,
  CreateStaffDto,
  CreateStaffRoleDto,
  LeaveDecisionDto,
  LeaveRequestDto,
  LocationSettingsDto,
  PunchDto,
  RecoverMissedBreakDto,
  StaffLeaveAllowanceDto,
  StaffBreakRuleDto,
  StaffScheduleDto,
  UpdateLeaveTypeDto,
  UpdateStaffDto,
  UpdateStaffRoleDto,
} from './staff.dto';

interface AccountRow {
  id: string;
  shop_id: string;
  username: string;
  display_name: string;
  password_hash: string;
  status: 'active' | 'disabled';
  must_change_password: boolean;
  location_exempt: boolean;
}

interface ScheduleRow extends StaffScheduleShape {
  staff_id: string;
  shop_id: string;
  breakRules: StaffBreakRuleDto[];
}

export interface StaffRoleRow {
  id: string;
  shop_id: string;
  role_key: string;
  name: string;
  permissions: string[];
  is_predefined: boolean;
}

interface LocationRow {
  center_latitude: number;
  center_longitude: number;
  radius_meters: number;
}

interface BreakRow {
  id: string;
  staff_id: string;
  shop_id: string;
  break_key: string;
  break_name: string;
  started_at: Date;
  ended_at: Date | null;
  total_minutes: number | null;
  paid_minutes: number | null;
  unpaid_minutes: number | null;
  status: 'in_progress' | 'accepted' | 'review' | 'approved' | 'rejected';
  missed_end?: boolean;
}

export interface LeaveTypeRow {
  id: string;
  shop_id: string;
  name: string;
  period: 'monthly' | 'annual';
  allowance_minutes: number;
  carry_forward_minutes: number;
  credit_scheduled_hours: boolean;
  active: boolean;
}

const normalizeUsername = (value: string) => value.trim().toLowerCase();
const passwordForCopy = () => randomBytes(12).toString('base64url');

@Injectable()
export class StaffService {
  constructor(
    private readonly db: PrismaClient,
    private readonly jwt: JwtService,
    private readonly identities: StaffIdentityService,
  ) {}

  private async account(shopId: string, staffId: string) {
    const [row] = await this.db.$queryRaw<AccountRow[]>`
      SELECT id, shop_id, username, display_name, password_hash, status,
        must_change_password, location_exempt
      FROM staff_accounts WHERE id = ${staffId}::uuid AND shop_id = ${shopId}::uuid`;
    if (!row) throw new NotFoundException('Staff account not found');
    return row;
  }

  private async schedule(shopId: string, staffId: string) {
    const [row] = await this.db.$queryRaw<ScheduleRow[]>`
      SELECT staff_id, shop_id, schedule_type AS "scheduleType",
        monthly_target_minutes AS "monthlyTargetMinutes",
        daily_fallback_minutes AS "dailyFallbackMinutes", start_minute AS "startMinute",
        end_minute AS "endMinute", work_days AS "workDays", break_rules AS "breakRules"
      FROM staff_schedules WHERE staff_id = ${staffId}::uuid AND shop_id = ${shopId}::uuid`;
    return row;
  }

  private assertSchedule(schedule: StaffScheduleDto) {
    if (
      schedule.scheduleType === 'fixed' &&
      (schedule.startMinute === undefined || schedule.endMinute === undefined)
    ) {
      throw new BadRequestException(
        'Fixed schedules need a start and end time.',
      );
    }
    if (schedule.scheduleType !== 'fixed' && !schedule.dailyFallbackMinutes) {
      throw new BadRequestException(
        'Target and flexible schedules need a daily fallback for leave credit.',
      );
    }
    const rules = schedule.breakRules ?? [];
    if (new Set(rules.map((rule) => rule.key)).size !== rules.length) {
      throw new BadRequestException(
        'Break names must be unique in a schedule.',
      );
    }
  }

  private async saveSchedule(
    tx: Prisma.TransactionClient,
    shopId: string,
    staffId: string,
    schedule: StaffScheduleDto,
  ) {
    this.assertSchedule(schedule);
    const rules = schedule.breakRules ?? [];
    await tx.$executeRaw`
      INSERT INTO staff_schedules (
        staff_id, shop_id, schedule_type, monthly_target_minutes,
        daily_fallback_minutes, start_minute, end_minute, work_days, break_rules
      ) VALUES (
        ${staffId}::uuid, ${shopId}::uuid, ${schedule.scheduleType},
        ${schedule.monthlyTargetMinutes}, ${schedule.dailyFallbackMinutes ?? 0},
        ${schedule.startMinute ?? null}, ${schedule.endMinute ?? null},
        ${schedule.workDays}::smallint[], ${JSON.stringify(rules)}::jsonb
      ) ON CONFLICT (staff_id) DO UPDATE SET
        schedule_type = EXCLUDED.schedule_type,
        monthly_target_minutes = EXCLUDED.monthly_target_minutes,
        daily_fallback_minutes = EXCLUDED.daily_fallback_minutes,
        start_minute = EXCLUDED.start_minute,
        end_minute = EXCLUDED.end_minute,
        work_days = EXCLUDED.work_days,
        break_rules = EXCLUDED.break_rules,
        updated_at = now()`;
  }

  private async setRoles(
    tx: Prisma.TransactionClient,
    shopId: string,
    staffId: string,
    roleIds: string[],
  ) {
    if (roleIds.length < 1)
      throw new BadRequestException('Assign at least one staff role.');
    const roles = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM staff_roles WHERE shop_id = ${shopId}::uuid
        AND id = ANY(${roleIds}::uuid[])`;
    if (roles.length !== roleIds.length)
      throw new BadRequestException('Choose roles from this shop.');
    await tx.$executeRaw`DELETE FROM staff_account_roles WHERE staff_id = ${staffId}::uuid AND shop_id = ${shopId}::uuid`;
    await tx.$executeRaw`
      INSERT INTO staff_account_roles (staff_id, shop_id, role_id)
      SELECT ${staffId}::uuid, ${shopId}::uuid, role_id
      FROM unnest(${roleIds}::uuid[]) AS role_id`;
  }

  private async setOverrides(
    tx: Prisma.TransactionClient,
    shopId: string,
    staffId: string,
    overrides: Array<{ permission: StaffPermission; effect: 'allow' | 'deny' }>,
  ) {
    if (
      overrides.some((item) => !STAFF_PERMISSION_KEYS.includes(item.permission))
    ) {
      throw new BadRequestException('Unknown staff permission.');
    }
    if (
      new Set(overrides.map((item) => item.permission)).size !==
      overrides.length
    ) {
      throw new BadRequestException(
        'Only one individual override is allowed per permission.',
      );
    }
    await tx.$executeRaw`DELETE FROM staff_permission_overrides WHERE staff_id = ${staffId}::uuid AND shop_id = ${shopId}::uuid`;
    for (const override of overrides) {
      await tx.$executeRaw`
        INSERT INTO staff_permission_overrides (staff_id, shop_id, permission, effect)
        VALUES (${staffId}::uuid, ${shopId}::uuid, ${override.permission}, ${override.effect})`;
    }
  }

  async login(shopSlug: string, rawUsername: string, password: string) {
    const username = normalizeUsername(rawUsername);
    const [account] = await this.db.$queryRaw<
      (AccountRow & {
        slug: string;
        shop_status: string;
        deleted_at: Date | null;
      })[]
    >`
      SELECT a.id, a.shop_id, a.username, a.display_name, a.password_hash, a.status,
        a.must_change_password, a.location_exempt, sh.slug, sh.status AS shop_status,
        sh.deleted_at
      FROM staff_accounts a JOIN shops sh ON sh.id = a.shop_id
      WHERE sh.slug = ${shopSlug.trim().toLowerCase()} AND a.username = ${username}
      LIMIT 1`;
    if (
      !account ||
      account.status !== 'active' ||
      !(await compare(password, account.password_hash))
    ) {
      throw new UnauthorizedException({
        code: 'INVALID_CREDENTIALS',
        message: 'Check the shop, username and password, then try again.',
      });
    }
    if (account.deleted_at || account.shop_status !== 'approved') {
      throw new ForbiddenException({
        code:
          account.shop_status === 'suspended'
            ? 'SHOP_SUSPENDED'
            : 'SHOP_UNAVAILABLE',
        message: 'This shop is not available for staff sign in.',
      });
    }
    const expiresAt = new Date(Date.now() + STAFF_SESSION_SECONDS * 1000);
    const [session] = await this.db.$queryRaw<{ id: string }[]>`
      INSERT INTO staff_sessions (staff_id, shop_id, expires_at)
      VALUES (${account.id}::uuid, ${account.shop_id}::uuid, ${expiresAt}) RETURNING id`;
    const accessToken = await this.jwt.signAsync(
      { sub: account.id, sid: session.id, kind: 'staff' },
      { expiresIn: STAFF_SESSION_SECONDS },
    );
    const effective = await this.identities.getStaffPermissions(
      account.id,
      account.shop_id,
    );
    return {
      accessToken,
      expiresIn: STAFF_SESSION_SECONDS,
      mustChangePassword: account.must_change_password,
      staff: {
        id: account.id,
        shopId: account.shop_id,
        shopSlug: account.slug,
        username: account.username,
        displayName: account.display_name,
        roleKeys: effective.roleKeys,
        permissions: effective.permissions,
      },
    };
  }

  async changePassword(
    identity: StaffSessionIdentity,
    currentPassword: string,
    newPassword: string,
  ) {
    if (currentPassword === newPassword)
      throw new BadRequestException(
        'Choose a new password different from the current one.',
      );
    const account = await this.account(identity.shopId, identity.staffId);
    if (!(await compare(currentPassword, account.password_hash))) {
      throw new UnauthorizedException('The current password is incorrect.');
    }
    const passwordHash = await hash(newPassword, 12);
    await this.db.$transaction(async (tx) => {
      await tx.$executeRaw`
        UPDATE staff_accounts SET password_hash = ${passwordHash}, must_change_password = false,
          updated_at = now() WHERE id = ${identity.staffId}::uuid AND shop_id = ${identity.shopId}::uuid`;
      await tx.$executeRaw`
        UPDATE staff_sessions SET revoked_at = now()
        WHERE staff_id = ${identity.staffId}::uuid AND shop_id = ${identity.shopId}::uuid
          AND id <> ${identity.sessionId}::uuid AND revoked_at IS NULL`;
    });
    return { passwordChanged: true };
  }

  async logout(identity: StaffSessionIdentity) {
    await this.db.$executeRaw`
      UPDATE staff_sessions SET revoked_at = now()
      WHERE id = ${identity.sessionId}::uuid AND staff_id = ${identity.staffId}::uuid
        AND shop_id = ${identity.shopId}::uuid AND revoked_at IS NULL`;
    return { loggedOut: true };
  }

  async createStaff(
    shopId: string,
    ownerId: string,
    input: CreateStaffDto,
    shopSlug: string,
  ) {
    const username = normalizeUsername(input.username);
    const temporaryPassword = passwordForCopy();
    const passwordHash = await hash(temporaryPassword, 12);
    let staffId = '';
    try {
      await this.db.$transaction(async (tx) => {
        const [created] = await tx.$queryRaw<{ id: string }[]>`
          INSERT INTO staff_accounts (shop_id, username, display_name, password_hash, created_by, location_exempt)
          VALUES (${shopId}::uuid, ${username}, ${input.displayName.trim()}, ${passwordHash}, ${ownerId}::uuid, ${input.locationExempt ?? false})
          RETURNING id`;
        staffId = created.id;
        await this.setRoles(tx, shopId, staffId, input.roleIds);
        await this.setOverrides(
          tx,
          shopId,
          staffId,
          input.permissionOverrides ?? [],
        );
        await this.saveSchedule(tx, shopId, staffId, input.schedule);
        await this.reviewEvent(
          tx,
          shopId,
          ownerId,
          'staff_account',
          staffId,
          'created',
          null,
          {
            username,
            displayName: input.displayName.trim(),
            roleIds: input.roleIds,
          },
        );
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ConflictException(
          'That username is already used in this shop.',
        );
      }
      throw error;
    }
    return {
      staff: await this.getStaff(shopId, staffId),
      credentials: {
        username,
        temporaryPassword,
        loginUrl: `/staff/login?shop=${encodeURIComponent(shopSlug)}`,
      },
    };
  }

  async listStaff(shopId: string): Promise<StaffAccountSummary[]> {
    const accounts = await this.db.$queryRaw<
      Omit<AccountRow, 'password_hash'>[]
    >`
      SELECT id, shop_id, username, display_name, status, must_change_password, location_exempt
      FROM staff_accounts WHERE shop_id = ${shopId}::uuid ORDER BY display_name, username`;
    return Promise.all(
      accounts.map(async (account) => {
        const [roles, overrides, schedule] = await Promise.all([
          this.db.$queryRaw<StaffRoleRow[]>`
          SELECT r.id, r.shop_id, r.role_key, r.name, r.permissions, r.is_predefined
          FROM staff_account_roles ar JOIN staff_roles r ON r.id = ar.role_id AND r.shop_id = ar.shop_id
          WHERE ar.staff_id = ${account.id}::uuid AND ar.shop_id = ${shopId}::uuid ORDER BY r.name`,
          this.db.$queryRaw<{ permission: string; effect: 'allow' | 'deny' }[]>`
          SELECT permission, effect FROM staff_permission_overrides
          WHERE staff_id = ${account.id}::uuid AND shop_id = ${shopId}::uuid ORDER BY permission`,
          this.schedule(shopId, account.id),
        ]);
        const permissionSet = new Set(
          roles.flatMap((role) => role.permissions),
        );
        for (const override of overrides) {
          if (override.effect === 'deny')
            permissionSet.delete(override.permission);
          else permissionSet.add(override.permission);
        }
        return {
          id: account.id,
          shopId,
          username: account.username,
          displayName: account.display_name,
          status: account.status,
          mustChangePassword: account.must_change_password,
          locationExempt: account.location_exempt,
          roleIds: roles.map((role) => role.id),
          roleNames: roles.map((role) => role.name),
          permissions: [...permissionSet]
            .filter((item): item is StaffPermission =>
              STAFF_PERMISSION_KEYS.includes(item as StaffPermission),
            )
            .sort(),
          permissionOverrides: overrides.filter(
            (
              item,
            ): item is {
              permission: StaffPermission;
              effect: 'allow' | 'deny';
            } =>
              STAFF_PERMISSION_KEYS.includes(
                item.permission as StaffPermission,
              ),
          ),
          schedule: schedule
            ? {
                scheduleType: schedule.scheduleType,
                monthlyTargetMinutes: schedule.monthlyTargetMinutes,
                dailyFallbackMinutes: schedule.dailyFallbackMinutes,
                startMinute: schedule.startMinute,
                endMinute: schedule.endMinute,
                workDays: schedule.workDays,
                breakRules: schedule.breakRules ?? [],
              }
            : null,
        };
      }),
    );
  }

  async getStaff(shopId: string, staffId: string) {
    const [account] = await this.listStaff(shopId).then((items) =>
      items.filter((item) => item.id === staffId),
    );
    if (!account) throw new NotFoundException('Staff account not found');
    return account;
  }

  async updateStaff(
    shopId: string,
    ownerId: string,
    staffId: string,
    input: UpdateStaffDto,
  ) {
    const before = await this.getStaff(shopId, staffId);
    await this.db.$transaction(async (tx) => {
      await tx.$executeRaw`
        UPDATE staff_accounts SET
          display_name = COALESCE(${input.displayName?.trim() ?? null}, display_name),
          status = COALESCE(${input.status ?? null}, status),
          location_exempt = COALESCE(${input.locationExempt ?? null}, location_exempt),
          updated_at = now()
        WHERE id = ${staffId}::uuid AND shop_id = ${shopId}::uuid`;
      if (input.roleIds !== undefined)
        await this.setRoles(tx, shopId, staffId, input.roleIds);
      if (input.permissionOverrides !== undefined)
        await this.setOverrides(tx, shopId, staffId, input.permissionOverrides);
      if (input.schedule)
        await this.saveSchedule(tx, shopId, staffId, input.schedule);
      if (input.status === 'disabled') {
        await tx.$executeRaw`
          UPDATE staff_sessions SET revoked_at = now()
          WHERE staff_id = ${staffId}::uuid AND shop_id = ${shopId}::uuid AND revoked_at IS NULL`;
      }
      await this.reviewEvent(
        tx,
        shopId,
        ownerId,
        'staff_account',
        staffId,
        'updated',
        before,
        input,
      );
    });
    return this.getStaff(shopId, staffId);
  }

  async resetCredentials(
    shopId: string,
    ownerId: string,
    staffId: string,
    shopSlug: string,
  ) {
    const account = await this.account(shopId, staffId);
    const temporaryPassword = passwordForCopy();
    const passwordHash = await hash(temporaryPassword, 12);
    await this.db.$transaction(async (tx) => {
      await tx.$executeRaw`
        UPDATE staff_accounts SET password_hash = ${passwordHash}, must_change_password = true,
          updated_at = now() WHERE id = ${staffId}::uuid AND shop_id = ${shopId}::uuid`;
      await tx.$executeRaw`
        UPDATE staff_sessions SET revoked_at = now()
        WHERE staff_id = ${staffId}::uuid AND shop_id = ${shopId}::uuid AND revoked_at IS NULL`;
      await this.reviewEvent(
        tx,
        shopId,
        ownerId,
        'staff_account',
        staffId,
        'credentials_reset',
        null,
        { username: account.username },
      );
    });
    return {
      credentials: {
        username: account.username,
        temporaryPassword,
        loginUrl: `/staff/login?shop=${encodeURIComponent(shopSlug)}`,
      },
    };
  }

  async listRoles(shopId: string) {
    return this.db.$queryRaw<StaffRoleRow[]>`
      SELECT id, shop_id, role_key, name, permissions, is_predefined
      FROM staff_roles WHERE shop_id = ${shopId}::uuid ORDER BY is_predefined DESC, name`;
  }

  async createRole(shopId: string, ownerId: string, input: CreateStaffRoleDto) {
    const [role] = await this.db.$queryRaw<StaffRoleRow[]>`
      INSERT INTO staff_roles (shop_id, role_key, name, permissions)
      VALUES (${shopId}::uuid, ${input.roleKey}, ${input.name.trim()}, ${input.permissions}::text[])
      RETURNING id, shop_id, role_key, name, permissions, is_predefined`;
    await this.reviewEvent(
      this.db,
      shopId,
      ownerId,
      'staff_role',
      role.id,
      'created',
      null,
      role,
    );
    return role;
  }

  async updateRole(
    shopId: string,
    ownerId: string,
    roleId: string,
    input: UpdateStaffRoleDto,
  ) {
    const [before] = await this.db.$queryRaw<StaffRoleRow[]>`
      SELECT id, shop_id, role_key, name, permissions, is_predefined
      FROM staff_roles WHERE id = ${roleId}::uuid AND shop_id = ${shopId}::uuid`;
    if (!before) throw new NotFoundException('Staff role not found');
    const [role] = await this.db.$queryRaw<StaffRoleRow[]>`
      UPDATE staff_roles SET name = COALESCE(${input.name?.trim() ?? null}, name),
        permissions = COALESCE(${input.permissions ?? null}::text[], permissions), updated_at = now()
      WHERE id = ${roleId}::uuid AND shop_id = ${shopId}::uuid
      RETURNING id, shop_id, role_key, name, permissions, is_predefined`;
    await this.reviewEvent(
      this.db,
      shopId,
      ownerId,
      'staff_role',
      roleId,
      'updated',
      before,
      input,
    );
    return role;
  }

  async getLocation(shopId: string) {
    const [location] = await this.db.$queryRaw<LocationRow[]>`
      SELECT center_latitude, center_longitude, radius_meters
      FROM staff_attendance_locations WHERE shop_id = ${shopId}::uuid`;
    return location
      ? {
          latitude: location.center_latitude,
          longitude: location.center_longitude,
          radiusMeters: location.radius_meters,
        }
      : null;
  }

  async shopSlug(shopId: string) {
    const [shop] = await this.db.$queryRaw<{ slug: string }[]>`
      SELECT slug FROM shops WHERE id = ${shopId}::uuid AND deleted_at IS NULL`;
    if (!shop) throw new NotFoundException('Shop not found');
    return shop.slug;
  }

  async setLocation(
    shopId: string,
    ownerId: string,
    input: LocationSettingsDto,
  ) {
    const before = await this.getLocation(shopId);
    const [location] = await this.db.$queryRaw<LocationRow[]>`
      INSERT INTO staff_attendance_locations (shop_id, center_latitude, center_longitude, radius_meters, updated_by)
      VALUES (${shopId}::uuid, ${input.latitude}, ${input.longitude}, ${input.radiusMeters}, ${ownerId}::uuid)
      ON CONFLICT (shop_id) DO UPDATE SET center_latitude = EXCLUDED.center_latitude,
        center_longitude = EXCLUDED.center_longitude, radius_meters = EXCLUDED.radius_meters,
        updated_by = EXCLUDED.updated_by, updated_at = now()
      RETURNING center_latitude, center_longitude, radius_meters`;
    await this.reviewEvent(
      this.db,
      shopId,
      ownerId,
      'staff_attendance_location',
      shopId,
      'updated',
      before,
      input,
    );
    return {
      latitude: location.center_latitude,
      longitude: location.center_longitude,
      radiusMeters: location.radius_meters,
    };
  }

  private assertReady(identity: StaffSessionIdentity) {
    if (identity.mustChangePassword) {
      throw new ForbiddenException({
        code: 'STAFF_PASSWORD_CHANGE_REQUIRED',
        message: 'Set a new password before using the staff panel.',
      });
    }
  }

  private async requirePermission(
    identity: StaffSessionIdentity,
    permission: StaffPermission,
  ) {
    this.assertReady(identity);
    await this.identities.assertStaffPermission(identity, permission);
  }

  async ownProfile(identity: StaffSessionIdentity) {
    const staff = await this.getStaff(identity.shopId, identity.staffId);
    const today = karachiDateKey(new Date());
    const openBreak = await this.openBreak(identity.staffId, identity.shopId);
    const lastPunch = await this.lastPunchType(
      identity.staffId,
      identity.shopId,
    );
    return {
      ...staff,
      clockedIn: lastPunch === 'clock_in',
      currentShift: staff.schedule
        ? {
            scheduleType: staff.schedule.scheduleType,
            startMinute: staff.schedule.startMinute,
            endMinute: staff.schedule.endMinute,
            workDay: staff.schedule.workDays.includes(this.weekday(today)),
          }
        : null,
      today,
      openBreak: openBreak
        ? {
            key: openBreak.break_key,
            name: openBreak.break_name,
            startedAt: openBreak.started_at,
          }
        : null,
    };
  }

  async ownAttendance(identity: StaffSessionIdentity, month?: string) {
    await this.requirePermission(identity, 'attendance.self');
    const selectedMonth = month ?? karachiDateKey(new Date()).slice(0, 7);
    let window: ReturnType<typeof monthWindow>;
    try {
      window = monthWindow(selectedMonth);
    } catch {
      throw new BadRequestException('Month must use YYYY-MM.');
    }
    return this.listAttendance(
      identity.shopId,
      window.startDate,
      window.endDate,
      identity.staffId,
    );
  }

  async ownLeaveTypes(identity: StaffSessionIdentity) {
    await this.requirePermission(identity, 'leave.apply');
    return (await this.listLeaveTypes(identity.shopId)).filter(
      (type) => type.active,
    );
  }

  async ownLeaveRequests(identity: StaffSessionIdentity) {
    await this.requirePermission(identity, 'leave.apply');
    return this.listLeaveRequests(identity.shopId, identity.staffId);
  }

  private weekday(date: string) {
    const utc = new Date(`${date}T00:00:00Z`).getUTCDay();
    return utc === 0 ? 7 : utc;
  }

  private async lastPunchType(staffId: string, shopId: string) {
    const [last] = await this.db.$queryRaw<
      { punch_type: 'clock_in' | 'clock_out' }[]
    >`
      SELECT punch_type FROM staff_effective_punches
      WHERE staff_id = ${staffId}::uuid AND shop_id = ${shopId}::uuid
      ORDER BY occurred_at DESC, recorded_at DESC LIMIT 1`;
    return last?.punch_type ?? null;
  }

  async punch(identity: StaffSessionIdentity, input: PunchDto) {
    await this.requirePermission(identity, 'attendance.self');
    return this.db.$transaction(
      async (tx) => {
        const [account] = await tx.$queryRaw<AccountRow[]>`
        SELECT id, shop_id, username, display_name, password_hash, status,
          must_change_password, location_exempt
        FROM staff_accounts WHERE id = ${identity.staffId}::uuid AND shop_id = ${identity.shopId}::uuid FOR UPDATE`;
        if (!account || account.status !== 'active')
          throw new UnauthorizedException('Staff account is not active.');
        const [last] = await tx.$queryRaw<
          { punch_type: 'clock_in' | 'clock_out' }[]
        >`
        SELECT punch_type FROM staff_effective_punches
        WHERE staff_id = ${identity.staffId}::uuid AND shop_id = ${identity.shopId}::uuid
        ORDER BY occurred_at DESC, recorded_at DESC LIMIT 1`;
        const onShift = last?.punch_type === 'clock_in';
        if (input.startNextShift && !onShift)
          throw new ConflictException(
            'No previous open shift. Refresh attendance.',
          );
        const punchType =
          onShift && !input.startNextShift ? 'clock_out' : 'clock_in';
        let distanceMeters: number | null = null;
        if (!account.location_exempt) {
          const location = await this.getLocation(identity.shopId);
          const coordinatePair =
            input.latitude !== undefined && input.longitude !== undefined;
          const verified = !!location && coordinatePair;
          if (location && coordinatePair) {
            distanceMeters = haversineMeters(
              { latitude: input.latitude!, longitude: input.longitude! },
              { latitude: location.latitude, longitude: location.longitude },
            );
          }
          const outsideRadius =
            location !== null &&
            distanceMeters !== null &&
            distanceMeters > location.radiusMeters;
          if (!verified || outsideRadius) {
            const attemptedAt = new Date();
            const reason =
              input.reason?.trim() ||
              (!location
                ? 'GPS attendance location is not configured.'
                : !coordinatePair
                  ? 'Device location was unavailable during punch verification.'
                  : `Attempt was ${distanceMeters} meters from the configured attendance radius.`);
            const [correction] = await tx.$queryRaw<{ id: string }[]>`
            INSERT INTO staff_attendance_corrections (staff_id, shop_id, punch_type, attempted_at, latitude, longitude, reason)
            VALUES (${identity.staffId}::uuid, ${identity.shopId}::uuid, ${punchType}, ${attemptedAt},
              ${input.latitude ?? null}, ${input.longitude ?? null}, ${reason}) RETURNING id`;
            return {
              verified: false,
              correctionRequested: true,
              correctionId: correction.id,
              distanceMeters,
              reason,
            };
          }
        }
        const [openBreak] = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM staff_break_entries WHERE staff_id = ${identity.staffId}::uuid
          AND shop_id = ${identity.shopId}::uuid AND status = 'in_progress' LIMIT 1`;
        if (openBreak)
          throw new ConflictException(
            'End the active break before changing shifts.',
          );
        const [punch] = await tx.$queryRaw<{ id: string; occurred_at: Date }[]>`
        INSERT INTO staff_attendance_punches (
          staff_id, shop_id, punch_type, occurred_at, latitude, longitude, distance_meters, source, verification_method
        ) VALUES (
          ${identity.staffId}::uuid, ${identity.shopId}::uuid, ${punchType}, clock_timestamp(),
          ${account.location_exempt ? null : (input.latitude ?? null)},
          ${account.location_exempt ? null : (input.longitude ?? null)}, ${distanceMeters}, 'staff',
          ${account.location_exempt ? 'exempt' : 'gps'}
        ) RETURNING id, occurred_at`;
        return {
          verified: true,
          punchType,
          punchId: punch.id,
          occurredAt: punch.occurred_at,
          distanceMeters,
        };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted },
    );
  }

  async requestCorrection(
    identity: StaffSessionIdentity,
    input: CorrectionRequestDto,
  ) {
    await this.requirePermission(identity, 'attendance.self');
    const attemptedAt = new Date(input.attemptedAt);
    if (attemptedAt.getTime() > Date.now() + 60_000) {
      throw new BadRequestException(
        'A correction cannot be set in the future.',
      );
    }
    if (input.originalPunchId) {
      const [original] = await this.db.$queryRaw<{ id: string }[]>`
        SELECT id FROM staff_effective_punches WHERE id=${input.originalPunchId}::uuid
        AND staff_id=${identity.staffId}::uuid AND shop_id=${identity.shopId}::uuid`;
      if (!original) throw new NotFoundException('Original punch unavailable.');
    }
    const [correction] = await this.db.$queryRaw<{ id: string }[]>`
      INSERT INTO staff_attendance_corrections (
        staff_id, shop_id, punch_type, attempted_at, latitude, longitude, reason, original_punch_id
      ) VALUES (
        ${identity.staffId}::uuid, ${identity.shopId}::uuid, ${input.punchType}, ${attemptedAt},
        ${input.latitude ?? null}, ${input.longitude ?? null}, ${input.reason.trim()}, ${input.originalPunchId ?? null}::uuid
      ) RETURNING id`;
    return { id: correction.id, status: 'pending' };
  }

  async listAttendance(
    shopId: string,
    startDate: string,
    endDate: string,
    staffId?: string,
  ) {
    if (startDate > endDate)
      throw new BadRequestException(
        'Start date must be on or before end date.',
      );
    const startAt = karachiMidnightUtc(startDate);
    const endAt = karachiMidnightUtc(nextKarachiDate(endDate));
    const [punches, corrections, breaks] = await Promise.all([
      this.db.$queryRaw<Record<string, unknown>[]>`
        SELECT p.id, p.staff_id AS "staffId", a.display_name AS "displayName",
          EXISTS(SELECT 1 FROM staff_attendance_corrections r WHERE r.original_punch_id=p.id AND r.status='approved') AS replaced,
          p.punch_type AS "punchType", p.occurred_at AS "occurredAt", p.latitude,
          p.longitude, p.distance_meters AS "distanceMeters", p.source, p.verification_method AS "verificationMethod"
        FROM staff_attendance_punches p JOIN staff_accounts a ON a.id = p.staff_id AND a.shop_id = p.shop_id
        WHERE p.shop_id = ${shopId}::uuid AND p.occurred_at >= ${startAt} AND p.occurred_at < ${endAt}
          AND (${staffId ?? null}::uuid IS NULL OR p.staff_id = ${staffId ?? null}::uuid)
        ORDER BY p.occurred_at DESC LIMIT 1000`,
      this.db.$queryRaw<Record<string, unknown>[]>`
        SELECT c.id, c.staff_id AS "staffId", a.display_name AS "displayName",
          c.original_punch_id AS "originalPunchId",
          (SELECT occurred_at FROM staff_attendance_punches p WHERE p.id=c.original_punch_id) AS "originalTime",
          c.punch_type AS "punchType", c.attempted_at AS "attemptedAt", c.latitude,
          c.longitude, c.reason, c.status, c.reviewed_at AS "reviewedAt", c.decision_note AS "decisionNote"
        FROM staff_attendance_corrections c JOIN staff_accounts a ON a.id = c.staff_id AND a.shop_id = c.shop_id
        WHERE c.shop_id = ${shopId}::uuid AND c.attempted_at >= ${startAt} AND c.attempted_at < ${endAt}
          AND (${staffId ?? null}::uuid IS NULL OR c.staff_id = ${staffId ?? null}::uuid)
        ORDER BY c.created_at DESC LIMIT 1000`,
      this.db.$queryRaw<Record<string, unknown>[]>`
        SELECT b.id, b.staff_id AS "staffId", a.display_name AS "displayName", b.break_key AS "breakKey",
          b.break_name AS "breakName", b.started_at AS "startedAt", b.ended_at AS "endedAt",
          b.total_minutes AS "totalMinutes", b.paid_minutes AS "paidMinutes", b.unpaid_minutes AS "unpaidMinutes", b.status, b.missed_end AS "missedEnd"
        FROM staff_break_entries b JOIN staff_accounts a ON a.id = b.staff_id AND a.shop_id = b.shop_id
        WHERE b.shop_id = ${shopId}::uuid
          AND ((b.started_at >= ${startAt} AND b.started_at < ${endAt})
            OR b.status = 'in_progress' OR (b.status = 'review' AND b.missed_end))
          AND (${staffId ?? null}::uuid IS NULL OR b.staff_id = ${staffId ?? null}::uuid)
        ORDER BY b.started_at DESC LIMIT 1000`,
    ]);
    return { punches, corrections, breaks };
  }

  async decideCorrection(
    shopId: string,
    ownerId: string,
    correctionId: string,
    input: CorrectionDecisionDto,
  ) {
    return this.db.$transaction(async (tx) => {
      const [correction] = await tx.$queryRaw<Record<string, unknown>[]>`
        SELECT id, staff_id, shop_id, original_punch_id, punch_type, attempted_at, latitude, longitude, status
        FROM staff_attendance_corrections
        WHERE id = ${correctionId}::uuid AND shop_id = ${shopId}::uuid FOR UPDATE`;
      if (!correction)
        throw new NotFoundException('Attendance correction not found');
      if (correction.status !== 'pending')
        throw new ConflictException('This correction was already reviewed.');
      let resolvedPunchId: string | null = null;
      if (input.decision === 'approve') {
        if (correction.original_punch_id) {
          await tx.$queryRaw`SELECT id FROM staff_attendance_punches WHERE id=${correction.original_punch_id}::uuid FOR UPDATE`;
          const [active] = await tx.$queryRaw<{ id: string }[]>`
            SELECT id FROM staff_effective_punches WHERE id=${correction.original_punch_id}::uuid
              AND shop_id=${shopId}::uuid AND staff_id=${correction.staff_id}::uuid`;
          if (!active)
            throw new ConflictException('This punch was already replaced.');
        }
        const [punch] = await tx.$queryRaw<{ id: string }[]>`
          INSERT INTO staff_attendance_punches (
            staff_id, shop_id, punch_type, occurred_at, latitude, longitude, source,
            verification_method, correction_id
          ) VALUES (
            ${correction.staff_id}::uuid, ${shopId}::uuid, ${correction.punch_type}, ${correction.attempted_at},
            ${correction.latitude as number | null}, ${correction.longitude as number | null},
            'owner_correction', 'owner_correction', ${correctionId}::uuid
          ) RETURNING id`;
        resolvedPunchId = punch.id;
      }
      const status = input.decision === 'approve' ? 'approved' : 'rejected';
      await tx.$executeRaw`
        UPDATE staff_attendance_corrections SET status = ${status}, reviewed_by = ${ownerId}::uuid,
          reviewed_at = now(), decision_note = ${input.note?.trim() ?? null}, resolved_punch_id = ${resolvedPunchId}::uuid
        WHERE id = ${correctionId}::uuid AND shop_id = ${shopId}::uuid`;
      await this.reviewEvent(
        tx,
        shopId,
        ownerId,
        'attendance_correction',
        correctionId,
        status,
        correction,
        {
          note: input.note?.trim() ?? null,
          resolvedPunchId,
        },
      );
      return { id: correctionId, status, resolvedPunchId };
    });
  }

  private async openBreak(staffId: string, shopId: string) {
    const [open] = await this.db.$queryRaw<BreakRow[]>`
      SELECT id, staff_id, shop_id, break_key, break_name, started_at, ended_at,
        total_minutes, paid_minutes, unpaid_minutes, status
      FROM staff_break_entries WHERE staff_id = ${staffId}::uuid AND shop_id = ${shopId}::uuid
        AND status = 'in_progress' ORDER BY started_at DESC LIMIT 1`;
    return open;
  }

  async startBreak(identity: StaffSessionIdentity, breakKey: string) {
    await this.requirePermission(identity, 'attendance.self');
    return this.db.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT id FROM staff_accounts WHERE id = ${identity.staffId}::uuid AND shop_id = ${identity.shopId}::uuid FOR UPDATE`;
        const [last] = await tx.$queryRaw<
          { punch_type: 'clock_in' | 'clock_out' }[]
        >`
        SELECT punch_type FROM staff_effective_punches
        WHERE staff_id = ${identity.staffId}::uuid AND shop_id = ${identity.shopId}::uuid
        ORDER BY occurred_at DESC, recorded_at DESC LIMIT 1`;
        if (last?.punch_type !== 'clock_in')
          throw new ConflictException('Clock in before starting a break.');
        const [open] = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM staff_break_entries WHERE staff_id = ${identity.staffId}::uuid
          AND shop_id = ${identity.shopId}::uuid AND status = 'in_progress' LIMIT 1`;
        if (open)
          throw new ConflictException(
            'End the current break before starting another.',
          );
        const schedule = await this.schedule(identity.shopId, identity.staffId);
        const rule = schedule?.breakRules?.find(
          (item) => item.key === breakKey,
        );
        if (!rule)
          throw new BadRequestException(
            'This break type is not configured for your schedule.',
          );
        const [entry] = await tx.$queryRaw<{ id: string; started_at: Date }[]>`
        INSERT INTO staff_break_entries (staff_id, shop_id, break_key, break_name, started_at, status)
        VALUES (${identity.staffId}::uuid, ${identity.shopId}::uuid, ${rule.key}, ${rule.name}, now(), 'in_progress')
        RETURNING id, started_at`;
        return {
          id: entry.id,
          breakKey: rule.key,
          breakName: rule.name,
          startedAt: entry.started_at,
        };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted },
    );
  }

  async endBreak(identity: StaffSessionIdentity) {
    await this.requirePermission(identity, 'attendance.self');
    return this.db.$transaction(async (tx) => {
      const [entry] = await tx.$queryRaw<BreakRow[]>`
        SELECT id, staff_id, shop_id, break_key, break_name, started_at, ended_at,
          total_minutes, paid_minutes, unpaid_minutes, status
        FROM staff_break_entries WHERE staff_id = ${identity.staffId}::uuid
          AND shop_id = ${identity.shopId}::uuid AND status = 'in_progress'
        ORDER BY started_at DESC LIMIT 1 FOR UPDATE`;
      if (!entry)
        throw new ConflictException('There is no active break to end.');
      const endedAt = new Date();
      const totalMinutes = minutesBetween(entry.started_at, endedAt);
      if (totalMinutes < 1)
        throw new BadRequestException('A break must last at least one minute.');
      if (totalMinutes > 10080)
        throw new BadRequestException(
          'Break is over seven days; ask the owner to recover it using the last confirmed break end time.',
        );
      const schedule = await this.schedule(identity.shopId, identity.staffId);
      const rule = schedule?.breakRules?.find(
        (item) => item.key === entry.break_key,
      );
      if (!rule)
        throw new ConflictException(
          'This break rule was removed while the break was active.',
        );
      const localDate = karachiDateKey(entry.started_at);
      const [used] = await tx.$queryRaw<{ used_minutes: number }[]>`
        SELECT COALESCE(SUM(total_minutes), 0)::int AS used_minutes
        FROM staff_break_entries WHERE staff_id = ${identity.staffId}::uuid
          AND shop_id = ${identity.shopId}::uuid AND break_key = ${rule.key}
          AND (started_at AT TIME ZONE 'Asia/Karachi')::date = ${localDate}::date
          AND status IN ('accepted', 'approved')`;
      const remainingLimit =
        rule.limitMinutes > 0
          ? Math.max(0, rule.limitMinutes - used.used_minutes)
          : totalMinutes;
      const split = calculateBreakSplit(
        totalMinutes,
        remainingLimit,
        rule.paid,
        rule.excessPolicy,
      );
      const { paidMinutes, unpaidMinutes } = split;
      const missedEnd = totalMinutes > 1440;
      const status = missedEnd ? 'review' : split.status;
      await tx.$executeRaw`
        UPDATE staff_break_entries SET ended_at = ${endedAt}, total_minutes = ${totalMinutes},
          paid_minutes = ${paidMinutes}, unpaid_minutes = ${unpaidMinutes}, status = ${status}, missed_end = ${missedEnd}
        WHERE id = ${entry.id}::uuid AND shop_id = ${identity.shopId}::uuid AND status = 'in_progress'`;
      return {
        id: entry.id,
        startedAt: entry.started_at,
        endedAt,
        totalMinutes,
        paidMinutes,
        unpaidMinutes,
        status,
        missedEnd,
        warning: split.warning
          ? `The ${rule.name.toLowerCase()} limit was exceeded by ${split.excessMinutes} minutes.`
          : undefined,
      };
    });
  }

  async recoverMissedBreak(
    shopId: string,
    ownerId: string,
    breakId: string,
    input: RecoverMissedBreakDto,
  ) {
    const endedAt = new Date(input.endedAt);
    if (!Number.isFinite(endedAt.getTime()) || endedAt > new Date())
      throw new BadRequestException(
        'Break end time must be a valid past time.',
      );
    return this.db.$transaction(async (tx) => {
      const [entry] = await tx.$queryRaw<BreakRow[]>`
        SELECT id, staff_id, shop_id, break_key, break_name, started_at, ended_at,
          total_minutes, paid_minutes, unpaid_minutes, status, missed_end
        FROM staff_break_entries WHERE id = ${breakId}::uuid AND shop_id = ${shopId}::uuid FOR UPDATE`;
      if (!entry) throw new NotFoundException('Break entry not found');
      if (entry.status !== 'in_progress')
        throw new ConflictException('Only an open break can be recovered.');
      if (endedAt <= entry.started_at)
        throw new BadRequestException(
          'Break end time must be after its start time.',
        );
      const totalMinutes = minutesBetween(entry.started_at, endedAt);
      if (totalMinutes > 10080)
        throw new BadRequestException(
          'Recovered breaks cannot exceed seven days.',
        );
      const schedule = await this.schedule(shopId, entry.staff_id);
      const rule = schedule?.breakRules?.find(
        (item) => item.key === entry.break_key,
      );
      let paidMinutes = 0;
      let unpaidMinutes = totalMinutes;
      if (rule) {
        const localDate = karachiDateKey(entry.started_at);
        const [used] = await tx.$queryRaw<{ used_minutes: number }[]>`
          SELECT COALESCE(SUM(total_minutes), 0)::int AS used_minutes
          FROM staff_break_entries WHERE staff_id = ${entry.staff_id}::uuid
            AND shop_id = ${shopId}::uuid AND break_key = ${rule.key}
            AND (started_at AT TIME ZONE 'Asia/Karachi')::date = ${localDate}::date
            AND status IN ('accepted', 'approved')`;
        const remaining =
          rule.limitMinutes > 0
            ? Math.max(0, rule.limitMinutes - used.used_minutes)
            : totalMinutes;
        const split = calculateBreakSplit(
          totalMinutes,
          remaining,
          rule.paid,
          rule.excessPolicy,
        );
        paidMinutes = split.paidMinutes;
        unpaidMinutes = split.unpaidMinutes;
      }
      await tx.$executeRaw`
        UPDATE staff_break_entries SET ended_at = ${endedAt}, total_minutes = ${totalMinutes},
          paid_minutes = ${paidMinutes}, unpaid_minutes = ${unpaidMinutes}, status = 'review', missed_end = true
        WHERE id = ${breakId}::uuid AND shop_id = ${shopId}::uuid AND status = 'in_progress'`;
      await this.reviewEvent(
        tx,
        shopId,
        ownerId,
        'break_entry',
        breakId,
        'recovered_for_review',
        entry,
        {
          endedAt,
          totalMinutes,
          paidMinutes,
          unpaidMinutes,
          reason: input.reason.trim(),
        },
      );
      return {
        id: breakId,
        status: 'review',
        endedAt,
        totalMinutes,
        paidMinutes,
        unpaidMinutes,
        missedEnd: true,
      };
    });
  }

  async decideBreak(
    shopId: string,
    ownerId: string,
    breakId: string,
    input: BreakDecisionDto,
  ) {
    return this.db.$transaction(async (tx) => {
      const [entry] = await tx.$queryRaw<BreakRow[]>`
        SELECT id, staff_id, shop_id, break_key, break_name, started_at, ended_at,
          total_minutes, paid_minutes, unpaid_minutes, status
        FROM staff_break_entries WHERE id = ${breakId}::uuid AND shop_id = ${shopId}::uuid FOR UPDATE`;
      if (!entry) throw new NotFoundException('Break entry not found');
      if (entry.status !== 'review')
        throw new ConflictException('This break does not need review.');
      const status = input.decision === 'approve' ? 'approved' : 'rejected';
      await tx.$executeRaw`
        UPDATE staff_break_entries SET status = ${status},
          paid_minutes = ${input.decision === 'approve' ? entry.paid_minutes : 0},
          unpaid_minutes = ${input.decision === 'approve' ? entry.unpaid_minutes : entry.total_minutes},
          reviewed_by = ${ownerId}::uuid, reviewed_at = now()
        WHERE id = ${breakId}::uuid AND shop_id = ${shopId}::uuid`;
      await this.reviewEvent(
        tx,
        shopId,
        ownerId,
        'break_entry',
        breakId,
        status,
        entry,
        {
          note: input.note?.trim() ?? null,
          paidMinutes: input.decision === 'approve' ? entry.paid_minutes : 0,
          unpaidMinutes:
            input.decision === 'approve'
              ? entry.unpaid_minutes
              : entry.total_minutes,
        },
      );
      return { id: breakId, status };
    });
  }

  listLeaveTypes(shopId: string) {
    return this.db.$queryRaw<LeaveTypeRow[]>`
      SELECT id, shop_id, name, period, allowance_minutes, carry_forward_minutes,
        credit_scheduled_hours, active
      FROM staff_leave_types WHERE shop_id = ${shopId}::uuid ORDER BY active DESC, name`;
  }

  async leaveBalances(
    shopId: string,
    staffId: string,
    date = karachiDateKey(new Date()),
  ) {
    await this.account(shopId, staffId);
    const types = await this.listLeaveTypes(shopId);
    return Promise.all(
      types.map(async (type) => ({
        leaveType: type,
        balance: type.active
          ? await this.leaveBalance(this.db, shopId, staffId, type, date)
          : null,
      })),
    );
  }

  async setLeaveAllowance(
    shopId: string,
    ownerId: string,
    staffId: string,
    leaveTypeId: string,
    input: StaffLeaveAllowanceDto,
  ) {
    await this.account(shopId, staffId);
    const [leaveType] = await this.db.$queryRaw<LeaveTypeRow[]>`
      SELECT id, shop_id, name, period, allowance_minutes, carry_forward_minutes,
        credit_scheduled_hours, active FROM staff_leave_types
      WHERE id = ${leaveTypeId}::uuid AND shop_id = ${shopId}::uuid`;
    if (!leaveType) throw new NotFoundException('Leave type not found');
    const [previous] = await this.db.$queryRaw<
      {
        allowance_override_minutes: number | null;
        carry_forward_override_minutes: number | null;
      }[]
    >`
      SELECT allowance_override_minutes, carry_forward_override_minutes
      FROM staff_leave_allowances WHERE staff_id = ${staffId}::uuid
        AND shop_id = ${shopId}::uuid AND leave_type_id = ${leaveTypeId}::uuid`;
    const allowance = Object.hasOwn(input, 'allowanceOverrideMinutes')
      ? (input.allowanceOverrideMinutes ?? null)
      : (previous?.allowance_override_minutes ?? null);
    const carry = Object.hasOwn(input, 'carryForwardOverrideMinutes')
      ? (input.carryForwardOverrideMinutes ?? null)
      : (previous?.carry_forward_override_minutes ?? null);
    if (allowance === null && carry === null) {
      await this.db.$executeRaw`
        DELETE FROM staff_leave_allowances WHERE staff_id = ${staffId}::uuid
          AND shop_id = ${shopId}::uuid AND leave_type_id = ${leaveTypeId}::uuid`;
    } else {
      await this.db.$executeRaw`
        INSERT INTO staff_leave_allowances (
          staff_id, shop_id, leave_type_id, allowance_override_minutes, carry_forward_override_minutes
        ) VALUES (
          ${staffId}::uuid, ${shopId}::uuid, ${leaveTypeId}::uuid, ${allowance}, ${carry}
        ) ON CONFLICT (staff_id, leave_type_id) DO UPDATE SET
          allowance_override_minutes = EXCLUDED.allowance_override_minutes,
          carry_forward_override_minutes = EXCLUDED.carry_forward_override_minutes, updated_at = now()`;
    }
    await this.reviewEvent(
      this.db,
      shopId,
      ownerId,
      'staff_leave_allowance',
      staffId,
      'updated',
      previous ?? null,
      {
        leaveTypeId,
        allowanceOverrideMinutes: allowance,
        carryForwardOverrideMinutes: carry,
      },
    );
    return this.leaveBalances(shopId, staffId);
  }

  async createLeaveType(
    shopId: string,
    ownerId: string,
    input: CreateLeaveTypeDto,
  ) {
    try {
      const [type] = await this.db.$queryRaw<LeaveTypeRow[]>`
        INSERT INTO staff_leave_types (
          shop_id, name, period, allowance_minutes, carry_forward_minutes, credit_scheduled_hours
        ) VALUES (
          ${shopId}::uuid, ${input.name.trim()}, ${input.period}, ${input.allowanceMinutes},
          ${input.carryForwardMinutes ?? 0}, ${input.creditScheduledHours ?? true}
        ) RETURNING id, shop_id, name, period, allowance_minutes,
          carry_forward_minutes, credit_scheduled_hours, active`;
      await this.reviewEvent(
        this.db,
        shopId,
        ownerId,
        'leave_type',
        type.id,
        'created',
        null,
        type,
      );
      return type;
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ConflictException(
          'A leave type with this name already exists.',
        );
      }
      throw error;
    }
  }

  async updateLeaveType(
    shopId: string,
    ownerId: string,
    typeId: string,
    input: UpdateLeaveTypeDto,
  ) {
    const [before] = await this.db.$queryRaw<LeaveTypeRow[]>`
      SELECT id, shop_id, name, period, allowance_minutes, carry_forward_minutes,
        credit_scheduled_hours, active
      FROM staff_leave_types WHERE id = ${typeId}::uuid AND shop_id = ${shopId}::uuid`;
    if (!before) throw new NotFoundException('Leave type not found');
    const [type] = await this.db.$queryRaw<LeaveTypeRow[]>`
      UPDATE staff_leave_types SET
        name = COALESCE(${input.name?.trim() ?? null}, name),
        allowance_minutes = COALESCE(${input.allowanceMinutes ?? null}, allowance_minutes),
        carry_forward_minutes = COALESCE(${input.carryForwardMinutes ?? null}, carry_forward_minutes),
        credit_scheduled_hours = COALESCE(${input.creditScheduledHours ?? null}, credit_scheduled_hours),
        active = COALESCE(${input.active ?? null}, active), updated_at = now()
      WHERE id = ${typeId}::uuid AND shop_id = ${shopId}::uuid
      RETURNING id, shop_id, name, period, allowance_minutes,
        carry_forward_minutes, credit_scheduled_hours, active`;
    await this.reviewEvent(
      this.db,
      shopId,
      ownerId,
      'leave_type',
      typeId,
      'updated',
      before,
      input,
    );
    return type;
  }

  private periodBounds(period: 'monthly' | 'annual', date: string) {
    const [year, month] = date.split('-').map(Number);
    if (period === 'annual') {
      return { start: `${year}-01-01`, next: `${year + 1}-01-01`, index: year };
    }
    const start = `${year}-${String(month).padStart(2, '0')}-01`;
    const nextDate = new Date(Date.UTC(year, month, 1));
    const next = `${nextDate.getUTCFullYear()}-${String(nextDate.getUTCMonth() + 1).padStart(2, '0')}-01`;
    return { start, next, index: year * 12 + month - 1 };
  }

  private periodAtIndex(period: 'monthly' | 'annual', index: number) {
    if (period === 'annual') return `${index}-01-01`;
    const year = Math.floor(index / 12);
    const month = (index % 12) + 1;
    return `${year}-${String(month).padStart(2, '0')}-01`;
  }

  private async leaveBalance(
    tx: Prisma.TransactionClient | PrismaClient,
    shopId: string,
    staffId: string,
    leaveType: LeaveTypeRow,
    date: string,
  ) {
    const bounds = this.periodBounds(leaveType.period, date);
    const [override] = await tx.$queryRaw<
      {
        allowance_override_minutes: number | null;
        carry_forward_override_minutes: number | null;
        eligible_from: string;
      }[]
    >`
      SELECT o.allowance_override_minutes, o.carry_forward_override_minutes,
        (GREATEST(a.created_at, t.created_at) AT TIME ZONE 'Asia/Karachi')::date::text AS eligible_from
      FROM staff_accounts a JOIN staff_leave_types t ON t.shop_id = a.shop_id
      LEFT JOIN staff_leave_allowances o ON o.staff_id = a.id AND o.shop_id = a.shop_id AND o.leave_type_id = t.id
      WHERE a.id = ${staffId}::uuid AND a.shop_id = ${shopId}::uuid AND t.id = ${leaveType.id}::uuid`;
    const firstIndex = Math.min(
      bounds.index,
      this.periodBounds(leaveType.period, override?.eligible_from ?? date)
        .index,
    );
    const rangeStart = this.periodAtIndex(leaveType.period, firstIndex);
    const allowance =
      override?.allowance_override_minutes ?? leaveType.allowance_minutes;
    const carryLimit =
      override?.carry_forward_override_minutes ??
      leaveType.carry_forward_minutes;
    const uses = await tx.$queryRaw<
      { period_start: string; used_minutes: number }[]
    >`
      SELECT date_trunc(${leaveType.period === 'monthly' ? 'month' : 'year'}, start_date)::date::text AS period_start,
        COALESCE(SUM(paid_minutes), 0)::int AS used_minutes
      FROM staff_leave_requests WHERE shop_id = ${shopId}::uuid AND staff_id = ${staffId}::uuid
        AND leave_type_id = ${leaveType.id}::uuid AND status = 'approved'
        AND start_date >= ${rangeStart}::date AND start_date < ${bounds.next}::date
      GROUP BY period_start
      ORDER BY period_start`;
    const usesByIndex = new Map<number, number>();
    for (const use of uses) {
      const [usedYear, usedMonth] = use.period_start.split('-').map(Number);
      usesByIndex.set(
        leaveType.period === 'annual'
          ? usedYear
          : usedYear * 12 + usedMonth - 1,
        use.used_minutes,
      );
    }
    return calculateLeaveBalance(
      allowance,
      carryLimit,
      usesByIndex,
      firstIndex,
      bounds.index,
    );
  }

  async requestLeave(identity: StaffSessionIdentity, input: LeaveRequestDto) {
    await this.requirePermission(identity, 'leave.apply');
    if (input.startDate > input.endDate)
      throw new BadRequestException('End date must be on or after start date.');
    const [leaveType] = await this.db.$queryRaw<LeaveTypeRow[]>`
      SELECT id, shop_id, name, period, allowance_minutes, carry_forward_minutes,
        credit_scheduled_hours, active
      FROM staff_leave_types WHERE id = ${input.leaveTypeId}::uuid
        AND shop_id = ${identity.shopId}::uuid AND active = true`;
    if (!leaveType) throw new NotFoundException('Active leave type not found');
    const startPeriod = this.periodBounds(leaveType.period, input.startDate);
    const endPeriod = this.periodBounds(leaveType.period, input.endDate);
    if (startPeriod.index !== endPeriod.index) {
      throw new BadRequestException(
        `A ${leaveType.period} leave request must stay within one ${leaveType.period} allowance period.`,
      );
    }
    const schedule = await this.schedule(identity.shopId, identity.staffId);
    if (!schedule)
      throw new ConflictException(
        'Ask the owner to configure your work schedule first.',
      );
    const scheduledMinutes = scheduleMinutesForRange(
      input.startDate,
      input.endDate,
      schedule,
    );
    if (!scheduledMinutes)
      throw new BadRequestException(
        'These dates contain no scheduled work time and do not use leave allowance.',
      );
    const requestedMinutes = input.requestedMinutes ?? scheduledMinutes;
    if (requestedMinutes > scheduledMinutes) {
      throw new BadRequestException(
        'Requested leave cannot exceed the scheduled minutes in this date range.',
      );
    }
    const [request] = await this.db.$queryRaw<Record<string, unknown>[]>`
      INSERT INTO staff_leave_requests (
        staff_id, shop_id, leave_type_id, start_date, end_date, requested_minutes, scheduled_minutes
      ) VALUES (
        ${identity.staffId}::uuid, ${identity.shopId}::uuid, ${leaveType.id}::uuid,
        ${input.startDate}::date, ${input.endDate}::date, ${requestedMinutes}, ${scheduledMinutes}
      ) RETURNING id, start_date AS "startDate", end_date AS "endDate", requested_minutes AS "requestedMinutes",
        scheduled_minutes AS "scheduledMinutes", status`;
    return request;
  }

  async listLeaveRequests(shopId: string, staffId?: string) {
    const requests = await this.db.$queryRaw<Record<string, unknown>[]>`
      SELECT r.id, r.staff_id AS "staffId", a.display_name AS "displayName",
        r.leave_type_id AS "leaveTypeId", t.name AS "leaveTypeName", t.period,
        r.start_date::text AS "startDate", r.end_date::text AS "endDate",
        r.requested_minutes AS "requestedMinutes", r.scheduled_minutes AS "scheduledMinutes",
        r.paid_minutes AS "paidMinutes", r.unpaid_minutes AS "unpaidMinutes",
        r.extra_paid_exception AS "extraPaidException", r.status,
        r.decision_note AS "decisionNote", r.created_at AS "createdAt"
      FROM staff_leave_requests r
      JOIN staff_accounts a ON a.id = r.staff_id AND a.shop_id = r.shop_id
      JOIN staff_leave_types t ON t.id = r.leave_type_id AND t.shop_id = r.shop_id
      WHERE r.shop_id = ${shopId}::uuid AND (${staffId ?? null}::uuid IS NULL OR r.staff_id = ${staffId ?? null}::uuid)
      ORDER BY CASE WHEN r.status = 'pending' THEN 0 ELSE 1 END, r.start_date DESC LIMIT 1000`;
    return Promise.all(
      requests.map(async (request) => {
        const [type] = await this.db.$queryRaw<LeaveTypeRow[]>`
        SELECT id, shop_id, name, period, allowance_minutes, carry_forward_minutes,
          credit_scheduled_hours, active FROM staff_leave_types
        WHERE id = ${String(request.leaveTypeId)}::uuid AND shop_id = ${shopId}::uuid`;
        const balance = type
          ? await this.leaveBalance(
              this.db,
              shopId,
              String(request.staffId),
              type,
              String(request.startDate),
            )
          : null;
        return { ...request, balance };
      }),
    );
  }

  async decideLeave(
    shopId: string,
    ownerId: string,
    requestId: string,
    input: LeaveDecisionDto,
  ) {
    return this.db.$transaction(
      async (tx) => {
        const [target] = await tx.$queryRaw<{ staff_id: string }[]>`
          SELECT staff_id FROM staff_leave_requests
          WHERE id = ${requestId}::uuid AND shop_id = ${shopId}::uuid`;
        if (!target) throw new NotFoundException('Leave request not found');
        await tx.$queryRaw`
          SELECT id FROM staff_accounts WHERE id = ${target.staff_id}::uuid
            AND shop_id = ${shopId}::uuid FOR UPDATE`;
        const [request] = await tx.$queryRaw<Record<string, unknown>[]>`
        SELECT r.id, r.staff_id, r.shop_id, r.leave_type_id, r.start_date::text AS start_date,
          r.end_date::text AS end_date, r.requested_minutes, r.scheduled_minutes, r.status,
          EXISTS (
            SELECT 1 FROM staff_leave_requests other
            WHERE other.shop_id = r.shop_id AND other.staff_id = r.staff_id
              AND other.id <> r.id AND other.status = 'approved'
              AND other.start_date <= r.end_date AND other.end_date >= r.start_date
          ) AS overlaps_approved,
          t.name AS leave_type_name, t.period, t.allowance_minutes, t.carry_forward_minutes,
          t.credit_scheduled_hours, t.active
        FROM staff_leave_requests r JOIN staff_leave_types t
          ON t.id = r.leave_type_id AND t.shop_id = r.shop_id
        WHERE r.id = ${requestId}::uuid AND r.shop_id = ${shopId}::uuid FOR UPDATE OF r`;
        if (!request) throw new NotFoundException('Leave request not found');
        if (request.status !== 'pending')
          throw new ConflictException(
            'This leave request was already reviewed.',
          );
        const status = input.decision === 'approve' ? 'approved' : 'rejected';
        let paidMinutes = 0;
        let unpaidMinutes = 0;
        const extraPaidException = input.extraPaidException ?? false;
        if (status === 'approved') {
          if (request.overlaps_approved) {
            throw new ConflictException(
              'Leave already approved for these dates. Use a single request to split paid and unpaid time.',
            );
          }
          paidMinutes = input.paidMinutes ?? Number(request.requested_minutes);
          unpaidMinutes =
            input.unpaidMinutes ??
            Math.max(0, Number(request.requested_minutes) - paidMinutes);
          if (
            paidMinutes + unpaidMinutes > Number(request.requested_minutes) ||
            paidMinutes + unpaidMinutes > Number(request.scheduled_minutes)
          ) {
            throw new BadRequestException(
              'Paid and unpaid leave minutes cannot exceed the scheduled request.',
            );
          }
          const leaveType: LeaveTypeRow = {
            id: String(request.leave_type_id),
            shop_id: shopId,
            name: String(request.leave_type_name),
            period: request.period as 'monthly' | 'annual',
            allowance_minutes: Number(request.allowance_minutes),
            carry_forward_minutes: Number(request.carry_forward_minutes),
            credit_scheduled_hours: Boolean(request.credit_scheduled_hours),
            active: Boolean(request.active),
          };
          const balance = await this.leaveBalance(
            tx,
            shopId,
            String(request.staff_id),
            leaveType,
            String(request.start_date),
          );
          if (paidMinutes > balance.remainingMinutes && !extraPaidException) {
            throw new BadRequestException(
              `Only ${balance.remainingMinutes} paid leave minutes remain. Mark a one-time extra paid exception to approve more.`,
            );
          }
          if (extraPaidException && paidMinutes <= balance.remainingMinutes) {
            throw new BadRequestException(
              'Use the extra paid exception only when paid minutes exceed the allowance.',
            );
          }
        }
        await tx.$executeRaw`
        UPDATE staff_leave_requests SET status = ${status}, paid_minutes = ${paidMinutes},
          unpaid_minutes = ${unpaidMinutes}, extra_paid_exception = ${status === 'approved' && extraPaidException},
          reviewed_by = ${ownerId}::uuid, reviewed_at = now(), decision_note = ${input.note?.trim() ?? null}
        WHERE id = ${requestId}::uuid AND shop_id = ${shopId}::uuid`;
        await this.reviewEvent(
          tx,
          shopId,
          ownerId,
          'leave_request',
          requestId,
          status,
          request,
          {
            paidMinutes,
            unpaidMinutes,
            extraPaidException: status === 'approved' && extraPaidException,
            note: input.note?.trim() ?? null,
          },
        );
        return {
          id: requestId,
          status,
          paidMinutes,
          unpaidMinutes,
          extraPaidException: status === 'approved' && extraPaidException,
        };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted },
    );
  }

  async summary(identity: StaffSessionIdentity, month?: string) {
    await this.requirePermission(identity, 'attendance.self');
    this.assertReady(identity);
    const selectedMonth = month ?? karachiDateKey(new Date()).slice(0, 7);
    let window: ReturnType<typeof monthWindow>;
    try {
      window = monthWindow(selectedMonth);
    } catch {
      throw new BadRequestException('Month must use YYYY-MM.');
    }
    const today = karachiDateKey(new Date());
    const [schedule, punches, breaks, leaveRows] = await Promise.all([
      this.schedule(identity.shopId, identity.staffId),
      this.db.$queryRaw<
        { punch_type: 'clock_in' | 'clock_out'; occurred_at: Date }[]
      >`
        SELECT punch_type, occurred_at FROM staff_effective_punches
        WHERE staff_id = ${identity.staffId}::uuid AND shop_id = ${identity.shopId}::uuid
          AND occurred_at >= ${new Date(window.startAt.getTime() - 86400000)} AND occurred_at < ${new Date(window.endAt.getTime() + 86400000)}
        ORDER BY occurred_at`,
      this.db.$queryRaw<{ started_at: Date; unpaid_minutes: number }[]>`
        SELECT started_at, unpaid_minutes FROM staff_break_entries
        WHERE staff_id = ${identity.staffId}::uuid AND shop_id = ${identity.shopId}::uuid
          AND started_at >= ${new Date(window.startAt.getTime() - 86400000)} AND started_at < ${new Date(window.endAt.getTime() + 86400000)}
          AND status IN ('accepted', 'approved', 'rejected')`,
      this.db.$queryRaw<
        {
          start_date: string;
          end_date: string;
          paid_minutes: number;
          unpaid_minutes: number;
          credit_scheduled_hours: boolean;
        }[]
      >`
        SELECT r.start_date::text AS start_date, r.end_date::text AS end_date,
          r.paid_minutes, r.unpaid_minutes, t.credit_scheduled_hours
        FROM staff_leave_requests r JOIN staff_leave_types t
          ON t.id = r.leave_type_id AND t.shop_id = r.shop_id
        WHERE r.staff_id = ${identity.staffId}::uuid AND r.shop_id = ${identity.shopId}::uuid
          AND r.status = 'approved' AND r.start_date < ${window.nextDate}::date AND r.end_date >= ${window.startDate}::date`,
    ]);
    const now = new Date();
    const intervals = pairPunchIntervals(
      punches.map((punch) => ({
        punchType: punch.punch_type,
        occurredAt: punch.occurred_at,
      })),
      now,
    );
    const monthlyRaw = intervals
      .filter((interval) => {
        const startDate = karachiDateKey(interval.startedAt);
        return startDate >= window.startDate && startDate < window.nextDate;
      })
      .reduce(
        (total, interval) =>
          total + minutesBetween(interval.startedAt, interval.endedAt),
        0,
      );
    const todayRaw = intervals
      .filter((interval) => karachiDateKey(interval.startedAt) === today)
      .reduce(
        (total, interval) =>
          total + minutesBetween(interval.startedAt, interval.endedAt),
        0,
      );
    const breakDate = (startedAt: Date) => {
      const shift = intervals.find(
        (interval) =>
          interval.startedAt <= startedAt && interval.endedAt >= startedAt,
      );
      return shift
        ? karachiDateKey(shift.startedAt)
        : karachiDateKey(startedAt);
    };
    const monthlyUnpaidBreak = breaks
      .filter((item) => {
        const date = breakDate(item.started_at);
        return date >= window.startDate && date < window.nextDate;
      })
      .reduce((total, item) => total + item.unpaid_minutes, 0);
    const todayUnpaidBreak = breaks
      .filter((item) => breakDate(item.started_at) === today)
      .reduce((total, item) => total + item.unpaid_minutes, 0);
    let paidLeaveCreditMinutes = 0;
    let excusedUnpaidMinutes = 0;
    if (schedule) {
      for (const leave of leaveRows) {
        const overlapStart =
          leave.start_date > window.startDate
            ? leave.start_date
            : window.startDate;
        const overlapEnd =
          leave.end_date < window.endDate ? leave.end_date : window.endDate;
        if (overlapStart > overlapEnd) continue;
        const fullScheduled = scheduleMinutesForRange(
          leave.start_date,
          leave.end_date,
          schedule,
        );
        const monthlyScheduled = scheduleMinutesForRange(
          overlapStart,
          overlapEnd,
          schedule,
        );
        if (fullScheduled <= 0) continue;
        const paidPortion = Math.floor(
          (leave.paid_minutes * monthlyScheduled) / fullScheduled,
        );
        const unpaidPortion = Math.floor(
          (leave.unpaid_minutes * monthlyScheduled) / fullScheduled,
        );
        if (leave.credit_scheduled_hours) paidLeaveCreditMinutes += paidPortion;
        excusedUnpaidMinutes += unpaidPortion;
      }
    }
    const workedMinutes = Math.max(0, monthlyRaw - monthlyUnpaidBreak);
    const hoursTodayMinutes = Math.max(0, todayRaw - todayUnpaidBreak);
    const scheduledTarget = schedule
      ? schedule.monthlyTargetMinutes ||
        scheduleMinutesForRange(window.startDate, window.endDate, schedule)
      : 0;
    const remaining = Math.max(
      0,
      scheduledTarget -
        workedMinutes -
        paidLeaveCreditMinutes -
        excusedUnpaidMinutes,
    );
    const surplus = Math.max(
      0,
      workedMinutes +
        paidLeaveCreditMinutes +
        excusedUnpaidMinutes -
        scheduledTarget,
    );
    return {
      month: selectedMonth,
      today,
      hoursToday: Number((hoursTodayMinutes / 60).toFixed(2)),
      hoursTodayMinutes,
      monthlyWorkedHours: Number((workedMinutes / 60).toFixed(2)),
      workedMinutes,
      scheduledTargetHours: Number((scheduledTarget / 60).toFixed(2)),
      scheduledTargetMinutes: scheduledTarget,
      paidLeaveCreditHours: Number((paidLeaveCreditMinutes / 60).toFixed(2)),
      paidLeaveCreditMinutes,
      excusedUnpaidHours: Number((excusedUnpaidMinutes / 60).toFixed(2)),
      excusedUnpaidMinutes,
      remainingHours: Number((remaining / 60).toFixed(2)),
      remainingMinutes: remaining,
      surplusHours: Number((surplus / 60).toFixed(2)),
      surplusMinutes: surplus,
    };
  }

  private async reviewEvent(
    client: Prisma.TransactionClient | PrismaClient,
    shopId: string,
    ownerId: string,
    entityType: string,
    entityId: string,
    action: string,
    before: unknown,
    after: unknown,
  ) {
    const beforeJson = before === null ? null : JSON.stringify(before);
    const afterJson = after === null ? null : JSON.stringify(after);
    await client.$executeRaw`
      INSERT INTO staff_review_events (
        shop_id, actor_user_id, entity_type, entity_id, action, before_state, after_state
      ) VALUES (
        ${shopId}::uuid, ${ownerId}::uuid, ${entityType}, ${entityId}::uuid, ${action},
        ${beforeJson}::jsonb, ${afterJson}::jsonb
      )`;
  }
}
