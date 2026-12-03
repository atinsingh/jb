import { NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { BillingService } from './billing.service';

// JOB-162: candidates see each coach's photo. Uploaded photos live in a private
// bucket whose put() link expires, so the list signs a fresh link from the key.
describe('BillingService.listPayableConcierges pictures', () => {
  const coach = (overrides: Record<string, unknown>) => ({
    _id: { toString: () => String(overrides.id) },
    name: 'Coach',
    conciergeProfile: { published: true, hourlyRate: 120, durations: [{ minutes: 60, url: 'https://calendly.com/coach/60' }] },
    ...overrides,
  });

  const build = (coaches: unknown[]) => {
    const userModel: any = { find: jest.fn(() => ({ select: jest.fn().mockResolvedValue(coaches) })) };
    const configService = { get: jest.fn((_key: string, fallback?: string) => fallback) } as unknown as ConfigService;
    const storage: any = { getSignedUrl: jest.fn(async (key: string) => `https://bucket/${key}?fresh`) };
    const service = new BillingService(userModel, {} as any, {} as any, {} as any, {} as any, configService, storage);
    return { service, storage, userModel };
  };

  it('signs uploaded photos, passes external sign-in photos through, and omits missing ones', async () => {
    const { service, storage } = build([
      coach({ id: 'a', picture: 'https://bucket/avatars/a.png?expired', pictureKey: 'avatars/a.png' }),
      coach({ id: 'b', picture: 'https://lh3.googleusercontent.com/a/photo' }),
      coach({ id: 'c' }),
    ]);

    const coaches = await service.listPayableConcierges();

    expect(storage.getSignedUrl).toHaveBeenCalledWith('avatars/a.png');
    expect(coaches.map((row: any) => row.picture)).toEqual([
      'https://bucket/avatars/a.png?fresh',
      'https://lh3.googleusercontent.com/a/photo',
      undefined,
    ]);
  });

  it('still lists every coach when signing fails for one of them', async () => {
    const { service, storage } = build([
      coach({ id: 'a', picture: 'https://bucket/avatars/a.png?expired', pictureKey: 'avatars/a.png' }),
      coach({ id: 'b', picture: 'https://bucket/avatars/b.png?expired', pictureKey: 'avatars/b.png' }),
    ]);
    storage.getSignedUrl.mockImplementation(async (key: string) => {
      if (key === 'avatars/a.png') throw new Error('bucket unavailable');
      return `https://bucket/${key}?fresh`;
    });

    const coaches = await service.listPayableConcierges();

    expect(coaches).toHaveLength(2);
    expect(coaches.map((row: any) => row.picture)).toEqual([undefined, 'https://bucket/avatars/b.png?fresh']);
  });

  it('never exposes the storage key and drops non-https stored pictures', async () => {
    const { service } = build([
      coach({ id: 'a', picture: 'javascript:alert(1)' }),
      coach({ id: 'b', picture: 'http://x' }),
      coach({ id: 'c', picture: 'https://lh3.googleusercontent.com/a/photo', pictureKey: 'avatars/c.png' }),
    ]);

    const coaches: any[] = await service.listPayableConcierges();

    expect(coaches.map((row) => row.picture)).toEqual([undefined, undefined, 'https://bucket/avatars/c.png?fresh']);
    expect(coaches.every((row) => !('pictureKey' in row))).toBe(true);
  });
});

// JOB-163: one coach's full public profile for the standalone page.
describe('BillingService.getPayableConcierge', () => {
  const id = '64b000000000000000000001';
  const coachDoc = {
    _id: { toString: () => id },
    name: 'Ada Lovelace',
    picture: 'https://bucket/avatars/a.png?expired',
    pictureKey: 'avatars/a.png',
    stripeConnectAccountId: 'acct_secret',
    conciergeProfile: {
      published: true, headline: 'Staff engineer', bio: 'Long bio about mentoring engineers.',
      specialties: ['System design'], yearsExperience: 12, hourlyRate: 120, languages: ['English'],
      timezone: 'America/Toronto', durations: [{ minutes: 60, url: 'https://calendly.com/ada/60' }],
    },
  };

  const build = (found: unknown) => {
    const findOne = jest.fn(() => ({ select: jest.fn().mockResolvedValue(found) }));
    const userModel: any = { findOne, find: jest.fn() };
    const configService = { get: jest.fn((_key: string, fallback?: string) => fallback) } as unknown as ConfigService;
    const storage: any = { getSignedUrl: jest.fn(async (key: string) => `https://bucket/${key}?fresh`) };
    const service = new BillingService(userModel, {} as any, {} as any, {} as any, {} as any, configService, storage);
    return { service, findOne };
  };

  it('returns the published, payable coach in the same public shape as the list', async () => {
    const { service, findOne } = build(coachDoc);

    const coach: any = await service.getPayableConcierge(id);

    expect(findOne).toHaveBeenCalledWith({
      _id: id,
      'conciergeProfile.published': true,
      connectPayoutsEnabled: true,
    });
    // Exact public shape: no Stripe/payout fields, no storage key, no calendar links.
    expect(coach).toEqual({
      id, name: 'Ada Lovelace', headline: 'Staff engineer', bio: 'Long bio about mentoring engineers.',
      specialties: ['System design'], yearsExperience: 12, hourlyRate: 120, languages: ['English'],
      timezone: 'America/Toronto', durations: [60], picture: 'https://bucket/avatars/a.png?fresh',
    });
    expect(JSON.stringify(coach)).not.toMatch(/acct_secret|calendly\.com|pictureKey/);
  });

  it('404s for an unknown or unpublished coach and for a malformed id', async () => {
    await expect(build(null).service.getPayableConcierge(id)).rejects.toBeInstanceOf(NotFoundException);
    const { service, findOne } = build(coachDoc);
    await expect(service.getPayableConcierge('not-an-id')).rejects.toBeInstanceOf(NotFoundException);
    // 12 ASCII characters pass ObjectId.isValid but are not a real 24-hex id.
    await expect(service.getPayableConcierge('123456789012')).rejects.toBeInstanceOf(NotFoundException);
    expect(findOne).not.toHaveBeenCalled();
  });
});
