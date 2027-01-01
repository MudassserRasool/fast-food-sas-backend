import { STAFF_TIME_ZONE } from './staff.constants';

export interface PunchPoint {
  punchType: 'clock_in' | 'clock_out';
  occurredAt: Date;
}

export interface WorkInterval {
  startedAt: Date;
  endedAt: Date;
}

export interface StaffScheduleShape {
  scheduleType: 'fixed' | 'monthly_target' | 'flexible';
  monthlyTargetMinutes: number;
  dailyFallbackMinutes: number;
  startMinute: number | null;
  endMinute: number | null;
  workDays: number[];
  breakRules?: Array<{ paid: boolean; limitMinutes: number }>;
}

export interface BreakSplit {
  paidMinutes: number;
  unpaidMinutes: number;
  excessMinutes: number;
  status: 'accepted' | 'review';
  warning: boolean;
}

export function calculateBreakSplit(
  totalMinutes: number,
  remainingLimit: number,
  paid: boolean,
  excessPolicy: 'deduct' | 'warn' | 'review',
): BreakSplit {
  const excessMinutes = Math.max(0, totalMinutes - Math.max(0, remainingLimit));
  const review = excessMinutes > 0 && excessPolicy === 'review';
  const paidMinutes = !paid
    ? 0
    : excessMinutes > 0 && excessPolicy === 'deduct'
      ? totalMinutes - excessMinutes
      : totalMinutes;
  return {
    paidMinutes,
    unpaidMinutes: totalMinutes - paidMinutes,
    excessMinutes,
    status: review ? 'review' : 'accepted',
    warning: excessMinutes > 0 && excessPolicy === 'warn',
  };
}

export function calculateLeaveBalance(
  allowanceMinutes: number,
  carryForwardLimitMinutes: number,
  usesByPeriod: Map<number, number>,
  firstPeriodIndex: number,
  selectedPeriodIndex: number,
) {
  let carried = 0;
  let availableMinutes = allowanceMinutes;
  let usedMinutes = 0;
  for (let index = firstPeriodIndex; index <= selectedPeriodIndex; index += 1) {
    availableMinutes = allowanceMinutes + carried;
    usedMinutes = usesByPeriod.get(index) ?? 0;
    carried = Math.min(
      carryForwardLimitMinutes,
      Math.max(0, availableMinutes - usedMinutes),
    );
  }
  return {
    availableMinutes,
    usedMinutes,
    remainingMinutes: Math.max(0, availableMinutes - usedMinutes),
  };
}

export function karachiDateParts(value: Date) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: STAFF_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(value);
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    Number(parts.find((item) => item.type === type)?.value ?? 0);
  return { year: part('year'), month: part('month'), day: part('day') };
}

export function karachiDateKey(value: Date) {
  const { year, month, day } = karachiDateParts(value);
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

export function parseKarachiDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new Error('Invalid date');
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  )
    throw new Error('Invalid date');
  return date;
}

export function karachiMidnightUtc(date: string) {
  const parsed = parseKarachiDate(date);
  return new Date(parsed.getTime() - 5 * 60 * 60 * 1000);
}

export function nextKarachiDate(date: string) {
  const parsed = parseKarachiDate(date);
  parsed.setUTCDate(parsed.getUTCDate() + 1);
  return `${parsed.getUTCFullYear()}-${String(parsed.getUTCMonth() + 1).padStart(2, '0')}-${String(parsed.getUTCDate()).padStart(2, '0')}`;
}

export function karachiWeekday(date: string) {
  const weekday = parseKarachiDate(date).getUTCDay();
  return weekday === 0 ? 7 : weekday;
}

export function scheduleMinutesForRange(
  startDate: string,
  endDate: string,
  schedule: StaffScheduleShape,
) {
  let total = 0;
  let date = startDate;
  while (date <= endDate) {
    if (schedule.workDays.includes(karachiWeekday(date))) {
      if (schedule.scheduleType === 'fixed') {
        const start = schedule.startMinute ?? 0;
        const end = schedule.endMinute ?? start;
        const shiftMinutes = end >= start ? end - start : 1440 - start + end;
        const unpaidBreakMinutes =
          schedule.breakRules
            ?.filter((rule) => !rule.paid && rule.limitMinutes > 0)
            .reduce((sum, rule) => sum + rule.limitMinutes, 0) ?? 0;
        total += Math.max(0, shiftMinutes - unpaidBreakMinutes);
      } else {
        total += schedule.dailyFallbackMinutes;
      }
    }
    date = nextKarachiDate(date);
  }
  return total;
}

export function pairPunchIntervals(
  punches: PunchPoint[],
  now: Date,
): WorkInterval[] {
  const sorted = [...punches].sort(
    (a, b) => a.occurredAt.getTime() - b.occurredAt.getTime(),
  );
  const intervals: WorkInterval[] = [];
  let open: Date | null = null;
  for (const punch of sorted) {
    if (punch.punchType === 'clock_in') {
      // A new shift supersedes an unmatched start for calculation only.
      // Its earlier shift becomes payable time once the missing end is approved.
      open = punch.occurredAt;
    } else if (open && punch.occurredAt > open) {
      intervals.push({ startedAt: open, endedAt: punch.occurredAt });
      open = null;
    }
  }
  if (open && now > open) intervals.push({ startedAt: open, endedAt: now });
  return intervals;
}

export function minutesBetween(startedAt: Date, endedAt: Date) {
  return Math.max(
    0,
    Math.floor((endedAt.getTime() - startedAt.getTime()) / 60000),
  );
}

export function haversineMeters(
  from: { latitude: number; longitude: number },
  to: { latitude: number; longitude: number },
) {
  const radians = (degrees: number) => (degrees * Math.PI) / 180;
  const radiusMeters = 6371000;
  const deltaLatitude = radians(to.latitude - from.latitude);
  const deltaLongitude = radians(to.longitude - from.longitude);
  const latitude1 = radians(from.latitude);
  const latitude2 = radians(to.latitude);
  const a =
    Math.sin(deltaLatitude / 2) ** 2 +
    Math.cos(latitude1) *
      Math.cos(latitude2) *
      Math.sin(deltaLongitude / 2) ** 2;
  return Math.round(
    radiusMeters * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)),
  );
}

export function monthWindow(month: string) {
  if (!/^\d{4}-\d{2}$/.test(month)) throw new Error('Month must use YYYY-MM');
  const [year, monthNumber] = month.split('-').map(Number);
  if (monthNumber < 1 || monthNumber > 12) throw new Error('Invalid month');
  const startDate = `${year}-${String(monthNumber).padStart(2, '0')}-01`;
  const next = new Date(Date.UTC(year, monthNumber, 1));
  const endDate = new Date(next.getTime() - 86400000);
  const end = `${endDate.getUTCFullYear()}-${String(endDate.getUTCMonth() + 1).padStart(2, '0')}-${String(endDate.getUTCDate()).padStart(2, '0')}`;
  const nextDate = `${next.getUTCFullYear()}-${String(next.getUTCMonth() + 1).padStart(2, '0')}-01`;
  return {
    startDate,
    endDate: end,
    startAt: karachiMidnightUtc(startDate),
    endAt: karachiMidnightUtc(nextDate),
    nextDate,
  };
}

export function remainingMinutes(
  target: number,
  worked: number,
  paidLeave: number,
  excusedUnpaid: number,
) {
  return Math.max(0, target - worked - paidLeave - excusedUnpaid);
}
