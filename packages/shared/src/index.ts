import { z } from 'zod';
import { GENERIC_CLICKBAIT_PATTERNS } from './campaigns.js';
import { ColorLookSchema, EditingStyleSpecSchema, OutputFormatSchema, type OutputFormat } from './editing-style.js';
import { captionTemplateError } from './caption-template.js';

export * from './campaigns.js';
export * from './caption-template.js';
export * from './scoring.js';
export * from './editing-style.js';
export * from './creative-signals.js';
export * from './total-value.js';
export * from './edit-plan.js';

// Validation messages reach end users (the web app shows the first one per field), so the
// defaults ("Too small: expected string to have >=2 characters") are replaced with plain English.
// Messages written on a schema itself still take precedence over these.
z.config({
  customError: (issue) => {
    switch (issue.code) {
      case 'invalid_type':
        return issue.input === undefined || issue.input === null ? 'This field is required.' : 'This value is not valid.';
      case 'too_small':
        if (issue.origin === 'string') return Number(issue.minimum) <= 1 ? 'This field is required.' : `Use at least ${issue.minimum} characters.`;
        if (issue.origin === 'array' || issue.origin === 'set') return `Add at least ${issue.minimum}.`;
        return `Use a value of at least ${issue.minimum}.`;
      case 'too_big':
        if (issue.origin === 'string') return `Use ${issue.maximum} characters or fewer.`;
        if (issue.origin === 'array' || issue.origin === 'set') return `Add no more than ${issue.maximum}.`;
        return `Use a value of ${issue.maximum} or less.`;
      case 'invalid_format':
        if (issue.format === 'email') return 'Enter a valid email address.';
        if (issue.format === 'url') return 'Enter a full link, starting with https://';
        return 'This value is not in the right format.';
      case 'invalid_value':
        return 'Choose one of the available options.';
      case 'unrecognized_keys':
        return 'Some of the information sent is not recognised. Refresh the page and try again.';
      default:
        return 'This value is not valid.';
    }
  },
});

export const CreatorPlatformSchema = z.enum(['TWITCH', 'YOUTUBE', 'KICK']);
export type CreatorPlatform = z.infer<typeof CreatorPlatformSchema>;

export const SocialPlatformSchema = z.enum([
  'INSTAGRAM_REELS',
  'FACEBOOK_REELS',
  'TIKTOK',
  'YOUTUBE_SHORTS',
  'X',
]);
export type SocialPlatform = z.infer<typeof SocialPlatformSchema>;

export const CaptionStyleIdSchema = z.enum([
  'HIGH_ENERGY',
  'BOLD_CREATOR',
  'CLEAN_MINIMAL',
  'PODCAST_PREMIUM',
]);
export type CaptionStyleId = z.infer<typeof CaptionStyleIdSchema>;

/** PIP_FACECAM shows the whole scene with the facecam in a box above it; TWO_SPEAKER_SPLIT stacks two faces. */
export const LayoutModeSchema = z.enum(['SPLIT_FACECAM_BOTTOM', 'CENTER_CROP_9_16', 'PIP_FACECAM', 'TWO_SPEAKER_SPLIT']);
export type LayoutMode = z.infer<typeof LayoutModeSchema>;

/** The style picked for one run (the home page's style pills); anything left out uses the creator's default. */
export const RunStyleSchema = z.object({
  layout: LayoutModeSchema.optional(),
  captionStyle: CaptionStyleIdSchema.optional(),
  enableSfx: z.boolean().optional(),
}).strict();
export type RunStyle = z.infer<typeof RunStyleSchema>;

/** A stored run style, or {} when there is none or it no longer parses. */
export function parseRunStyle(json: string | null | undefined): RunStyle {
  if (!json) return {};
  try {
    const parsed = RunStyleSchema.safeParse(JSON.parse(json));
    return parsed.success ? parsed.data : {};
  } catch {
    return {};
  }
}

export const SfxPresetIdSchema = z.enum(['WHOOSH', 'POP', 'RISER', 'BOOM', 'CHIME', 'GLITCH']);
export type SfxPresetId = z.infer<typeof SfxPresetIdSchema>;

/** Whisper language code for a creator's speech: `auto`, or ISO 639-1 such as `en`, `ne`, `hi`. */
export const SpokenLanguageSchema = z.string().regex(/^(auto|[a-z]{2,3})$/);

/** A channel name as it appears in its URL (YouTube handles may use `.`, `-` and `_`); a leading `@` is dropped. */
export const CreatorHandleSchema = z
  .string()
  .trim()
  .transform((value) => value.replace(/^@+/, ''))
  .pipe(z.string().regex(/^[A-Za-z0-9_.-]{2,60}$/, 'Use the channel name from its URL — letters, numbers, _ . - only.'));

export const CreateCreatorRequestSchema = z.object({
  handle: CreatorHandleSchema,
  displayName: z.string().min(2).max(120),
  platform: CreatorPlatformSchema,
  channelUrl: z.string().url(),
  tags: z.array(z.string().min(1).max(40)).default([]),
  requiredTopics: z.array(z.string().min(1).max(120)).default([]),
  bannedKeywords: z.array(z.string().min(1).max(120)).default([]),
  disallowLogos: z.boolean().default(true),
  defaultLayout: LayoutModeSchema.default('SPLIT_FACECAM_BOTTOM'),
  defaultCaptionStyle: CaptionStyleIdSchema.default('HIGH_ENERGY'),
  enableSfx: z.boolean().default(true),
  spokenLanguage: SpokenLanguageSchema.default('auto'),
  facecamCrop: z
    .object({
      x: z.number().int().nonnegative().default(0),
      y: z.number().int().nonnegative().default(0),
      width: z.number().int().positive().default(494),
      height: z.number().int().positive().default(278),
    })
    .optional(),
});
export type CreateCreatorRequest = z.infer<typeof CreateCreatorRequestSchema>;

export const CreateSocialAccountRequestSchema = z.object({
  platform: SocialPlatformSchema,
  accountName: z.string().min(2).max(120),
  accountHandle: z.string().min(2).max(80),
  accessToken: z.string().min(4).max(2048).optional(),
  autoPublishApproved: z.boolean().default(false),
  timezone: z.string().min(2).max(64).default('UTC'),
});
export type CreateSocialAccountRequest = z.infer<typeof CreateSocialAccountRequestSchema>;

export const ToggleAutoPublishRequestSchema = z.object({
  autoPublishApproved: z.boolean(),
});
export type ToggleAutoPublishRequest = z.infer<typeof ToggleAutoPublishRequestSchema>;

export const CreateRouteRuleRequestSchema = z.object({
  creatorId: z.string().uuid(),
  socialAccountId: z.string().uuid(),
  minComplianceScore: z.number().int().min(0).max(100).default(75),
  captionTemplate: z.string().max(1500).superRefine((template, ctx) => {
    const message = captionTemplateError(template);
    if (message) ctx.addIssue({ code: 'custom', message });
  }).default('{hook} {tags}'),
  hashtags: z.array(z.string()).default([]),
  enabled: z.boolean().default(true),
});
export type CreateRouteRuleRequest = z.infer<typeof CreateRouteRuleRequestSchema>;

export const RegisterSourceVideoSchema = z.object({
  recordingStatus: z.enum(['LIVE', 'FINALIZING', 'REPLAY']).optional(),
  creatorId: z.string().uuid(),
  externalVideoId: z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/),
  title: z.string().trim().min(1).max(300),
  videoUrl: z.string().url().max(2048),
  publishedAt: z.string().datetime({ offset: true }),
});

export const IngestStreamRequestSchema = z.object({
  creatorId: z.string().uuid(),
  sourceUrl: z.string().url(),
  title: z.string().min(2).max(200).optional(),
  startSec: z.number().nonnegative().default(0),
  endSec: z.number().positive().default(60),
  transcriptText: z.string().min(10).max(20000).optional(),
  layout: LayoutModeSchema.optional(),
  captionStyle: CaptionStyleIdSchema.optional(),
  enableSfx: z.boolean().optional(),
  renderVideo: z.boolean().default(false),
});
export type IngestStreamRequest = z.infer<typeof IngestStreamRequestSchema>;

export const ClipDecisionRequestSchema = z.object({
  decision: z.enum(['APPROVED', 'REJECTED', 'CHANGES_REQUESTED']),
  notes: z.string().trim().max(500).optional(),
  /** Approve now but post at this time (ISO 8601). Each destination can be moved later. */
  scheduledFor: z.string().datetime({ offset: true }).optional(),
});
export type ClipDecisionRequest = z.infer<typeof ClipDecisionRequestSchema>;

// ============================================================================
// SaaS Commercial Plans, Auth, Onboarding, Multi-Tenancy, Billing & Admin
// ============================================================================

export const PlanTierSchema = z.enum(['FREE', 'STARTER', 'PRO', 'ENTERPRISE']);
export type PlanTier = z.infer<typeof PlanTierSchema>;

// CLIENT is an agency's customer: it sees and approves only the clips of the campaigns assigned to it.
export const WorkspaceRoleSchema = z.enum(['OWNER', 'ADMIN', 'MEMBER', 'OPERATOR', 'EDITOR', 'VIEWER', 'CLIENT']);
export type WorkspaceRole = z.infer<typeof WorkspaceRoleSchema>;

export const SystemRoleSchema = z.enum(['USER', 'SUPER_ADMIN']);
export type SystemRole = z.infer<typeof SystemRoleSchema>;

export const ExecutionStatusSchema = z.enum([
  'PENDING',
  'QUEUED',
  'RUNNING',
  'COMPLETED',
  'FAILED',
  'CANCELLED',
  'TIMED_OUT',
]);
export type ExecutionStatus = z.infer<typeof ExecutionStatusSchema>;

export interface SaasPlanDefinition {
  id: PlanTier;
  name: string;
  tagline: string;
  priceMonthlyUsd: number;
  /** Price when billed yearly: ten months for twelve (two months free). */
  priceYearlyUsd: number;
  monthlyClipLimit: number;
  /** Hours of recordings the worker analyzes per billing period. */
  monthlyAnalysisHours: number;
  /** Longest single recording analyzed, in hours. */
  maxRecordingHours: number;
  /** Jobs (analysis, render, publish) one workspace may run at the same time. */
  workerConcurrency: number;
  maxCreators: number;
  maxSocialAccounts: number;
  apiKeysAllowed: number;
  features: readonly string[];
  /**
   * Clips made while a YouTube broadcast is still live (docs/LIVE_CLIPPING_PLAN.md), when the server also has
   * LIVE_CLIPPING=youtube. Every live window is transcribed (live streams have no captions), so paid plans only.
   */
  liveClipping: boolean;
  highlighted?: boolean;
}

export const SAAS_PLANS: Record<PlanTier, SaasPlanDefinition> = {
  FREE: {
    id: 'FREE',
    name: 'Free',
    tagline: 'Try Clip Network on your first channel.',
    priceMonthlyUsd: 0,
    priceYearlyUsd: 0,
    monthlyClipLimit: 10,
    monthlyAnalysisHours: 5,
    maxRecordingHours: 2,
    workerConcurrency: 1,
    maxCreators: 2,
    maxSocialAccounts: 2,
    apiKeysAllowed: 1,
    liveClipping: false,
    features: [
      '5 hours of recordings checked a month',
      'Recordings up to 2 hours long',
      'Every editing style, brand checks and Autopilot',
    ],
  },
  STARTER: {
    id: 'STARTER',
    name: 'Starter',
    tagline: 'For one person clipping a few channels.',
    priceMonthlyUsd: 29,
    priceYearlyUsd: 290,
    monthlyClipLimit: 100,
    monthlyAnalysisHours: 40,
    maxRecordingHours: 6,
    workerConcurrency: 1,
    maxCreators: 10,
    maxSocialAccounts: 10,
    apiKeysAllowed: 3,
    liveClipping: true,
    features: [
      '40 hours of recordings checked a month',
      'Recordings up to 6 hours long',
      'Every editing style, brand checks and Autopilot',
    ],
  },
  PRO: {
    id: 'PRO',
    name: 'Pro',
    tagline: 'For agencies clipping many creators.',
    priceMonthlyUsd: 99,
    priceYearlyUsd: 990,
    monthlyClipLimit: 500,
    monthlyAnalysisHours: 200,
    maxRecordingHours: 12,
    workerConcurrency: 2,
    maxCreators: 50,
    maxSocialAccounts: 50,
    apiKeysAllowed: 10,
    highlighted: true,
    liveClipping: true,
    features: [
      '200 hours of recordings checked a month',
      'Recordings up to 12 hours long',
      'Makes 2 clips at a time (Free and Starter: 1)',
    ],
  },
  ENTERPRISE: {
    id: 'ENTERPRISE',
    name: 'Enterprise',
    tagline: 'For networks that need up to 5,000 clips a month.',
    priceMonthlyUsd: 299,
    priceYearlyUsd: 2990,
    monthlyClipLimit: 5000,
    monthlyAnalysisHours: 2000,
    maxRecordingHours: 24,
    workerConcurrency: 4,
    maxCreators: 500,
    maxSocialAccounts: 500,
    apiKeysAllowed: 50,
    liveClipping: true,
    features: [
      '2,000 hours of recordings checked a month',
      'Recordings up to 24 hours long',
      'Makes 4 clips at a time',
    ],
  },
};

/**
 * Added to a clip's Total Value to give its render and post queue priority (`ClipJob.priority`), and used to
 * give paying workspaces an earlier turn when workspaces compete for a worker. Bounded, so Free work still runs:
 * the render starvation guard and least-recently-served turns cap how long any workspace waits.
 */
export const PLAN_PRIORITY_BOOST: Readonly<Record<PlanTier, number>> = { FREE: 0, STARTER: 0.05, PRO: 0.15, ENTERPRISE: 0.3 };

/** Whether a plan tier may clip broadcasts while they are live (unknown tiers get Free's answer: no). */
export function planAllowsLiveClipping(tier: string | null | undefined) {
  return SAAS_PLANS[(tier ?? 'FREE') as PlanTier]?.liveClipping === true;
}

/** The queue-priority boost of a plan tier (unknown tiers get Free's). */
export function planPriorityBoost(tier: string | null | undefined) {
  return PLAN_PRIORITY_BOOST[(tier ?? 'FREE') as PlanTier] ?? 0;
}

/** Work kinds a per-workspace cap applies to on top of the plan's total `workerConcurrency`. */
export type CappedWorkKind = 'ANALYZE' | 'RENDER';

/**
 * Jobs of each kind one workspace may run at once, across every worker: one recording analysis at a time (the
 * expensive step; a second would only crowd other workspaces), and as many renders as the plan's concurrency.
 */
export function planKindCaps(plan: Pick<SaasPlanDefinition, 'workerConcurrency'>): Readonly<Record<CappedWorkKind, number>> {
  return { ANALYZE: 1, RENDER: Math.max(1, plan.workerConcurrency) };
}

export const RegisterRequestSchema = z.object({
  name: z.string().trim().min(2).max(100),
  email: z.string().trim().email().max(180),
  password: z
    .string()
    .min(8, 'Password must be at least 8 characters')
    .max(128)
    .regex(/[A-Za-z]/, 'Password must include a letter')
    .regex(/[0-9]/, 'Password must include a number'),
  workspaceName: z.string().trim().min(2).max(100).optional(),
  termsAccepted: z.literal(true, {
    error: 'You must accept the Terms of Service and Privacy Policy.',
  }),
});
export type RegisterRequest = z.infer<typeof RegisterRequestSchema>;

export const LoginRequestSchema = z.object({
  email: z.string().trim().email(),
  password: z.string().min(1).max(128),
  rememberMe: z.boolean().default(false),
});
export type LoginRequest = z.infer<typeof LoginRequestSchema>;

export const VerifyEmailRequestSchema = z.object({
  token: z.string().min(8).max(256),
});

export const ForgotPasswordRequestSchema = z.object({
  email: z.string().trim().email(),
});

export const ResetPasswordRequestSchema = z.object({
  token: z.string().min(8).max(256),
  newPassword: z
    .string()
    .min(8)
    .max(128)
    .regex(/[A-Za-z]/)
    .regex(/[0-9]/),
});

export const ChangePasswordRequestSchema = z.object({
  currentPassword: z.string().min(1).max(128),
  newPassword: z
    .string()
    .min(8)
    .max(128)
    .regex(/[A-Za-z]/)
    .regex(/[0-9]/),
});

export const UpdateProfileRequestSchema = z.object({
  name: z.string().trim().min(2).max(100).optional(),
  workspaceName: z.string().trim().min(2).max(100).optional(),
});

export const CompleteOnboardingRequestSchema = z.object({
  workspaceName: z.string().trim().min(2).max(100),
  primaryPlatform: CreatorPlatformSchema.default('TWITCH'),
  selectedPlan: PlanTierSchema.default('FREE'),
});

export const CreateApiKeyRequestSchema = z.object({
  name: z.string().trim().min(2).max(80),
});

export const BillingIntervalSchema = z.enum(['month', 'year']);
export type BillingInterval = z.infer<typeof BillingIntervalSchema>;

export const CheckoutPlanRequestSchema = z.object({
  planTier: PlanTierSchema,
  /** Monthly unless the yearly price is asked for. */
  interval: BillingIntervalSchema.default('month'),
});

/** Why a subscription is being cancelled; the cancel dialog offers these and the answer is optional. */
export const CancelReasonSchema = z.enum(['TOO_EXPENSIVE', 'NOT_ENOUGH_CLIPS', 'MISSING_FEATURE', 'SWITCHING_TOOL', 'OTHER']);
export type CancelReason = z.infer<typeof CancelReasonSchema>;

export const CancelSubscriptionRequestSchema = z.object({
  reason: CancelReasonSchema.optional(),
  note: z.string().trim().max(500).optional(),
});

export const BillingWebhookPayloadSchema = z.object({
  eventId: z.string().min(4).max(120),
  eventType: z.enum([
    'checkout.session.completed',
    'invoice.paid',
    'invoice.payment_failed',
    'customer.subscription.deleted',
  ]),
  workspaceId: z.string().uuid(),
  planTier: PlanTierSchema.optional(),
  amountCents: z.number().int().nonnegative().default(0),
});
export type BillingWebhookPayload = z.infer<typeof BillingWebhookPayloadSchema>;

export const CreateSupportTicketRequestSchema = z.object({
  subject: z.string().trim().min(3).max(160),
  message: z.string().trim().min(10).max(4000),
  priority: z.enum(['LOW', 'NORMAL', 'HIGH']).default('NORMAL'),
});

export const AdminUpdateUserStatusSchema = z.object({
  status: z.enum(['ACTIVE', 'SUSPENDED']),
});

export const AdminOverridePlanSchema = z.object({
  planTier: PlanTierSchema,
  subscriptionStatus: z.enum(['ACTIVE', 'PAST_DUE', 'CANCELLED']).default('ACTIVE'),
});

export const AdminUpdateTicketSchema = z.object({
  status: z.enum(['OPEN', 'IN_PROGRESS', 'RESOLVED']),
});

export const InviteMemberRequestSchema = z.object({
  email: z.string().trim().email().max(180),
  role: z.enum(['ADMIN', 'MEMBER', 'OPERATOR', 'EDITOR', 'VIEWER', 'CLIENT']).default('MEMBER'),
  /** For a CLIENT invite: the campaigns whose clips the client may see and approve. */
  campaignIds: z.array(z.string().min(1).max(64)).max(50).optional(),
});

export const AcceptInviteRequestSchema = z.object({
  token: z.string().min(8).max(256),
});

export const UpdateMemberRoleRequestSchema = z.object({
  role: z.enum(['ADMIN', 'MEMBER', 'OPERATOR', 'EDITOR', 'VIEWER', 'CLIENT']),
});

export const SetClientCampaignsRequestSchema = z.object({
  campaignIds: z.array(z.string().min(1).max(64)).max(50),
});

export const ClientDecisionRequestSchema = z.object({
  decision: z.enum(['APPROVED', 'REJECTED', 'CHANGES_REQUESTED']),
  notes: z.string().trim().max(500).optional(),
});

export const NotificationPreferencesSchema = z.object({
  approvals: z.boolean().default(true),
  failures: z.boolean().default(true),
  billing: z.boolean().default(true),
  security: z.boolean().default(true),
  // Onboarding tips, the Monday summary and one win-back email (apps/api/src/services/lifecycle-emails.ts).
  tips: z.boolean().default(true),
});
export type NotificationPreferences = z.infer<typeof NotificationPreferencesSchema>;

const AnalyticsDaySchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date like 2026-11-26.');

/** Analytics filters (query string). Days are UTC and inclusive; an empty value means no filter. */
export const AnalyticsQuerySchema = z.object({
  from: AnalyticsDaySchema.optional(),
  to: AnalyticsDaySchema.optional(),
  platform: SocialPlatformSchema.optional(),
  campaignId: z.string().uuid().optional(),
  creatorId: z.string().uuid().optional(),
  accountId: z.string().uuid().optional(),
}).strict().refine((query) => !query.from || !query.to || query.from <= query.to, {
  message: 'The start date must be on or before the end date.', path: ['to'],
});
export type AnalyticsQuery = z.infer<typeof AnalyticsQuerySchema>;

/** Deleting the current workspace: the owner types its name to confirm. */
export const DeleteWorkspaceRequestSchema = z.object({ confirmName: z.string().trim().min(1).max(200) }).strict();
/** Deleting the signed-in account: the person types their email address to confirm. */
export const DeleteAccountRequestSchema = z.object({ confirmEmail: z.string().trim().min(3).max(320) }).strict();

/** Mark some of the signed-in person's notifications as read, or all of them. */
export const MarkNotificationsReadRequestSchema = z.union([
  z.object({ ids: z.array(z.string().uuid()).min(1).max(100) }).strict(),
  z.object({ all: z.literal(true) }).strict(),
]);

export interface CampaignComplianceResult {
  passed: boolean;
  score: number;
  matchedTopics: string[];
  disqualifiersTriggered: string[];
  reasons: string[];
}


/**
 * Evaluates a candidate clip against a creator's campaign requirements & disqualifiers.
 */
export function evaluateClipCompliance(params: {
  transcript: string;
  caption: string;
  requiredTopics: readonly string[];
  bannedKeywords: readonly string[];
  disallowLogos: boolean;
  hasAddedLogos: boolean;
}): CampaignComplianceResult {
  const haystack = `${params.transcript} ${params.caption}`.toLowerCase();
  const matchedTopics: string[] = [];
  const disqualifiersTriggered: string[] = [];
  const reasons: string[] = [];

  if (params.disallowLogos && params.hasAddedLogos) {
    disqualifiersTriggered.push('LOGO_DETECTED');
    reasons.push('This creator doesn\'t allow added logos or watermarks.');
  }

  for (const kw of params.bannedKeywords) {
    const clean = kw.trim().toLowerCase();
    if (clean && haystack.includes(clean)) {
      disqualifiersTriggered.push(`BANNED_KEYWORD:${kw}`);
      reasons.push(`Contains banned word: ${kw}`);
    }
  }

  for (const pat of GENERIC_CLICKBAIT_PATTERNS) {
    if (pat.test(params.caption)) {
      disqualifiersTriggered.push('LOW_VALUE_CLICKBAIT');
      reasons.push('The caption sounds like clickbait. Describe what happens in the clip instead.');
      break;
    }
  }

  for (const topic of params.requiredTopics) {
    const clean = topic.trim().toLowerCase();
    if (clean && haystack.includes(clean)) {
      matchedTopics.push(topic);
    }
  }

  if (params.requiredTopics.length > 0 && matchedTopics.length === 0) {
    disqualifiersTriggered.push('MISSING_REQUIRED_TOPIC');
    reasons.push(
      `Doesn\'t mention a required topic (${params.requiredTopics.join(', ')}).`,
    );
  }

  let score = 100;
  if (params.requiredTopics.length > 0 && matchedTopics.length === 0) score -= 50;
  if (disqualifiersTriggered.includes('LOGO_DETECTED')) score -= 60;
  if (disqualifiersTriggered.includes('LOW_VALUE_CLICKBAIT')) score -= 35;
  score -= disqualifiersTriggered.filter((d) => d.startsWith('BANNED_KEYWORD:')).length * 30;
  score = Math.max(0, Math.min(100, score));

  return {
    passed: disqualifiersTriggered.length === 0 && score >= 70,
    score,
    matchedTopics,
    disqualifiersTriggered,
    reasons,
  };
}

// ============================================================================
// Clip review and editing (versions, review history, bulk decisions)
// ============================================================================

/** Shortest and longest clip a person can cut, in seconds. */
export const CLIP_EDIT_MIN_SEC = 3;
export const CLIP_EDIT_MAX_SEC = 180;

export const ClipCaptionWordSchema = z.object({
  startSec: z.number().min(0),
  endSec: z.number().positive(),
  text: z.string().trim().min(1).max(60),
}).strict();

export const ClipCaptionCueSchema = z.object({
  startSec: z.number().min(0),
  endSec: z.number().positive(),
  text: z.string().trim().min(1).max(300),
  /** Each word's own timing, for word-by-word captions (edited in the clip editor). */
  words: z.array(ClipCaptionWordSchema).max(80).optional(),
}).strict().refine((cue) => cue.endSec > cue.startSec, 'Each caption must end after it starts.');

/** A part of the clip to leave out, in seconds from the clip's start. */
export const ClipCutSchema = z.object({ startSec: z.number().min(0), endSec: z.number().positive() }).strict()
  .refine((cut) => cut.endSec - cut.startSec >= 0.05, 'A cut must be at least 0.05 seconds long.');

/** A rectangle of the source picture, as fractions (0-1) of its width and height. */
export const CropBoxSchema = z.object({
  x: z.number().min(0).max(1),
  y: z.number().min(0).max(1),
  width: z.number().min(0.2).max(1),
  height: z.number().min(0.2).max(1),
}).strict().refine((c) => c.x + c.width <= 1.0001 && c.y + c.height <= 1.0001, 'The crop must stay inside the picture.');
export type CropBox = z.infer<typeof CropBoxSchema>;

/**
 * Each format's frame in pixels (OUTPUT_FORMATS lives in editing-style.ts, so a style can name its format). 9:16 is
 * the default first shape; a style's `format` or the clip editor makes the others. Every frame's shorter side is
 * 1080, so text and graphics keep their size.
 */
export const OUTPUT_FRAME_SIZES: Readonly<Record<OutputFormat, { width: number; height: number }>> = {
  VERTICAL_9_16: { width: 1080, height: 1920 },
  PORTRAIT_4_5: { width: 1080, height: 1350 },
  SQUARE_1_1: { width: 1080, height: 1080 },
  LANDSCAPE_16_9: { width: 1920, height: 1080 },
};
/** The frame for a format; anything unknown or absent is the 9:16 frame. */
export function frameSizeOf(format: string | null | undefined): { width: number; height: number } {
  return OUTPUT_FRAME_SIZES[format as OutputFormat] ?? OUTPUT_FRAME_SIZES.VERTICAL_9_16;
}

// ============================================================================
// Media library (music, sound effects, cutaway footage the workspace owns)
// ============================================================================

export const MEDIA_ASSET_KINDS = ['MUSIC', 'SFX', 'BROLL'] as const;
export type MediaAssetKind = (typeof MEDIA_ASSET_KINDS)[number];
export const MEDIA_ASSET_LIMITS: Record<MediaAssetKind, { maxBytes: number; maxSec: number; types: readonly string[] }> = {
  MUSIC: { maxBytes: 40 * 1024 * 1024, maxSec: 900, types: ['audio/mpeg', 'audio/mp4', 'audio/x-m4a', 'audio/wav', 'audio/x-wav', 'audio/aac'] },
  SFX: { maxBytes: 5 * 1024 * 1024, maxSec: 10, types: ['audio/mpeg', 'audio/mp4', 'audio/x-m4a', 'audio/wav', 'audio/x-wav', 'audio/aac'] },
  BROLL: { maxBytes: 150 * 1024 * 1024, maxSec: 60, types: ['video/mp4', 'video/quicktime'] },
};

export const MediaUploadRequestSchema = z.object({
  kind: z.enum(MEDIA_ASSET_KINDS),
  contentType: z.string().min(3).max(60),
  sizeBytes: z.number().int().positive(),
}).strict();

export const CreateMediaAssetRequestSchema = z.object({
  kind: z.enum(MEDIA_ASSET_KINDS),
  /** The key returned by the upload request. */
  objectKey: z.string().min(1).max(300),
  name: z.string().trim().min(1).max(80),
  /** Words that describe it, used to match cutaway footage to what is said. */
  tags: z.array(z.string().trim().min(1).max(30)).max(20).default([]),
  /** Sound effects only: which built-in effect it replaces. */
  sfxPreset: SfxPresetIdSchema.nullable().optional(),
  /** Who licensed it and how; the uploader confirms the workspace may use it. */
  licenseNote: z.string().trim().min(3).max(300),
  rightsConfirmed: z.literal(true),
}).strict();

/** How a text box looks: plain words with an outline, on a dark card, or on a light label. */
export const TEXT_BOX_PRESETS = ['PLAIN', 'CARD', 'LABEL'] as const;
/** A free text box on the clip (clip seconds, pixels of the clip's frame; `x`, `y` is its centre). */
export const TextBoxSchema = z.object({
  id: z.string().min(1).max(40),
  text: z.string().trim().min(1).max(120),
  startSec: z.number().min(0),
  endSec: z.number().positive(),
  x: z.number().min(0).max(1920),
  y: z.number().min(0).max(1920),
  preset: z.enum(TEXT_BOX_PRESETS),
  sizePx: z.number().int().min(24).max(140).optional(),
  hidden: z.boolean().optional(),
}).strict().refine((box) => box.endSec - box.startSec >= 0.1, 'A text box must show for at least 0.1 seconds.');
export type TextBox = z.infer<typeof TextBoxSchema>;

/** Manual framing: where the 9:16 window's centre is (0-1 of the source width) at moments of the clip; it glides between them. */
export const ReframePointSchema = z.object({ t: z.number().min(0), centerX: z.number().min(0).max(1) }).strict();
export const ReframeSchema = z.object({ points: z.array(ReframePointSchema).min(1).max(60) }).strict();

/** Unsaved edits the clip editor sends for a preview or an exact frame: cuts and edited captions (clip seconds). */
export const EditorDraftSchema = z.object({
  /** A new start and end in the recording (seconds); cuts and captions are then relative to the new start. */
  trim: z.object({ startSec: z.number().min(0), endSec: z.number().positive() }).strict()
    .refine((t) => t.endSec - t.startSec >= CLIP_EDIT_MIN_SEC && t.endSec - t.startSec <= CLIP_EDIT_MAX_SEC, 'That length is not allowed.')
    .optional(),
  cuts: z.array(ClipCutSchema).max(200).optional(),
  captions: z.array(ClipCaptionCueSchema).max(400).nullable().optional(),
  /** Manual framing; null goes back to following the speakers automatically. */
  reframe: ReframeSchema.nullable().optional(),
  texts: z.array(TextBoxSchema).max(30).optional(),
  layout: LayoutModeSchema.optional(),
  /** The shape being tried (absent: the current version's). */
  format: OutputFormatSchema.optional(),
  /** The look being tried in the editor (null spec: the plain caption preset); `id` is the style it started from. */
  style: z.object({ id: z.string().min(1).max(100).nullable(), spec: EditingStyleSpecSchema.nullable() }).strict().optional(),
}).strict();

/** The colour the editor's preview shows while a look is being tried. */
export const EditorColourRequestSchema = z.object({ color: ColorLookSchema.optional() }).strict();

export const ClipEditsSchema = z.object({
  /** New start and end in the source recording, in seconds. */
  trim: z.object({ startSec: z.number().min(0), endSec: z.number().positive() }).strict()
    .refine((t) => t.endSec - t.startSec >= CLIP_EDIT_MIN_SEC, `A clip must be at least ${CLIP_EDIT_MIN_SEC} seconds long.`)
    .refine((t) => t.endSec - t.startSec <= CLIP_EDIT_MAX_SEC, `A clip can be at most ${CLIP_EDIT_MAX_SEC} seconds long.`)
    .optional(),
  layout: LayoutModeSchema.optional(),
  /** The shape of the exported video (absent: the shape of the version it is made from). */
  format: OutputFormatSchema.optional(),
  captionStyle: CaptionStyleIdSchema.optional(),
  /** Captions typed by a person, timed from the start of the clip. Replaces generated captions. */
  captions: z.array(ClipCaptionCueSchema).min(1).max(400).optional(),
  /** Parts of the clip to leave out (clip seconds, in order, not overlapping); an empty list keeps everything. */
  cuts: z.array(ClipCutSchema).max(200).optional(),
  /** Manual framing (null: follow the speakers automatically). */
  reframe: ReframeSchema.nullable().optional(),
  /** Free text boxes (clip seconds). */
  texts: z.array(TextBoxSchema).max(30).optional(),
  /** A look tuned in the editor, copied into the version (null: the plain caption preset). */
  style: EditingStyleSpecSchema.nullable().optional(),
  title: z.string().trim().min(2).max(200).optional(),
  /** A built-in or saved editing style; null goes back to the plain caption preset. */
  editingStyleId: z.string().min(1).max(100).nullable().optional(),
  /** Part of the source picture to use (fractions of its width and height); null removes a crop. */
  crop: CropBoxSchema.nullable().optional(),
}).strict().refine((e) => Object.values(e).some((value) => value !== undefined), 'Change at least one thing.');
export type ClipEdits = z.infer<typeof ClipEditsSchema>;

export const CreateClipVersionRequestSchema = z.object({
  /** The version the person was looking at; a newer version in the meantime is a conflict. */
  baseVersion: z.number().int().min(1),
  edits: ClipEditsSchema,
  notes: z.string().trim().max(500).optional(),
}).strict();

/** Fix the flagged edit checks of the version the person was looking at. */
export const FixChecksRequestSchema = z.object({ baseVersion: z.number().int().min(1) }).strict();

export const RegenerateClipRequestSchema = z.object({
  baseVersion: z.number().int().min(1),
  durationSec: z.number().min(CLIP_EDIT_MIN_SEC).max(CLIP_EDIT_MAX_SEC).optional(),
  captionStyle: CaptionStyleIdSchema.optional(),
  editingStyleId: z.string().min(1).max(100).nullable().optional(),
  /** What to change, in the person's own words ("bigger captions, warmer colours"). */
  instructions: z.string().trim().min(3).max(1000).optional(),
  notes: z.string().trim().max(500).optional(),
}).strict();

export const BulkClipActionRequestSchema = z.object({
  clipIds: z.array(z.string().min(1)).min(1).max(100),
  /** ARCHIVE puts settled clips away from the library and approval queue; UNARCHIVE brings them back. */
  action: z.enum(['APPROVE', 'REJECT', 'ARCHIVE', 'UNARCHIVE']),
  notes: z.string().trim().max(500).optional(),
}).strict();

/** A crash report from the web app's error pages (`POST /api/v1/client-errors`). */
export const ClientErrorReportSchema = z.object({
  name: z.string().max(100).optional(),
  message: z.string().max(1_000),
  stack: z.string().max(8_000).optional(),
  /** The page path only; anything after "?" or "#" is dropped before it is sent anywhere. */
  path: z.string().max(300).optional(),
  /** Next.js error digest, to match a browser report with the server log. */
  digest: z.string().max(100).optional(),
}).strict();

/** Joining the beta waitlist from a public page. `website` is a hidden field people never fill in. */
export const WAITLIST_ROLES = ['CREATOR', 'AGENCY', 'BRAND', 'OTHER'] as const;
export const WaitlistJoinSchema = z.object({
  email: z.string().trim().email().max(180),
  name: z.string().trim().max(100).optional(),
  role: z.enum(WAITLIST_ROLES).optional(),
  source: z.string().trim().max(80).optional(),
  website: z.string().max(200).optional(),
  /** The invite code from a friend's link (clipnetwork.io/?ref=CODE). An unknown code is ignored. */
  ref: z.string().trim().regex(/^[A-Za-z0-9]{6,16}$/).optional(),
}).strict();

/** The secret from the place-in-line link in the waitlist email. */
export const WaitlistAccessSchema = z.object({
  token: z.string().regex(/^[a-f0-9]{48}$/),
}).strict();

export const AdminWaitlistUpdateSchema = z.object({
  ids: z.array(z.string().uuid()).min(1).max(500),
  status: z.enum(['WAITING', 'APPROVED']),
}).strict();

const BroadcastDaySchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date like 2026-12-01.');

/** Who an admin email broadcast goes to (apps/api/src/admin-email-routes.ts). Days are UTC and inclusive. */
export const BroadcastAudienceSchema = z.object({
  /** Accounts, or approved waitlist people who have not created an account. */
  audience: z.enum(['accounts', 'waitlist']).default('accounts'),
  plan: PlanTierSchema.optional(),
  /** Sign-up day (accounts) or joining day (waitlist). */
  from: BroadcastDaySchema.optional(),
  to: BroadcastDaySchema.optional(),
  noClip: z.boolean().default(false),
  hitLimit: z.boolean().default(false),
}).strict().refine((a) => !a.from || !a.to || a.from <= a.to, { message: 'The start date must be on or before the end date.', path: ['to'] });
export type BroadcastAudience = z.infer<typeof BroadcastAudienceSchema>;

/** The words of a broadcast. The button links to a page in the app. */
export const BroadcastMessageSchema = z.object({
  headline: z.string().trim().min(3, 'Write a subject of at least 3 characters.').max(120, 'Keep the subject under 120 characters.'),
  message: z.string().trim().min(10, 'Write a message of at least 10 characters.').max(4000, 'Keep the message under 4,000 characters.'),
  actionLabel: z.string().trim().max(40, 'Keep the button under 40 characters.').optional(),
  actionPath: z.string().trim().max(200).regex(/^(\/(?!\/)[A-Za-z0-9/_\-.?=&#%]*)?$/, 'The button link must be a page in the app, starting with /.').optional(),
}).strict();
export type BroadcastMessage = z.infer<typeof BroadcastMessageSchema>;

/** The composer's live count and preview: the words may still be incomplete. */
export const BroadcastPreviewSchema = z.object({
  audience: BroadcastAudienceSchema,
  message: z.object({
    headline: z.string().max(120).optional(), message: z.string().max(4000).optional(),
    actionLabel: z.string().max(40).optional(), actionPath: z.string().max(200).optional(),
  }).strict().optional(),
}).strict();

export const BroadcastSendSchema = z.object({
  audience: BroadcastAudienceSchema,
  message: BroadcastMessageSchema,
  /** The recipient count the admin confirmed; the send is refused if the audience changed since. */
  confirmCount: z.number().int().min(1),
}).strict();

export const REVIEW_ACTIONS = ['APPROVE', 'REJECT', 'REQUEST_CHANGES', 'EDIT', 'REGENERATE'] as const;
export type ReviewAction = (typeof REVIEW_ACTIONS)[number];

// ============================================================================
// Scheduling and the publishing calendar
// ============================================================================

/** How far ahead a post can be scheduled. */
export const MAX_SCHEDULE_AHEAD_DAYS = 90;

export const UpdatePublishPostRequestSchema = z.object({
  captionText: z.string().trim().min(1).max(5000).optional(),
  /** When to post (ISO 8601); null posts it as soon as the clip is approved. */
  scheduledFor: z.string().datetime({ offset: true }).nullable().optional(),
}).strict().refine((b) => b.captionText !== undefined || b.scheduledFor !== undefined, 'Change the caption or the time.');

/** Post one clip to accounts a person picks, without a posting rule (the clip page's "Post to accounts"). */
export const PostClipRequestSchema = z.object({
  socialAccountIds: z.array(z.string().min(1)).min(1, 'Pick at least one account.').max(20),
  /** The same words for every account. Left out, each account without its own in `captions` gets an automatic one. */
  captionText: z.string().trim().min(1).max(5000).optional(),
  /** Words for single accounts, by social account ID; they win over captionText. */
  captions: z.record(z.string().min(1), z.string().trim().min(1, 'Write a title for every account.').max(5000)).optional(),
  /** When to post (ISO 8601); left out or null posts it as soon as the clip is approved. */
  scheduledFor: z.string().datetime({ offset: true }).nullable().optional(),
  /** Also send this creator's future clips to these accounts (adds a posting rule per account). */
  alsoRouteFuture: z.boolean().default(false),
}).strict();
export type PostClipRequest = z.infer<typeof PostClipRequestSchema>;

/** Which accounts to write captions for before posting (nothing is saved or posted). */
export const PreviewCaptionsRequestSchema = PostClipRequestSchema.pick({ socialAccountIds: true });

/** Review states a clip can be in (ClipJob.approvalStatus). */
export const ClipApprovalStatusSchema = z.enum(['DRAFT', 'AWAITING_APPROVAL', 'NEEDS_REVIEW', 'APPROVED', 'REJECTED', 'DISQUALIFIED']);
export type ClipApprovalStatus = z.infer<typeof ClipApprovalStatusSchema>;

/**
 * One value or a comma list ("APPROVED,REJECTED"). A repeated query key (status=A&status=B) arrives as an array,
 * so it is joined first and means the same thing.
 */
function commaListOf<T extends z.ZodType<string, string>>(value: T) {
  return z.preprocess(
    (raw) => (Array.isArray(raw) ? raw.join(',') : raw),
    z.string().transform((text) => text.split(',').map((part) => part.trim()).filter(Boolean)).pipe(z.array(value).min(1)),
  );
}

/**
 * Optional query of GET /api/v1/clips. With none of these the route answers exactly as it always has (public
 * API keys call it), so every field is optional and unknown keys are ignored rather than refused.
 */
export const ClipListQuerySchema = z.object({
  /** list: only the fields the clip lists show, much smaller than the full clip. */
  view: z.enum(['full', 'list']).optional(),
  /** review: finished clips still waiting for a person's decision, not archived. */
  queue: z.enum(['review']).optional(),
  status: commaListOf(ClipApprovalStatusSchema).optional(),
  executionStatus: commaListOf(ExecutionStatusSchema).optional(),
  sourceVideoId: z.string().trim().min(1).max(200).optional(),
  /** include (the default) keeps archived clips in, as the list always has. */
  archived: z.enum(['exclude', 'only', 'include']).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
  /** review: highest value first, the order reviewers work in. recent: newest first. */
  order: z.enum(['review', 'recent']).optional(),
});
export type ClipListQuery = z.infer<typeof ClipListQuerySchema>;

export const CalendarQuerySchema = z.object({
  from: z.string().datetime({ offset: true }),
  to: z.string().datetime({ offset: true }),
  accountId: z.string().min(1).optional(),
  campaignId: z.string().min(1).optional(),
}).refine((q) => new Date(q.to).getTime() > new Date(q.from).getTime(), 'The end must be after the start.')
  .refine((q) => new Date(q.to).getTime() - new Date(q.from).getTime() <= 62 * 86_400_000, 'Show at most two months at a time.');
