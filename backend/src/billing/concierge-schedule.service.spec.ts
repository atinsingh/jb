import { Test, TestingModule } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { getModelToken, MongooseModule } from '@nestjs/mongoose';
import { BadRequestException, ConflictException, ForbiddenException, ServiceUnavailableException } from '@nestjs/common';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { Model, Types } from 'mongoose';
import { ConciergeScheduleService } from './concierge-schedule.service';
import { ConciergeBooking, ConciergeBookingSchema } from './schemas/concierge-booking.schema';
import { User, UserSchema } from '../schemas/user.schema';
import { sendConciergeSessionNotice } from './concierge-booking-mail';
import { conciergeCharge } from './concierge-fee';

jest.mock('./concierge-booking-mail', () => ({ sendConciergeSessionNotice: jest.fn(async () => true) }));

// JOB-172: Jobocate's own calendar for concierge sessions, with calls on a
// self-hosted LiveKit server. Monday 2027-01-11 09:00 Toronto is 14:00Z.
describe('ConciergeScheduleService', () => {
  const now = new Date('2027-01-01T00:00:00Z');
  const nine = new Date('2027-01-11T14:00:00Z');
  const nineThirty = new Date('2027-01-11T14:30:00Z');
  let mongod: MongoMemoryServer;
  let module: TestingModule;
  let service: ConciergeScheduleService;
  let bookings: Model<any>;
  let users: Model<any>;
  let env: Record<string, string>;
  let coach: any;
  let candidate: any;
  let stranger: any;

  beforeAll(async () => {
    mongod = await MongoMemoryServer.create();
    env = {};
    module = await Test.createTestingModule({
      imports: [
        MongooseModule.forRoot(mongod.getUri()),
        MongooseModule.forFeature([
          { name: ConciergeBooking.name, schema: ConciergeBookingSchema },
          { name: User.name, schema: UserSchema },
        ]),
      ],
      providers: [
        ConciergeScheduleService,
        { provide: ConfigService, useValue: { get: (key: string, fallback?: string) => env[key] ?? fallback } },
      ],
    }).compile();
    await module.init();
    service = module.get(ConciergeScheduleService);
    bookings = module.get(getModelToken(ConciergeBooking.name));
    users = module.get(getModelToken(User.name));
    await bookings.syncIndexes();
  });

  afterAll(async () => {
    await module.close();
    await mongod.stop();
  });

  beforeEach(async () => {
    process.env.CONCIERGE_PLATFORM_FEE_PERCENT = '20';
    Object.assign(env, {
      FRONTEND_URL: 'https://jobocate.test',
      LIVEKIT_URL: 'wss://rtc.jobocate.test',
      LIVEKIT_API_KEY: 'lk-key',
      LIVEKIT_API_SECRET: 'lk-secret-that-is-long-enough-for-hs256',
    });
    await bookings.deleteMany({});
    await users.deleteMany({});
    (sendConciergeSessionNotice as jest.Mock).mockClear();
    coach = await users.create({
      email: 'coach@example.com', name: 'Coach', role: 'ROLE_EMPLOYER', connectPayoutsEnabled: true, stripeConnectAccountId: 'acct_coach',
      conciergeProfile: {
        published: true, headline: 'Hiring coach', hourlyRate: 100, timezone: 'America/Toronto', durations: [30, 60],
        weeklyHours: [{ day: 1, start: '09:00', end: '11:00' }], dateOverrides: [],
      },
    });
    candidate = await users.create({ email: 'student@example.com', name: 'Student', role: 'ROLE_CANDIDATE' });
    stranger = await users.create({ email: 'other@example.com', name: 'Other', role: 'ROLE_CANDIDATE' });
  });

  const booking = (extra: Record<string, unknown>) => {
    const minutes = (extra.minutes as number) || 60;
    const startsAt = (extra.startsAt as Date) || nine;
    return bookings.create({
      candidateId: candidate._id, employerId: coach._id, minutes, hourlyRate: 100,
      ...conciergeCharge(100, minutes), stripeSessionId: `cs_${new Types.ObjectId()}`,
      startsAt, endsAt: new Date(startsAt.getTime() + minutes * 60000), status: 'scheduled',
      ...extra,
    });
  };

  const hold = (startsAt: Date, minutes = 60, stripeSessionId = `cs_${new Types.ObjectId()}`, by = candidate._id.toString()) => service.hold({
    candidateId: by, employerId: coach._id.toString(), minutes, startsAt,
    hourlyRate: 100, ...conciergeCharge(100, minutes), stripeSessionId, holdExpiresAt: new Date(now.getTime() + 30 * 60000),
  }, now);

  describe('openSlots', () => {
    it('lists open starts for an offered length, leaving out scheduled and unexpired held times', async () => {
      await booking({ startsAt: nine, minutes: 30 });
      await booking({ startsAt: new Date('2027-01-11T15:00:00Z'), minutes: 30, status: 'held', holdExpiresAt: new Date(now.getTime() + 60000) });
      await booking({ startsAt: new Date('2027-01-11T15:30:00Z'), minutes: 30, status: 'held', holdExpiresAt: new Date(now.getTime() - 60000) });
      await booking({ startsAt: new Date('2027-01-11T14:30:00Z'), minutes: 30, status: 'canceled' });

      const slots = await service.openSlots(coach._id.toString(), 30, '2027-01-11T00:00:00Z', '2027-01-12T00:00:00Z', now);

      expect(slots).toEqual(['2027-01-11T14:30:00.000Z', '2027-01-11T15:30:00.000Z']);
    });

    it('refuses a length the coach does not offer', async () => {
      await expect(service.openSlots(coach._id.toString(), 45, undefined, undefined, now)).rejects.toThrow(BadRequestException);
    });

    it('does not hide a time the viewer holds for their own unpaid checkout, but still hides it for anyone else', async () => {
      await booking({ startsAt: nine, minutes: 60, status: 'held', holdExpiresAt: new Date(now.getTime() + 30 * 60000), stripeSessionId: 'cs_own_slot' });
      const from = '2027-01-11T00:00:00Z';
      const to = '2027-01-12T00:00:00Z';

      expect(await service.openSlots(coach._id.toString(), 60, from, to, now, candidate._id.toString())).toContain('2027-01-11T14:00:00.000Z');
      expect(await service.openSlots(coach._id.toString(), 60, from, to, now, stranger._id.toString())).not.toContain('2027-01-11T14:00:00.000Z');
      expect(await service.openSlots(coach._id.toString(), 60, from, to, now)).not.toContain('2027-01-11T14:00:00.000Z');
    });
  });

  describe('assertOpen', () => {
    it('lets the viewer take a time held by their own unpaid checkout', async () => {
      await booking({ startsAt: nine, minutes: 60, status: 'held', holdExpiresAt: new Date(now.getTime() + 30 * 60000), stripeSessionId: 'cs_own_assert' });

      await expect(service.assertOpen(coach, 60, nine, now, undefined, candidate._id.toString())).resolves.toBeUndefined();
    });

    it('still refuses a time a scheduled session covers, even when the viewer holds an overlapping time', async () => {
      await booking({ startsAt: nine, minutes: 60, employerId: coach._id, candidateId: stranger._id, status: 'scheduled' });
      await booking({ startsAt: nineThirty, minutes: 30, status: 'held', holdExpiresAt: new Date(now.getTime() + 30 * 60000), stripeSessionId: 'cs_own_assert_2' });

      await expect(service.assertOpen(coach, 60, nine, now, undefined, candidate._id.toString())).rejects.toThrow(ConflictException);
    });
  });

  describe('hold', () => {
    it('keeps exactly one hold when two checkouts race for overlapping times', async () => {
      const rivals = await users.create([1, 2, 3].map((n) => ({ email: `rival${n}@example.com`, name: 'Rival', role: 'ROLE_CANDIDATE' })));
      const results = await Promise.allSettled([
        hold(nine, 60, undefined, rivals[0]._id.toString()),
        hold(nineThirty, 60, undefined, rivals[1]._id.toString()),
        hold(nine, 60, undefined, rivals[2]._id.toString()),
      ]);

      expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
      const rejected = results.filter((result) => result.status === 'rejected') as PromiseRejectedResult[];
      expect(rejected.every((result) => result.reason instanceof ConflictException)).toBe(true);
      expect(await bookings.countDocuments({ status: 'held' })).toBe(1);
    });

    it('refuses a time that is not open', async () => {
      await booking({ startsAt: nine });
      await expect(hold(nineThirty)).rejects.toThrow(ConflictException);
      await expect(hold(new Date('2027-01-11T14:05:00Z'))).rejects.toThrow();
      expect(await bookings.countDocuments({ status: 'held' })).toBe(0);
    });

    it('releases the candidate earlier unpaid hold when they hold another overlapping time', async () => {
      const first = await hold(nine, 60, 'cs_first');

      const second = await hold(nineThirty, 60, 'cs_second');

      expect(second.status).toBe('held');
      expect((await bookings.findById(first._id)).holdExpiresAt.getTime()).toBeLessThanOrEqual(now.getTime());
    });

    it('keeps the candidate earlier unpaid hold when the new hold is refused', async () => {
      const first = await hold(nine, 60, 'cs_kept');

      await expect(hold(new Date('2027-01-11T18:00:00Z'), 60, 'cs_refused')).rejects.toThrow(ConflictException);

      expect((await bookings.findById(first._id)).holdExpiresAt.getTime()).toBeGreaterThan(now.getTime());
    });

    it('lets the candidate hold the same time again after going Back, releasing the first unpaid hold', async () => {
      const first = await hold(nine, 60, 'cs_again_1');

      const second = await hold(nine, 60, 'cs_again_2');

      expect(second.status).toBe('held');
      expect((await bookings.findById(first._id)).holdExpiresAt.getTime()).toBeLessThanOrEqual(now.getTime());
    });
  });

  describe('confirmPaid', () => {
    it('turns the hold into a scheduled session once and emails both people with a join link', async () => {
      await hold(nine, 60, 'cs_paid');

      expect(await service.confirmPaid('cs_paid', 'pi_paid', now)).toBe('scheduled');
      expect(await service.confirmPaid('cs_paid', 'pi_paid', now)).toBe('already');

      const row = await bookings.findOne({ stripeSessionId: 'cs_paid' });
      expect(row).toMatchObject({ status: 'scheduled', paymentIntentId: 'pi_paid' });
      expect(sendConciergeSessionNotice).toHaveBeenCalledTimes(2);
      expect(sendConciergeSessionNotice).toHaveBeenCalledWith('student@example.com', expect.objectContaining({ kind: 'scheduled', joinUrl: `https://jobocate.test/app/concierge?join=${row._id}` }));
      expect(sendConciergeSessionNotice).toHaveBeenCalledWith('coach@example.com', expect.objectContaining({ kind: 'scheduled', joinUrl: `https://jobocate.test/employer/bookings?join=${row._id}` }));
    });

    it('marks a paid hold refunded when its time was taken after the hold lapsed', async () => {
      await booking({ startsAt: nine, stripeSessionId: 'cs_late', status: 'held', holdExpiresAt: new Date(now.getTime() - 60000) });
      await booking({ startsAt: nineThirty });

      expect(await service.confirmPaid('cs_late', 'pi_late', now)).toBe('lost');
      expect(await bookings.findOne({ stripeSessionId: 'cs_late' })).toMatchObject({ status: 'refunded', paymentIntentId: 'pi_late' });
    });

    it('refuses a lapsed paid hold whose time another candidate is still holding', async () => {
      await booking({ startsAt: nine, stripeSessionId: 'cs_lapsed_a', status: 'held', holdExpiresAt: new Date(now.getTime() - 60000) });
      const other = await booking({ startsAt: nine, candidateId: stranger._id, status: 'held', holdExpiresAt: new Date(now.getTime() + 30 * 60000), stripeSessionId: 'cs_other_b' });

      expect(await service.confirmPaid('cs_lapsed_a', 'pi_lapsed_a', now)).toBe('lost');
      expect(await bookings.findOne({ stripeSessionId: 'cs_lapsed_a' })).toMatchObject({ status: 'refunded' });
      expect(await bookings.findById(other._id)).toMatchObject({ status: 'held' });
    });

    it('still schedules a lapsed paid hold when its time is free', async () => {
      await booking({ startsAt: nine, stripeSessionId: 'cs_lapsed_free', status: 'held', holdExpiresAt: new Date(now.getTime() - 60000) });

      expect(await service.confirmPaid('cs_lapsed_free', 'pi_free', now)).toBe('scheduled');
    });

    it('decides a paid hold against the calendar before writing it, so a clash is never scheduled', async () => {
      await booking({ startsAt: nine, stripeSessionId: 'cs_clash', status: 'held', holdExpiresAt: new Date(now.getTime() + 60000) });
      await booking({ startsAt: nineThirty });
      const find = jest.spyOn(bookings, 'findOneAndUpdate');
      const update = jest.spyOn(bookings, 'updateOne');
      try {
        expect(await service.confirmPaid('cs_clash', 'pi_clash', now)).toBe('lost');
        const writes = [...find.mock.calls, ...update.mock.calls].map(([, set]) => set);
        expect(writes.some((set) => set?.status === 'scheduled')).toBe(false);
      } finally {
        find.mockRestore();
        update.mockRestore();
      }
    });

    it('lets a retry re-report a lost payment so its refund can be retried', async () => {
      await booking({ startsAt: nine, stripeSessionId: 'cs_retry', status: 'held', holdExpiresAt: new Date(now.getTime() + 60000) });
      await booking({ startsAt: nineThirty });

      expect(await service.confirmPaid('cs_retry', 'pi_retry', now)).toBe('lost');
      expect(await service.confirmPaid('cs_retry', 'pi_retry', now)).toBe('lost');
    });

    it('confirms exactly one of two overlapping paid holds that are confirmed at the same moment', async () => {
      await booking({ startsAt: nine, stripeSessionId: 'cs_a', status: 'held', holdExpiresAt: new Date(now.getTime() + 60000) });
      await booking({ startsAt: nineThirty, stripeSessionId: 'cs_b', status: 'held', holdExpiresAt: new Date(now.getTime() + 60000) });

      const outcomes = await Promise.all([service.confirmPaid('cs_a', 'pi_a', now), service.confirmPaid('cs_b', 'pi_b', now)]);

      expect([...outcomes].sort()).toEqual(['lost', 'scheduled']);
      expect(await bookings.countDocuments({ status: 'scheduled' })).toBe(1);
    });

    it('reports a payment with no hold', async () => {
      expect(await service.confirmPaid('cs_unknown', 'pi_x', now)).toBe('missing');
    });
  });

  describe('reschedule', () => {
    it('moves a session to another open time for either participant', async () => {
      const row = await booking({ startsAt: nine });

      await service.reschedule(candidate, row._id.toString(), '2027-01-11T15:00:00Z', now);
      expect(await bookings.findById(row._id)).toMatchObject({ startsAt: new Date('2027-01-11T15:00:00Z'), endsAt: new Date('2027-01-11T16:00:00Z') });

      await service.reschedule(coach, row._id.toString(), '2027-01-11T14:45:00Z', now);
      expect((await bookings.findById(row._id)).startsAt).toEqual(new Date('2027-01-11T14:45:00Z'));
      expect(sendConciergeSessionNotice).toHaveBeenCalledWith('student@example.com', expect.objectContaining({ kind: 'rescheduled' }));
    });

    it('lets a candidate move a session after the coach unpublishes or drops its length', async () => {
      const row = await booking({ startsAt: nine, minutes: 60 });
      await users.updateOne({ _id: coach._id }, { 'conciergeProfile.published': false, 'conciergeProfile.durations': [30] });

      await service.reschedule(candidate, row._id.toString(), '2027-01-11T15:00:00Z', now);

      expect((await bookings.findById(row._id)).startsAt).toEqual(new Date('2027-01-11T15:00:00Z'));
    });

    it('lets only one of two sessions move onto the same open time when both move at once', async () => {
      const first = await booking({ startsAt: nine, minutes: 30 });
      const second = await booking({ startsAt: nineThirty, minutes: 30 });
      const target = '2027-01-11T15:00:00Z';

      const results = await Promise.allSettled([
        service.reschedule(candidate, first._id.toString(), target, now),
        service.reschedule(candidate, second._id.toString(), target, now),
      ]);

      expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
      expect(await bookings.countDocuments({ status: 'scheduled', startsAt: new Date(target) })).toBe(1);
    });

    it('refuses a closed time, a stranger, and a session that has started', async () => {
      const row = await booking({ startsAt: nine });
      await booking({ startsAt: new Date('2027-01-11T15:00:00Z'), minutes: 30 });

      await expect(service.reschedule(candidate, row._id.toString(), '2027-01-11T14:30:00Z', now)).rejects.toThrow();
      await expect(service.reschedule(stranger, row._id.toString(), '2027-01-11T14:00:00Z', now)).rejects.toThrow();
      await expect(service.reschedule(candidate, row._id.toString(), '2027-01-11T14:15:00Z', new Date('2027-01-11T14:01:00Z'))).rejects.toThrow(BadRequestException);
      expect((await bookings.findById(row._id)).startsAt).toEqual(nine);
    });
  });

  describe('bookingSlots', () => {
    it('offers starts for a booked session counting its own time as free, and refuses a stranger', async () => {
      const row = await booking({ startsAt: nine, minutes: 60 });

      const { slots, timezone } = await service.bookingSlots(candidate, row._id.toString(), undefined, undefined, now);

      expect(timezone).toBe('America/Toronto');
      expect(slots).toContain('2027-01-11T14:15:00.000Z');
      await expect(service.bookingSlots(stranger, row._id.toString(), undefined, undefined, now)).rejects.toThrow(ForbiddenException);
    });
  });

  describe('callAccess', () => {
    const payload = (token: string) => JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'));

    it('gives each participant a token for the session room inside the join window', async () => {
      const row = await booking({ startsAt: nine });
      const during = new Date('2027-01-11T13:55:00Z');

      const access = await service.callAccess(candidate, row._id.toString(), during);
      expect(access.url).toBe('wss://rtc.jobocate.test');
      expect(access.room).toBe(`concierge-${row._id}`);
      expect(payload(access.token)).toMatchObject({ iss: 'lk-key', sub: candidate._id.toString(), video: expect.objectContaining({ room: `concierge-${row._id}`, roomJoin: true }) });

      const coachAccess = await service.callAccess(coach, row._id.toString(), during);
      expect(payload(coachAccess.token).sub).toBe(coach._id.toString());
    });

    it('refuses strangers, early joins, and sessions that are not scheduled', async () => {
      const row = await booking({ startsAt: nine });
      const canceled = await booking({ startsAt: new Date('2027-01-11T15:00:00Z'), status: 'canceled' });

      await expect(service.callAccess(stranger, row._id.toString(), new Date('2027-01-11T14:00:00Z'))).rejects.toThrow(ForbiddenException);
      await expect(service.callAccess(candidate, row._id.toString(), new Date('2027-01-11T13:40:00Z'))).rejects.toThrow(BadRequestException);
      await expect(service.callAccess(candidate, canceled._id.toString(), new Date('2027-01-11T15:00:00Z'))).rejects.toThrow(BadRequestException);
    });

    it('says calls are unavailable when LiveKit is not configured', async () => {
      const row = await booking({ startsAt: nine });
      delete env.LIVEKIT_API_SECRET;
      await expect(service.callAccess(candidate, row._id.toString(), new Date('2027-01-11T14:00:00Z'))).rejects.toThrow(ServiceUnavailableException);
    });
  });
});
