import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import {
  ConciergeBooking,
  ConciergeBookingDocument,
} from './schemas/concierge-booking.schema';
import { User, UserDocument } from '../schemas/user.schema';
import {
  ConciergeAvailability,
  CONCIERGE_JOIN_LATE_MINUTES,
  conciergeCanJoin,
  conciergeOpenSlots,
  conciergeSlotOpen,
} from './concierge-availability';
import { CONCIERGE_DURATION_MAX } from './concierge-fee';
import { conciergeCallToken, conciergeRoomName } from './concierge-call';
import { sendConciergeSessionNotice } from './concierge-booking-mail';

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;
const DEFAULT_RANGE_DAYS = 14;
const MAX_RANGE_DAYS = 31;
const DEFAULT_TIMEZONE = 'America/Toronto';
const LOCK_MS = 10_000;
const LOCK_RETRIES = 50;
const LOCK_RETRY_MS = 100;

type SessionKind = 'scheduled' | 'rescheduled' | 'canceled' | 'missed';

const coachTimezone = (coach: UserDocument) =>
  coach.conciergeProfile?.timezone || DEFAULT_TIMEZONE;

function parseDate(value: string, problem: string): Date {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) throw new BadRequestException(problem);
  return date;
}

// JOB-172: Jobocate owns the coach calendar. Holds, paid confirmations and moves run under a per-coach lock.
@Injectable()
export class ConciergeScheduleService {
  private readonly logger = new Logger(ConciergeScheduleService.name);

  constructor(
    @InjectModel(ConciergeBooking.name)
    private bookingModel: Model<ConciergeBookingDocument>,
    @InjectModel(User.name) private userModel: Model<UserDocument>,
    private config: ConfigService,
  ) {}

  async openSlots(
    coachId: string,
    minutes: number,
    from?: string,
    to?: string,
    now = new Date(),
    viewerId?: string,
  ): Promise<string[]> {
    const coach = await this.loadCoach(coachId);
    this.assertOffers(coach, minutes);
    return this.slotsFor(coach, minutes, from, to, now, undefined, viewerId);
  }

  // Open starts for a session already booked, so it can move by its own length. Its own time does not block it.
  async bookingSlots(
    user: { _id: any },
    bookingId: string,
    from?: string,
    to?: string,
    now = new Date(),
  ): Promise<{ slots: string[]; timezone: string }> {
    const row = await this.findBooking(bookingId);
    const uid = String(user._id);
    if (uid !== row.candidateId.toString() && uid !== row.employerId.toString())
      throw new ForbiddenException();
    if (row.status !== 'scheduled')
      throw new BadRequestException('This session can no longer be moved');
    const coach = await this.userModel.findById(row.employerId);
    if (!coach) throw new NotFoundException('Coach not found');
    return {
      slots: await this.slotsFor(coach, row.minutes, from, to, now, row._id),
      timezone: coachTimezone(coach),
    };
  }

  async assertOpen(
    coach: UserDocument,
    minutes: number,
    startsAt: Date,
    now = new Date(),
    ignoreBookingId?: string,
    ignoreHeldBy?: string,
  ): Promise<void> {
    const endsAt = new Date(startsAt.getTime() + minutes * MINUTE_MS);
    const busy = await this.activeBookings(
      coach._id,
      startsAt,
      endsAt,
      now,
      ignoreBookingId ? new Types.ObjectId(ignoreBookingId) : undefined,
      ignoreHeldBy,
    );
    if (
      !conciergeSlotOpen(this.availability(coach), minutes, startsAt, busy, now)
    ) {
      throw new ConflictException(
        'That time is no longer open. Pick another time.',
      );
    }
  }

  async hold(
    input: {
      candidateId: string;
      employerId: string;
      minutes: number;
      startsAt: Date;
      hourlyRate: number;
      amountCents: number;
      feeCents: number;
      stripeSessionId: string;
      holdExpiresAt: Date;
    },
    now = new Date(),
  ): Promise<ConciergeBookingDocument> {
    const coach = await this.loadCoach(input.employerId);
    this.assertOffers(coach, input.minutes);
    return this.withCoachLock(coach._id, async () => {
      // Checked before releasing anything, so a refused hold leaves the candidate's older unpaid hold intact.
      await this.assertOpen(coach, input.minutes, input.startsAt, now, undefined, input.candidateId);
      // One active hold per candidate: a new checkout releases their older unpaid holds.
      await this.bookingModel.updateMany(
        { candidateId: input.candidateId, status: 'held', holdExpiresAt: { $gt: now } },
        { $set: { holdExpiresAt: now } },
      );
      return this.bookingModel.create({
        candidateId: input.candidateId,
        employerId: input.employerId,
        minutes: input.minutes,
        status: 'held',
        startsAt: input.startsAt,
        endsAt: new Date(input.startsAt.getTime() + input.minutes * MINUTE_MS),
        holdExpiresAt: input.holdExpiresAt,
        hourlyRate: input.hourlyRate,
        amountCents: input.amountCents,
        feeCents: input.feeCents,
        stripeSessionId: input.stripeSessionId,
      });
    });
  }

  // Keeps at most one scheduled session per time. A paid hold that overlaps a session booked meanwhile is refunded.
  async confirmPaid(
    stripeSessionId: string,
    paymentIntentId: string | undefined,
    now = new Date(),
  ): Promise<'scheduled' | 'already' | 'lost' | 'missing'> {
    const existing = await this.bookingModel.findOne({ stripeSessionId });
    if (!existing) return 'missing';
    const { outcome, row } = await this.withCoachLock(
      existing.employerId,
      async () => {
        // A refunded row was lost before; a retry must come back 'lost' so its refund is attempted again.
        const current = await this.bookingModel.findById(existing._id);
        if (current?.status === 'refunded') return { outcome: 'lost' as const };
        if (current?.status !== 'held') return { outcome: 'already' as const };
        // A lapsed or superseded hold must also yield to another candidate's live hold on the same time.
        const lapsed = !current.holdExpiresAt || current.holdExpiresAt.getTime() <= now.getTime();
        const clash = await this.bookingModel.exists({
          employerId: current.employerId,
          _id: { $ne: current._id },
          $or: [
            { status: 'scheduled' },
            ...(lapsed ? [{ status: 'held', holdExpiresAt: { $gt: now } }] : []),
          ],
          startsAt: { $lt: current.endsAt },
          endsAt: { $gt: current.startsAt },
        });
        if (clash) {
          const refunded = await this.bookingModel.findOneAndUpdate(
            { _id: current._id, status: 'held' },
            { status: 'refunded', paymentIntentId, $unset: { holdExpiresAt: 1 } },
            { new: true },
          );
          return refunded
            ? { outcome: 'lost' as const }
            : { outcome: 'already' as const };
        }
        const flipped = await this.bookingModel.findOneAndUpdate(
          { _id: current._id, status: 'held' },
          { status: 'scheduled', paymentIntentId, $unset: { holdExpiresAt: 1 } },
          { new: true },
        );
        if (!flipped) return { outcome: 'already' as const };
        return { outcome: 'scheduled' as const, row: flipped };
      },
    );
    if (row) await this.notify(row, 'scheduled');
    return outcome;
  }

  async reschedule(
    user: { _id: any },
    bookingId: string,
    startsAt: string,
    now = new Date(),
  ): Promise<{ id: string; startsAt: string; endsAt: string }> {
    const row = await this.findBooking(bookingId);
    const uid = String(user._id);
    if (uid !== row.candidateId.toString() && uid !== row.employerId.toString())
      throw new ForbiddenException();
    if (row.status !== 'scheduled' || row.startsAt.getTime() <= now.getTime()) {
      throw new BadRequestException('This session can no longer be moved');
    }
    const next = parseDate(startsAt, 'Choose a valid start time.');
    const endsAt = new Date(next.getTime() + row.minutes * MINUTE_MS);
    const coach = await this.userModel.findById(row.employerId);
    if (!coach) throw new NotFoundException('Coach not found');
    await this.withCoachLock(coach._id, async () => {
      await this.assertOpen(coach, row.minutes, next, now, row._id.toString());
      // Guarded on the loaded start, so a session cancelled or moved meanwhile is not overwritten.
      const moved = await this.bookingModel.updateOne(
        { _id: row._id, status: 'scheduled', startsAt: row.startsAt },
        { $set: { startsAt: next, endsAt } },
      );
      if (moved.matchedCount === 0)
        throw new ConflictException(
          'This session changed. Reload and try again.',
        );
    });
    row.set({ startsAt: next, endsAt });
    await this.notify(row, 'rescheduled');
    return {
      id: row._id.toString(),
      startsAt: next.toISOString(),
      endsAt: endsAt.toISOString(),
    };
  }

  async callAccess(
    user: { _id: any; name?: string },
    bookingId: string,
    now = new Date(),
  ): Promise<{ url: string; token: string; room: string }> {
    const row = await this.findBooking(bookingId);
    const uid = String(user._id);
    if (uid !== row.candidateId.toString() && uid !== row.employerId.toString())
      throw new ForbiddenException();
    if (row.status !== 'scheduled')
      throw new BadRequestException('This session is not scheduled');
    if (!conciergeCanJoin(row.startsAt, row.endsAt, now)) {
      throw new BadRequestException(
        'The call opens 10 minutes before the start and closes 30 minutes after the end',
      );
    }
    const url = this.config.get<string>('LIVEKIT_URL');
    const apiKey = this.config.get<string>('LIVEKIT_API_KEY');
    const apiSecret = this.config.get<string>('LIVEKIT_API_SECRET');
    if (!url || !apiKey || !apiSecret)
      throw new ServiceUnavailableException('Video calls are not set up yet');
    const room = conciergeRoomName(row._id.toString());
    const token = await conciergeCallToken({
      apiKey,
      apiSecret,
      room,
      identity: uid,
      name: user.name,
      expiresAt: new Date(
        row.endsAt.getTime() + CONCIERGE_JOIN_LATE_MINUTES * MINUTE_MS,
      ),
      now,
    });
    return { url, token, room };
  }

  async notify(
    booking: ConciergeBookingDocument,
    kind: SessionKind,
  ): Promise<void> {
    try {
      const [candidate, coach] = await Promise.all([
        this.userModel.findById(booking.candidateId).select('email name'),
        this.userModel
          .findById(booking.employerId)
          .select('email name conciergeProfile'),
      ]);
      if (!candidate || !coach) return;
      const timeZone = coachTimezone(coach);
      const when = `${new Intl.DateTimeFormat('en-CA', { timeZone, dateStyle: 'medium', timeStyle: 'short' }).format(booking.startsAt)} (${timeZone})`;
      const base = this.config.get<string>(
        'FRONTEND_URL',
        'http://localhost:3000',
      );
      const id = booking._id.toString();
      const joinable = kind === 'scheduled' || kind === 'rescheduled';
      await Promise.all([
        sendConciergeSessionNotice(candidate.email, {
          audience: 'candidate',
          kind,
          when,
          otherName: coach.name || 'your concierge',
          joinUrl: joinable ? `${base}/app/concierge?join=${id}` : undefined,
        }).catch((err) =>
          this.logger.warn(
            `Concierge session notice failed: ${(err as Error).message}`,
          ),
        ),
        sendConciergeSessionNotice(coach.email, {
          audience: 'concierge',
          kind,
          when,
          otherName: candidate.name || 'A candidate',
          joinUrl: joinable
            ? `${base}/employer/bookings?join=${id}`
            : undefined,
        }).catch((err) =>
          this.logger.warn(
            `Concierge session notice failed: ${(err as Error).message}`,
          ),
        ),
      ]);
    } catch (err) {
      this.logger.warn(
        `Concierge session notice failed: ${(err as Error).message}`,
      );
    }
  }

  // Serializes calendar writes for one coach. shortcut: lease lock on the user doc; a crashed holder blocks that coach for LOCK_MS at most.
  private async withCoachLock<T>(
    coachId: Types.ObjectId | string,
    work: () => Promise<T>,
  ): Promise<T> {
    let lease: Date | undefined;
    for (let attempt = 0; attempt <= LOCK_RETRIES && !lease; attempt++) {
      if (attempt) await new Promise((resolve) => setTimeout(resolve, LOCK_RETRY_MS));
      const candidate = new Date(Date.now() + LOCK_MS);
      const taken = await this.userModel.findOneAndUpdate(
        {
          _id: coachId,
          $or: [
            { conciergeLockUntil: { $exists: false } },
            { conciergeLockUntil: null },
            { conciergeLockUntil: { $lt: new Date() } },
          ],
        },
        { $set: { conciergeLockUntil: candidate } },
      );
      if (taken) lease = candidate;
    }
    if (!lease)
      throw new ConflictException('The calendar is busy. Try again.');
    const leaseUntil = lease;
    try {
      return await work();
    } finally {
      await this.userModel.updateOne(
        { _id: coachId, conciergeLockUntil: leaseUntil },
        { $unset: { conciergeLockUntil: 1 } },
      );
    }
  }

  private async loadCoach(coachId: string): Promise<UserDocument> {
    const coach = Types.ObjectId.isValid(coachId)
      ? await this.userModel.findById(coachId)
      : null;
    if (!coach?.conciergeProfile?.published || !coach.connectPayoutsEnabled)
      throw new NotFoundException('Coach not found');
    return coach;
  }

  private async slotsFor(
    coach: UserDocument,
    minutes: number,
    from: string | undefined,
    to: string | undefined,
    now: Date,
    exceptId?: Types.ObjectId,
    ignoreHeldBy?: string,
  ): Promise<string[]> {
    const start = from ? parseDate(from, 'Choose a valid start date.') : now;
    const end = to
      ? parseDate(to, 'Choose a valid end date.')
      : new Date(start.getTime() + DEFAULT_RANGE_DAYS * DAY_MS);
    if (
      end <= start ||
      end.getTime() - start.getTime() > MAX_RANGE_DAYS * DAY_MS
    ) {
      throw new BadRequestException(
        `Choose a range of up to ${MAX_RANGE_DAYS} days.`,
      );
    }
    const busy = await this.activeBookings(
      coach._id,
      start,
      new Date(end.getTime() + CONCIERGE_DURATION_MAX * MINUTE_MS),
      now,
      exceptId,
      ignoreHeldBy,
    );
    return conciergeOpenSlots(this.availability(coach), minutes, busy, {
      from: start,
      to: end,
      now,
    }).map((slot) => slot.toISOString());
  }

  private assertOffers(coach: UserDocument, minutes: number) {
    if (!coach.conciergeProfile?.durations?.includes(minutes)) {
      throw new BadRequestException(
        'This concierge does not offer that length',
      );
    }
  }

  private async findBooking(
    bookingId: string,
  ): Promise<ConciergeBookingDocument> {
    const row = Types.ObjectId.isValid(bookingId)
      ? await this.bookingModel.findById(bookingId)
      : null;
    if (!row) throw new BadRequestException('Session not found');
    return row;
  }

  private availability(coach: UserDocument): ConciergeAvailability {
    const profile = coach.conciergeProfile;
    return {
      timezone: coachTimezone(coach),
      weeklyHours: profile?.weeklyHours ?? [],
      dateOverrides: profile?.dateOverrides ?? [],
    };
  }

  // Active means scheduled, or held and not yet expired. Overlap is startsAt < to && endsAt > from.
  // ignoreHeldBy skips only that candidate's unpaid holds, so a repeat checkout is not blocked by its own hold.
  private activeBookings(
    coachId: Types.ObjectId,
    from: Date,
    to: Date,
    now: Date,
    exceptId?: Types.ObjectId,
    ignoreHeldBy?: string,
  ): Promise<ConciergeBookingDocument[]> {
    return this.bookingModel
      .find({
        employerId: coachId,
        ...(exceptId ? { _id: { $ne: exceptId } } : {}),
        startsAt: { $lt: to },
        endsAt: { $gt: from },
        $or: [
          { status: 'scheduled' },
          {
            status: 'held',
            holdExpiresAt: { $gt: now },
            ...(ignoreHeldBy ? { candidateId: { $ne: new Types.ObjectId(ignoreHeldBy) } } : {}),
          },
        ],
      })
      .exec();
  }
}
