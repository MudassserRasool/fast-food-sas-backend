import { JwtService } from '@nestjs/jwt';
import { StaffService } from '../src/modules/staff/staff.service';
import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { StaffIdentityService } from '../src/modules/staff/staff-identity.service';
import { StaffBreakRecovery1765800040000 } from '../src/core/database/migrations/1765800040000-staff-break-recovery';
import { openTestDatabase, resetTestDatabase } from './reset-database';
import { testDatabaseUrl } from './test-database';

describe('Staff identity against PostgreSQL', () => {
  const url = testDatabaseUrl();
  const prisma = new PrismaClient({ datasourceUrl: url });
  const identity = new StaffIdentityService(prisma);
  let db: Awaited<ReturnType<typeof openTestDatabase>>;
  const ownerId = randomUUID();
  const shopId = randomUUID();
  const staffId = randomUUID();
  const roleId = randomUUID();
  const managerRoleId = randomUUID();
  const sessionId = randomUUID();

  beforeAll(async () => {
    db = await openTestDatabase(true);
    await db.query(
      "INSERT INTO shops(id,slug,name,owner_name,status) VALUES($1,'staff-integration','Staff Integration','Owner','approved')",
      [shopId],
    );
    await db.query(
      "INSERT INTO users(id,email,password_hash,role,shop_id) VALUES($1,'owner@staff-integration.test','test-hash','shopkeeper',$2)",
      [ownerId, shopId],
    );
    await db.query(
      "INSERT INTO staff_accounts(id,shop_id,username,display_name,password_hash,created_by) VALUES($1,$2,'ayesha','Ayesha','test-hash',$3)",
      [staffId, shopId, ownerId],
    );
    await db.query(
      "INSERT INTO staff_roles(id,shop_id,role_key,name,permissions) VALUES($1,$2,'integration_cashier','Cashier fixture',ARRAY['pos.use','khata.read','register.use','attendance.self']),($3,$2,'integration_manager','Manager fixture',ARRAY['orders.read','khata.read','inventory.view'])",
      [roleId, shopId, managerRoleId],
    );
    await db.query(
      'INSERT INTO staff_account_roles(staff_id,shop_id,role_id) VALUES($1,$2,$3),($1,$2,$4)',
      [staffId, shopId, roleId, managerRoleId],
    );
    await db.query(
      "INSERT INTO staff_permission_overrides(staff_id,shop_id,permission,effect) VALUES($1,$2,'khata.read','deny'),($1,$2,'expenses.submit','allow')",
      [staffId, shopId],
    );
    await db.query(
      "INSERT INTO staff_sessions(id,staff_id,shop_id,expires_at) VALUES($1,$2,$3,now()+interval '1 hour')",
      [sessionId, staffId, shopId],
    );
  });

  it('provisions predefined roles for new shops and only fills missing defaults', async () => {
    const createdShopId = randomUUID();
    await db.query(
      "INSERT INTO shops(id,slug,name,owner_name,status) VALUES($1,$2,'New role shop','Owner','approved')",
      [createdShopId, `staff-roles-${createdShopId}`],
    );
    const initial: Array<{ role_key: string; permissions: string[] }> =
      await db.query(
        'SELECT role_key,permissions FROM staff_roles WHERE shop_id=$1 ORDER BY role_key',
        [createdShopId],
      );
    expect(initial.map((role) => role.role_key)).toEqual([
      'cashier',
      'kitchen',
      'manager',
      'waiter',
    ]);

    await db.query(
      "UPDATE staff_roles SET permissions=ARRAY['pos.use'] WHERE shop_id=$1 AND role_key='cashier'",
      [createdShopId],
    );
    await db.query(
      "DELETE FROM staff_roles WHERE shop_id=$1 AND role_key='manager'",
      [createdShopId],
    );
    await db.query('SELECT ensure_shop_staff_roles($1)', [createdShopId]);
    const restored: Array<{ role_key: string; permissions: string[] }> =
      await db.query(
        'SELECT role_key,permissions FROM staff_roles WHERE shop_id=$1 ORDER BY role_key',
        [createdShopId],
      );
    expect(restored.map((role) => role.role_key)).toEqual([
      'cashier',
      'kitchen',
      'manager',
      'waiter',
    ]);
    expect(
      restored.find((role) => role.role_key === 'cashier')?.permissions,
    ).toEqual(['pos.use']);
  });

  afterAll(async () => {
    await prisma.$disconnect();
    if (db?.isInitialized) {
      await resetTestDatabase(db);
      await db.destroy();
    }
  });

  it('loads an active tenant-bound identity with role grants and per-person overrides', async () => {
    await expect(
      identity.authenticateStaff(staffId, sessionId),
    ).resolves.toMatchObject({
      actorType: 'staff',
      actorId: staffId,
      staffId,
      shopId,
      displayName: 'Ayesha',
      roleKeys: ['integration_cashier', 'integration_manager'],
      permissions: [
        'attendance.self',
        'expenses.submit',
        'inventory.view',
        'orders.read',
        'pos.use',
        'register.use',
      ],
      mustChangePassword: true,
    });
  });

  it('lists and splits leave without carrying allowance from before employment', async () => {
    const service = new StaffService(prisma, new JwtService(), identity);
    const typeId = randomUUID();
    const requestId = randomUUID();
    await db.query(
      `INSERT INTO staff_leave_types(id,shop_id,name,period,allowance_minutes,carry_forward_minutes)
        VALUES ($1,$2,'Annual','annual',480,240)`,
      [typeId, shopId],
    );
    await db.query(
      `INSERT INTO staff_leave_requests(id,staff_id,shop_id,leave_type_id,start_date,end_date,requested_minutes,scheduled_minutes)
        VALUES ($1,$2,$3,$4,(now() AT TIME ZONE 'Asia/Karachi')::date,(now() AT TIME ZONE 'Asia/Karachi')::date,480,480)`,
      [requestId, staffId, shopId, typeId],
    );
    await expect(service.listLeaveRequests(shopId)).resolves.toMatchObject([
      { status: 'pending', balance: { remainingMinutes: 480 } },
    ]);
    await service.decideLeave(shopId, ownerId, requestId, {
      decision: 'approve',
      paidMinutes: 300,
      unpaidMinutes: 180,
    });
    await expect(
      service.listLeaveRequests(shopId, staffId),
    ).resolves.toMatchObject([
      {
        status: 'approved',
        paidMinutes: 300,
        unpaidMinutes: 180,
        balance: { remainingMinutes: 180 },
      },
    ]);
  });

  it('preserves original punches and credits only the approved replacement', async () => {
    const service = new StaffService(prisma, new JwtService(), identity);
    const actor = {
      ...(await identity.authenticateStaff(staffId, sessionId)),
      mustChangePassword: false,
    };
    const original = randomUUID();
    await db.query(
      `INSERT INTO staff_attendance_punches(id,staff_id,shop_id,punch_type,occurred_at,source,verification_method)
      VALUES ($1,$2,$3,'clock_in','2025-01-31 22:00+05','staff','exempt'),
      (gen_random_uuid(),$2,$3,'clock_out','2025-02-01 04:00+05','staff','exempt')`,
      [original, staffId, shopId],
    );
    const input = {
      originalPunchId: original,
      punchType: 'clock_in' as const,
      attemptedAt: '2025-01-31T23:00:00+05:00',
      reason: 'Incorrect start',
    };
    const request = await service.requestCorrection(actor, input);
    const duplicate = await service.requestCorrection(actor, input);
    expect((await service.summary(actor, '2025-01')).monthlyWorkedHours).toBe(
      6,
    );
    await service.decideCorrection(shopId, ownerId, request.id, {
      decision: 'approve',
    });
    expect((await service.summary(actor, '2025-01')).monthlyWorkedHours).toBe(
      5,
    );
    expect((await service.summary(actor, '2025-02')).monthlyWorkedHours).toBe(
      0,
    );
    await expect(
      service.decideCorrection(shopId, ownerId, duplicate.id, {
        decision: 'approve',
      }),
    ).rejects.toThrow('already replaced');
    const history = await service.listAttendance(
      shopId,
      '2025-01-31',
      '2025-02-01',
      staffId,
    );
    expect(history.punches).toHaveLength(3);
    expect(history.punches).toContainEqual(
      expect.objectContaining({ id: original, replaced: true }),
    );
  });

  it('persists denied GPS attempts and the staff supplied reason for owner review', async () => {
    const service = new StaffService(prisma, new JwtService(), identity);
    await db.query(
      'UPDATE staff_accounts SET location_exempt = false WHERE id = $1',
      [staffId],
    );
    const gpsSession = randomUUID();
    await db.query(
      "INSERT INTO staff_sessions(id,staff_id,shop_id,expires_at) VALUES($1,$2,$3,now()+interval '1 hour')",
      [gpsSession, staffId, shopId],
    );
    const actor = {
      ...(await identity.authenticateStaff(staffId, gpsSession)),
      mustChangePassword: false,
    };
    const result = await service.punch(actor, {
      reason: 'Phone location permission was denied.',
    });
    expect(result).toMatchObject({
      verified: false,
      correctionRequested: true,
    });
    const attempts = await db.query<
      Array<{ attempted_at: Date; reason: string }>
    >(
      'SELECT attempted_at, reason FROM staff_attendance_corrections WHERE id=$1 AND shop_id=$2',
      [result.correctionId, shopId],
    );
    expect(attempts[0].attempted_at).toBeInstanceOf(Date);
    expect(attempts[0].reason).toBe('Phone location permission was denied.');
  });

  it('rejects an outside-radius punch, honors employee exemption, and allows the next shift with correction pending', async () => {
    const service = new StaffService(prisma, new JwtService(), identity);
    const remoteStaffId = randomUUID();
    const remoteSessionId = randomUUID();
    await db.query(
      `INSERT INTO staff_accounts(id,shop_id,username,display_name,password_hash,created_by)
       VALUES($1,$2,'remote-cashier','Remote Cashier','test-hash',$3)`,
      [remoteStaffId, shopId, ownerId],
    );
    await db.query(
      'INSERT INTO staff_account_roles(staff_id,shop_id,role_id) VALUES($1,$2,$3)',
      [remoteStaffId, shopId, roleId],
    );
    await db.query(
      "INSERT INTO staff_sessions(id,staff_id,shop_id,expires_at) VALUES($1,$2,$3,now()+interval '1 hour')",
      [remoteSessionId, remoteStaffId, shopId],
    );
    await service.setLocation(shopId, ownerId, {
      latitude: 31.5204,
      longitude: 74.3587,
      radiusMeters: 75,
    });
    const actor = {
      ...(await identity.authenticateStaff(remoteStaffId, remoteSessionId)),
      mustChangePassword: false,
    };
    const clockIn = await service.punch(actor, {
      latitude: 31.5204,
      longitude: 74.3587,
    });
    expect(clockIn).toMatchObject({ verified: true, punchType: 'clock_in' });
    const rejected = await service.punch(actor, {
      latitude: 31.53,
      longitude: 74.3587,
      reason: 'GPS indicated the staff member was at another site.',
    });
    expect(rejected).toMatchObject({
      verified: false,
      correctionRequested: true,
    });
    expect(rejected.distanceMeters).toBeGreaterThan(75);

    await db.query(
      'UPDATE staff_accounts SET location_exempt=true WHERE id=$1',
      [remoteStaffId],
    );
    const nextShift = await service.punch(actor, { startNextShift: true });
    expect(nextShift).toMatchObject({ verified: true, punchType: 'clock_in' });
    const history = await service.listAttendance(
      shopId,
      '2027-01-01',
      '2027-01-31',
      remoteStaffId,
    );
    expect(history.corrections).toContainEqual(
      expect.objectContaining({
        status: 'pending',
        reason: 'GPS indicated the staff member was at another site.',
      }),
    );
    expect(
      history.punches.filter((punch) => punch.punchType === 'clock_in'),
    ).toHaveLength(2);
  });

  it('rejects sessions belonging to another staff identity', async () => {
    await expect(
      identity.authenticateStaff(randomUUID(), sessionId),
    ).rejects.toMatchObject({
      response: { code: 'SESSION_EXPIRED' },
    });
  });

  it('rejects a session after revocation', async () => {
    await db.query('UPDATE staff_sessions SET revoked_at=now() WHERE id=$1', [
      sessionId,
    ]);
    await expect(
      identity.authenticateStaff(staffId, sessionId),
    ).rejects.toMatchObject({
      response: { code: 'SESSION_EXPIRED' },
    });
  });

  it('serializes simultaneous punch requests into one clock-in and one clock-out', async () => {
    const service = new StaffService(prisma, new JwtService(), identity);
    await db.query(
      'UPDATE staff_accounts SET location_exempt = true WHERE id = $1',
      [staffId],
    );
    const concurrencySession = randomUUID();
    await db.query(
      'DELETE FROM staff_attendance_corrections WHERE staff_id=$1',
      [staffId],
    );
    await db.query('DELETE FROM staff_attendance_punches WHERE staff_id=$1', [
      staffId,
    ]);
    await db.query(
      "INSERT INTO staff_sessions(id,staff_id,shop_id,expires_at) VALUES($1,$2,$3,now()+interval '1 hour')",
      [concurrencySession, staffId, shopId],
    );
    const actor = {
      ...(await identity.authenticateStaff(staffId, concurrencySession)),
      mustChangePassword: false,
    };
    const results = await Promise.all([
      service.punch(actor, {}),
      service.punch(actor, {}),
    ]);
    expect(results.map((result) => result.punchType).sort()).toEqual([
      'clock_in',
      'clock_out',
    ]);
    const punches = await db.query<{ punch_type: string }[]>(
      `SELECT punch_type FROM staff_effective_punches WHERE staff_id = $1 AND shop_id = $2
        AND occurred_at > now() - interval '1 minute' ORDER BY occurred_at`,
      [staffId, shopId],
    );
    expect(punches.map((row) => row.punch_type)).toEqual([
      'clock_in',
      'clock_out',
    ]);
  });

  it('keeps the 208 hour target check at 160 worked + 8 paid + 16 excused unpaid = 24 remaining', async () => {
    const service = new StaffService(prisma, new JwtService(), identity);
    const summarySession = randomUUID();
    await db.query(
      "INSERT INTO staff_sessions(id,staff_id,shop_id,expires_at) VALUES($1,$2,$3,now()+interval '1 hour')",
      [summarySession, staffId, shopId],
    );
    const actor = {
      ...(await identity.authenticateStaff(staffId, summarySession)),
      mustChangePassword: false,
    };
    const leaveTypeId = randomUUID();
    await db.query(
      `INSERT INTO staff_schedules(staff_id,shop_id,schedule_type,monthly_target_minutes,
        daily_fallback_minutes,work_days,break_rules)
       VALUES($1,$2,'monthly_target',12480,480,ARRAY[1,2,3,4,5,6,7]::smallint[],'[]'::jsonb)
       ON CONFLICT (staff_id) DO UPDATE SET schedule_type=EXCLUDED.schedule_type,
         monthly_target_minutes=EXCLUDED.monthly_target_minutes,daily_fallback_minutes=EXCLUDED.daily_fallback_minutes,
         work_days=EXCLUDED.work_days,break_rules=EXCLUDED.break_rules`,
      [staffId, shopId],
    );
    await db.query(
      `INSERT INTO staff_attendance_punches(staff_id,shop_id,punch_type,occurred_at,source,verification_method)
       VALUES($1,$2,'clock_in','2026-12-01 00:00+00','staff','exempt'),
             ($1,$2,'clock_out','2026-12-07 17:00+00','staff','exempt')`,
      [staffId, shopId],
    );
    await db.query(
      `INSERT INTO staff_break_entries(staff_id,shop_id,break_key,break_name,started_at,ended_at,
        total_minutes,paid_minutes,unpaid_minutes,status)
       VALUES($1,$2,'meal','Meal','2026-12-02 00:00+00','2026-12-02 01:00+00',60,0,60,'accepted')`,
      [staffId, shopId],
    );
    await db.query(
      `INSERT INTO staff_leave_types(id,shop_id,name,period,allowance_minutes,carry_forward_minutes,credit_scheduled_hours)
       VALUES($1,$2,'Monthly target check','annual',2000,0,true)`,
      [leaveTypeId, shopId],
    );
    await db.query(
      `INSERT INTO staff_leave_requests(staff_id,shop_id,leave_type_id,start_date,end_date,requested_minutes,
        scheduled_minutes,paid_minutes,unpaid_minutes,status)
       VALUES($1,$2,$3,'2026-12-01','2026-12-03',1440,1440,480,960,'approved')`,
      [staffId, shopId, leaveTypeId],
    );
    await expect(service.summary(actor, '2026-12')).resolves.toMatchObject({
      scheduledTargetMinutes: 12480,
      workedMinutes: 9600,
      paidLeaveCreditMinutes: 480,
      excusedUnpaidMinutes: 960,
      remainingMinutes: 1440,
    });
  });

  it('enforces one open break per staff member at the database boundary', async () => {
    const durationChecks = await db.query<{ definition: string }[]>(
      `SELECT pg_get_constraintdef(oid) AS definition FROM pg_constraint
       WHERE conrelid = 'staff_break_entries'::regclass AND conname = 'staff_break_entries_duration_check'`,
    );
    expect(durationChecks[0]?.definition).toContain('10080');
    await db.query(
      `INSERT INTO staff_break_entries(staff_id,shop_id,break_key,break_name,started_at,ended_at,
        total_minutes,paid_minutes,unpaid_minutes,status,missed_end)
       VALUES($1,$2,'meal','Meal',now()-interval '40 days',now()-interval '38 days 22 hours',1560,0,1560,'review',true)`,
      [staffId, shopId],
    );
    await expect(
      db.query(
        `INSERT INTO staff_break_entries(staff_id,shop_id,break_key,break_name,started_at,ended_at,
          total_minutes,paid_minutes,unpaid_minutes,status,missed_end)
         VALUES($1,$2,'rest','Rest',now()-interval '40 days',now()-interval '38 days 22 hours',1560,20,20,'review',true)`,
        [staffId, shopId],
      ),
    ).rejects.toMatchObject({ code: '23514' });
    const history = await new StaffService(
      prisma,
      new JwtService(),
      identity,
    ).listAttendance(shopId, '2027-01-01', '2027-01-31', staffId);
    expect(history.breaks).toContainEqual(
      expect.objectContaining({ missedEnd: true }),
    );
    await db.query(
      `INSERT INTO staff_break_entries(staff_id,shop_id,break_key,break_name,started_at,status)
       VALUES($1,$2,'meal','Meal',now(),'in_progress')`,
      [staffId, shopId],
    );
    await expect(
      db.query(
        `INSERT INTO staff_break_entries(staff_id,shop_id,break_key,break_name,started_at,status)
       VALUES($1,$2,'rest','Rest',now(),'in_progress')`,
        [staffId, shopId],
      ),
    ).rejects.toMatchObject({ code: '23505' });
  });

  it('safely converges a database where migration 32000 was already applied', async () => {
    const runner = db.createQueryRunner();
    await runner.connect();
    try {
      const migration = new StaffBreakRecovery1765800040000();
      await migration.up(runner);
      await migration.up(runner);
      expect(await runner.hasColumn('staff_break_entries', 'missed_end')).toBe(
        true,
      );
    } finally {
      await runner.release();
    }
  });

  it('revokes active sessions when the owner deactivates a staff account', async () => {
    const service = new StaffService(prisma, new JwtService(), identity);
    const activeSession = randomUUID();
    await db.query(
      "INSERT INTO staff_sessions(id,staff_id,shop_id,expires_at) VALUES($1,$2,$3,now()+interval '1 hour')",
      [activeSession, staffId, shopId],
    );
    await service.updateStaff(shopId, ownerId, staffId, { status: 'disabled' });
    await expect(
      identity.authenticateStaff(staffId, activeSession),
    ).rejects.toMatchObject({
      response: { code: 'SESSION_EXPIRED' },
    });
  });

  it('serializes different leave approvals against one shared allowance', async () => {
    const service = new StaffService(prisma, new JwtService(), identity);
    const typeId = randomUUID();
    const firstRequest = randomUUID();
    const secondRequest = randomUUID();
    await db.query(
      `INSERT INTO staff_leave_types(id,shop_id,name,period,allowance_minutes,carry_forward_minutes)
       VALUES($1,$2,'Concurrent annual','annual',60,0)`,
      [typeId, shopId],
    );
    await db.query(
      `INSERT INTO staff_leave_requests(id,staff_id,shop_id,leave_type_id,start_date,end_date,requested_minutes,scheduled_minutes)
       VALUES($1,$3,$4,$5,'2027-01-10','2027-01-10',60,60),
             ($2,$3,$4,$5,'2027-01-12','2027-01-12',60,60)`,
      [firstRequest, secondRequest, staffId, shopId, typeId],
    );
    const results = await Promise.allSettled([
      service.decideLeave(shopId, ownerId, firstRequest, {
        decision: 'approve',
        paidMinutes: 60,
        unpaidMinutes: 0,
      }),
      service.decideLeave(shopId, ownerId, secondRequest, {
        decision: 'approve',
        paidMinutes: 60,
        unpaidMinutes: 0,
      }),
    ]);
    expect(
      results.filter((result) => result.status === 'fulfilled'),
    ).toHaveLength(1);
    const rejected = results.filter((result) => result.status === 'rejected');
    expect(rejected).toHaveLength(1);
    expect(
      String(rejected[0]?.status === 'rejected' && rejected[0].reason),
    ).toContain('paid leave minutes remain');
    const balances = (await service.listLeaveRequests(
      shopId,
      staffId,
    )) as Array<{
      leaveTypeId: string;
      status: string;
      balance: { remainingMinutes: number } | null;
    }>;
    const concurrent = balances.filter(
      (request) => request.leaveTypeId === typeId,
    );
    expect(
      concurrent.filter((request) => request.status === 'approved'),
    ).toHaveLength(1);
    expect(
      concurrent.find((request) => request.status === 'pending')?.balance,
    ).toMatchObject({ remainingMinutes: 0 });
  });
});
