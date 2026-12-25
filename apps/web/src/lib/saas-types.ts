import { looksTechnical } from '@/lib/humanize';
import { activeWorkspaceId } from '@/lib/active-workspace';
import { reportPlanLimit } from '@/lib/plan-limit';
import { cachedGet, cacheKey, clearApiCache, invalidatesCache, isCacheablePath } from '@/lib/api-cache';
export const API_BASE =
  process.env.NEXT_PUBLIC_API_BASE_URL ?? 'http://localhost:4100';

export interface SaasUser {
  id: string;
  email: string;
  name: string;
  systemRole: 'USER' | 'SUPER_ADMIN';
  status?: string;
  emailVerified: boolean;
  onboardingCompleted: boolean;
  onboardingStep: number;
  /** False until the current terms are accepted (TermsStep). Missing on sign-in answers; /auth/me has it. */
  termsAccepted?: boolean;
}

export interface SaasWorkspace {
  id: string;
  name: string;
  /** Set while the workspace is waiting to be deleted for good. */
  deletionScheduledAt?: string | null;
  slug: string;
  planTier: 'FREE' | 'STARTER' | 'PRO' | 'ENTERPRISE';
  subscriptionStatus: string;
  billingProviderMode: string;
  /** Set once the workspace has started paying through Creem; enables the billing portal. */
  billingCustomerId?: string | null;
  billingSubscriptionId?: string | null;
  /** The clip limit that applies now (the Free plan's while a paid plan is lapsed). */
  monthlyClipLimit: number;
  clipsUsedThisPeriod: number;
  primaryPlatform: string;
  /** The plan whose limits apply now; differs from planTier while a lapsed paid plan is held to Free limits. */
  limitsPlanTier?: 'FREE' | 'STARTER' | 'PRO' | 'ENTERPRISE';
  /** True while an overdue or cancelled paid plan is held to Free limits. */
  limitsRestricted?: boolean;
  /** False on Free: no Autopilot or scheduled posts. */
  automation?: boolean;
  /** False on Free: new recordings of a channel are not clipped by themselves. */
  watching?: boolean;
  /** Clips that can still be saved or posted in full HD this month; null or missing when all can. */
  hdClips?: { limit: number; left: number } | null;
  /** When this workspace's earlier Free limits end, while they still apply. */
  planChangesAt?: string | null;
  /** The caps that apply now. */
  limits?: { maxCreators: number; maxSocialAccounts: number; apiKeysAllowed: number };
}

export interface PlanDef {
  id: 'FREE' | 'STARTER' | 'PRO' | 'ENTERPRISE';
  name: string;
  tagline: string;
  priceMonthlyUsd: number;
  monthlyClipLimit: number;
  monthlyAnalysisHours?: number;
  automation?: boolean;
  /** The styles on the plan, by id; null is every style. */
  editingStyles?: readonly string[] | null;
  /** Clips a month in full HD; null is every clip. */
  hdClips?: number | null;
  storageGb?: number;
  maxCreators: number;
  maxSocialAccounts: number;
  apiKeysAllowed: number;
  features: string[];
  highlighted?: boolean;
}

export interface Creator {
  autoMonitorEnabled: boolean;
  /** False for a creator added from one pasted replay: the channel is not watched for new broadcasts. */
  watchNewRecordings?: boolean;
  /** Clip this channel's Shorts as they are found, instead of skipping them. */
  clipShorts?: boolean;
  id: string;
  handle: string;
  displayName: string;
  platform: string;
  channelUrl: string;
  /** Channel profile photo read from the platform. */
  avatarUrl?: string | null;
  tags: string[];
  requiredTopics: string[];
  bannedKeywords: string[];
  disallowLogos: boolean;
  defaultLayout: string;
  defaultCaptionStyle: string;
  enableSfx: boolean;
  spokenLanguage?: string;
  /** Why the last channel check failed, when it did. */
  sourceAccessError?: string | null;
  lastPolledAt?: string | null;
  /** How many clips and recordings this creator has; sent with the creator list. */
  _count?: { clips: number; channelVideos: number };
}

export interface SocialAccount {
  id: string;
  platform: string;
  accountName: string;
  accountHandle: string;
  autoPublishApproved: boolean;
  integrationMode: string;
  hasEncryptedToken?: boolean;
  /** Profile photo from the platform, set when the account is connected. */
  avatarUrl?: string | null;
  /** public, unlisted or private (YouTube). */
  visibility?: string;
  /** Instagram: SS_PERFORMANCE or MANUAL to post trial reels; null for normal Reels. Missing from older API builds. */
  trialReels?: string | null;
  /** CONNECTED, or NEEDS_RECONNECT when the platform stopped accepting the sign-in. */
  status?: string;
  /** Preferred account for its platform in the workspace. */
  isDefault?: boolean;
  lastPublishedAt?: string | null;
  lastCheckedAt?: string | null;
}

export interface RouteRule {
  id: string;
  creatorId: string;
  socialAccountId: string;
  minComplianceScore: number;
  captionTemplate: string;
  hashtags: string[];
  enabled: boolean;
  creator?: Creator;
  socialAccount?: SocialAccount;
}

export interface ClipJob {
  id: string;
  title: string;
  sourceUrl: string;
  durationSec: number;
  layout: string;
  /** Shape of the current version's video (VERTICAL_9_16, PORTRAIT_4_5, SQUARE_1_1, LANDSCAPE_16_9). */
  outputFormat?: string;
  /** What is said in the clip. */
  transcript?: string;
  captionStyle: string;
  /** Editing style the current version was made with; "plain" or null means the caption style only. */
  editingStyleId?: string | null;
  editingStyle?: { id: string; name: string } | null;
  enableSfx: boolean;
  executionStatus: string;
  executionLogs: string[];
  durationMs: number;
  compliancePassed: boolean;
  complianceScore: number;
  approvalStatus: string;
  /** When the clip was made. */
  createdAt?: string;
  /** When the clip was approved. */
  approvedAt?: string | null;
  /** Why the clip was flagged for a person to check, when it was. */
  qualityIssue?: string | null;
  /** Combined brand check across the clip's campaigns (PASSED, NEEDS_REVIEW, FAILED); null until checked. */
  campaignStatus?: string | null;
  complianceReport: {
    matchedTopics: string[];
    disqualifiersTriggered: string[];
    reasons: string[];
  };
  creator?: Creator;
  /** The recording the clip was cut from, with its platform thumbnail. */
  sourceVideo?: { id: string; title: string; videoUrl: string; thumbnailUrl: string | null } | null;
  /** Version shown and posted; edits add versions. */
  currentVersion?: number;
  startSec?: number;
  endSec?: number;
  /** Where the clip's source starts in the recording; a trim cannot start earlier. */
  sourceOffsetSec?: number;
  /** Short-lived link to a still frame of the rendered clip. */
  thumbnailUrl?: string | null;
  /** Set when the clip was put away in the archive. */
  archivedAt?: string | null;
  /** The team's thumbs up or down on this pick. */
  rating?: 'UP' | 'DOWN' | null;
  /** Crop box ({x,y,width,height} fractions of the source picture) as JSON, or null. */
  cropJson?: string | null;
  /** Destinations this clip posts to (one per routed account). */
  publishPosts?: {
    id: string; platform: string; status: string; publishedAt?: string | null;
    /** When a SCHEDULED post goes out. The light list sends it so the Clips library can show the time. */
    scheduledFor?: string | null;
    /** Why a FAILED or BLOCKED post did not go out, shown on the clip's Post failed mark. */
    errorMessage?: string | null;
  }[];
  /** Score (0-100) and kind of moment, for automatic clips. */
  highlight?: {
    totalScore: number; category: string; rankedBy?: string; reason?: string | null;
    /** Per quality, 0-100 (hook, entertainment, information, emotion, context, audience, topic, campaign, duration). */
    scores?: Record<string, number>;
    /** Why each headline grade is what it is: hook, flow, value, trend (the model's words) and flowCheck (computed). */
    reasons?: Record<string, string>;
  } | null;
  /** Place in a numbered series cut from one recording (Part N of partCount); null for a single clip. */
  seriesId?: string | null;
  seriesPart?: number | null;
  /** The line at the end of the caption that points to the next part (null for the last part). */
  seriesTeaser?: string | null;
  series?: ClipSeriesInfo | null;
}

/** A numbered series: connected moments of one recording, posted in order. */
export interface ClipSeriesInfo {
  id: string;
  title: string;
  partCount: number;
  /** Every part in order (on a single clip's page only). */
  clips?: { id: string; title: string; seriesPart: number | null; approvalStatus: string }[];
}

/**
 * One clip as GET /api/v1/clips?view=list sends it: only what the clip lists, cards and rows show. Pages that load
 * the light list type their state with this, so reading a field the list does not send (render logs, the brand
 * report, the source link) fails to compile instead of quietly reading undefined. A full ClipJob fits this type too,
 * so the same cards still render clips from routes that send whole rows.
 */
export type ClipListItem = Pick<ClipJob,
  | 'id' | 'title' | 'durationSec' | 'startSec' | 'endSec'
  | 'executionStatus' | 'approvalStatus' | 'approvedAt' | 'archivedAt' | 'createdAt'
  | 'compliancePassed' | 'complianceScore' | 'outputFormat' | 'rating' | 'qualityIssue' | 'campaignStatus'
  | 'currentVersion' | 'transcript' | 'thumbnailUrl' | 'sourceVideo' | 'publishPosts' | 'highlight' | 'seriesPart' | 'series'
> & {
  creatorId?: string;
  sourceVideoId?: string | null;
  /** With a search (q): seconds into the clip where a searched word is said, null when the title explains the match. */
  saidAtSec?: number | null;
  updatedAt?: string;
  /** Set when a render failed, or when media retention removed the video ("Media removed ..."). */
  errorMessage?: string | null;
  /** The list sends only these three creator fields. */
  creator?: { id: string; displayName: string; avatarUrl?: string | null };
};

/** GET /api/v1/clips/summary: the workspace's clip counts, without loading the clips. */
export interface ClipSummary {
  /** Every clip, archived included. */
  total: number;
  /** Clips whose render finished. */
  completed: number;
  /** Clips queued or rendering now. */
  inProgress: number;
  /** Recordings live, finishing, being analysed, or found and not failed. */
  recordingsWorking: number;
  /** Finished clips waiting for a decision, not archived (the Approval queue). */
  awaitingReview: number;
  /** Clips approved now. */
  approved: number;
  /** Posts (not clips) that reached a platform. */
  posted: number;
  /** When each approved clip was approved, last 90 days, oldest first. */
  approvedAt: string[];
  /** When each post went out, last 90 days, oldest first. */
  publishedAt: string[];
}

/**
 * POST /api/v1/clips/bulk. `totals` is only sent for an approval, and only by servers new enough to count the
 * posts it made, so a page must still read well without it.
 */
export interface BulkClipResult {
  succeeded: number;
  failed: number;
  results: { clipId: string; ok: boolean; error?: string }[];
  totals?: { published: number; tiktokInbox: number; held: number };
}

export interface PublishPost {
  id: string;
  platform: string;
  captionText: string;
  status: string;
  executionMode: string;
  externalPostId?: string | null;
  errorMessage?: string | null;
  /** When the post is set to go out, if a person picked a time. */
  scheduledFor?: string | null;
  publishedAt?: string | null;
  clipJob?: { title: string; executionStatus?: string; approvalStatus?: string; updatedAt?: string; creator?: { displayName: string } };
  socialAccount?: { accountHandle: string; accountName: string; autoPublishApproved?: boolean };
}

export interface ApiKeyItem {
  id: string;
  name: string;
  keyPrefix: string;
  lastUsedAt?: string | null;
  revokedAt?: string | null;
  createdAt: string;
}

export interface InvoiceItem {
  id: string;
  externalEventId: string;
  planTier: string;
  amountCents: number;
  currency: string;
  status: string;
  providerMode: string;
  createdAt: string;
}

export interface SupportTicketItem {
  id: string;
  subject: string;
  message: string;
  priority: string;
  status: string;
  createdAt: string;
}

export interface ChannelScanResult {
  creatorsScanned: number;
  detectedVideos: unknown[];
  unavailableChannels: string[];
  unsupportedChannels: number;
}

export function describeChannelScan(scan: ChannelScanResult) {
  const count = scan.detectedVideos.length;
  const messages: string[] = [];
  if (scan.creatorsScanned) messages.push(count ? `New uploads found: ${count}.` : 'No new YouTube uploads found.');
  if (scan.unavailableChannels.length) messages.push(`Could not read YouTube uploads for ${scan.unavailableChannels.join(', ')}. Check the channel link and try again.`);
  if (scan.unsupportedChannels) messages.push('Checking looks for new YouTube uploads. Twitch and Kick channels are checked automatically.');
  return messages.join(' ') || 'Add a YouTube channel to check it for new uploads.';
}

/**
 * What `useAuth().token` holds while signed in. The session itself is an httpOnly cookie the page
 * cannot read; this marker only says "signed in" to code that checks `token` before calling the API.
 */
export const COOKIE_SESSION = 'cookie-session';

export type ApiResult<T> = { ok: boolean; status: number; json: { success?: boolean; data?: T; meta?: Record<string, unknown>; error?: unknown; errorCode?: string } };

export async function apiRequest<T = unknown>(
  path: string,
  options: {
    method?: string;
    token?: string | null;
    body?: unknown;
    extraHeaders?: Record<string, string>;
    /**
     * Opt in to the short shared cache (lib/api-cache.ts) for this GET. Only creators, social accounts and the
     * workspace automation settings are ever cached; on any other path this is ignored.
     */
    cache?: boolean;
    /**
     * Let the request finish after the page is left. The review queue uses it to send a decision that was
     * still inside its undo window when the person navigates away or closes the tab.
     */
    keepalive?: boolean;
  } = {},
): Promise<ApiResult<T>> {
  const method = (options.method ?? 'GET').toUpperCase();
  if (options.cache && method === 'GET' && options.extraHeaders === undefined && isCacheablePath(path)) {
    const key = cacheKey(options.token, activeWorkspaceId(), path);
    const shared = await cachedGet(key, () => sendApiRequest<T>(path, options), (result) => result.ok);
    // Each caller gets its own outer objects, so one page changing the answer cannot change another's.
    return { ...shared, json: { ...shared.json } };
  }
  const changes = invalidatesCache(method, path);
  // Cleared before the change goes out and again once it is done, so no answer from around the change is kept.
  if (changes) clearApiCache();
  const result = await sendApiRequest<T>(path, options);
  if (changes) clearApiCache();
  if (result.status === 402 && method !== 'GET' && typeof result.json.error === 'string') reportPlanLimit(result.json.error);
  return result;
}

async function sendApiRequest<T>(
  path: string,
  options: { method?: string; token?: string | null; body?: unknown; extraHeaders?: Record<string, string>; keepalive?: boolean },
): Promise<ApiResult<T>> {
  const headers: Record<string, string> = {
    ...(options.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    // The browser session is an httpOnly cookie; a real bearer token is only sent when one is passed.
    ...(options.token && options.token !== COOKIE_SESSION ? { Authorization: `Bearer ${options.token}` } : {}),
    // The workspace this tab works in (lib/active-workspace.ts); without it the API uses the oldest membership.
    ...(activeWorkspaceId() ? { 'X-Workspace-Id': activeWorkspaceId() as string } : {}),
    ...(options.extraHeaders ?? {}),
  };
  let res: Response;
  try {
    res = await fetch(`${API_BASE}${path}`, {
      method: options.method ?? 'GET',
      credentials: 'include',
      headers,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      // Only set when asked, so every other request is sent exactly as before.
      ...(options.keepalive ? { keepalive: true } : {}),
    });
  } catch {
    return { ok: false, status: 0, json: { error: 'Could not reach Clip Network. Check your connection and retry.' } };
  }
  const json = (await res.json().catch(() => ({}))) as {
    success?: boolean;
    data?: T;
    error?: unknown;
    errorCode?: string;
  };
  if (json.error !== undefined && typeof json.error !== 'string') json.error = readableError(json.error);
  // A technical server message ("Unauthorized", "Internal server error", an exception) is replaced by plain
  // words, or dropped so the page shows its own plain fallback. Plain sentences pass through unchanged.
  if (typeof json.error === 'string' && looksTechnical(json.error)) json.error = plainErrorFor(res.status);
  return { ok: res.ok, status: res.status, json };
}

/** Plain words for a failed request whose server message was technical; undefined lets the page use its own. */
function plainErrorFor(status: number): string | undefined {
  if (status === 401) return 'You were signed out. Sign in again and retry.';
  if (status === 403) return 'Your role does not allow this. Ask a workspace owner or admin.';
  if (status === 404) return 'We could not find that. It may have been removed.';
  if (status === 429) return 'Too many tries in a short time. Wait a minute and try again.';
  if (status >= 500) return 'Something went wrong on our side. Try again in a minute.';
  return undefined;
}

/** "workspaceName" -> "Workspace name". */
function readableFieldName(field: string): string {
  const words = field.replace(/[_-]+/g, ' ').replace(/([a-z0-9])([A-Z])/g, '$1 $2').trim().toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** Turn a validation error object ({ formErrors, fieldErrors }) into one sentence a person can act on. */
function readableError(error: unknown): string {
  const fallback = 'Please check the form and try again.';
  if (!error || typeof error !== 'object') return fallback;
  const { formErrors, fieldErrors, message } = error as {
    formErrors?: unknown;
    fieldErrors?: Record<string, unknown>;
    message?: unknown;
  };
  if (Array.isArray(formErrors) && typeof formErrors[0] === 'string' && formErrors[0]) return formErrors[0];
  if (fieldErrors && typeof fieldErrors === 'object') {
    for (const [field, messages] of Object.entries(fieldErrors)) {
      if (Array.isArray(messages) && typeof messages[0] === 'string' && messages[0]) {
        return `${readableFieldName(field)}: ${messages[0]}`;
      }
    }
  }
  if (typeof message === 'string' && message) return message;
  return fallback;
}
