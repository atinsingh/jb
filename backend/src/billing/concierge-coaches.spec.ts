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
