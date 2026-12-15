import { conciergeCharge, conciergeDurationsReady } from './concierge-fee';

describe('Concierge lengths', () => {
  beforeEach(() => { process.env.CONCIERGE_PLATFORM_FEE_PERCENT = '20'; });

  // JOB-172: a concierge ticks the lengths they offer; no calendar link per length.
  it('accepts distinct 15-minute lengths up to 8 hours', () => {
    expect(conciergeDurationsReady({ durations: [30, 90] })).toBe(true);
    expect(conciergeDurationsReady({ durations: [20] })).toBe(false);
    expect(conciergeDurationsReady({ durations: [30, 30] })).toBe(false);
    expect(conciergeDurationsReady({ durations: [495] })).toBe(false);
    expect(conciergeDurationsReady({ durations: [] })).toBe(false);
    expect(conciergeDurationsReady({})).toBe(false);
  });

  it('prices a length from the hourly rate', () => {
    expect(conciergeCharge(100, 15).amountCents).toBe(2500);
    expect(conciergeCharge(100, 90)).toMatchObject({ amountCents: 15000, feeCents: 3000 });
  });
});
