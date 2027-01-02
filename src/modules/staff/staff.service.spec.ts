import { BadRequestException } from '@nestjs/common';
import { StaffService } from './staff.service';
import type { StaffSessionIdentity } from './staff.types';

describe('StaffService', () => {
  const db = {
    $queryRaw: jest.fn(),
    $executeRaw: jest.fn(),
    $transaction: jest.fn(),
  };
  const jwt = { signAsync: jest.fn() };
  const identities = { assertStaffPermission: jest.fn() };
  const staffIdentity: StaffSessionIdentity = {
    actorType: 'staff',
    actorId: 'staff-a',
    staffId: 'staff-a',
    shopId: 'shop-a',
    sessionId: 'session-a',
    displayName: 'Ayesha',
    permissions: ['attendance.self', 'leave.apply'],
    roleKeys: ['cashier'],
    mustChangePassword: false,
  };
  let service: StaffService;

  beforeEach(() => {
    jest.clearAllMocks();
    service = new StaffService(db as never, jwt as never, identities as never);
  });

  it('retains a failed GPS punch as a correction request with attempted time and reason', async () => {
    const tx = {
      $queryRaw: jest
        .fn()
        .mockResolvedValueOnce([
          {
            id: 'staff-a',
            shop_id: 'shop-a',
            username: 'ayesha',
            display_name: 'Ayesha',
            password_hash: 'hash',
            status: 'active',
            must_change_password: false,
            location_exempt: false,
          },
        ])
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([{ id: 'correction-a' }]),
    };
    db.$transaction.mockImplementation(
      async (work: (transaction: typeof tx) => Promise<unknown>) => work(tx),
    );
    db.$queryRaw.mockResolvedValueOnce([
      {
        center_latitude: 31.5204,
        center_longitude: 74.3587,
        radius_meters: 75,
      },
    ]);

    const result = await service.punch(staffIdentity, {
      latitude: 31.523,
      longitude: 74.3587,
      reason: 'Location check failed at the back entrance',
    });

    expect(result).toMatchObject({
      verified: false,
      correctionRequested: true,
      correctionId: 'correction-a',
    });
    expect(result.distanceMeters).toBeGreaterThan(75);
    expect(result.reason).toBe('Location check failed at the back entrance');
    expect(tx.$queryRaw).toHaveBeenCalledTimes(3);
    expect(db.$queryRaw).toHaveBeenCalledTimes(1);
  });

  it('records exempt punches without collecting or persisting device coordinates', async () => {
    const tx = {
      $queryRaw: jest
        .fn()
        .mockResolvedValueOnce([
          {
            id: 'staff-a',
            shop_id: 'shop-a',
            username: 'ayesha',
            display_name: 'Ayesha',
            password_hash: 'hash',
            status: 'active',
            must_change_password: false,
            location_exempt: true,
          },
        ])
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([{ id: 'punch-a', occurred_at: new Date() }]),
    };
    db.$transaction.mockImplementation(
      async (work: (transaction: typeof tx) => Promise<unknown>) => work(tx),
    );

    await expect(
      service.punch(staffIdentity, { latitude: 31.5, longitude: 74.3 }),
    ).resolves.toMatchObject({
      verified: true,
      punchType: 'clock_in',
      distanceMeters: null,
    });
    expect(db.$queryRaw).not.toHaveBeenCalled();
    expect(tx.$queryRaw).toHaveBeenCalledTimes(4);
  });

  it('recovers an overlong open break into owner review without silently approving it', async () => {
    const end = new Date(Date.now() - 60 * 60 * 1000);
    const start = new Date(end.getTime() - 1560 * 60 * 1000);
    const tx = {
      $queryRaw: jest
        .fn()
        .mockResolvedValueOnce([
          {
            id: 'break-a',
            staff_id: 'staff-a',
            shop_id: 'shop-a',
            break_key: 'meal',
            break_name: 'Meal',
            started_at: start,
            ended_at: null,
            total_minutes: null,
            paid_minutes: null,
            unpaid_minutes: null,
            status: 'in_progress',
            missed_end: false,
          },
        ])
        .mockResolvedValueOnce([{ used_minutes: 0 }]),
      $executeRaw: jest.fn().mockResolvedValue(1),
    };
    db.$transaction.mockImplementation(
      async (work: (transaction: typeof tx) => Promise<unknown>) => work(tx),
    );
    db.$queryRaw.mockResolvedValueOnce([
      {
        staff_id: 'staff-a',
        shop_id: 'shop-a',
        scheduleType: 'fixed',
        monthlyTargetMinutes: 0,
        dailyFallbackMinutes: 480,
        startMinute: 540,
        endMinute: 1020,
        workDays: [1, 2, 3, 4, 5],
        breakRules: [
          {
            key: 'meal',
            name: 'Meal',
            paid: false,
            limitMinutes: 60,
            excessPolicy: 'review',
          },
        ],
      },
    ]);

    const result = await service.recoverMissedBreak(
      'shop-a',
      'owner-a',
      'break-a',
      {
        endedAt: end.toISOString(),
        reason: 'Cashier missed the end punch; manager confirmed end time.',
      },
    );
    expect(result).toMatchObject({
      status: 'review',
      missedEnd: true,
      totalMinutes: 1560,
      paidMinutes: 0,
      unpaidMinutes: 1560,
    });
    expect(tx.$executeRaw).toHaveBeenCalledTimes(2);
  });

  it('requires attendance.self before reading own attendance', async () => {
    identities.assertStaffPermission.mockRejectedValueOnce(
      new Error('attendance denied'),
    );

    await expect(service.ownAttendance(staffIdentity)).rejects.toThrow(
      'attendance denied',
    );
    expect(identities.assertStaffPermission).toHaveBeenCalledWith(
      staffIdentity,
      'attendance.self',
    );
    expect(db.$queryRaw).not.toHaveBeenCalled();
  });

  it('requires attendance.self before reading the hours summary', async () => {
    identities.assertStaffPermission.mockRejectedValueOnce(
      new Error('attendance denied'),
    );

    await expect(service.summary(staffIdentity)).rejects.toThrow(
      'attendance denied',
    );
    expect(identities.assertStaffPermission).toHaveBeenCalledWith(
      staffIdentity,
      'attendance.self',
    );
    expect(db.$queryRaw).not.toHaveBeenCalled();
  });

  it('requires leave.apply before reading own leave requests', async () => {
    identities.assertStaffPermission.mockRejectedValueOnce(
      new Error('leave denied'),
    );

    await expect(service.ownLeaveRequests(staffIdentity)).rejects.toThrow(
      'leave denied',
    );
    expect(identities.assertStaffPermission).toHaveBeenCalledWith(
      staffIdentity,
      'leave.apply',
    );
    expect(db.$queryRaw).not.toHaveBeenCalled();
  });

  it('revokes all old sessions when resetting a staff password', async () => {
    db.$queryRaw.mockResolvedValueOnce([
      {
        id: 'staff-a',
        shop_id: 'shop-a',
        username: 'ayesha',
        display_name: 'Ayesha',
        password_hash: 'hash',
        status: 'active',
        must_change_password: false,
        location_exempt: false,
      },
    ]);
    const tx = { $executeRaw: jest.fn().mockResolvedValue(1) };
    db.$transaction.mockImplementation(
      async (work: (transaction: typeof tx) => Promise<unknown>) => work(tx),
    );

    const result = await service.resetCredentials(
      'shop-a',
      'owner-a',
      'staff-a',
      'shop-slug',
    );

    expect(result.credentials.username).toBe('ayesha');
    expect(result.credentials.temporaryPassword.length).toBeGreaterThanOrEqual(
      12,
    );
    expect(result.credentials.loginUrl).toBe('/staff/login?shop=shop-slug');
    expect(tx.$executeRaw).toHaveBeenCalledTimes(3);
  });

  it('appends an approved corrected punch while preserving the correction record', async () => {
    const correction = {
      id: 'correction-a',
      staff_id: 'staff-a',
      shop_id: 'shop-a',
      punch_type: 'clock_in',
      attempted_at: new Date('2027-01-05T04:00:00Z'),
      latitude: 31.52,
      longitude: 74.35,
      status: 'pending',
    };
    const tx = {
      $queryRaw: jest
        .fn()
        .mockResolvedValueOnce([correction])
        .mockResolvedValueOnce([{ id: 'punch-a' }]),
      $executeRaw: jest.fn().mockResolvedValue(1),
    };
    db.$transaction.mockImplementation(
      async (work: (transaction: typeof tx) => Promise<unknown>) => work(tx),
    );

    await expect(
      service.decideCorrection('shop-a', 'owner-a', 'correction-a', {
        decision: 'approve',
        note: 'Confirmed with shift lead',
      }),
    ).resolves.toEqual({
      id: 'correction-a',
      status: 'approved',
      resolvedPunchId: 'punch-a',
    });
    expect(tx.$queryRaw).toHaveBeenCalledTimes(2);
    expect(tx.$executeRaw).toHaveBeenCalledTimes(2);
  });

  it('requires an owner exception when paid leave exceeds the remaining allowance', async () => {
    const request = {
      id: 'leave-a',
      staff_id: 'staff-a',
      shop_id: 'shop-a',
      leave_type_id: 'type-a',
      start_date: '2027-01-10',
      end_date: '2027-01-10',
      requested_minutes: 120,
      scheduled_minutes: 120,
      status: 'pending',
      leave_type_name: 'Annual',
      period: 'annual',
      allowance_minutes: 60,
      carry_forward_minutes: 0,
      credit_scheduled_hours: true,
      active: true,
    };
    const tx = {
      $queryRaw: jest
        .fn()
        .mockResolvedValueOnce([{ staff_id: 'staff-a' }])
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([request])
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([]),
      $executeRaw: jest.fn().mockResolvedValue(1),
    };
    db.$transaction.mockImplementation(
      async (work: (transaction: typeof tx) => Promise<unknown>) => work(tx),
    );

    await expect(
      service.decideLeave('shop-a', 'owner-a', 'leave-a', {
        decision: 'approve',
        paidMinutes: 120,
        unpaidMinutes: 0,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);

    expect(tx.$executeRaw).not.toHaveBeenCalled();
  });

  it('prevents double credit across overlapping approved leave types', async () => {
    const tx = {
      $queryRaw: jest
        .fn()
        .mockResolvedValueOnce([{ staff_id: 'staff-a' }])
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([
          { status: 'pending', overlaps_approved: true },
        ]),
      $executeRaw: jest.fn(),
    };
    db.$transaction.mockImplementation(
      async (work: (transaction: typeof tx) => Promise<unknown>) => work(tx),
    );
    await expect(
      service.decideLeave('shop-a', 'owner-a', 'leave-a', {
        decision: 'approve',
        extraPaidException: true,
      }),
    ).rejects.toThrow('Leave already approved');
    expect(tx.$executeRaw).not.toHaveBeenCalled();
  });

  it('records a one-time paid leave exception when an owner approves above the allowance', async () => {
    const request = {
      id: 'leave-a',
      staff_id: 'staff-a',
      shop_id: 'shop-a',
      leave_type_id: 'type-a',
      start_date: '2027-01-10',
      end_date: '2027-01-10',
      requested_minutes: 120,
      scheduled_minutes: 120,
      status: 'pending',
      leave_type_name: 'Annual',
      period: 'annual',
      allowance_minutes: 60,
      carry_forward_minutes: 0,
      credit_scheduled_hours: true,
      active: true,
    };
    const tx = {
      $queryRaw: jest
        .fn()
        .mockResolvedValueOnce([{ staff_id: 'staff-a' }])
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([request])
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([]),
      $executeRaw: jest.fn().mockResolvedValue(1),
    };
    db.$transaction.mockImplementation(
      async (work: (transaction: typeof tx) => Promise<unknown>) => work(tx),
    );

    await expect(
      service.decideLeave('shop-a', 'owner-a', 'leave-a', {
        decision: 'approve',
        paidMinutes: 120,
        unpaidMinutes: 0,
        extraPaidException: true,
      }),
    ).resolves.toMatchObject({
      id: 'leave-a',
      status: 'approved',
      paidMinutes: 120,
      unpaidMinutes: 0,
      extraPaidException: true,
    });
    expect(tx.$executeRaw).toHaveBeenCalledTimes(2);
  });
});
