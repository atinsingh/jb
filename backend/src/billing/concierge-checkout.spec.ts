import { Test } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { getModelToken } from '@nestjs/mongoose';
import { Types } from 'mongoose';
import { BadRequestException, ConflictException } from '@nestjs/common';
import { BillingService } from './billing.service';
import { ConciergeScheduleService } from './concierge-schedule.service';

// JOB-172: the candidate picks a time on Jobocate's own calendar, the slot is held
// while Stripe checkout is open, and payment turns the hold into a session.
describe('Concierge checkout for a chosen time', () => {
  const candidateId = '507f1f77bcf86cd799439011';
  const employerId = '507f1f77bcf86cd799439012';
  const startsAt = '2027-01-11T14:00:00.000Z';
  let service: BillingService;
  let candidate: any;
  let employer: any;
  let stripe: any;
  let schedule: { assertOpen: jest.Mock; hold: jest.Mock; confirmPaid: jest.Mock };
  let bookings: any[];

  beforeEach(async () => {
    bookings = [];
    candidate = { _id: new Types.ObjectId(candidateId), email: 'student@example.com', name: 'Student', role: 'ROLE_CANDIDATE', stripeCustomerId: 'cus_student' };
    employer = {
      _id: new Types.ObjectId(employerId), name: 'Coach', email: 'coach@example.com', connectPayoutsEnabled: true, stripeConnectAccountId: 'acct_coach',
      conciergeProfile: { published: true, hourlyRate: 100, headline: 'Hiring coach', timezone: 'America/Toronto', durations: [30, 90], weeklyHours: [{ day: 1, start: '09:00', end: '17:00' }] },
    };
    stripe = {
      customers: { retrieve: jest.fn(async () => ({ id: 'cus_student', deleted: false })) },
      checkout: { sessions: {
        create: jest.fn(async () => ({ id: 'cs_hours', url: 'https://checkout.stripe.com/c/pay/cs_hours' })),
        expire: jest.fn(async () => ({ id: 'cs_hours', status: 'expired' })),
        list: jest.fn(async () => ({ data: [] })),
      } },
      refunds: { create: jest.fn(async () => ({ id: 're_lost' })) },
      webhooks: { constructEvent: jest.fn() },
    };
    schedule = {
      assertOpen: jest.fn(async () => undefined),
      hold: jest.fn(async () => ({ _id: new Types.ObjectId() })),
      confirmPaid: jest.fn(async () => 'scheduled'),
    };
    const module = await Test.createTestingModule({
      providers: [
        BillingService,
        { provide: ConciergeScheduleService, useValue: schedule },
        { provide: ConfigService, useValue: { get: (key: string, fallback?: string) => ({ STRIPE_SECRET_KEY: 'sk_test_mock', STRIPE_WEBHOOK_SECRET: 'whsec_test', FRONTEND_URL: 'http://localhost:3000' })[key] ?? fallback } },
        { provide: getModelToken('User'), useValue: {
          findById: jest.fn(async (id: string) => {
            const key = String(id);
            if (key === employerId) return employer;
            if (key === candidateId) return candidate;
            return null;
          }),
          findByIdAndUpdate: jest.fn(),
          find: jest.fn(() => ({ select: async () => [employer, candidate] })),
        } },
        { provide: getModelToken('SubscriptionPlan'), useValue: {} },
        { provide: getModelToken('UserSubscription'), useValue: {} },
        { provide: getModelToken('UsageRecord'), useValue: {} },
        { provide: getModelToken('ConciergeBooking'), useValue: {
          find: jest.fn((query: { status?: unknown }) => ({ sort: () => ({ limit: async () => bookings.filter((row) => !query.status || (query.status as any).$ne !== row.status) }) })),
        } },
      ],
    }).compile();
    service = module.get(BillingService);
    (service as any).stripe = stripe;
    process.env.CONCIERGE_PLATFORM_FEE_PERCENT = '20';
  });

  it('charges the chosen length, holds the time for the 30-minute checkout, and keeps 20 percent', async () => {
    const before = Math.floor(Date.now() / 1000);
    const result = await service.createConciergeCheckout(candidate, employerId, 90, startsAt);

    expect(result.url).toBe('https://checkout.stripe.com/c/pay/cs_hours');
    expect(schedule.assertOpen).toHaveBeenCalledWith(employer, 90, new Date(startsAt), undefined, undefined, candidate._id.toString());
    const payload = stripe.checkout.sessions.create.mock.calls[0][0];
    expect(payload).toMatchObject({
      mode: 'payment',
      customer: 'cus_student',
      line_items: [expect.objectContaining({ quantity: 1, price_data: expect.objectContaining({ currency: 'cad', unit_amount: 15000 }) })],
      metadata: { kind: 'concierge', candidateId, employerId, minutes: '90', hourlyRate: '100', feeCents: '3000', startsAt },
    });
    expect(payload.expires_at).toBeGreaterThanOrEqual(before + 30 * 60);
    expect(payload.expires_at).toBeLessThanOrEqual(before + 31 * 60);
    expect(schedule.hold).toHaveBeenCalledWith(expect.objectContaining({
      candidateId, employerId, minutes: 90, startsAt: new Date(startsAt), hourlyRate: 100, amountCents: 15000, feeCents: 3000, stripeSessionId: 'cs_hours',
      holdExpiresAt: new Date(payload.expires_at * 1000),
    }));
  });

  it('refuses a length the concierge does not offer and a missing time', async () => {
    await expect(service.createConciergeCheckout(candidate, employerId, 15, startsAt)).rejects.toThrow(/length/i);
    await expect(service.createConciergeCheckout(candidate, employerId, 30, 'not-a-date')).rejects.toThrow(BadRequestException);
    expect(stripe.checkout.sessions.create).not.toHaveBeenCalled();
  });

  it('refuses a coach who cannot be paid', async () => {
    employer.connectPayoutsEnabled = false;
    await expect(service.createConciergeCheckout(candidate, employerId, 30, startsAt)).rejects.toThrow(BadRequestException);
    expect(stripe.checkout.sessions.create).not.toHaveBeenCalled();
  });

  it('does not open checkout for a time that is not open', async () => {
    schedule.assertOpen.mockRejectedValueOnce(new ConflictException('That time is no longer open'));
    await expect(service.createConciergeCheckout(candidate, employerId, 30, startsAt)).rejects.toThrow(ConflictException);
    expect(stripe.checkout.sessions.create).not.toHaveBeenCalled();
  });

  it('closes the Stripe checkout when another candidate wins the time', async () => {
    schedule.hold.mockRejectedValueOnce(new ConflictException('That time was just taken'));
    await expect(service.createConciergeCheckout(candidate, employerId, 30, startsAt)).rejects.toThrow(ConflictException);
    expect(stripe.checkout.sessions.expire).toHaveBeenCalledWith('cs_hours');
  });

  it('confirms the hold when Stripe reports payment, and refunds a payment whose time was lost', async () => {
    const session = { id: 'cs_hours', payment_intent: 'pi_hours', amount_total: 15000, metadata: { kind: 'concierge', candidateId, employerId } };
    stripe.webhooks.constructEvent.mockReturnValue({ type: 'checkout.session.completed', id: 'evt_1', data: { object: session } });

    await service.handleStripeWebhook(Buffer.from('payload'), 'sig');
    expect(schedule.confirmPaid).toHaveBeenCalledWith('cs_hours', 'pi_hours');
    expect(stripe.refunds.create).not.toHaveBeenCalled();

    schedule.confirmPaid.mockResolvedValueOnce('lost');
    await service.handleStripeWebhook(Buffer.from('payload'), 'sig');
    expect(stripe.refunds.create).toHaveBeenCalledWith({ payment_intent: 'pi_hours' });

    schedule.confirmPaid.mockResolvedValueOnce('missing');
    await service.handleStripeWebhook(Buffer.from('payload'), 'sig');
    expect(stripe.refunds.create).toHaveBeenCalledTimes(2);
  });

  it('confirms a paid checkout the webhook missed when the candidate opens their bookings', async () => {
    const paid = { id: 'cs_paid', payment_status: 'paid', payment_intent: 'pi_paid', metadata: { kind: 'concierge', candidateId, employerId } };
    const open = { id: 'cs_open', payment_status: 'unpaid', metadata: { kind: 'concierge', candidateId, employerId } };
    stripe.checkout.sessions.list.mockResolvedValue({ data: [open, paid] });

    await service.listConciergeBookings(candidateId, 'candidate');

    expect(schedule.confirmPaid).toHaveBeenCalledTimes(1);
    expect(schedule.confirmPaid).toHaveBeenCalledWith('cs_paid', 'pi_paid');
  });

  it('lists sessions with their times and leaves out unpaid holds', async () => {
    const base = { candidateId: candidate._id, employerId: employer._id, minutes: 60, hourlyRate: 100, amountCents: 10000, feeCents: 2000, currency: 'cad' };
    bookings.push(
      { ...base, _id: new Types.ObjectId(), status: 'scheduled', startsAt: new Date('2027-01-11T14:00:00Z'), endsAt: new Date('2027-01-11T15:00:00Z') },
      { ...base, _id: new Types.ObjectId(), status: 'held', startsAt: new Date('2027-01-12T14:00:00Z'), endsAt: new Date('2027-01-12T15:00:00Z') },
    );

    const rows = await service.listConciergeBookings(employerId, 'employer');

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: 'scheduled', startsAt: '2027-01-11T14:00:00.000Z', endsAt: '2027-01-11T15:00:00.000Z', counterpartId: candidateId });
    expect(rows[0]).toHaveProperty('canJoin');
    expect(rows[0]).toHaveProperty('canReschedule');
    expect(rows[0]).not.toHaveProperty('durationUrl');
  });
});
