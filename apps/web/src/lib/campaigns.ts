/**
 * Campaign types, labels and rule-form helpers for the web app.
 * Copied from packages/shared/src/campaigns.ts (the web app does not import the shared package);
 * keep the rule types, labels and config shapes in step with that file.
 */

export const CAMPAIGN_RULE_TYPES = [
  'REQUIRED_TOPIC',
  'REQUIRED_KEYWORD',
  'BRAND_MENTION',
  'BANNED_KEYWORD',
  'RESTRICTED_CONTENT',
  'REQUIRED_HASHTAG',
  'PROHIBITED_HASHTAG',
  'LOGO_FORBIDDEN',
  'LOGO_REQUIRED',
  'CAPTION_GUIDELINE',
  'DURATION_RANGE',
  'ASPECT_RATIO',
  'DUPLICATE_CONTENT',
  'CLICKBAIT',
] as const;
export type CampaignRuleType = (typeof CAMPAIGN_RULE_TYPES)[number];

export const CAMPAIGN_RULE_LABELS: Record<CampaignRuleType, string> = {
  REQUIRED_TOPIC: 'Required topic',
  REQUIRED_KEYWORD: 'Required words',
  BRAND_MENTION: 'Brand mention',
  BANNED_KEYWORD: 'Banned words',
  RESTRICTED_CONTENT: 'Sensitive words (check by hand)',
  REQUIRED_HASHTAG: 'Required hashtags',
  PROHIBITED_HASHTAG: 'Hashtags not allowed',
  LOGO_FORBIDDEN: 'No logos',
  LOGO_REQUIRED: 'Logo must appear',
  CAPTION_GUIDELINE: 'Caption guideline',
  DURATION_RANGE: 'Clip length',
  ASPECT_RATIO: 'Video shape',
  DUPLICATE_CONTENT: 'No repeats',
  CLICKBAIT: 'No clickbait',
};

/** One-line help shown under the rule type picker. */
export const CAMPAIGN_RULE_HELP: Record<CampaignRuleType, string> = {
  REQUIRED_TOPIC: 'The clip must talk about one (or all) of these topics.',
  REQUIRED_KEYWORD: 'The clip must say these words or phrases.',
  BRAND_MENTION: 'The clip must mention the brand by one of these names.',
  BANNED_KEYWORD: 'The clip must not say any of these words.',
  RESTRICTED_CONTENT: 'If any of these words come up, a person checks the context first.',
  REQUIRED_HASHTAG: 'Posts must carry these hashtags. They are added to posts automatically.',
  PROHIBITED_HASHTAG: 'Posts must not use these hashtags.',
  LOGO_FORBIDDEN: 'No logos or watermarks on the clip.',
  LOGO_REQUIRED: 'A person checks that this logo appears in the clip.',
  CAPTION_GUIDELINE: 'A person checks the caption follows this guideline.',
  DURATION_RANGE: 'The clip must be within this length.',
  ASPECT_RATIO: 'The video must have this shape.',
  DUPLICATE_CONTENT: 'The same moment must not be clipped twice for this campaign.',
  CLICKBAIT: 'Titles must describe the clip, not tease it.',
};

/** Rule types a creator's own rules hold; in a creator's rule set they are changed on the creator page. */
export const CREATOR_FORM_TYPES: ReadonlySet<CampaignRuleType> = new Set<CampaignRuleType>([
  'REQUIRED_TOPIC', 'BANNED_KEYWORD', 'LOGO_FORBIDDEN', 'CLICKBAIT',
]);

export type RuleSeverity = 'BLOCK' | 'REVIEW';
export const DEFAULT_RULE_SEVERITY: Record<CampaignRuleType, RuleSeverity> = {
  REQUIRED_TOPIC: 'BLOCK', REQUIRED_KEYWORD: 'BLOCK', BRAND_MENTION: 'BLOCK', BANNED_KEYWORD: 'BLOCK',
  RESTRICTED_CONTENT: 'REVIEW', REQUIRED_HASHTAG: 'BLOCK', PROHIBITED_HASHTAG: 'BLOCK', LOGO_FORBIDDEN: 'BLOCK',
  LOGO_REQUIRED: 'REVIEW', CAPTION_GUIDELINE: 'REVIEW', DURATION_RANGE: 'BLOCK', ASPECT_RATIO: 'BLOCK',
  DUPLICATE_CONTENT: 'BLOCK', CLICKBAIT: 'BLOCK',
};
export const SEVERITY_LABELS: Record<RuleSeverity, string> = { BLOCK: 'Block the clip', REVIEW: 'Ask a person' };

export const CAMPAIGN_STATUSES = ['DRAFT', 'ACTIVE', 'PAUSED', 'ENDED'] as const;
export type CampaignStatus = (typeof CAMPAIGN_STATUSES)[number];
export const CAMPAIGN_STATUS_LABELS: Record<string, string> = { DRAFT: 'Draft', ACTIVE: 'Active', PAUSED: 'Paused', ENDED: 'Ended' };
export const campaignStatusVariant = (status: string) =>
  status === 'ACTIVE' ? 'success' as const : status === 'PAUSED' ? 'warning' as const : status === 'ENDED' ? 'outline' as const : 'secondary' as const;

export type ApprovalPolicy = 'MANUAL' | 'AUTO_IF_PASSED';
export const APPROVAL_POLICY_LABELS: Record<ApprovalPolicy, string> = {
  MANUAL: 'Wait for approval',
  AUTO_IF_PASSED: 'Post automatically when it passes',
};

export const TARGET_PLATFORMS = ['INSTAGRAM_REELS', 'FACEBOOK_REELS', 'TIKTOK', 'YOUTUBE_SHORTS', 'X'] as const;

export type ComplianceStatus = 'PASSED' | 'NEEDS_REVIEW' | 'FAILED';
export const COMPLIANCE_STATUS_LABELS: Record<string, string> = { PASSED: 'Passed', NEEDS_REVIEW: 'Needs review', FAILED: 'Failed' };
export const complianceStatusVariant = (status: string | null | undefined) =>
  status === 'PASSED' ? 'success' as const : status === 'NEEDS_REVIEW' ? 'warning' as const : status === 'FAILED' ? 'destructive' as const : 'outline' as const;

export type CheckOutcome = 'PASS' | 'REVIEW' | 'FAIL' | 'SKIPPED';
export const CHECK_OUTCOME_LABELS: Record<string, string> = {
  PASS: 'Passed', REVIEW: 'Check by hand', FAIL: 'Failed', SKIPPED: 'Not checked yet',
};

export const ASPECT_RATIOS = ['9:16', '1:1', '4:5', '16:9'] as const;
export const ASPECT_RATIO_LABELS: Record<string, string> = {
  '9:16': 'Tall 9:16 (Reels, Shorts, TikTok)', '1:1': 'Square 1:1', '4:5': 'Portrait 4:5', '16:9': 'Wide 16:9',
};

// ---- API shapes ----------------------------------------------------------------------------------

export interface CampaignBase {
  id: string;
  name: string;
  description: string;
  brand: string;
  objective: string;
  status: string;
  startsAt: string | null;
  endsAt: string | null;
  targetPlatforms: string[];
  approvalPolicy: ApprovalPolicy;
  maxPostsPerDay: number | null;
  visualGuidelines: string;
  captionGuidelines: string;
  defaultForCreatorId: string | null;
  isCreatorDefault: boolean;
  createdAt: string;
}

export interface CampaignSummary extends CampaignBase {
  creatorCount: number;
  ruleCount: number;
  creators: { id: string; displayName: string }[];
  results: { passed: number; needsReview: number; failed: number };
}

export interface CampaignRule {
  id: string;
  type: CampaignRuleType;
  label: string;
  config: Record<string, unknown>;
  severity: RuleSeverity;
  enabled: boolean;
  createdAt: string;
  managedByCreator?: boolean;
}

export interface ComplianceExceptionItem {
  id: string;
  campaignId: string;
  ruleId: string | null;
  clipId: string | null;
  reason: string;
  grantedById: string;
  expiresAt: string | null;
  createdAt: string;
}

export interface CampaignDetail extends CampaignBase {
  rules: CampaignRule[];
  creators: { id: string; displayName: string; handle: string; platform: string; avatarUrl?: string | null }[];
  exceptions: ComplianceExceptionItem[];
}

export interface ComplianceCheck {
  ruleId: string;
  type: CampaignRuleType;
  label: string;
  outcome: CheckOutcome;
  explanation: string;
  evidence?: { text: string; atSec?: number }[];
  exception?: string;
}

export interface CampaignEvaluation {
  status: ComplianceStatus;
  score: number;
  checks: ComplianceCheck[];
}

export interface ClipCompliance {
  status: ComplianceStatus | null;
  evaluatedAt: string | null;
  score: number;
  autoPublish: boolean;
  campaigns: {
    campaignId: string;
    name: string;
    approvalPolicy: ApprovalPolicy;
    isCreatorDefault: boolean;
    status: ComplianceStatus;
    score: number;
    evaluatedAt: string;
    checks: ComplianceCheck[];
  }[];
}

export interface CampaignReport {
  totals: { clips: number; passed: number; needsReview: number; failed: number; approved: number; published: number };
  rules: { ruleId: string; label: string; failed: number; review: number; passed: number }[];
  clips: {
    clipId: string;
    title: string;
    creator: string;
    durationSec: number;
    createdAt: string;
    approvalStatus: string;
    status: ComplianceStatus;
    score: number;
    evaluatedAt: string;
    problems: string[];
  }[];
}

// ---- Rule form helpers ----------------------------------------------------------------------------

/** Everything the rule form edits, kept as text so inputs stay controlled. */
export interface RuleDraft {
  type: CampaignRuleType;
  terms: string;
  match: 'ANY' | 'ALL';
  hashtags: string;
  scope: 'ADDED' | 'IN_FOOTAGE';
  logo: string;
  guideline: string;
  minSec: string;
  maxSec: string;
  ratio: string;
  severity: RuleSeverity;
}

const TERM_TYPES = new Set<CampaignRuleType>(['REQUIRED_TOPIC', 'REQUIRED_KEYWORD', 'BRAND_MENTION', 'BANNED_KEYWORD', 'RESTRICTED_CONTENT']);
const MATCH_TYPES = new Set<CampaignRuleType>(['REQUIRED_TOPIC', 'REQUIRED_KEYWORD']);
const HASHTAG_TYPES = new Set<CampaignRuleType>(['REQUIRED_HASHTAG', 'PROHIBITED_HASHTAG']);

export const ruleUsesTerms = (type: CampaignRuleType) => TERM_TYPES.has(type);
export const ruleUsesMatch = (type: CampaignRuleType) => MATCH_TYPES.has(type);
export const ruleUsesHashtags = (type: CampaignRuleType) => HASHTAG_TYPES.has(type);

export function emptyRuleDraft(type: CampaignRuleType): RuleDraft {
  return {
    type, terms: '', match: type === 'REQUIRED_KEYWORD' ? 'ALL' : 'ANY', hashtags: '', scope: 'ADDED',
    logo: '', guideline: '', minSec: '', maxSec: '', ratio: '9:16', severity: DEFAULT_RULE_SEVERITY[type],
  };
}

export function ruleDraftFrom(rule: Pick<CampaignRule, 'type' | 'config' | 'severity'>): RuleDraft {
  const c = rule.config;
  const list = (value: unknown) => (Array.isArray(value) ? value.map(String).join(', ') : '');
  const num = (value: unknown) => (typeof value === 'number' ? String(value) : '');
  return {
    ...emptyRuleDraft(rule.type),
    terms: list(c['terms']),
    ...(c['match'] === 'ALL' || c['match'] === 'ANY' ? { match: c['match'] } : {}),
    hashtags: list(c['hashtags']),
    ...(c['scope'] === 'IN_FOOTAGE' || c['scope'] === 'ADDED' ? { scope: c['scope'] } : {}),
    logo: typeof c['logo'] === 'string' ? c['logo'] : '',
    guideline: typeof c['guideline'] === 'string' ? c['guideline'] : '',
    minSec: num(c['minSec']),
    maxSec: num(c['maxSec']),
    ...(typeof c['ratio'] === 'string' ? { ratio: c['ratio'] } : {}),
    severity: rule.severity,
  };
}

const splitList = (text: string) => text.split(/[,\n]/).map((item) => item.trim()).filter(Boolean);

/** Builds the config the API expects, or a sentence saying what is missing. */
export function ruleConfigFrom(draft: RuleDraft): { ok: true; config: Record<string, unknown> } | { ok: false; error: string } {
  const { type } = draft;
  if (TERM_TYPES.has(type)) {
    const terms = splitList(draft.terms);
    if (!terms.length) return { ok: false, error: 'Add at least one word or phrase.' };
    return { ok: true, config: MATCH_TYPES.has(type) ? { terms, match: draft.match } : { terms } };
  }
  if (HASHTAG_TYPES.has(type)) {
    const hashtags = splitList(draft.hashtags.replace(/\s+/g, ',')).map((tag) => tag.replace(/^#+/, '')).filter(Boolean);
    if (!hashtags.length) return { ok: false, error: 'Add at least one hashtag.' };
    return { ok: true, config: { hashtags } };
  }
  switch (type) {
    case 'LOGO_FORBIDDEN':
      return { ok: true, config: { scope: draft.scope } };
    case 'LOGO_REQUIRED':
      return draft.logo.trim() ? { ok: true, config: { logo: draft.logo.trim() } } : { ok: false, error: 'Name the logo that must appear.' };
    case 'CAPTION_GUIDELINE':
      return draft.guideline.trim() ? { ok: true, config: { guideline: draft.guideline.trim() } } : { ok: false, error: 'Write the guideline.' };
    case 'DURATION_RANGE': {
      const min = draft.minSec.trim() ? Number(draft.minSec) : undefined;
      const max = draft.maxSec.trim() ? Number(draft.maxSec) : undefined;
      if (min === undefined && max === undefined) return { ok: false, error: 'Set a shortest or longest length.' };
      if ((min !== undefined && !(min >= 1 && min <= 600)) || (max !== undefined && !(max >= 1 && max <= 600))) {
        return { ok: false, error: 'Lengths must be between 1 and 600 seconds.' };
      }
      if (min !== undefined && max !== undefined && min > max) return { ok: false, error: 'The shortest length must not be longer than the longest.' };
      return { ok: true, config: { ...(min !== undefined ? { minSec: min } : {}), ...(max !== undefined ? { maxSec: max } : {}) } };
    }
    case 'ASPECT_RATIO':
      return { ok: true, config: { ratio: draft.ratio } };
    default:
      return { ok: true, config: {} };
  }
}

/** Short reader summary of a rule's settings, e.g. 'Any of "speedrun", "marathon"'. */
export function describeRuleConfig(rule: Pick<CampaignRule, 'type' | 'config'>): string {
  const c = rule.config;
  const quoted = (value: unknown) => (Array.isArray(value) ? value.map((item) => `"${String(item)}"`).join(', ') : '');
  const tags = (value: unknown) => (Array.isArray(value) ? value.map((item) => `#${String(item).replace(/^#+/, '')}`).join(' ') : '');
  switch (rule.type) {
    case 'REQUIRED_TOPIC':
    case 'REQUIRED_KEYWORD':
      return `${c['match'] === 'ALL' ? 'All of' : 'Any of'} ${quoted(c['terms'])}`;
    case 'BRAND_MENTION':
    case 'BANNED_KEYWORD':
    case 'RESTRICTED_CONTENT':
      return quoted(c['terms']);
    case 'REQUIRED_HASHTAG':
    case 'PROHIBITED_HASHTAG':
      return tags(c['hashtags']);
    case 'LOGO_FORBIDDEN':
      return c['scope'] === 'IN_FOOTAGE' ? 'Logos visible in the stream footage' : 'Logos or watermarks added to the clip';
    case 'LOGO_REQUIRED':
      return `"${String(c['logo'] ?? '')}"`;
    case 'CAPTION_GUIDELINE':
      return String(c['guideline'] ?? '');
    case 'DURATION_RANGE': {
      const min = c['minSec'];
      const max = c['maxSec'];
      if (min !== undefined && max !== undefined) return `${String(min)}–${String(max)} seconds`;
      return min !== undefined ? `At least ${String(min)} seconds` : `Up to ${String(max)} seconds`;
    }
    case 'ASPECT_RATIO':
      return ASPECT_RATIO_LABELS[String(c['ratio'])] ?? String(c['ratio'] ?? '');
    default:
      return '';
  }
}

// ---- Dates ----------------------------------------------------------------------------------------

/** ISO timestamp -> value for <input type="date"> in the viewer's time zone. */
export function toDateInput(iso: string | null | undefined): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** <input type="date"> value -> ISO timestamp at the start (or end) of that local day. */
export function fromDateInput(value: string, endOfDay = false): string | null {
  if (!value) return null;
  const date = new Date(`${value}T${endOfDay ? '23:59:59' : '00:00:00'}`);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

export function formatDate(iso: string | null | undefined): string {
  if (!iso) return '';
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

export function describeDates(startsAt: string | null, endsAt: string | null): string {
  if (startsAt && endsAt) return `${formatDate(startsAt)} – ${formatDate(endsAt)}`;
  if (startsAt) return `From ${formatDate(startsAt)}`;
  if (endsAt) return `Until ${formatDate(endsAt)}`;
  return 'No end date';
}

export const errorText = (error: unknown, fallback: string) => (typeof error === 'string' && error ? error : fallback);
