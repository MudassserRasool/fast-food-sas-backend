import {
  calculateBreakSplit,
  calculateLeaveBalance,
  haversineMeters,
  karachiDateKey,
  pairPunchIntervals,
  scheduleMinutesForRange,
} from './staff-math';

describe('staff attendance and schedule math', () => {
  it('counts the next shift while an earlier clock-out is missing', () => {
    const start = new Date('2026-12-30T05:00Z');
    const next = new Date('2026-12-31T05:00Z');
    const end = new Date('2026-12-31T13:00Z');
    const points = [
      { punchType: 'clock_in' as const, occurredAt: start },
      { punchType: 'clock_in' as const, occurredAt: next },
      { punchType: 'clock_out' as const, occurredAt: end },
    ];
    expect(pairPunchIntervals(points, end)).toEqual([
      { startedAt: next, endedAt: end },
    ]);
    expect(
      pairPunchIntervals(
        [
          ...points,
          { punchType: 'clock_out', occurredAt: new Date('2026-12-30T13:00Z') },
        ],
        end,
      ),
    ).toHaveLength(2);
  });

  it('keeps the whole overnight interval on its Karachi start date across month end', () => {
    const startedAt = new Date('2026-12-31T18:00:00.000Z');
    const endedAt = new Date('2027-01-01T03:00:00.000Z');
    const intervals = pairPunchIntervals(
      [
        { punchType: 'clock_in', occurredAt: startedAt },
        { punchType: 'clock_out', occurredAt: endedAt },
      ],
      endedAt,
    );

    expect(intervals).toHaveLength(1);
    expect(karachiDateKey(intervals[0].startedAt)).toBe('2026-12-31');
    expect(
      (intervals[0].endedAt.getTime() - intervals[0].startedAt.getTime()) /
        60000,
    ).toBe(540);
  });

  it('uses the flexible daily fallback only on scheduled days and removes planned unpaid breaks from fixed leave credit', () => {
    const schedule = {
      scheduleType: 'fixed' as const,
      monthlyTargetMinutes: 0,
      dailyFallbackMinutes: 480,
      startMinute: 22 * 60,
      endMinute: 6 * 60,
      workDays: [1],
      breakRules: [{ paid: false, limitMinutes: 30 }],
    };

    expect(scheduleMinutesForRange('2027-01-04', '2027-01-05', schedule)).toBe(
      450,
    );
    expect(scheduleMinutesForRange('2027-01-05', '2027-01-05', schedule)).toBe(
      0,
    );
  });

  it('applies the break excess rule exactly once to server measured minutes', () => {
    expect(calculateBreakSplit(35, 20, true, 'deduct')).toMatchObject({
      paidMinutes: 20,
      unpaidMinutes: 15,
      excessMinutes: 15,
      status: 'accepted',
      warning: false,
    });
    expect(calculateBreakSplit(35, 20, true, 'warn')).toMatchObject({
      paidMinutes: 35,
      unpaidMinutes: 0,
      status: 'accepted',
      warning: true,
    });
    expect(calculateBreakSplit(35, 20, false, 'review')).toMatchObject({
      paidMinutes: 0,
      unpaidMinutes: 35,
      status: 'review',
    });
  });

  it('carries unused paid leave up to the configured cap', () => {
    const balance = calculateLeaveBalance(
      300,
      240,
      new Map([
        [10, 240],
        [11, 120],
      ]),
      10,
      11,
    );
    expect(balance).toEqual({
      availableMinutes: 360,
      usedMinutes: 120,
      remainingMinutes: 240,
    });
  });

  it('calculates a GPS radius distance in meters', () => {
    const distance = haversineMeters(
      { latitude: 31.5204, longitude: 74.3587 },
      { latitude: 31.5213, longitude: 74.3587 },
    );
    expect(distance).toBeGreaterThan(90);
    expect(distance).toBeLessThan(110);
    expect(
      haversineMeters(
        { latitude: 31.5204, longitude: 74.3587 },
        { latitude: 31.5204, longitude: 74.3587 },
      ),
    ).toBe(0);
  });
});
