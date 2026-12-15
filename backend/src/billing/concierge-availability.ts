export type ConciergeWindow = { start: string; end: string };
export type ConciergeWeeklyWindow = ConciergeWindow & { day: number };
export type ConciergeDateOverride = {
  date: string;
  windows: ConciergeWindow[];
};
export type ConciergeAvailability = {
  timezone: string;
  weeklyHours: ConciergeWeeklyWindow[];
  dateOverrides?: ConciergeDateOverride[];
};
export type ConciergeBusy = { startsAt: Date; endsAt: Date };

export const CONCIERGE_MIN_NOTICE_HOURS = 12;
export const CONCIERGE_HORIZON_DAYS = 60;
export const CONCIERGE_SLOT_STEP_MINUTES = 15;
export const CONCIERGE_JOIN_EARLY_MINUTES = 10;
export const CONCIERGE_JOIN_LATE_MINUTES = 30;
export const CONCIERGE_TIME_PATTERN =
  /^(?:(?:[01]\d|2[0-3]):(?:00|15|30|45)|24:00)$/;
export const CONCIERGE_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
const TIME_ZONE_PROBLEM = 'Choose a valid time zone.';

const formatters = new Map<string, Intl.DateTimeFormat>();

function wallClock(instant: number, timezone: string): number {
  let formatter = formatters.get(timezone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    formatters.set(timezone, formatter);
  }
  const parts = Object.fromEntries(
    formatter.formatToParts(instant).map((p) => [p.type, Number(p.value)]),
  );
  return (
    Date.UTC(
      parts.year,
      parts.month - 1,
      parts.day,
      parts.hour,
      parts.minute,
      parts.second,
    ) + new Date(instant).getUTCMilliseconds()
  );
}

function offsetAt(instant: number, timezone: string): number {
  return wallClock(instant, timezone) - instant;
}

export function zonedTimeToUtc(
  date: string,
  time: string,
  timezone: string,
): Date | null {
  if (!CONCIERGE_DATE_PATTERN.test(date) || !CONCIERGE_TIME_PATTERN.test(time))
    return null;
  const [y, mo, d] = date.split('-').map(Number);
  const [h, mi] = time.split(':').map(Number);
  const wall = Date.UTC(y, mo - 1, d, h, mi);
  const instant = wall - offsetAt(wall - offsetAt(wall, timezone), timezone);
  return wallClock(instant, timezone) === wall ? new Date(instant) : null;
}

function toMinutes(time: string): number {
  const [h, m] = time.split(':').map(Number);
  return h * 60 + m;
}

function minutesToTime(minutes: number): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`;
}

function shiftDate(date: string, days: number): string {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

function weekdayOf(date: string): number {
  return new Date(`${date}T00:00:00Z`).getUTCDay();
}

// A window end inside a skipped hour resolves to the first real instant after it.
function windowEndInstant(
  date: string,
  endMinutes: number,
  timezone: string,
): Date | null {
  for (let step = 0; step <= 16; step++) {
    const total = endMinutes + step * CONCIERGE_SLOT_STEP_MINUTES;
    const instant =
      total >= 24 * 60
        ? zonedTimeToUtc(shiftDate(date, 1), minutesToTime(total - 24 * 60), timezone)
        : zonedTimeToUtc(date, minutesToTime(total), timezone);
    if (instant) return instant;
  }
  return null;
}

export function conciergeOpenSlots(
  a: ConciergeAvailability,
  minutes: number,
  busy: ConciergeBusy[],
  range: { from: Date; to: Date; now: Date },
): Date[] {
  const overrides = new Map(
    (a.dateOverrides ?? []).map((o) => [o.date, o.windows]),
  );
  const sessionMs = minutes * MINUTE_MS;
  const notBefore = range.now.getTime() + CONCIERGE_MIN_NOTICE_HOURS * HOUR_MS;
  const horizon = range.now.getTime() + CONCIERGE_HORIZON_DAYS * DAY_MS;
  const found = new Map<number, Date>();
  const last = shiftDate(
    new Date(wallClock(range.to.getTime(), a.timezone))
      .toISOString()
      .slice(0, 10),
    1,
  );

  for (
    let date = shiftDate(
      new Date(wallClock(range.from.getTime(), a.timezone))
        .toISOString()
        .slice(0, 10),
      -1,
    );
    date <= last;
    date = shiftDate(date, 1)
  ) {
    const windows = overrides.has(date)
      ? overrides.get(date)
      : a.weeklyHours.filter((w) => w.day === weekdayOf(date));
    for (const w of windows) {
      const endMinutes = toMinutes(w.end);
      // Minute counts can't see a DST jump; a slot must also end before the window's real end.
      const windowEnd = windowEndInstant(date, endMinutes, a.timezone);
      for (
        let min = toMinutes(w.start);
        min + minutes <= endMinutes;
        min += CONCIERGE_SLOT_STEP_MINUTES
      ) {
        const startsAt = zonedTimeToUtc(date, minutesToTime(min), a.timezone);
        if (!startsAt) continue;
        const s = startsAt.getTime();
        const e = s + sessionMs;
        if (
          s < range.from.getTime() ||
          s >= range.to.getTime() ||
          s < notBefore ||
          s > horizon ||
          (windowEnd && e > windowEnd.getTime())
        )
          continue;
        if (
          busy.some((b) => s < b.endsAt.getTime() && b.startsAt.getTime() < e)
        )
          continue;
        found.set(s, startsAt);
      }
    }
  }
  return [...found.values()].sort((x, y) => x.getTime() - y.getTime());
}

export function conciergeSlotOpen(
  a: ConciergeAvailability,
  minutes: number,
  startsAt: Date,
  busy: ConciergeBusy[],
  now: Date,
): boolean {
  const slots = conciergeOpenSlots(a, minutes, busy, {
    from: startsAt,
    to: new Date(startsAt.getTime() + 1),
    now,
  });
  return slots.some((slot) => slot.getTime() === startsAt.getTime());
}

function isRealDate(date: string): boolean {
  if (!CONCIERGE_DATE_PATTERN.test(date)) return false;
  const [y, m, d] = date.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d));
  return (
    t.getUTCFullYear() === y &&
    t.getUTCMonth() === m - 1 &&
    t.getUTCDate() === d
  );
}

function windowsProblem(windows: ConciergeWindow[]): string | null {
  for (const w of windows) {
    if (
      !CONCIERGE_TIME_PATTERN.test(w.start) ||
      !CONCIERGE_TIME_PATTERN.test(w.end)
    ) {
      return 'Times must be on 15-minute steps, like 09:00 or 09:15.';
    }
    if (toMinutes(w.end) <= toMinutes(w.start))
      return "Each window's end must be after its start.";
  }
  const sorted = [...windows].sort(
    (x, y) => toMinutes(x.start) - toMinutes(y.start),
  );
  let latestEnd = -1;
  for (const w of sorted) {
    if (toMinutes(w.start) < latestEnd)
      return 'Windows on the same day must not overlap.';
    latestEnd = Math.max(latestEnd, toMinutes(w.end));
  }
  return null;
}

export function conciergeAvailabilityProblem(a: {
  timezone?: string;
  weeklyHours?: ConciergeWeeklyWindow[];
  dateOverrides?: ConciergeDateOverride[];
}): string | null {
  if (!a.timezone) return TIME_ZONE_PROBLEM;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: a.timezone });
  } catch {
    return TIME_ZONE_PROBLEM;
  }

  const weekly = a.weeklyHours ?? [];
  if (weekly.length > 28) return 'At most 28 weekly windows are allowed.';
  for (const w of weekly) {
    if (!Number.isInteger(w.day) || w.day < 0 || w.day > 6)
      return "Each window's day must be 0 (Sunday) to 6 (Saturday).";
  }
  for (let day = 0; day < 7; day++) {
    const problem = windowsProblem(weekly.filter((w) => w.day === day));
    if (problem) return problem;
  }

  const overrides = a.dateOverrides ?? [];
  if (overrides.length > 120) return 'At most 120 date overrides are allowed.';
  const seen = new Set<string>();
  for (const o of overrides) {
    if (!isRealDate(o.date))
      return 'Override dates must be real calendar dates, like 2027-01-11.';
    if (seen.has(o.date)) return 'Each date can have an override only once.';
    seen.add(o.date);
    if (o.windows.length > 8)
      return 'Each date override can have at most 8 windows.';
    const problem = windowsProblem(o.windows);
    if (problem) return problem;
  }
  return null;
}

export function conciergeCanJoin(
  startsAt: Date,
  endsAt: Date,
  now: Date,
): boolean {
  return (
    now.getTime() >=
      startsAt.getTime() - CONCIERGE_JOIN_EARLY_MINUTES * MINUTE_MS &&
    now.getTime() <= endsAt.getTime() + CONCIERGE_JOIN_LATE_MINUTES * MINUTE_MS
  );
}
