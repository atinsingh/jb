import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types, Document, Schema as MongooseSchema } from 'mongoose';

// Define types locally
export type UserRole = 'ROLE_CANDIDATE' | 'ROLE_EMPLOYER' | 'ROLE_AGENT' | 'ROLE_ADMIN';
export type AuthProvider = 'local' | 'google' | 'linkedin';
export type PlanType = 'FREE' | 'PRO';
export type SubscriptionStatus = 'active' | 'canceled' | 'past_due' | 'incomplete' | 'incomplete_expired' | 'trialing' | 'unpaid' | 'paused';

export type UserDocument = HydratedDocument<User>;

@Schema({
  timestamps: true,
  toJSON: {
    virtuals: true,
    transform: (doc: any, ret: Record<string, any>) => {
      ret.id = ret._id?.toString?.() ?? ret._id;
      delete ret._id;
      delete ret.__v;
      delete ret.pictureKey;
      if (ret.loginHistory) ret.loginHistory = ret.loginHistory.map(({ at, method }) => ({ at, method }));
      if (ret.password !== undefined) {
        delete ret.password;
      }
      return ret;
    },
  },
})
export class User {
  @Prop()
  name?: string;

  @Prop({ unique: true, required: true, lowercase: true, trim: true })
  email: string;

  @Prop({ select: false })
  password?: string;

  @Prop()
  googleId?: string;

  @Prop()
  linkedinId?: string;

  @Prop()
  picture?: string;

  // Storage object key for an uploaded picture; a fresh link is signed from it on read.
  @Prop()
  pictureKey?: string;

  @Prop({ enum: ['local', 'google', 'linkedin'], default: 'local' })
  provider: AuthProvider;

  @Prop({ enum: ['ROLE_CANDIDATE', 'ROLE_EMPLOYER', 'ROLE_AGENT', 'ROLE_ADMIN'], default: 'ROLE_CANDIDATE' })
  role: UserRole;

  // Profile info
  @Prop()
  phone?: string;

  @Prop()
  location?: string;

  @Prop()
  headline?: string;

  @Prop()
  linkedin?: string;

  @Prop()
  summary?: string;

  @Prop([{ type: String }])
  skills?: string[];

  @Prop([{
    title: String,
    company: String,
    location: String,
    startDate: String,
    endDate: String,
    current: Boolean,
    description: String,
    achievements: [String],
  }])
  experience?: Array<{
    title: string;
    company: string;
    location?: string;
    startDate: string;
    endDate?: string;
    current?: boolean;
    description?: string;
    achievements?: string[];
  }>;

  @Prop([{
    degree: String,
    institution: String,
    location: String,
    startDate: String,
    endDate: String,
    gpa: String,
    description: String,
  }])
  education?: Array<{
    degree: string;
    institution: string;
    location?: string;
    startDate: string;
    endDate?: string;
    gpa?: string;
    description?: string;
  }>;

  /**
   * Optional résumé enrichment. Absent is fine: the résumé generator treats
   * these as gaps to fill from LinkedIn if it can, and otherwise writes a
   * thinner document rather than blocking or inventing one.
   */
  @Prop([{ name: String, issuer: String, year: String, credentialId: String }])
  certifications?: Array<{
    name: string;
    issuer?: string;
    year?: string;
    credentialId?: string;
  }>;

  /** Free-form accomplishments not tied to a single role. */
  @Prop({ type: [String], default: undefined })
  achievements?: string[];

  // Employer concierge listing (hourly sessions). Replaced wholesale on each save;
  // the publish rules live in UsersService.updateProfile.
  @Prop({
    type: {
      _id: false,
      published: { type: Boolean, default: false },
      headline: String,
      bio: String,
      specialties: [String],
      yearsExperience: Number,
      hourlyRate: Number,
      languages: [String],
      timezone: String,
      durations: [Number],
      weeklyHours: [{ _id: false, day: Number, start: String, end: String }],
      dateOverrides: [{ _id: false, date: String, windows: [{ _id: false, start: String, end: String }] }],
    },
    default: undefined,
  })
  conciergeProfile?: {
    published?: boolean;
    headline?: string;
    bio?: string;
    specialties?: string[];
    yearsExperience?: number;
    hourlyRate?: number;
    languages?: string[];
    timezone?: string;
    durations?: number[];
    weeklyHours?: { day: number; start: string; end: string }[];
    dateOverrides?: { date: string; windows: { start: string; end: string }[] }[];
  };

  // Lease that serializes concierge calendar writes for this coach.
  @Prop()
  conciergeLockUntil?: Date;

  // Subscription info (denormalized for quick access)
  @Prop({ enum: ['FREE', 'PRO'], default: 'FREE' })
  currentPlanType?: PlanType;

  // Internal accounts that keep Pro without a Stripe subscription; billing sync never downgrades them.
  @Prop({ default: false })
  complimentaryPro?: boolean;

  // Legacy package field (alias for currentPlanType)
  @Prop({ enum: ['free', 'pro', 'elite', 'interview'], default: 'free' })
  package?: string;

  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'UserSubscription' })
  subscriptionId?: Types.ObjectId;

  @Prop({ enum: ['active', 'canceled', 'past_due', 'incomplete', 'incomplete_expired', 'trialing', 'unpaid', 'paused'] })
  subscriptionStatus?: SubscriptionStatus;

  @Prop()
  stripeCustomerId?: string;

  // Stripe Connect Express account that receives concierge payouts. Separate from stripeCustomerId.
  @Prop()
  stripeConnectAccountId?: string;

  @Prop({ default: false })
  connectPayoutsEnabled?: boolean;

  // Serializes checkout creation across workspaces and backend workers.
  @Prop({ type: Date })
  checkoutLockUntil?: Date;

  // Agent-specific fields
  @Prop({ default: 0 })
  assignedCandidatesCount?: number;

  // Status
  @Prop({ default: true })
  isActive: boolean;

  // Admin moderation — account suspension (distinct from isActive so an admin can
  // record WHY/WHEN an account was disabled). Suspending also flips isActive:false.
  @Prop({ default: false })
  suspended?: boolean;

  @Prop()
  suspendedReason?: string;

  @Prop()
  suspendedAt?: Date;

  @Prop()
  lastLogin?: Date;

  @Prop({ type: [{ _id: false, sessionId: String, at: Date, method: String }], default: [] })
  loginHistory?: Array<{ sessionId: string; at: Date; method: string }>;

  // The Supabase Auth user UUID (the JWT `sub` claim), and the join key between
  // the two stores. Supabase owns identity; this document keeps owning role,
  // plan, Stripe state and every relationship other collections point at.
  //
  // Sparse because it is null until a user is migrated or first signs in through
  // Supabase, and unique so a duplicated webhook delivery cannot fan one Supabase
  // identity out across two local users.
  @Prop()
  supabaseUserId?: string;

  // Session generation embedded in every issued JWT. Incremented on logout so a
  // leaked or shared-device token stops working immediately instead of living
  // out its multi-day expiry.
  @Prop({ default: 0 })
  tokenVersion?: number;

  // Password reset
  @Prop()
  resetPasswordToken?: string;

  @Prop()
  resetPasswordExpires?: Date;

  // Email verification
  @Prop({ default: false })
  emailVerified: boolean;

  @Prop()
  emailVerificationToken?: string;

  @Prop()
  emailVerificationExpires?: Date;

  // Settings (embedded document)
  @Prop({
    type: {
      emailNotifications: {
        jobAlerts: { type: Boolean, default: true },
        applicationUpdates: { type: Boolean, default: true },
        newsletter: { type: Boolean, default: false },
        marketing: { type: Boolean, default: false },
      },
      privacy: {
        profileVisible: { type: Boolean, default: true },
        showEmail: { type: Boolean, default: false },
        showPhone: { type: Boolean, default: false },
      },
      preferences: {
        theme: { type: String, enum: ['light', 'dark', 'system'], default: 'system' },
        language: { type: String, default: 'en' },
        timezone: { type: String, default: 'UTC' },
      },
    },
    default: {},
  })
  settings?: {
    emailNotifications?: {
      jobAlerts?: boolean;
      applicationUpdates?: boolean;
      newsletter?: boolean;
      marketing?: boolean;
    };
    privacy?: {
      profileVisible?: boolean;
      showEmail?: boolean;
      showPhone?: boolean;
    };
    preferences?: {
      theme?: 'light' | 'dark' | 'system';
      language?: string;
      timezone?: string;
    };
  };
}

export const UserSchema = SchemaFactory.createForClass(User);

// Indexes
UserSchema.index({ supabaseUserId: 1 }, { unique: true, sparse: true });
UserSchema.index({ googleId: 1 }, { sparse: true });
UserSchema.index({ linkedinId: 1 }, { sparse: true });
UserSchema.index({ role: 1 });
UserSchema.index({ currentPlanType: 1 });
UserSchema.index({ stripeCustomerId: 1 }, { sparse: true });
UserSchema.index({ isActive: 1 });
UserSchema.index({ createdAt: -1 });

