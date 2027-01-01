import { JwtService } from '@nestjs/jwt';
import { StaffService } from '../src/modules/staff/staff.service';
import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { StaffIdentityService } from '../src/modules/staff/staff-identity.service';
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
      "INSERT INTO staff_roles(id,shop_id,role_key,name,permissions) VALUES($1,$2,'cashier','Cashier',ARRAY['pos.use','khata.read','register.use','attendance.self'])",
      [roleId, shopId],
    );
    await db.query(
      'INSERT INTO staff_account_roles(staff_id,shop_id,role_id) VALUES($1,$2,$3)',
      [staffId, shopId, roleId],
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
      roleKeys: ['cashier'],
      permissions: [
        'attendance.self',
        'expenses.submit',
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
});
