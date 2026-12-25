import { z } from 'zod';

/**
 * Campaign Intelligence Engine: rule definitions and the pure evaluator.
 *
 * The evaluator has no I/O. The API gathers a clip's facts (title, transcript with timings, hashtags it
 * will be posted with, duration, frame size, possible duplicate) and the campaign's rules and exceptions,
 * and stores what this returns. Every rule produces a check with a plain-English explanation, so a
 * reviewer can see exactly why a clip passed, failed or needs a look. Rules that software cannot verify
 * (logos in the footage, written guidelines) never pass silently: they ask for a person.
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
export const CampaignRuleTypeSchema = z.enum(CAMPAIGN_RULE_TYPES);

export const CAMPAIGN_STATUSES = ['DRAFT', 'ACTIVE', 'PAUSED', 'ENDED'] as const;
export const CAMPAIGN_APPROVAL_POLICIES = ['MANUAL', 'AUTO_IF_PASSED'] as const;
export const RULE_SEVERITIES = ['BLOCK', 'REVIEW'] as const;
export type RuleSeverity = (typeof RULE_SEVERITIES)[number];
export type ComplianceStatus = 'PASSED' | 'NEEDS_REVIEW' | 'FAILED';
export type CheckOutcome = 'PASS' | 'REVIEW' | 'FAIL' | 'SKIPPED';

const terms = z.array(z.string().trim().min(1).max(80)).min(1, 'Add at least one word or phrase.').max(50);
const hashtags = z.array(z.string().trim().min(1).max(60)).min(1, 'Add at least one hashtag.').max(30);

/** Config shape for each rule type. Unknown keys are rejected so typos surface as errors. */
export const CAMPAIGN_RULE_CONFIG_SCHEMAS = {
  REQUIRED_TOPIC: z.object({ terms, match: z.enum(['ANY', 'ALL']).default('ANY') }).strict(),
  REQUIRED_KEYWORD: z.object({ terms, match: z.enum(['ANY', 'ALL']).default('ALL') }).strict(),
  BRAND_MENTION: z.object({ terms }).strict(),
  BANNED_KEYWORD: z.object({ terms }).strict(),
  RESTRICTED_CONTENT: z.object({ terms }).strict(),
  REQUIRED_HASHTAG: z.object({ hashtags }).strict(),
  PROHIBITED_HASHTAG: z.object({ hashtags }).strict(),
  // ADDED: logos or watermarks Clip Network itself puts on the clip. IN_FOOTAGE: logos visible in the stream.
  LOGO_FORBIDDEN: z.object({ scope: z.enum(['ADDED', 'IN_FOOTAGE']).default('ADDED') }).strict(),
  LOGO_REQUIRED: z.object({ logo: z.string().trim().min(1).max(120) }).strict(),
  CAPTION_GUIDELINE: z.object({ guideline: z.string().trim().min(1).max(1000) }).strict(),
  DURATION_RANGE: z.object({
    minSec: z.number().min(1).max(600).optional(),
    maxSec: z.number().min(1).max(600).optional(),
  }).strict().refine((c) => c.minSec !== undefined || c.maxSec !== undefined, 'Set a shortest or longest length.')
    .refine((c) => c.minSec === undefined || c.maxSec === undefined || c.minSec <= c.maxSec,
      'The shortest length must not be longer than the longest.'),
  ASPECT_RATIO: z.object({ ratio: z.enum(['9:16', '1:1', '4:5', '16:9']).default('9:16') }).strict(),
  DUPLICATE_CONTENT: z.object({}).strict(),
  CLICKBAIT: z.object({}).strict(),
} satisfies Record<CampaignRuleType, z.ZodType>;

/** Validates a rule's config for its type. Returns the parsed config or a readable error. */
export function parseCampaignRuleConfig(type: CampaignRuleType, config: unknown):
  { ok: true; config: Record<string, unknown> } | { ok: false; error: string } {
  const parsed = CAMPAIGN_RULE_CONFIG_SCHEMAS[type].safeParse(config ?? {});
  if (parsed.success) return { ok: true, config: parsed.data as Record<string, unknown> };
  return { ok: false, error: parsed.error.issues[0]?.message ?? 'This rule is not set up correctly.' };
}

/** Rules that software here cannot check: they always ask a person. */
const HUMAN_ONLY = new Set<CampaignRuleType>(['CAPTION_GUIDELINE']);

/** Default severity per type when a rule is created without one. */
export const DEFAULT_RULE_SEVERITY: Record<CampaignRuleType, RuleSeverity> = {
  REQUIRED_TOPIC: 'BLOCK', REQUIRED_KEYWORD: 'BLOCK', BRAND_MENTION: 'BLOCK', BANNED_KEYWORD: 'BLOCK',
  RESTRICTED_CONTENT: 'REVIEW', REQUIRED_HASHTAG: 'BLOCK', PROHIBITED_HASHTAG: 'BLOCK', LOGO_FORBIDDEN: 'BLOCK',
  LOGO_REQUIRED: 'REVIEW', CAPTION_GUIDELINE: 'REVIEW', DURATION_RANGE: 'BLOCK', ASPECT_RATIO: 'BLOCK',
  DUPLICATE_CONTENT: 'BLOCK', CLICKBAIT: 'BLOCK',
};

/** Plain names for the UI and reports. */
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

/** Points taken off the 100-point score when a rule fails. A rule needing review costs REVIEW_PENALTY. */
const FAIL_PENALTY: Record<CampaignRuleType, number> = {
  REQUIRED_TOPIC: 50, REQUIRED_KEYWORD: 40, BRAND_MENTION: 40, BANNED_KEYWORD: 30, RESTRICTED_CONTENT: 20,
  REQUIRED_HASHTAG: 15, PROHIBITED_HASHTAG: 20, LOGO_FORBIDDEN: 60, LOGO_REQUIRED: 30, CAPTION_GUIDELINE: 10,
  DURATION_RANGE: 40, ASPECT_RATIO: 40, DUPLICATE_CONTENT: 40, CLICKBAIT: 35,
};
const REVIEW_PENALTY = 10;

export const GENERIC_CLICKBAIT_PATTERNS: readonly RegExp[] = [
  /i can'?t believe that happened/i,
  /wait until the end.*crazy/i,
  /you won'?t believe what happened/i,
];

export interface CampaignRuleInput {
  id: string;
  type: CampaignRuleType;
  config: unknown;
  severity: RuleSeverity;
  enabled: boolean;
}

export interface CampaignExceptionInput {
  /** null: covers every rule of the campaign. */
  ruleId: string | null;
  reason: string;
}

export interface CampaignClipFacts {
  title: string;
  transcript: string;
  /** Caption lines with clip-relative times, used to point at where a word was said. */
  segments?: readonly { start: number; end: number; text: string }[];
  /** Hashtags the clip will be posted with. */
  hashtags: readonly string[];
  durationSec: number;
  width?: number;
  height?: number;
  /** Whether Clip Network adds a logo or watermark to the clip itself. It does not; only the Free plan's standard copy has one. */
  addsLogos: boolean;
  /** Logos a vision model saw in sampled frames of the rendered clip; absent when not checked. */
  footageLogos?: { name: string; atSec: number }[] | null;
  /** Another clip in this campaign with the same moment, if any. */
  duplicateOf?: { clipId: string; title: string } | null;
}

export interface ComplianceEvidence {
  text: string;
  atSec?: number;
}

export interface ComplianceCheck {
  ruleId: string;
  type: CampaignRuleType;
  label: string;
  outcome: CheckOutcome;
  explanation: string;
  evidence?: ComplianceEvidence[];
  /** Present when a person allowed this rule to be broken. */
  exception?: string;
}

export interface CampaignEvaluation {
  status: ComplianceStatus;
  score: number;
  checks: ComplianceCheck[];
}

const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Whole-word, case-insensitive match that works for any script ("cat" does not match "category"). */
function phrasePattern(phrase: string): RegExp {
  const body = phrase.normalize('NFKC').trim().split(/\s+/).map(escapeRegExp).join('\\s+');
  return new RegExp(`(?<![\\p{L}\\p{N}])${body}(?![\\p{L}\\p{N}])`, 'iu');
}

function findPhrase(phrase: string, facts: CampaignClipFacts): ComplianceEvidence | null {
  const pattern = phrasePattern(phrase);
  const segment = facts.segments?.find((line) => pattern.test(line.text.normalize('NFKC')));
  if (segment) return { text: phrase, atSec: Math.round(segment.start * 10) / 10 };
  const haystack = `${facts.title}\n${facts.transcript}`.normalize('NFKC');
  return pattern.test(haystack) ? { text: phrase } : null;
}

const normalizeTag = (tag: string) => tag.trim().replace(/^#+/, '').replace(/\s+/g, '').toLowerCase();
const showTag = (tag: string) => `#${tag.trim().replace(/^#+/, '').replace(/\s+/g, '')}`;
const list = (items: readonly string[]) => items.map((item) => `"${item}"`).join(', ');
const atTime = (evidence: ComplianceEvidence) =>
  evidence.atSec === undefined ? `"${evidence.text}"` : `"${evidence.text}" at ${formatSec(evidence.atSec)}`;
function formatSec(sec: number) {
  const whole = Math.max(0, Math.round(sec));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
}

type RawCheck = { outcome: CheckOutcome; explanation: string; evidence?: ComplianceEvidence[] };

function checkRule(rule: CampaignRuleInput, config: Record<string, unknown>, facts: CampaignClipFacts): RawCheck {
  const miss = (explanation: string, evidence?: ComplianceEvidence[]): RawCheck =>
    ({ outcome: rule.severity === 'REVIEW' ? 'REVIEW' : 'FAIL', explanation, ...(evidence?.length ? { evidence } : {}) });
  const termsOf = () => config['terms'] as string[];

  switch (rule.type) {
    case 'REQUIRED_TOPIC':
    case 'REQUIRED_KEYWORD':
    case 'BRAND_MENTION': {
      const wanted = termsOf();
      const found = wanted.map((term) => findPhrase(term, facts)).filter((hit): hit is ComplianceEvidence => Boolean(hit));
      const needAll = rule.type !== 'BRAND_MENTION' && config['match'] === 'ALL';
      const ok = needAll ? found.length === wanted.length : found.length > 0;
      const what = rule.type === 'BRAND_MENTION' ? 'the brand' : rule.type === 'REQUIRED_TOPIC' ? 'a required topic' : 'the required words';
      if (ok) return { outcome: 'PASS', explanation: `Mentions ${found.map(atTime).join(', ')}.`, evidence: found };
      const missing = wanted.filter((term) => !found.some((hit) => hit.text === term));
      return miss(needAll
        ? `Doesn't say ${list(missing)}. Every one of ${list(wanted)} is required.`
        : `Doesn't mention ${what}. Expected one of: ${list(wanted)}.`, found);
    }
    case 'BANNED_KEYWORD':
    case 'RESTRICTED_CONTENT': {
      const hits = termsOf().map((term) => findPhrase(term, facts)).filter((hit): hit is ComplianceEvidence => Boolean(hit));
      if (!hits.length) return { outcome: 'PASS', explanation: 'None of the listed words are said or used in the title.' };
      return rule.type === 'RESTRICTED_CONTENT'
        ? { outcome: 'REVIEW', explanation: `Says ${hits.map(atTime).join(', ')}. Check the context before posting.`, evidence: hits }
        : miss(`Says ${hits.map(atTime).join(', ')}, which this campaign doesn't allow.`, hits);
    }
    case 'REQUIRED_HASHTAG': {
      const present = new Set(facts.hashtags.map(normalizeTag));
      const missing = (config['hashtags'] as string[]).filter((tag) => !present.has(normalizeTag(tag)));
      return missing.length
        ? miss(`Posts would be missing ${missing.map(showTag).join(' ')}.`)
        : { outcome: 'PASS', explanation: 'Every required hashtag is added to the post.' };
    }
    case 'PROHIBITED_HASHTAG': {
      const banned = new Set((config['hashtags'] as string[]).map(normalizeTag));
      const used = facts.hashtags.filter((tag) => banned.has(normalizeTag(tag)));
      return used.length
        ? miss(`Posts would include ${used.map(showTag).join(' ')}, which this campaign doesn't allow. Remove it from the posting rule.`)
        : { outcome: 'PASS', explanation: 'No disallowed hashtags.' };
    }
    case 'LOGO_FORBIDDEN':
      if (config['scope'] === 'IN_FOOTAGE') {
        if (!facts.footageLogos) {
          return { outcome: 'REVIEW', explanation: 'Logos in the footage have not been checked automatically. Watch the clip before approving.' };
        }
        return facts.footageLogos.length
          ? miss(`Logos are visible in the footage: ${[...new Set(facts.footageLogos.map((logo) => logo.name))].join(', ')}.`,
            facts.footageLogos.slice(0, 5).map((logo) => ({ text: logo.name, atSec: logo.atSec })))
          : { outcome: 'PASS', explanation: 'No logos were seen in the sampled frames of the footage.' };
      }
      return facts.addsLogos
        ? miss('A logo or watermark is added to this clip.')
        : { outcome: 'PASS', explanation: 'The clip has no added logos or watermarks. Logos already in the stream footage are not checked.' };
    case 'LOGO_REQUIRED': {
      const wanted = String(config['logo']);
      const seen = facts.footageLogos?.filter((logo) => phrasePattern(wanted).test(logo.name) || phrasePattern(logo.name).test(wanted)) ?? [];
      if (seen.length) {
        return { outcome: 'PASS', explanation: `"${wanted}" was seen in the footage.`, evidence: seen.slice(0, 3).map((logo) => ({ text: logo.name, atSec: logo.atSec })) };
      }
      // A model can miss a small logo, so not seeing it asks a person instead of failing the clip.
      return { outcome: 'REVIEW', explanation: facts.footageLogos
        ? `"${wanted}" was not seen in the sampled frames. Check by eye that it appears.`
        : `Check by eye that "${wanted}" appears.` };
    }
    case 'CAPTION_GUIDELINE':
      return { outcome: 'REVIEW', explanation: `Check the caption follows: ${String(config['guideline'])}` };
    case 'DURATION_RANGE': {
      const min = config['minSec'] as number | undefined;
      const max = config['maxSec'] as number | undefined;
      const length = Math.round(facts.durationSec * 10) / 10;
      if (min !== undefined && facts.durationSec < min) return miss(`The clip is ${length}s; it must be at least ${min}s.`);
      if (max !== undefined && facts.durationSec > max) return miss(`The clip is ${length}s; it must be ${max}s or shorter.`);
      return { outcome: 'PASS', explanation: `The clip is ${length}s, within the allowed length.` };
    }
    case 'ASPECT_RATIO': {
      if (!facts.width || !facts.height) return { outcome: 'SKIPPED', explanation: 'Checked once the video is made.' };
      const [w, h] = String(config['ratio']).split(':').map(Number) as [number, number];
      const ok = Math.abs(facts.width / facts.height - w / h) < 0.01;
      return ok
        ? { outcome: 'PASS', explanation: `The video is ${facts.width}×${facts.height} (${String(config['ratio'])}).` }
        : miss(`The video is ${facts.width}×${facts.height}, not ${String(config['ratio'])}.`);
    }
    case 'DUPLICATE_CONTENT':
      return facts.duplicateOf
        ? miss(`The same moment is already in this campaign as "${facts.duplicateOf.title}".`)
        : { outcome: 'PASS', explanation: 'No other clip in this campaign covers the same moment.' };
    case 'CLICKBAIT': {
      const hit = GENERIC_CLICKBAIT_PATTERNS.some((pattern) => pattern.test(facts.title));
      return hit
        ? miss('The title sounds like clickbait. Describe what happens in the clip instead.')
        : { outcome: 'PASS', explanation: 'The title describes the clip.' };
    }
  }
}

/**
 * Evaluates one clip against one campaign. Disabled rules are ignored; a rule with an invalid config is
 * reported as needing review rather than silently passing. An exception turns a failing or flagged
 * rule into a pass and records why it was allowed.
 */
export function evaluateCampaignRules(
  rules: readonly CampaignRuleInput[],
  facts: CampaignClipFacts,
  exceptions: readonly CampaignExceptionInput[] = [],
): CampaignEvaluation {
  const checks: ComplianceCheck[] = [];
  let score = 100;
  for (const rule of rules) {
    if (!rule.enabled) continue;
    const label = CAMPAIGN_RULE_LABELS[rule.type];
    const parsed = parseCampaignRuleConfig(rule.type, rule.config);
    let raw: RawCheck = !parsed.ok
      ? { outcome: 'REVIEW', explanation: `This rule is not set up correctly (${parsed.error}). Fix it in the campaign.` }
      : checkRule(rule, parsed.config, facts);
    if (parsed.ok && HUMAN_ONLY.has(rule.type)) raw = { ...raw, outcome: 'REVIEW' };
    const exception = (raw.outcome === 'FAIL' || raw.outcome === 'REVIEW')
      ? exceptions.find((item) => item.ruleId === null || item.ruleId === rule.id)
      : undefined;
    if (exception) {
      checks.push({ ruleId: rule.id, type: rule.type, label, ...raw, outcome: 'PASS', exception: exception.reason,
        explanation: `${raw.explanation} Allowed: ${exception.reason}` });
      continue;
    }
    if (raw.outcome === 'FAIL') score -= FAIL_PENALTY[rule.type];
    if (raw.outcome === 'REVIEW') score -= REVIEW_PENALTY;
    checks.push({ ruleId: rule.id, type: rule.type, label, ...raw });
  }
  const status: ComplianceStatus = checks.some((check) => check.outcome === 'FAIL') ? 'FAILED'
    : checks.some((check) => check.outcome === 'REVIEW') ? 'NEEDS_REVIEW' : 'PASSED';
  return { status, score: Math.max(0, Math.min(100, score)), checks };
}

/** Combines a clip's results across campaigns: the strictest status and the lowest score win. */
export function combineCampaignResults(results: readonly { status: ComplianceStatus; score: number }[]):
  { status: ComplianceStatus; score: number } {
  if (!results.length) return { status: 'PASSED', score: 100 };
  const status: ComplianceStatus = results.some((r) => r.status === 'FAILED') ? 'FAILED'
    : results.some((r) => r.status === 'NEEDS_REVIEW') ? 'NEEDS_REVIEW' : 'PASSED';
  return { status, score: Math.min(...results.map((r) => r.score)) };
}

// ---- Request contracts --------------------------------------------------------------------------

const optionalDate = z.union([z.iso.datetime({ offset: true }), z.null()]).optional();
const platforms = z.array(z.enum(['INSTAGRAM_REELS', 'FACEBOOK_REELS', 'TIKTOK', 'YOUTUBE_SHORTS', 'X'])).max(5);

export const CampaignRuleRequestSchema = z.object({
  type: CampaignRuleTypeSchema,
  config: z.record(z.string(), z.unknown()).default({}),
  severity: z.enum(RULE_SEVERITIES).optional(),
  enabled: z.boolean().default(true),
});
export type CampaignRuleRequest = z.infer<typeof CampaignRuleRequestSchema>;

export const UpdateCampaignRuleRequestSchema = z.object({
  config: z.record(z.string(), z.unknown()).optional(),
  severity: z.enum(RULE_SEVERITIES).optional(),
  enabled: z.boolean().optional(),
});

export const CreateCampaignRequestSchema = z.object({
  name: z.string().trim().min(2).max(120),
  description: z.string().trim().max(2000).default(''),
  brand: z.string().trim().max(120).default(''),
  objective: z.string().trim().max(500).default(''),
  status: z.enum(CAMPAIGN_STATUSES).default('DRAFT'),
  startsAt: optionalDate,
  endsAt: optionalDate,
  targetPlatforms: platforms.default([]),
  approvalPolicy: z.enum(CAMPAIGN_APPROVAL_POLICIES).default('MANUAL'),
  maxPostsPerDay: z.number().int().min(1).max(500).nullable().optional(),
  visualGuidelines: z.string().trim().max(2000).default(''),
  captionGuidelines: z.string().trim().max(2000).default(''),
  creatorIds: z.array(z.string().min(1)).max(500).default([]),
  rules: z.array(CampaignRuleRequestSchema).max(50).default([]),
}).refine((c) => !c.startsAt || !c.endsAt || new Date(c.startsAt) <= new Date(c.endsAt), {
  message: 'The end date must be after the start date.', path: ['endsAt'],
});
export type CreateCampaignRequest = z.infer<typeof CreateCampaignRequestSchema>;

export const UpdateCampaignRequestSchema = z.object({
  name: z.string().trim().min(2).max(120).optional(),
  description: z.string().trim().max(2000).optional(),
  brand: z.string().trim().max(120).optional(),
  objective: z.string().trim().max(500).optional(),
  status: z.enum(CAMPAIGN_STATUSES).optional(),
  startsAt: optionalDate,
  endsAt: optionalDate,
  targetPlatforms: platforms.optional(),
  approvalPolicy: z.enum(CAMPAIGN_APPROVAL_POLICIES).optional(),
  maxPostsPerDay: z.number().int().min(1).max(500).nullable().optional(),
  visualGuidelines: z.string().trim().max(2000).optional(),
  captionGuidelines: z.string().trim().max(2000).optional(),
});

export const SetCampaignCreatorsRequestSchema = z.object({ creatorIds: z.array(z.string().min(1)).max(500) });

export const CreateComplianceExceptionRequestSchema = z.object({
  campaignId: z.string().min(1),
  ruleId: z.string().min(1).nullable().default(null),
  clipId: z.string().min(1).nullable().default(null),
  reason: z.string().trim().min(3).max(500),
  expiresAt: optionalDate,
});

export const PreviewCampaignRulesRequestSchema = z.object({
  title: z.string().max(300).default(''),
  transcript: z.string().max(20_000).default(''),
  hashtags: z.array(z.string().max(60)).max(30).default([]),
  durationSec: z.number().min(0).max(3600).default(30),
  rules: z.array(CampaignRuleRequestSchema).min(1).max(50),
});
