import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Cron } from '@nestjs/schedule';
import { ConfigService } from '@nestjs/config';
import { Model, Types } from 'mongoose';
import Stripe from 'stripe';
import { User, UserDocument } from '../schemas/user.schema';
import { ConciergeBooking, ConciergeBookingDocument } from './schemas/concierge-booking.schema';
import { sendConciergePayoutNotice } from './concierge-booking-mail';
import { ConciergeScheduleService } from './concierge-schedule.service';
import {
  conciergeCanCancel,
  conciergeCanReportMissed,
  conciergeCoachShare,
  conciergePayoutEligible,
  conciergeTransferKey,
} from './concierge-payout';

@Injectable()
export class ConciergePayoutService {
  private stripe: Stripe;
  private readonly logger = new Logger(ConciergePayoutService.name);

  constructor(
    @InjectModel(ConciergeBooking.name) private bookingModel: Model<ConciergeBookingDocument>,
    @InjectModel(User.name) private userModel: Model<UserDocument>,
    private configService: ConfigService,
    private schedule: ConciergeScheduleService,
  ) {
    this.stripe = new Stripe(this.configService.get<string>('STRIPE_SECRET_KEY', ''), { apiVersion: '2023-10-16' });
  }

  @Cron('5 0 * * *', { name: 'concierge-monthly-payout', timeZone: 'America/Toronto' })
  async handleMonthlyPayout() {
    await this.runMonthlyPayouts();
  }

  async cancelBooking(user: UserDocument, bookingId: string) {
    const booking = await this.ownedBooking(user, bookingId);
    if (!conciergeCanCancel(booking, new Date())) throw new BadRequestException('This session can no longer be canceled');
    await this.refundAndClose(booking, 'canceled');
    return { id: bookingId, status: 'canceled' };
  }

  async reportMissed(user: UserDocument, bookingId: string) {
    const booking = await this.ownedBooking(user, bookingId);
    if (booking.candidateId.toString() !== user._id.toString()) throw new BadRequestException('Only the candidate can report a missed session');
    if (!conciergeCanReportMissed(booking, new Date())) throw new BadRequestException('That report window has closed');
    await this.refundAndClose(booking, 'missed');
    return { id: bookingId, status: 'missed' };
  }

  async runMonthlyPayouts(now = new Date()) {
    const rows = await this.bookingModel.find({ status: 'scheduled' });
    const groups = new Map<string, ConciergeBookingDocument[]>();
    for (const row of rows) {
      if (!conciergePayoutEligible(row, now)) continue;
      const employerId = row.employerId.toString();
      groups.set(employerId, [...(groups.get(employerId) || []), row]);
    }
    for (const [employerId, group] of groups) {
      const employer = await this.userModel.findById(employerId);
      if (!employer?.connectPayoutsEnabled || !employer.stripeConnectAccountId) continue;
      const amount = group.reduce((sum, row) => sum + conciergeCoachShare(row.amountCents, row.feeCents), 0);
      if (amount <= 0) continue;
      const ids = group.map((row) => row._id);
      const transfer = await this.stripe.transfers.create({
        amount,
        currency: 'cad',
        destination: employer.stripeConnectAccountId,
      }, { idempotencyKey: conciergeTransferKey(employerId, ids.map((id) => id.toString())) });
      await this.bookingModel.updateMany({ _id: { $in: ids }, status: 'scheduled' }, { status: 'paid', payoutTransferId: transfer.id, paidOutAt: now });
      if (employer.email) {
        const monthLabel = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Toronto', month: 'long', year: 'numeric' }).format(now);
        try { await sendConciergePayoutNotice(employer.email, { totalCents: amount, monthLabel }); } catch (err) {
          this.logger.warn(`Concierge payout email failed: ${err instanceof Error ? err.message : err}`);
        }
      }
    }
  }

  private async ownedBooking(user: UserDocument, bookingId: string) {
    if (!Types.ObjectId.isValid(bookingId)) throw new BadRequestException('Choose a booking you paid for');
    const booking = await this.bookingModel.findById(bookingId);
    const me = user._id.toString();
    if (!booking || (booking.candidateId.toString() !== me && booking.employerId.toString() !== me)) throw new BadRequestException('Choose a booking you paid for');
    return booking;
  }

  private async refundAndClose(booking: ConciergeBookingDocument, status: 'canceled' | 'missed') {
    await this.refundPlatformCharge(booking.paymentIntentId);
    const updated = await this.bookingModel.findOneAndUpdate(
      { _id: booking._id, status: { $in: ['scheduled'] } },
      { status },
      { new: true },
    );
    if (updated) await this.schedule.notify(updated, status);
  }

  private async refundPlatformCharge(paymentIntentId?: string) {
    if (!paymentIntentId) return;
    try {
      await this.stripe.refunds.create({ payment_intent: paymentIntentId });
    } catch (err) {
      if ((err as { code?: string }).code === 'charge_already_refunded') return;
      throw err;
    }
  }
}
