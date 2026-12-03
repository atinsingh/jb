import { Injectable, Optional, BadRequestException, NotFoundException, InternalServerErrorException, ConflictException, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { ConfigService } from '@nestjs/config';
import Stripe from 'stripe';
import { currentPaidSubscription, existingPaidSubscription, rejectExistingSubscription, reusableCheckout } from './stripe-checkout-guard';
import { User, UserDocument } from '../schemas/user.schema';
import { SubscriptionPlan, SubscriptionPlanDocument } from '../schemas/subscription-plan.schema';
import { UserSubscription, UserSubscriptionDocument } from '../schemas/user-subscription.schema';
import { UsageRecord, UsageRecordDocument } from '../schemas/usage-record.schema';
import { ConciergeBooking, ConciergeBookingDocument } from './schemas/concierge-booking.schema';
import { conciergeCharge, conciergeDurationAllowed, conciergeDurationLabel, conciergeDurationLink } from './concierge-fee';
import { presentConciergeBooking } from './concierge-payout';
import { sendConciergeHoursBooked } from './concierge-booking-mail';
import { EMPLOYER_PLANS } from '../employer-billing/employer-plans';
import { CreateCheckoutSessionDto, CancelSubscriptionDto } from './dto';
import { StorageService } from '../storage';
import { publicPicture } from '../users/users.service';
import {
  buildLiveStripeTiers,
  fetchConfiguredStripePrices,
  LiveStripeTier,
  configuredStripeProductIds,
} from './stripe-catalog';

// Define types locally to avoid dependency on contracts package initially
type BillingCycle = 'monthly' | 'yearly';
type SubscriptionStatus = 'active' | 'canceled' | 'past_due' | 'incomplete' | 'incomplete_expired' | 'trialing' | 'unpaid' | 'paused';
type PlanType = 'FREE' | 'PRO';

@Injectable()
export class BillingService {
  private stripe: Stripe;
  private readonly frontendUrl: string;
  private readonly logger = new Logger(BillingService.name);

  constructor(
    @InjectModel(User.name) private userModel: Model<UserDocument>,
    @InjectModel(SubscriptionPlan.name)
    private planModel: Model<SubscriptionPlanDocument>,
    @InjectModel(UserSubscription.name)
    private subscriptionModel: Model<UserSubscriptionDocument>,
    @InjectModel(UsageRecord.name)
    private usageModel: Model<UsageRecordDocument>,
    @InjectModel(ConciergeBooking.name)
    private bookingModel: Model<ConciergeBookingDocument>,
    private configService: ConfigService,
    @Optional() private readonly storage?: StorageService,
  ) {
    const stripeSecretKey = this.configService.get<string>('STRIPE_SECRET_KEY', '');
    if (!stripeSecretKey) {
      this.logger.warn('⚠️  STRIPE_SECRET_KEY is not set — billing is INERT. Checkout, portal, ' + 'cancellation and webhook signature verification will all fail until ' + 'STRIPE_SECRET_KEY (and STRIPE_WEBHOOK_SECRET) are provided via env.');
    }
    if (!this.configService.get<string>('STRIPE_WEBHOOK_SECRET', '')) {
      this.logger.warn('⚠️  STRIPE_WEBHOOK_SECRET is not set — incoming Stripe webhooks cannot be ' + 'verified and subscription state will NOT sync until it is provided.');
    }
    this.stripe = new Stripe(stripeSecretKey, {
      apiVersion: '2023-10-16',
    });
    this.frontendUrl = this.configService.get<string>('FRONTEND_URL', 'http://localhost:3000');
  }

  private async getCandidateStripeTiers(): Promise<LiveStripeTier[]> {
    const prices = await fetchConfiguredStripePrices(this.stripe, 'candidate');
    return buildLiveStripeTiers(prices, 'candidate');
  }

  async getAccount(userId: string): Promise<UserDocument> {
    const user = await this.userModel.findById(userId);
    if (!user) throw new NotFoundException('User not found');
    return user;
  }

  async getEmployerPlansCatalog() {
    const tiers = await this.getCandidateStripeTiers();
    const paid = tiers.find(tier => tier.key === 'paid');
    return EMPLOYER_PLANS.flatMap(({ limits, ...plan }) => {
      if (plan.key === 'paid' && !paid) return [];
      return [{
        ...plan,
        ...(plan.key === 'paid' ? paid : { priceMonthly: 0, priceYearly: 0, currency: paid?.currency || 'usd' }),
        current: false,
        levers: [
          ['Job slots', String(limits.jobSlotsLimit)], ['Team seats', String(limits.seatsLimit)],
          ['Employer credits / mo', String(limits.aiBudgetCreditsLimit)],
          ['Sourcing credits', String(limits.sourcingCreditsLimit)],
        ] as Array<[string, string]>,
      }];
    });
  }

  async getPlans(): Promise<any[]> {
    const [storedPlans, stripeTiers] = await Promise.all([this.planModel.find({ isActive: true, type: { $in: ['FREE', 'PRO'] } }).sort({ sortOrder: 1 }), this.getCandidateStripeTiers()]);
    const paid = stripeTiers.find((tier) => tier.key === 'paid');

    return storedPlans
      .filter((storedPlan: any) => ['FREE', 'PRO'].includes(storedPlan.type))
      .map((storedPlan: any) => {
        const plan = typeof storedPlan.toObject === 'function' ? storedPlan.toObject() : { ...storedPlan };
        if (plan.type === 'FREE') {
          return {
            ...plan,
            priceMonthly: 0,
            priceYearly: 0,
            currency: paid?.currency ?? 'usd',
          };
        }
        if (plan.type === 'PRO' && paid) return { ...plan, ...paid };
        throw new InternalServerErrorException(`No complete active Stripe price pair for candidate plan ${plan.name}`);
      });
  }

  async getPlanById(planId: string): Promise<SubscriptionPlanDocument> {
    const plan = await this.planModel.findById(planId);
    if (!plan || !plan.isActive) {
      throw new NotFoundException('Plan not found');
    }
    return plan;
  }

  async getPlanByType(type: PlanType): Promise<SubscriptionPlanDocument | null> {
    return this.planModel.findOne({ type, isActive: true });
  }

  async getUserSubscription(userId: string): Promise<UserSubscriptionDocument | null> {
    return this.subscriptionModel.findOne({ userId: new Types.ObjectId(userId) }).populate('planId');
  }

  /** Repair missed or delayed webhooks from Stripe before showing an account tier. */
  async getReconciledSubscription(user: UserDocument): Promise<{
    subscription: UserSubscriptionDocument | null;
    currentPlan: 'FREE' | 'PRO';
  }> {
    const userId = user._id.toString();
    if (!user.stripeCustomerId) {
      return { subscription: await this.getUserSubscription(userId), currentPlan: 'FREE' };
    }

    const productIds = new Set(configuredStripeProductIds('candidate'));
    let startingAfter: string | undefined;
    let paid: Stripe.Subscription | undefined;
    let latest: Stripe.Subscription | undefined;
    do {
      let page: Stripe.ApiList<Stripe.Subscription>;
      try {
        page = await this.stripe.subscriptions.list({
          customer: user.stripeCustomerId,
          status: 'all',
          limit: 100,
          ...(startingAfter ? { starting_after: startingAfter } : {}),
        });
      } catch (error) {
        if (this.isMissingStripeCustomer(error)) break;
        throw error;
      }
      const owned = page.data.filter(subscription =>
        subscription.metadata?.userId === userId && subscription.metadata?.planType === 'PRO' &&
        subscription.items.data.some(item => productIds.has(typeof item.price.product === 'string' ? item.price.product : item.price.product?.id)),
      );
      latest ||= owned[0];
      paid = owned.find(subscription => ['active', 'trialing'].includes(subscription.status));
      if (paid) break;
      startingAfter = page.has_more ? page.data.at(-1)?.id : undefined;
    } while (startingAfter);

    const existing = await this.subscriptionModel.findOne({ userId: new Types.ObjectId(userId) });
    const authoritative = paid || latest;
    if (authoritative) {
      const proPlan = await this.getPlanByType('PRO');
      if (!proPlan || authoritative.metadata.planId !== proPlan._id.toString()) {
        throw new InternalServerErrorException('Paid Stripe subscription does not match the active Paid plan');
      }
      const currentPlan = paid ? 'PRO' : 'FREE';
      if (existing?.stripeSubscriptionId !== authoritative.id || existing.status !== authoritative.status || user.currentPlanType !== currentPlan
        || existing.cancelAtPeriodEnd !== authoritative.cancel_at_period_end
        || existing.currentPeriodEnd?.getTime() !== authoritative.current_period_end * 1000) {
        await this.handleSubscriptionUpdated(authoritative);
      }
      return { subscription: await this.getUserSubscription(userId), currentPlan };
    }

    if (user.currentPlanType === 'PRO' || (existing && ['active', 'trialing'].includes(existing.status))) {
      await this.downgradeToFree(userId);
      if (existing) {
        await this.subscriptionModel.updateOne({ _id: existing._id }, { status: 'canceled', canceledAt: new Date() });
      }
    }
    return { subscription: await this.getUserSubscription(userId), currentPlan: 'FREE' };
  }

  async reconcileCandidateTier(userId: string): Promise<'FREE' | 'PRO'> {
    const user = await this.userModel.findById(userId);
    if (!user) throw new NotFoundException('User not found');
    return (await this.getReconciledSubscription(user)).currentPlan;
  }

  /**
   * The candidate's billing history, read straight from Stripe rather than a
   * local table. Stripe is already the source of truth for the subscription
   * itself (see createOrGetStripeCustomer / the webhook handlers below), and
   * mirroring invoices into Mongo would just be a second copy to keep in sync.
   *
   * A user with no Stripe customer yet (never checked out) has no invoices —
   * that is a real empty state, not an error, so it returns `[]` rather than
   * throwing.
   */
  async getUserInvoices(userId: string): Promise<{ date: string; description: string; amount: number; status: string }[]> {
    const user = await this.userModel.findById(userId);
    if (!user?.stripeCustomerId) return [];

    let invoices: Stripe.ApiList<Stripe.Invoice>;
    try {
      invoices = await this.stripe.invoices.list({ customer: user.stripeCustomerId, limit: 100 });
    } catch (error) {
      if (this.isMissingStripeCustomer(error)) return [];
      throw error;
    }

    return invoices.data.map((inv) => ({
      date: inv.created ? new Date(inv.created * 1000).toISOString() : new Date().toISOString(),
      description: inv.lines?.data?.[0]?.description || inv.description || 'Subscription',
      // Stripe amounts are in the smallest currency unit (cents for USD).
      amount: (inv.amount_paid ?? inv.total ?? 0) / 100,
      status: inv.status === 'paid' ? 'paid' : (inv.status ?? 'open'),
    }));
  }

  async createOrGetStripeCustomer(user: UserDocument): Promise<string> {
    if (user.stripeCustomerId) {
      try {
        const customer = await this.stripe.customers.retrieve(user.stripeCustomerId);
        if (!customer.deleted) return customer.id;
      } catch (error) {
        if (!this.isMissingStripeCustomer(error)) throw error;
      }
    }

    const customer = await this.stripe.customers.create({
      email: user.email,
      name: user.name || undefined,
      metadata: {
        userId: user._id.toString(),
      },
    }, { idempotencyKey: 'account-customer:' + user._id.toString() });

    user.stripeCustomerId = customer.id;
    await this.userModel.findByIdAndUpdate(user._id, {
      stripeCustomerId: customer.id,
    });

    this.logger.log({ userId: user._id, customerId: customer.id }, 'Stripe customer created');

    return customer.id;
  }

  private isMissingStripeCustomer(error: any): boolean {
    return error?.code === 'resource_missing' &&
      (error.param === 'customer' || /^No such customer:/i.test(error.message || ''));
  }

  async createCheckoutSession(user: UserDocument, dto: CreateCheckoutSessionDto): Promise<{ sessionId: string; url: string }> {
    const plan = await this.getPlanById(dto.planId);

    if (plan.type === 'FREE') {
      throw new BadRequestException('Cannot checkout for free plan');
    }
    if (plan.type !== 'PRO') {
      throw new BadRequestException(
        'Only the configured Pro plan can be purchased',
      );
    }

    const lockUntil = new Date(Date.now() + 5 * 60 * 1000);
    const locked = await this.userModel.findOneAndUpdate({
      _id: user._id,
      $or: [{ checkoutLockUntil: { $exists: false } }, { checkoutLockUntil: { $lt: new Date() } }],
    }, { $set: { checkoutLockUntil: lockUntil } }, { new: true });
    if (!locked) throw new ConflictException('A checkout is already being prepared. Please try again shortly.');
    user = locked;
    try {
      const customerId = await this.createOrGetStripeCustomer(user);

      if (await existingPaidSubscription(this.stripe, customerId)) rejectExistingSubscription();
      const pending = await reusableCheckout(
        this.stripe,
        customerId,
        (session) => session.metadata?.userId === user._id.toString(),
        (session) => session.metadata?.planId === plan._id.toString() && session.metadata?.billingCycle === dto.billingCycle,
      );
      if (pending) return { sessionId: pending.id, url: pending.url! };

      const paid = (await this.getCandidateStripeTiers()).find((tier) => tier.key === 'paid');
      const priceId = dto.billingCycle === 'yearly' ? paid?.stripePriceIdYearly : paid?.stripePriceIdMonthly;

      if (!priceId) {
        throw new BadRequestException('Plan pricing not configured');
      }

      const session = await this.stripe.checkout.sessions.create({
        customer: customerId,
        mode: 'subscription',
        payment_method_types: ['card'],
        line_items: [
          {
            price: priceId,
            quantity: 1,
          },
        ],
        success_url: dto.successUrl || `${this.frontendUrl}/app/billing?success=true`,
        cancel_url: dto.cancelUrl || `${this.frontendUrl}/app/billing?canceled=true`,
        metadata: {
          userId: user._id.toString(),
          planId: plan._id.toString(),
          planType: plan.type,
          billingCycle: dto.billingCycle,
        },
        subscription_data: {
          metadata: {
            userId: user._id.toString(),
            planId: plan._id.toString(),
            planType: plan.type,
          },
        },
      }, { idempotencyKey: `candidate:${user._id}:${plan._id}:${dto.billingCycle}:${Math.floor(Date.now() / 600000)}` });

      this.logger.log({ userId: user._id, planId: plan._id, sessionId: session.id }, 'Checkout session created');

      return {
        sessionId: session.id,
        url: session.url!,
      };
    } finally {
      await this.userModel.updateOne({ _id: user._id, checkoutLockUntil: lockUntil }, { $unset: { checkoutLockUntil: 1 } });
    }
  }

  async createBillingPortalSession(user: UserDocument, returnUrl?: string): Promise<{ url: string }> {
    if (!user.stripeCustomerId) {
      throw new BadRequestException('No billing information found');
    }

    const session = await this.stripe.billingPortal.sessions.create({
      customer: user.stripeCustomerId,
      return_url: returnUrl || `${this.frontendUrl}/app/billing`,
    });

    return { url: session.url };
  }

  async cancelSubscription(user: UserDocument, dto: CancelSubscriptionDto): Promise<{ message: string }> {
    const subscription = await this.getUserSubscription(user._id.toString());

    if (!subscription || !subscription.stripeSubscriptionId) {
      throw new BadRequestException('No active subscription found');
    }

    if (dto.cancelAtPeriodEnd) {
      await this.stripe.subscriptions.update(subscription.stripeSubscriptionId, {
        cancel_at_period_end: true,
      });

      subscription.cancelAtPeriodEnd = true;
      await subscription.save();

      this.logger.log({ userId: user._id, subscriptionId: subscription._id }, 'Subscription set to cancel at period end');

      return {
        message: 'Subscription will be canceled at the end of the billing period',
      };
    } else {
      await this.stripe.subscriptions.cancel(subscription.stripeSubscriptionId);

      subscription.status = 'canceled';
      subscription.canceledAt = new Date();
      await subscription.save();

      // Downgrade to free plan
      await this.downgradeToFree(user._id.toString());

      this.logger.log({ userId: user._id, subscriptionId: subscription._id }, 'Subscription canceled immediately');

      return { message: 'Subscription canceled' };
    }
  }

  async reactivateSubscription(user: UserDocument): Promise<{ message: string }> {
    const subscription = await this.getUserSubscription(user._id.toString());

    if (!subscription || !subscription.stripeSubscriptionId) {
      throw new BadRequestException('No subscription found');
    }

    if (!subscription.cancelAtPeriodEnd) {
      throw new BadRequestException('Subscription is not set to cancel');
    }

    await this.stripe.subscriptions.update(subscription.stripeSubscriptionId, {
      cancel_at_period_end: false,
    });

    subscription.cancelAtPeriodEnd = false;
    await subscription.save();

    this.logger.log({ userId: user._id, subscriptionId: subscription._id }, 'Subscription reactivated');

    return { message: 'Subscription reactivated' };
  }

  async downgradeToFree(userId: string): Promise<void> {
    const freePlan = await this.getPlanByType('FREE');
    if (!freePlan) {
      throw new InternalServerErrorException('Free plan not found');
    }

    await this.userModel.findByIdAndUpdate(userId, {
      currentPlanType: 'FREE',
      subscriptionStatus: undefined,
      subscriptionId: undefined,
    });

    this.logger.log({ userId }, 'User downgraded to free plan');
  }

  // ==================== WEBHOOK HANDLERS ====================

  async handleStripeWebhook(payload: Buffer, signature: string): Promise<{ received: boolean }> {
    const webhookSecret = this.configService.get<string>('STRIPE_WEBHOOK_SECRET', '');

    let event: Stripe.Event;

    try {
      event = this.stripe.webhooks.constructEvent(payload, signature, webhookSecret);
    } catch (err: any) {
      this.logger.error({ error: err.message }, 'Webhook signature verification failed');
      throw new BadRequestException(`Webhook Error: ${err.message}`);
    }

    this.logger.log({ eventType: event.type, eventId: event.id }, 'Processing Stripe webhook');

    switch (event.type) {
      case 'checkout.session.completed':
        await this.handleCheckoutCompleted(event.data.object as Stripe.Checkout.Session);
        break;

      case 'customer.subscription.created':
      case 'customer.subscription.updated':
        await this.handleSubscriptionUpdated(event.data.object as Stripe.Subscription);
        break;

      case 'customer.subscription.deleted':
        await this.handleSubscriptionDeleted(event.data.object as Stripe.Subscription);
        break;

      case 'invoice.payment_succeeded':
        await this.handlePaymentSucceeded(event.data.object as Stripe.Invoice);
        break;

      case 'invoice.payment_failed':
        await this.handlePaymentFailed(event.data.object as Stripe.Invoice);
        break;

      default:
        this.logger.debug({ eventType: event.type }, 'Unhandled webhook event');
    }

    return { received: true };
  }

  private async handleCheckoutCompleted(session: Stripe.Checkout.Session): Promise<void> {
    if (session.metadata?.kind === 'concierge') {
      await this.recordConciergeBooking(session);
      return;
    }
    const userId = session.metadata?.userId;
    const planId = session.metadata?.planId;
    const planType = session.metadata?.planType as PlanType;
    const billingCycle = session.metadata?.billingCycle as BillingCycle;

    if (!userId || !planId) {
      this.logger.error({ sessionId: session.id }, 'Checkout session missing metadata');
      return;
    }

    this.logger.log({ userId, planId, planType, sessionId: session.id }, 'Checkout session completed');

    // Subscription will be created/updated by subscription webhook
  }

  private async handleSubscriptionUpdated(subscription: Stripe.Subscription): Promise<void> {
    const userId = subscription.metadata?.userId;
    const planId = subscription.metadata?.planId;
    const planType = subscription.metadata?.planType as PlanType;

    if (!userId) {
      this.logger.error({ subscriptionId: subscription.id }, 'Subscription missing userId');
      return;
    }

    const statusMap: Record<string, SubscriptionStatus> = {
      active: 'active',
      canceled: 'canceled',
      past_due: 'past_due',
      incomplete: 'incomplete',
      incomplete_expired: 'incomplete_expired',
      trialing: 'trialing',
      unpaid: 'unpaid',
      paused: 'paused',
    };

    const status = statusMap[subscription.status] || 'unpaid';

    // Find or create user subscription
    let userSubscription = await this.subscriptionModel.findOne({
      userId: new Types.ObjectId(userId),
    });

    if (userSubscription?.stripeSubscriptionId && userSubscription.stripeSubscriptionId !== subscription.id) {
      const current = await currentPaidSubscription(this.stripe, String(subscription.customer));
      if (current && current.id !== subscription.id) return this.handleSubscriptionUpdated(current);
    }

    const subscriptionData = {
      userId: new Types.ObjectId(userId),
      planId: planId ? new Types.ObjectId(planId) : undefined,
      stripeCustomerId: subscription.customer as string,
      stripeSubscriptionId: subscription.id,
      status,
      billingCycle: subscription.items.data[0]?.price?.recurring?.interval === 'year' ? 'yearly' : ('monthly' as BillingCycle),
      currentPeriodStart: new Date(subscription.current_period_start * 1000),
      currentPeriodEnd: new Date(subscription.current_period_end * 1000),
      cancelAtPeriodEnd: subscription.cancel_at_period_end,
      canceledAt: subscription.canceled_at ? new Date(subscription.canceled_at * 1000) : undefined,
      trialStart: subscription.trial_start ? new Date(subscription.trial_start * 1000) : undefined,
      trialEnd: subscription.trial_end ? new Date(subscription.trial_end * 1000) : undefined,
    };

    if (userSubscription) {
      await this.subscriptionModel.findByIdAndUpdate(userSubscription._id, subscriptionData);
    } else {
      userSubscription = await this.subscriptionModel.create(subscriptionData);
    }

    // Update user
    await this.userModel.findByIdAndUpdate(userId, {
      currentPlanType: ['active', 'trialing'].includes(status) && planType === 'PRO' ? 'PRO' : 'FREE',
      subscriptionStatus: status,
      subscriptionId: userSubscription._id,
      stripeCustomerId: subscription.customer as string,
    });

    this.logger.log({ userId, subscriptionId: subscription.id, status, planType }, 'Subscription updated');
  }

  private async handleSubscriptionDeleted(subscription: Stripe.Subscription): Promise<void> {
    const userId = subscription.metadata?.userId;

    if (!userId) {
      this.logger.error({ subscriptionId: subscription.id }, 'Deleted subscription missing userId');
      return;
    }

    await this.subscriptionModel.updateOne(
      { stripeSubscriptionId: subscription.id },
      {
        status: 'canceled',
        canceledAt: new Date(),
      },
    );

    const surviving = await currentPaidSubscription(this.stripe, String(subscription.customer));
    if (surviving && surviving.id !== subscription.id) {
      await this.handleSubscriptionUpdated(surviving);
      return;
    }

    await this.downgradeToFree(userId);

    this.logger.log({ userId, subscriptionId: subscription.id }, 'Subscription deleted');
  }

  private async handlePaymentSucceeded(invoice: Stripe.Invoice): Promise<void> {
    const customerId = invoice.customer as string;

    const user = await this.userModel.findOne({ stripeCustomerId: customerId });
    if (user) {
      this.logger.log({ userId: user._id, invoiceId: invoice.id }, 'Payment succeeded');

      // Reset usage for the new billing period
      const subscription = await this.getUserSubscription(user._id.toString());
      if (subscription) {
        await this.resetUsageForPeriod(user._id.toString(), subscription.currentPeriodStart, subscription.currentPeriodEnd);
      }
    }
  }

  private async handlePaymentFailed(invoice: Stripe.Invoice): Promise<void> {
    const customerId = invoice.customer as string;

    const user = await this.userModel.findOne({ stripeCustomerId: customerId });
    if (user) {
      this.logger.warn({ userId: user._id, invoiceId: invoice.id }, 'Payment failed');

      // Update subscription status
      await this.userModel.findByIdAndUpdate(user._id, {
        subscriptionStatus: 'past_due',
      });
    }
  }

  // ==================== USAGE TRACKING ====================

  async recordUsage(userId: string, featureKey: string, count: number = 1): Promise<UsageRecordDocument> {
    const subscription = await this.getUserSubscription(userId);
    const periodStart = subscription?.currentPeriodStart || this.getMonthStart();
    const periodEnd = subscription?.currentPeriodEnd || this.getMonthEnd();

    const usage = await this.usageModel.findOneAndUpdate(
      {
        userId: new Types.ObjectId(userId),
        featureKey,
        periodStart,
        periodEnd,
      },
      {
        $inc: { count },
        $set: { lastUsedAt: new Date() },
      },
      { upsert: true, new: true },
    );

    return usage;
  }

  async getUsage(userId: string, featureKey: string): Promise<number> {
    const subscription = await this.getUserSubscription(userId);
    const periodStart = subscription?.currentPeriodStart || this.getMonthStart();
    const periodEnd = subscription?.currentPeriodEnd || this.getMonthEnd();

    const usage = await this.usageModel.findOne({
      userId: new Types.ObjectId(userId),
      featureKey,
      periodStart,
      periodEnd,
    });

    return usage?.count || 0;
  }

  async resetUsageForPeriod(userId: string, periodStart: Date, periodEnd: Date): Promise<void> {
    // Mark old usage records as complete (for historical tracking)
    // New period usage will be created as needed
    this.logger.log({ userId, periodStart, periodEnd }, 'Usage reset for new period');
  }

  private getMonthStart(): Date {
    const now = new Date();
    return new Date(now.getFullYear(), now.getMonth(), 1);
  }

  private getMonthEnd(): Date {
    const now = new Date();
    return new Date(now.getFullYear(), now.getMonth() + 1, 0, 23, 59, 59);
  }

  // Canada-only Express account. Destination charges need card_payments and transfers.
  async createConnectOnboardingLink(user: UserDocument): Promise<{ url: string }> {
    let accountId = user.stripeConnectAccountId;
    if (!accountId) {
      const account = await this.stripe.accounts.create({
        type: 'express',
        country: 'CA',
        email: user.email,
        capabilities: { card_payments: { requested: true }, transfers: { requested: true } },
      });
      accountId = account.id;
      await this.userModel.findByIdAndUpdate(user._id, { $set: { stripeConnectAccountId: accountId } });
      user.stripeConnectAccountId = accountId;
    }
    const link = await this.stripe.accountLinks.create({
      account: accountId,
      type: 'account_onboarding',
      return_url: `${this.frontendUrl}/employer/settings?connect=return`,
      refresh_url: `${this.frontendUrl}/employer/settings?connect=refresh`,
    });
    return { url: link.url };
  }

  async getConnectStatus(user: UserDocument): Promise<{ payoutsEnabled: boolean; chargesEnabled: boolean; detailsSubmitted: boolean }> {
    if (!user.stripeConnectAccountId) return { payoutsEnabled: false, chargesEnabled: false, detailsSubmitted: false };
    const account = await this.stripe.accounts.retrieve(user.stripeConnectAccountId);
    const status = { payoutsEnabled: !!account.payouts_enabled, chargesEnabled: !!account.charges_enabled, detailsSubmitted: !!account.details_submitted };
    await this.userModel.findByIdAndUpdate(user._id, { $set: { connectPayoutsEnabled: status.payoutsEnabled } });
    return status;
  }

  async listPayableConcierges() {
    const coaches = await this.userModel.find({
      'conciergeProfile.published': true,
      connectPayoutsEnabled: true,
    }).select('name conciergeProfile picture pictureKey');
    return Promise.all(coaches.map((coach) => this.toPublicCoach(coach)));
  }

  async getPayableConcierge(id: string) {
    if (!Types.ObjectId.isValid(id) || !/^[0-9a-fA-F]{24}$/.test(id)) throw new NotFoundException('Coach not found');
    const coach = await this.userModel.findOne({
      _id: id,
      'conciergeProfile.published': true,
      connectPayoutsEnabled: true,
    }).select('name conciergeProfile picture pictureKey');
    if (!coach) throw new NotFoundException('Coach not found');
    return this.toPublicCoach(coach);
  }

  private async toPublicCoach(coach: UserDocument) {
    return {
      id: coach._id.toString(),
      name: coach.name || 'Coach',
      headline: coach.conciergeProfile?.headline,
      bio: coach.conciergeProfile?.bio,
      specialties: coach.conciergeProfile?.specialties || [],
      yearsExperience: coach.conciergeProfile?.yearsExperience,
      hourlyRate: coach.conciergeProfile?.hourlyRate,
      languages: coach.conciergeProfile?.languages || [],
      timezone: coach.conciergeProfile?.timezone,
      durations: (coach.conciergeProfile?.durations || [])
        .filter((row) => conciergeDurationAllowed(Number(row.minutes)) && conciergeDurationLink(row.url))
        .map((row) => row.minutes),
      picture: await publicPicture(this.storage, coach),
    };
  }

  async createConciergeCheckout(candidate: UserDocument, employerId: string, minutes: number): Promise<{ url: string }> {
    if (candidate.role !== 'ROLE_CANDIDATE') throw new BadRequestException('Only a candidate can buy a concierge session');
    if (candidate._id.toString() === employerId) throw new BadRequestException('You cannot buy hours from yourself');
    const employer = await this.userModel.findById(employerId);
    const rate = employer?.conciergeProfile?.hourlyRate;
    const offering = (employer?.conciergeProfile?.durations || []).find((row) => row.minutes === minutes && conciergeDurationLink(row.url));
    const payable = !!employer?.conciergeProfile?.published && !!employer.connectPayoutsEnabled && !!employer.stripeConnectAccountId && rate != null;
    if (payable && !offering) throw new BadRequestException('This concierge does not offer that duration');
    if (!payable || !offering) throw new BadRequestException('This coach is not available for booking');
    const open = await this.bookingModel.findOne({
      candidateId: candidate._id,
      employerId: new Types.ObjectId(employerId),
      status: 'unscheduled',
    });
    if (open?.durationUrl) throw new BadRequestException('Book your current session before buying another');
    const { amountCents, feeCents } = conciergeCharge(rate, minutes);
    const customerId = await this.createOrGetStripeCustomer(candidate);
    const session = await this.stripe.checkout.sessions.create({
      mode: 'payment',
      customer: customerId,
      line_items: [{
        quantity: 1,
        price_data: {
          currency: 'cad',
          unit_amount: amountCents,
          product_data: { name: `Concierge session (${conciergeDurationLabel(minutes)}) with ${employer.name || 'coach'}` },
        },
      }],
      metadata: {
        kind: 'concierge',
        candidateId: candidate._id.toString(),
        employerId: employer._id.toString(),
        minutes: String(minutes),
        hourlyRate: String(rate),
        durationUrl: offering.url,
        feeCents: String(feeCents),
      },
      success_url: `${this.frontendUrl}/app/concierge?paid=1&session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${this.frontendUrl}/app/concierge?canceled=1`,
    });
    return { url: session.url! };
  }

  async markConciergeBookingScheduled(candidateId: string, bookingId: string) {
    if (!Types.ObjectId.isValid(bookingId)) throw new BadRequestException('Choose a booking you paid for');
    const booking = await this.bookingModel.findOne({ _id: new Types.ObjectId(bookingId), candidateId: new Types.ObjectId(candidateId) });
    if (!booking) throw new BadRequestException('Choose a booking you paid for');
    if (!booking.scheduledAt) {
      booking.scheduledAt = new Date();
      await booking.save();
    }
    return { id: booking._id.toString(), scheduledAt: booking.scheduledAt };
  }

  async listConciergeBookings(userId: string, side: 'candidate' | 'employer') {
    if (side === 'candidate') {
      const candidate = await this.userModel.findById(userId);
      if (candidate) {
        try { await this.syncPaidConciergeCheckouts(candidate); } catch (err) {
          this.logger.warn(`Could not confirm concierge checkouts: ${err instanceof Error ? err.message : err}`);
        }
      }
    }
    const filter = side === 'employer' ? { employerId: new Types.ObjectId(userId) } : { candidateId: new Types.ObjectId(userId) };
    const bookings = await this.bookingModel.find(filter).sort({ createdAt: -1 }).limit(20);
    const otherIds = bookings.map((booking) => side === 'employer' ? booking.candidateId : booking.employerId);
    const people = await this.userModel.find({ _id: { $in: otherIds } }).select('name conciergeProfile');
    const byId = new Map(people.map((person) => [person._id.toString(), person]));
    return bookings.map((booking) => {
      const otherId = (side === 'employer' ? booking.candidateId : booking.employerId).toString();
      const other = byId.get(otherId);
      return {
        id: booking._id.toString(),
        minutes: booking.minutes,
        durationUrl: booking.durationUrl,
        hourlyRate: booking.hourlyRate,
        amountCents: booking.amountCents,
        feeCents: booking.feeCents,
        currency: booking.currency,
        scheduledAt: booking.scheduledAt,
        createdAt: (booking as ConciergeBookingDocument & { createdAt?: Date }).createdAt,
        counterpartId: otherId,
        counterpartName: other?.name || (side === 'employer' ? 'Candidate' : 'Coach'),
        ...presentConciergeBooking(booking, new Date()),
      };
    });
  }

  private async syncPaidConciergeCheckouts(candidate: UserDocument) {
    if (!candidate.stripeCustomerId) return;
    const listed = await this.stripe.checkout.sessions.list({ customer: candidate.stripeCustomerId, limit: 20 });
    for (const session of listed.data) {
      if (session.payment_status !== 'paid' || session.metadata?.kind !== 'concierge') continue;
      if (session.metadata.candidateId !== candidate._id.toString()) continue;
      await this.recordConciergeBooking(session);
    }
  }

  private async recordConciergeBooking(session: Stripe.Checkout.Session): Promise<boolean> {
    if (await this.bookingModel.findOne({ stripeSessionId: session.id })) return false;
    const minutes = Number(session.metadata?.minutes);
    const hourlyRate = Number(session.metadata?.hourlyRate);
    const durationUrl = session.metadata?.durationUrl || '';
    const candidateId = session.metadata?.candidateId;
    const employerId = session.metadata?.employerId;
    if (!candidateId || !employerId || !conciergeDurationAllowed(minutes) || !Number.isInteger(hourlyRate) || !conciergeDurationLink(durationUrl)) {
      this.logger.error({ sessionId: session.id }, 'Concierge checkout missing metadata');
      return false;
    }
    const pair = { candidateId: new Types.ObjectId(candidateId), employerId: new Types.ObjectId(employerId) };
    const open = await this.bookingModel.findOne({ ...pair, status: 'unscheduled' });
    if (open) {
      await this.refundDuplicateConciergeCheckout(session);
      return false;
    }
    const charge = conciergeCharge(hourlyRate, minutes);
    const storedFee = Number(session.metadata?.feeCents);
    const paymentIntentId = typeof session.payment_intent === 'string' ? session.payment_intent : session.payment_intent?.id;
    try {
      await this.bookingModel.create({
        ...pair,
        minutes,
        durationUrl,
        hourlyRate,
        amountCents: session.amount_total ?? charge.amountCents,
        feeCents: Number.isInteger(storedFee) ? storedFee : charge.feeCents,
        currency: 'cad',
        stripeSessionId: session.id,
        paymentIntentId,
        status: 'unscheduled',
      });
    } catch (err) {
      if ((err as { code?: number }).code !== 11000) throw err;
      if (await this.bookingModel.findOne({ stripeSessionId: session.id })) return false;
      await this.refundDuplicateConciergeCheckout(session);
      return false;
    }
    try { await this.notifyConciergeBooking(candidateId, employerId, minutes, durationUrl); } catch (err) {
      this.logger.warn(`Concierge booking email failed: ${err instanceof Error ? err.message : err}`);
    }
    return true;
  }

  private async refundDuplicateConciergeCheckout(session: Stripe.Checkout.Session) {
    const paymentIntent = typeof session.payment_intent === 'string' ? session.payment_intent : session.payment_intent?.id;
    if (!paymentIntent) {
      this.logger.error({ sessionId: session.id }, 'Duplicate concierge checkout has no payment to refund');
      return;
    }
    try {
      await this.stripe.refunds.create({ payment_intent: paymentIntent });
    } catch (err) {
      if ((err as { code?: string }).code === 'charge_already_refunded') return;
      throw err;
    }
  }

  private async notifyConciergeBooking(candidateId: string, employerId: string, minutes: number, durationUrl: string) {
    const candidate = await this.userModel.findById(candidateId);
    const employer = await this.userModel.findById(employerId);
    const details = {
      minutes,
      durationUrl,
      coachName: employer?.name || 'your concierge',
      candidateName: candidate?.name || 'A candidate',
    };
    if (candidate?.email) await sendConciergeHoursBooked(candidate.email, { ...details, audience: 'candidate' });
    if (employer?.email) await sendConciergeHoursBooked(employer.email, { ...details, audience: 'concierge' });
  }
}
