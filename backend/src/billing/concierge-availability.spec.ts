import {
  conciergeAvailabilityProblem,
  conciergeCanJoin,
  conciergeOpenSlots,
  conciergeSlotOpen,
  zonedTimeToUtc,
} from './concierge-availability';

// JOB-172: Jobocate owns the concierge calendar. Monday 2027-01-11 is EST (UTC-5),
// Monday 2027-03-15 is EDT (UTC-4); Toronto springs forward on Sunday 2027-03-14.
const toronto = { timezone: 'America/Toronto', weeklyHours: [{ day: 1, start: '09:00', end: '11:00' }], dateOverrides: [] as { date: string; windows: { start: string; end: string }[] }[] };
const jan1 = new Date('2027-01-01T00:00:00Z');
const iso = (dates: Date[]) => dates.map((date) => date.toISOString());
const day = (from: string, to: string) => ({ from: new Date(from), to: new Date(to), now: jan1 });

describe('zonedTimeToUtc', () => {
  it('turns a wall time in a time zone into the instant it names', () => {
    expect(zonedTimeToUtc('2027-01-11', '09:00', 'America/Toronto')?.toISOString()).toBe('2027-01-11T14:00:00.000Z');
    expect(zonedTimeToUtc('2027-03-15', '09:00', 'America/Toronto')?.toISOString()).toBe('2027-03-15T13:00:00.000Z');
    expect(zonedTimeToUtc('2027-01-11', '09:00', 'Asia/Kolkata')?.toISOString()).toBe('2027-01-11T03:30:00.000Z');
  });

  it('returns null for a wall time that is skipped when clocks spring forward', () => {
    expect(zonedTimeToUtc('2027-03-14', '02:30', 'America/Toronto')).toBeNull();
  });
});

describe('conciergeOpenSlots', () => {
  it('offers every 15-minute start that fits the whole session inside the weekly window', () => {
    const slots = conciergeOpenSlots(toronto, 60, [], day('2027-01-11T00:00:00Z', '2027-01-12T00:00:00Z'));
    expect(iso(slots)).toEqual([
      '2027-01-11T14:00:00.000Z', '2027-01-11T14:15:00.000Z', '2027-01-11T14:30:00.000Z',
      '2027-01-11T14:45:00.000Z', '2027-01-11T15:00:00.000Z',
    ]);
  });

  it('follows the coach clock across a daylight-saving change', () => {
    const slots = conciergeOpenSlots(toronto, 120, [], { from: new Date('2027-03-15T00:00:00Z'), to: new Date('2027-03-16T00:00:00Z'), now: new Date('2027-03-01T00:00:00Z') });
    expect(iso(slots)).toEqual(['2027-03-15T13:00:00.000Z']);
  });

  it('keeps every slot inside the window when the window ends after a DST jump', () => {
    const sunday = { timezone: 'America/Toronto', weeklyHours: [{ day: 0, start: '01:00', end: '03:00' }], dateOverrides: [] };
    const slots = conciergeOpenSlots(sunday, 60, [], { from: new Date('2027-03-13T00:00:00Z'), to: new Date('2027-03-15T00:00:00Z'), now: new Date('2027-03-01T00:00:00Z') });
    expect(iso(slots)).toEqual(['2027-03-14T06:00:00.000Z']);
  });

  it('ends a window whose end time is skipped by a DST jump at the first real instant after it', () => {
    const sunday = { timezone: 'America/Toronto', weeklyHours: [{ day: 0, start: '01:00', end: '02:30' }], dateOverrides: [] };
    const slots = conciergeOpenSlots(sunday, 60, [], { from: new Date('2027-03-13T00:00:00Z'), to: new Date('2027-03-15T00:00:00Z'), now: new Date('2027-03-01T00:00:00Z') });
    expect(iso(slots)).toEqual(['2027-03-14T06:00:00.000Z']);
  });

  it('lets a window that ends at midnight offer a slot that ends at midnight', () => {
    const late = { ...toronto, weeklyHours: [{ day: 1, start: '23:00', end: '24:00' }] };
    const slots = conciergeOpenSlots(late, 60, [], day('2027-01-11T12:00:00Z', '2027-01-12T12:00:00Z'));
    expect(iso(slots)).toEqual(['2027-01-12T04:00:00.000Z']);
  });

  it('only offers weekdays that have hours', () => {
    expect(conciergeOpenSlots(toronto, 30, [], day('2027-01-12T00:00:00Z', '2027-01-18T00:00:00Z'))).toEqual([]);
  });

  it('lets a date change take a day off or replace its hours', () => {
    const off = { ...toronto, dateOverrides: [{ date: '2027-01-11', windows: [] }] };
    expect(conciergeOpenSlots(off, 30, [], day('2027-01-11T00:00:00Z', '2027-01-12T00:00:00Z'))).toEqual([]);

    const moved = { ...toronto, dateOverrides: [{ date: '2027-01-11', windows: [{ start: '13:00', end: '14:00' }] }] };
    expect(iso(conciergeOpenSlots(moved, 60, [], day('2027-01-11T00:00:00Z', '2027-01-12T00:00:00Z')))).toEqual(['2027-01-11T18:00:00.000Z']);

    const extra = { ...toronto, dateOverrides: [{ date: '2027-01-12', windows: [{ start: '09:00', end: '10:00' }] }] };
    expect(iso(conciergeOpenSlots(extra, 60, [], day('2027-01-12T00:00:00Z', '2027-01-13T00:00:00Z')))).toEqual(['2027-01-12T14:00:00.000Z']);
  });

  it('leaves out times that overlap a booked session but allows back-to-back sessions', () => {
    const busy = [{ startsAt: new Date('2027-01-11T14:30:00Z'), endsAt: new Date('2027-01-11T15:00:00Z') }];
    const slots = conciergeOpenSlots(toronto, 30, busy, day('2027-01-11T00:00:00Z', '2027-01-12T00:00:00Z'));
    expect(iso(slots)).toEqual([
      '2027-01-11T14:00:00.000Z', '2027-01-11T15:00:00.000Z', '2027-01-11T15:15:00.000Z', '2027-01-11T15:30:00.000Z',
    ]);
  });

  it('needs 12 hours of notice and stops 60 days out', () => {
    const soon = { from: new Date('2027-01-11T00:00:00Z'), to: new Date('2027-01-12T00:00:00Z'), now: new Date('2027-01-11T02:30:00Z') };
    expect(iso(conciergeOpenSlots(toronto, 60, [], soon))).toEqual(['2027-01-11T14:30:00.000Z', '2027-01-11T14:45:00.000Z', '2027-01-11T15:00:00.000Z']);

    const far = day('2027-03-01T00:00:00Z', '2027-03-31T00:00:00Z');
    expect(conciergeOpenSlots(toronto, 60, [], far).every((slot) => slot.getTime() <= jan1.getTime() + 60 * 24 * 60 * 60 * 1000)).toBe(true);
    expect(conciergeOpenSlots(toronto, 60, [], far)).toHaveLength(5);
  });
});

describe('conciergeSlotOpen', () => {
  it('accepts only an offered start time', () => {
    expect(conciergeSlotOpen(toronto, 60, new Date('2027-01-11T14:00:00Z'), [], jan1)).toBe(true);
    expect(conciergeSlotOpen(toronto, 60, new Date('2027-01-11T14:05:00Z'), [], jan1)).toBe(false);
    expect(conciergeSlotOpen(toronto, 60, new Date('2027-01-11T15:15:00Z'), [], jan1)).toBe(false);
    expect(conciergeSlotOpen(toronto, 60, new Date('2027-06-07T13:00:00Z'), [], jan1)).toBe(false);
    const busy = [{ startsAt: new Date('2027-01-11T14:30:00Z'), endsAt: new Date('2027-01-11T15:30:00Z') }];
    expect(conciergeSlotOpen(toronto, 60, new Date('2027-01-11T14:00:00Z'), busy, jan1)).toBe(false);
  });
});

describe('conciergeAvailabilityProblem', () => {
  it('accepts a valid schedule', () => {
    expect(conciergeAvailabilityProblem({
      timezone: 'America/Toronto',
      weeklyHours: [{ day: 1, start: '09:00', end: '12:00' }, { day: 1, start: '13:00', end: '24:00' }],
      dateOverrides: [{ date: '2027-01-11', windows: [] }],
    })).toBeNull();
  });

  it('names what is wrong', () => {
    const base = { timezone: 'America/Toronto', weeklyHours: [{ day: 1, start: '09:00', end: '12:00' }], dateOverrides: [] };
    expect(conciergeAvailabilityProblem({ ...base, timezone: 'Mars/Olympus' })).toMatch(/time zone/i);
    expect(conciergeAvailabilityProblem({ ...base, weeklyHours: [{ day: 7, start: '09:00', end: '10:00' }] })).toMatch(/day/i);
    expect(conciergeAvailabilityProblem({ ...base, weeklyHours: [{ day: 1, start: '09:10', end: '10:00' }] })).toMatch(/15/);
    expect(conciergeAvailabilityProblem({ ...base, weeklyHours: [{ day: 1, start: '10:00', end: '09:00' }] })).toMatch(/end/i);
    expect(conciergeAvailabilityProblem({ ...base, weeklyHours: [{ day: 1, start: '09:00', end: '11:00' }, { day: 1, start: '10:00', end: '12:00' }] })).toMatch(/overlap/i);
    expect(conciergeAvailabilityProblem({ ...base, dateOverrides: [{ date: '2027-02-30', windows: [] }] })).toMatch(/date/i);
    expect(conciergeAvailabilityProblem({ ...base, dateOverrides: [{ date: '2027-01-11', windows: [] }, { date: '2027-01-11', windows: [] }] })).toMatch(/once/i);
  });
});

describe('conciergeCanJoin', () => {
  const startsAt = new Date('2027-01-11T14:00:00Z');
  const endsAt = new Date('2027-01-11T15:00:00Z');
  it('opens 10 minutes before the start and closes 30 minutes after the end', () => {
    expect(conciergeCanJoin(startsAt, endsAt, new Date('2027-01-11T13:49:00Z'))).toBe(false);
    expect(conciergeCanJoin(startsAt, endsAt, new Date('2027-01-11T13:50:00Z'))).toBe(true);
    expect(conciergeCanJoin(startsAt, endsAt, new Date('2027-01-11T15:30:00Z'))).toBe(true);
    expect(conciergeCanJoin(startsAt, endsAt, new Date('2027-01-11T15:31:00Z'))).toBe(false);
  });
});
