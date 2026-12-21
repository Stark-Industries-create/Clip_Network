import { z } from 'zod';

/**
 * How clips are chosen from recordings, per workspace: target length and how much each quality of a
 * moment counts. With "AUTO" a rule-picked clip ends where its moment ends (about 8 to 55 seconds; see
 * naturalLength), while fixed and custom presets aim at the length chosen. Model-picked moments are 10 to 60 seconds; longer presets are filled by the rule-based
 * picker from the same transcript.
 */
export const DURATION_PRESETS = ['AUTO', '15', '30', '45', '60', '90', '120', 'CUSTOM'] as const;
export type DurationPreset = (typeof DURATION_PRESETS)[number];

export const DURATION_PRESET_LABELS: Record<DurationPreset, string> = {
  AUTO: 'Automatic (about 8–60 seconds, follows the moment)',
  15: 'About 15 seconds',
  30: 'About 30 seconds',
  45: 'About 45 seconds',
  60: 'About 1 minute',
  90: 'About 1½ minutes',
  120: 'About 2 minutes',
  CUSTOM: 'Custom range',
};

/** Shortest and longest clip the picker may make, in seconds. */
export const CLIP_LENGTH_FLOOR_SEC = 8;
export const CLIP_LENGTH_CEILING_SEC = 180;

/**
 * Why a clip pick was bad, offered after a thumbs down. Kept with the clip for people to review; never fed to the
 * picker automatically (unverified feedback must not retrain it).
 */
export const CLIP_DISLIKE_REASONS = {
  STARTS_LATE: 'Starts too late',
  ENDS_EARLY: 'Ends too early',
  TOO_LONG: 'Too long',
  NOT_INTERESTING: 'Not interesting',
  WRONG_WORDS: 'Captions are wrong',
  BAD_FRAMING: 'Bad framing',
  NOT_ASKED_FOR: 'Not what I asked for',
} as const;
export type ClipDislikeReason = keyof typeof CLIP_DISLIKE_REASONS;

/** Whether a value is one of the reasons. Pure. */
export function isClipDislikeReason(value: unknown): value is ClipDislikeReason {
  return typeof value === 'string' && Object.hasOwn(CLIP_DISLIKE_REASONS, value);
}

/** Every length the pickers use. AUTO reproduces the original hard-coded numbers. */
export interface ClipLengths {
  /** Shortest speech window considered. */
  minSec: number;
  /** Length a standalone remark aims for. */
  targetSec: number;
  /** Longest standalone remark. */
  maxSec: number;
  /** Length aimed for when an early question needs its answer. */
  questionTargetSec: number;
  /** Longest question-and-answer window. */
  questionMaxSec: number;
  /** Loud-moment (gameplay) windows. */
  actionMinSec: number;
  actionMaxSec: number;
  /** Range accepted from model picks and sentence snapping. */
  pickMinSec: number;
  pickMaxSec: number;
  /** Hard ceiling after padding a clip into the surrounding pauses. */
  padMaxSec: number;
  /**
   * Set only for the automatic preset. When present, a rule-picked clip ends where its moment ends (a
   * finished sentence followed by a real pause) instead of aiming at targetSec: a punchy line followed by a
   * long pause or a loud reaction may stop as early as shortestSec, and a story or answer that keeps going
   * may run to longestSec. Fixed and custom presets leave this out and keep aiming at their target.
   */
  naturalLength?: {
    shortestSec: number; longestSec: number;
    /**
     * A moment inside a story that stands alone (one topic segment between real boundaries) may grow to the whole
     * story, up to this long: a complete 110-second story is worth more than the 25 seconds before its payoff.
     */
    storySec?: number;
  };
}

export const AUTO_CLIP_LENGTHS: ClipLengths = {
  minSec: 12, targetSec: 22, maxSec: 30, questionTargetSec: 32, questionMaxSec: 45,
  actionMinSec: 12, actionMaxSec: 45, pickMinSec: 10, pickMaxSec: 60, padMaxSec: 60,
  naturalLength: { shortestSec: 8, longestSec: 55, storySec: 150 },
};

/** The longest clip these lengths allow: the story ceiling of the automatic preset, else the padded ceiling. */
export function longestClipSec(lengths: ClipLengths) {
  return Math.max(lengths.padMaxSec, lengths.naturalLength?.storySec ?? 0);
}

const clampLength = (sec: number) => Math.round(Math.min(CLIP_LENGTH_CEILING_SEC, Math.max(CLIP_LENGTH_FLOOR_SEC, sec)));

/** Lengths for a range: aim for the middle, never outside it. */
export function clipLengthsForRange(minSec: number, maxSec: number): ClipLengths {
  const min = clampLength(minSec);
  const max = Math.max(min + 2, clampLength(maxSec));
  const target = Math.round((min + max) / 2);
  return {
    minSec: min, targetSec: target, maxSec: max,
    questionTargetSec: Math.min(max, Math.round(target * 1.2)), questionMaxSec: max,
    actionMinSec: min, actionMaxSec: max, pickMinSec: min, pickMaxSec: max, padMaxSec: Math.min(CLIP_LENGTH_CEILING_SEC, max + 1),
  };
}

export function clipLengthsFor(profile: { durationPreset: string; customMinSec?: number | null; customMaxSec?: number | null } | null | undefined): ClipLengths {
  if (!profile || profile.durationPreset === 'AUTO') return AUTO_CLIP_LENGTHS;
  if (profile.durationPreset === 'CUSTOM') {
    return profile.customMinSec && profile.customMaxSec ? clipLengthsForRange(profile.customMinSec, profile.customMaxSec) : AUTO_CLIP_LENGTHS;
  }
  const preset = Number(profile.durationPreset);
  if (!Number.isFinite(preset)) return AUTO_CLIP_LENGTHS;
  // About the preset: roughly 30% shorter to 30% longer, so clips still end on a whole thought.
  return clipLengthsForRange(preset * 0.7, preset * 1.3);
}

/**
 * Qualities a moment is scored on (0-100 each). The model scores the model-scored ones; topic, campaign and
 * duration are computed. story, shareability, reaction and visual come from the discovery cascade
 * (docs/HIGHLIGHT_DISCOVERY_PLAN.md); a moment without them is ranked on the rest (missing ones do not count).
 */
export const SCORE_DIMENSIONS = [
  'hook', 'entertainment', 'information', 'emotion', 'context', 'audience', 'story', 'shareability', 'reaction', 'visual', 'topic', 'campaign', 'duration',
] as const;
export type ScoreDimension = (typeof SCORE_DIMENSIONS)[number];
export const MODEL_SCORED_DIMENSIONS = ['hook', 'entertainment', 'information', 'emotion', 'context', 'audience', 'story', 'shareability', 'reaction', 'visual'] as const;

export const SCORE_DIMENSION_LABELS: Record<ScoreDimension, { label: string; help: string }> = {
  hook: { label: 'Strong opening', help: 'The first seconds make people stay.' },
  entertainment: { label: 'Entertaining', help: 'Funny, exciting or dramatic.' },
  information: { label: 'Useful', help: 'Teaches something or shares a fact.' },
  emotion: { label: 'Emotional', help: 'A strong reaction or feeling.' },
  context: { label: 'Makes sense alone', help: 'Understandable without the rest of the recording.' },
  audience: { label: 'Fits the audience', help: 'Suits the creator\'s usual viewers.' },
  story: { label: 'Complete story', help: 'Has a setup and a payoff; it ends satisfyingly.' },
  shareability: { label: 'Shareable', help: 'Something people would send to a friend.' },
  reaction: { label: 'Audience reaction', help: 'Laughter, cheering, chat or replays show people reacted.' },
  visual: { label: 'Visual', help: 'Worth watching, not only hearing.' },
  topic: { label: 'On topic', help: 'Mentions the creator\'s required topics.' },
  campaign: { label: 'Campaign fit', help: 'Mentions what active campaigns ask for.' },
  duration: { label: 'Right length', help: 'Close to the length you chose.' },
};

export type ScoreWeights = Record<ScoreDimension, number>;

/** A stronger opening counts most; every other quality counts. */
export const DEFAULT_SCORE_WEIGHTS: ScoreWeights = {
  hook: 3, entertainment: 2, information: 2, emotion: 2, context: 2, audience: 1, story: 3, shareability: 2, reaction: 2, visual: 1,
  topic: 1, campaign: 1, duration: 1,
};

/** Weighted average of the scores that are present (0-100). Missing dimensions do not count. */
export function weightedScore(scores: Partial<Record<ScoreDimension, number>>, weights: ScoreWeights) {
  let total = 0;
  let weight = 0;
  for (const dimension of SCORE_DIMENSIONS) {
    const value = scores[dimension];
    if (typeof value !== 'number' || !Number.isFinite(value)) continue;
    total += value * weights[dimension];
    weight += weights[dimension];
  }
  return weight ? Math.round((total / weight) * 10) / 10 : 0;
}

/**
 * 100 at the target length, falling to 0 at the edges of the allowed range. With the automatic preset the
 * length follows the moment, so every length from the shortest natural clip to the padded ceiling scores 100
 * and only lengths outside that range lose points.
 */
export function durationFitScore(durationSec: number, lengths: ClipLengths) {
  if (lengths.naturalLength) {
    const shortest = lengths.naturalLength.shortestSec;
    if (durationSec < shortest) return Math.max(0, Math.round((durationSec / shortest) * 100));
    const longest = longestClipSec(lengths);
    if (durationSec > longest) return Math.max(0, Math.round(100 - ((durationSec - longest) / longest) * 100));
    return 100;
  }
  const span = durationSec <= lengths.targetSec ? lengths.targetSec - lengths.pickMinSec : lengths.pickMaxSec - lengths.targetSec;
  if (span <= 0) return 100;
  return Math.max(0, Math.round(100 - (Math.abs(durationSec - lengths.targetSec) / span) * 100));
}

export const HIGHLIGHT_CATEGORIES = [
  'FUNNY', 'REACTION', 'INSIGHT', 'STORY', 'HOT_TAKE', 'EMOTIONAL', 'TUTORIAL', 'GAMEPLAY', 'ANNOUNCEMENT', 'OTHER',
] as const;
export type HighlightCategory = (typeof HIGHLIGHT_CATEGORIES)[number];
export const HIGHLIGHT_CATEGORY_LABELS: Record<HighlightCategory, string> = {
  FUNNY: 'Funny moment', REACTION: 'Big reaction', INSIGHT: 'Insight', STORY: 'Story', HOT_TAKE: 'Hot take',
  EMOTIONAL: 'Emotional', TUTORIAL: 'How-to', GAMEPLAY: 'Gameplay', ANNOUNCEMENT: 'Announcement', OTHER: 'Other',
};

const weight = z.number().int().min(0).max(5);
export const UpdateScoringProfileRequestSchema = z.object({
  durationPreset: z.enum(DURATION_PRESETS),
  customMinSec: z.number().int().min(CLIP_LENGTH_FLOOR_SEC).max(CLIP_LENGTH_CEILING_SEC).nullable().optional(),
  customMaxSec: z.number().int().min(CLIP_LENGTH_FLOOR_SEC).max(CLIP_LENGTH_CEILING_SEC).nullable().optional(),
  /** Null resets to the defaults. */
  weights: z.object(Object.fromEntries(SCORE_DIMENSIONS.map((d) => [d, weight])) as Record<ScoreDimension, typeof weight>).strict().nullable().optional(),
}).strict()
  .refine((p) => p.durationPreset !== 'CUSTOM' || (p.customMinSec && p.customMaxSec), 'Set the shortest and longest length for a custom range.')
  .refine((p) => p.durationPreset !== 'CUSTOM' || !p.customMinSec || !p.customMaxSec || p.customMaxSec - p.customMinSec >= 5,
    'The longest length must be at least 5 seconds more than the shortest.')
  .refine((p) => !p.weights || Object.values(p.weights).some((w) => w > 0), 'At least one quality must count.');

/**
 * Shown on a YouTube video while YouTube refuses this server's downloads (a bot check). The web shows an upload
 * link next to it: an uploaded file never depends on YouTube letting the server in.
 */
export const YOUTUBE_BLOCKED_REASON =
  'YouTube is not letting us download this video right now. We keep trying. To clip it now, upload the video file instead (creators can download their own videos from YouTube Studio).';

/** Whether a recording's error is the YouTube block above. */
export function isYouTubeBlockedReason(reason: string | null | undefined) {
  return reason === YOUTUBE_BLOCKED_REASON;
}

/** The first this many seconds of a recording are clipped densely; the rest of a long broadcast more sparsely. */
const DENSE_CLIP_SEC = 30 * 60;

/**
 * Clip slots for this many seconds analysed: one per 3 minutes for the first 30 minutes, then one per 10 minutes.
 * A 15-minute video full of stories has five or six that stand alone (one per 10 minutes gave it two, and left
 * every other story unclipped); a 5-hour broadcast still gets about 37, not 100. A ceiling, never a quota: weak
 * and repeated moments are dropped. Pure.
 */
export function clipSlots(analysedSec: number) {
  const dense = Math.min(analysedSec, DENSE_CLIP_SEC);
  const sparse = Math.max(0, analysedSec - DENSE_CLIP_SEC);
  return Math.max(1, Math.ceil(dense / 180) + Math.ceil(sparse / 600));
}

/**
 * The most clips one run over this many seconds makes, and what sets that number: the recording's length
 * (clipSlots), the plan's clips per recording (perRun, null when uncapped) or the clips left this month. Every clip
 * made counts toward the monthly clips; moments past the plan's or the month's cap are kept to clip later. Pure.
 */
export function clipsForRun(lengthSec: number, perRun: number | null, clipsLeft: number): { most: number; setBy: 'LENGTH' | 'PLAN' | 'MONTH' } {
  const byLength = clipSlots(lengthSec);
  const byPlan = perRun ?? Infinity;
  const most = Math.max(0, Math.min(byLength, byPlan, clipsLeft));
  return { most, setBy: most === byLength ? 'LENGTH' : most === byPlan ? 'PLAN' : 'MONTH' };
}

/** Spoken languages offered when starting a run or setting up a creator (whisper codes; "auto" detects it). */
export const SPOKEN_LANGUAGE_CHOICES: readonly { code: string; label: string }[] = [
  { code: 'auto', label: 'Detect automatically' },
  { code: 'en', label: 'English' },
  { code: 'hi', label: 'Hindi (हिन्दी)' },
  { code: 'ne', label: 'Nepali (नेपाली)' },
  { code: 'es', label: 'Spanish (Español)' },
  { code: 'pt', label: 'Portuguese (Português)' },
  { code: 'fr', label: 'French (Français)' },
  { code: 'de', label: 'German (Deutsch)' },
  // Code-switched speech: each stretch of speech is recognised in whichever of the two it is in.
  { code: 'ne+en', label: 'Nepali with English' },
  { code: 'hi+en', label: 'Hindi with English' },
  { code: 'pt+en', label: 'Portuguese with English' },
  { code: 'es+en', label: 'Spanish with English' },
];

/**
 * A spoken-language setting as its languages, main one first: 'ne+en' is Nepali with English mixed in, 'pt' is
 * Portuguese alone. 'auto' and malformed values give an empty list (detect it). At most three languages. Pure.
 */
export function spokenLanguageList(code: string | null | undefined): string[] {
  if (typeof code !== 'string' || !/^[a-z]{2,3}(\+[a-z]{2,3}){0,2}$/.test(code)) return [];
  return [...new Set(code.split('+'))];
}

/** The language a recording is analysed and captioned in: the one picked for its run, else the creator's. Pure. */
export function recordingLanguage(picked: string | null | undefined, creatorLanguage: string | null | undefined) {
  return picked || creatorLanguage || 'auto';
}
