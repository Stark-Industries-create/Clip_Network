import type { EditCheck } from './edit-timeline.js';
import { LOUDNESS_TARGET_LUFS, LOUDNESS_TOLERANCE_LU, MIN_MUSIC_GAP_LU } from './render-review.js';

/**
 * Viral potential: an advisory 0-100 estimate of how well a finished clip is set up to hold and spread, explained
 * factor by factor. It never invents a measurement: a factor with nothing behind it is reported as missing and the
 * total is taken over the factors that were measured or estimated, with that coverage shown next to it. It predicts
 * nothing about real reach, and its weights and limits are starting points to calibrate against published clips.
 */

export type ViralFactorId =
  | 'HOOK' | 'RETENTION' | 'STORY' | 'EMOTION' | 'SHAREABILITY' | 'VISUAL' | 'PACING' | 'CAPTIONS' | 'SOUND' | 'PAYOFF' | 'REPLAY';

/** Where a factor's number came from: the clip's own measurements, the moment analysis, or nothing yet. */
export type ViralFactorSource = 'MEASURED' | 'ESTIMATED' | 'MISSING';

export interface ViralFactor {
  id: ViralFactorId;
  weight: number;
  /** 0-100, or null when nothing measured it. */
  score: number | null;
  source: ViralFactorSource;
  /** What the number rests on, or why it is missing. */
  evidence: string;
}

export interface ViralWeakness {
  factor: ViralFactorId;
  /** Finished-clip seconds where it applies, when it is one place. */
  atSec?: number | undefined;
  detail: string;
}

export type ViralTier = 'EXCEPTIONAL' | 'STRONG' | 'PROMISING' | 'WEAK' | 'LOW';

export interface ViralScore {
  /** Weighted over the factors present; null when too little is known to give one. */
  total: number | null;
  tier: ViralTier | null;
  /** Share of the weight (0-100) that has a number behind it. */
  coverage: number;
  confidence: 'LOW' | 'MEDIUM' | 'HIGH';
  factors: ViralFactor[];
  weaknesses: ViralWeakness[];
}

/** The starting weights (they add up to 100). */
export const VIRAL_WEIGHTS: Record<ViralFactorId, number> = {
  HOOK: 15, RETENTION: 20, STORY: 12, EMOTION: 10, SHAREABILITY: 10, VISUAL: 8, PACING: 7, CAPTIONS: 5, SOUND: 5, PAYOFF: 5, REPLAY: 3,
};

/** Below this coverage the factors present say too little for a total. */
export const MIN_VIRAL_COVERAGE = 50;
/** A factor scoring under this is listed as a weakness. */
const WEAK_FACTOR = 60;

export interface ViralScoreInput {
  durationSec: number;
  /** The moment analysis's scores (0-100 by quality: hook, story, context, emotion, reaction, shareability), if any. */
  moment: Readonly<Record<string, number>> | null;
  /** The edit checks of the current render (reviewEdit), or null when none were stored. */
  checks: readonly EditCheck[] | null;
  /** Words spoken in the clip, for the speaking pace; null when unknown. */
  wordCount: number | null;
  /** From published posts, when the platforms reported them: average share watched and share still there at 3 s. */
  published?: { avgViewPct: number | null; hookHoldPct: number | null } | null;
}

const clamp = (value: number) => Math.max(0, Math.min(100, Math.round(value)));
/** 100 at or under `good`, falling in a straight line to 0 at `bad`. */
const falling = (value: number, good: number, bad: number) => clamp(100 * (bad - value) / (bad - good));
const one = (value: number) => (Math.round(value * 10) / 10).toFixed(1);

function momentScore(moment: ViralScoreInput['moment'], keys: readonly string[], pick: 'MAX' | 'MEAN') {
  const values = keys.map((key) => moment?.[key]).filter((value): value is number => typeof value === 'number' && Number.isFinite(value));
  if (!values.length) return null;
  return clamp(pick === 'MAX' ? Math.max(...values) : values.reduce((sum, value) => sum + value, 0) / values.length);
}

const missing = (id: ViralFactorId, evidence: string): ViralFactor => ({ id, weight: VIRAL_WEIGHTS[id], score: null, source: 'MISSING', evidence });
const factor = (id: ViralFactorId, score: number, source: ViralFactorSource, evidence: string): ViralFactor => ({ id, weight: VIRAL_WEIGHTS[id], score, source, evidence });

export function viralTier(total: number): ViralTier {
  return total >= 90 ? 'EXCEPTIONAL' : total >= 80 ? 'STRONG' : total >= 70 ? 'PROMISING' : total >= 60 ? 'WEAK' : 'LOW';
}

export function scoreViralPotential(input: ViralScoreInput): ViralScore {
  const check = (id: EditCheck['id']) => input.checks?.find((c) => c.id === id && typeof c.value === 'number');
  const factors: ViralFactor[] = [];
  const weaknesses: ViralWeakness[] = [];

  // Hook: how soon the first word lands, with the analysis's read of the opening line.
  const hookCheck = check('HOOK');
  const hookMoment = momentScore(input.moment, ['hook'], 'MEAN');
  const firstWord = hookCheck ? falling(hookCheck.value!, 0.3, 3) : null;
  if (firstWord !== null && hookMoment !== null) {
    factors.push(factor('HOOK', clamp(0.6 * hookMoment + 0.4 * firstWord), 'MEASURED', `First word at ${one(hookCheck!.value!)} s; opening line rated ${hookMoment}.`));
  } else if (firstWord !== null) {
    factors.push(factor('HOOK', firstWord, 'MEASURED', `First word at ${one(hookCheck!.value!)} s.`));
  } else if (hookMoment !== null) {
    factors.push(factor('HOOK', hookMoment, 'ESTIMATED', `Opening line rated ${hookMoment} by the moment analysis.`));
  } else factors.push(missing('HOOK', 'No timed words or opening rating.'));

  // Retention: only real viewing data counts; there is no prediction model behind this yet.
  const published = input.published;
  if (published && (published.avgViewPct !== null || published.hookHoldPct !== null)) {
    const parts = [published.avgViewPct, published.hookHoldPct].filter((value): value is number => value !== null);
    const said = [published.avgViewPct !== null ? `${Math.round(published.avgViewPct)}% watched on average` : null,
      published.hookHoldPct !== null ? `${Math.round(published.hookHoldPct)}% still there at 3 s` : null].filter(Boolean).join(', ');
    factors.push(factor('RETENTION', clamp(parts.reduce((sum, value) => sum + value, 0) / parts.length), 'MEASURED', `From published posts: ${said}.`));
  } else factors.push(missing('RETENTION', 'Known once the clip is posted and the platform reports how long people watched.'));

  const story = momentScore(input.moment, ['story', 'context'], 'MEAN');
  factors.push(story === null ? missing('STORY', 'No story or context rating from the moment analysis.')
    : factor('STORY', story, 'ESTIMATED', `Setup, payoff and sense on its own rated ${story} by the moment analysis.`));
  const emotion = momentScore(input.moment, ['emotion', 'reaction'], 'MAX');
  factors.push(emotion === null ? missing('EMOTION', 'No emotion or reaction rating from the moment analysis.')
    : factor('EMOTION', emotion, 'ESTIMATED', `Feeling and audience reaction rated ${emotion} by the moment analysis.`));
  const share = momentScore(input.moment, ['shareability'], 'MEAN');
  factors.push(share === null ? missing('SHAREABILITY', 'No shareability rating from the moment analysis.')
    : factor('SHAREABILITY', share, 'ESTIMATED', `Rated ${share} for being worth sending to a friend.`));

  // Visual editing: how much of the clip fills the frame, and the longest stretch without a picture change.
  const framing = check('FRAMING');
  const still = check('VISUAL_CHANGE');
  if (framing && still && input.durationSec > 0) {
    // Gameplay keeps its whole picture on purpose, so its wide picture is not held against it.
    const wideShare = framing.ok ? 0 : Math.min(1, framing.value! / input.durationSec);
    // Black or frozen picture in the finished file costs the most: nothing on screen moves.
    const dead = check('DEAD_PICTURE');
    const score = clamp(0.5 * (100 * (1 - 0.6 * wideShare)) + 0.5 * falling(still.value!, 3, 12) - (dead && !dead.ok ? 25 : 0));
    if (dead && !dead.ok) weaknesses.push({ factor: 'VISUAL', atSec: dead.atSec, detail: dead.detail });
    factors.push(factor('VISUAL', score, 'MEASURED',
      `${Math.round(wideShare * 100)}% of the clip is a wide picture between bands; longest shot ${one(still.value!)} s.`));
    if (still.value! > 6) weaknesses.push({ factor: 'VISUAL', atSec: still.atSec, detail: `The picture stays the same for ${one(still.value!)} s.` });
    if (wideShare > 0.4) weaknesses.push({ factor: 'VISUAL', detail: `${Math.round(wideShare * 100)}% of the clip is a wide picture between blurred bands.` });
  } else factors.push(missing('VISUAL', 'No framing or shot measurements stored for this render.'));

  // Pacing: speaking rate (about 2.3-3.8 words a second holds attention) and the longest unchanged shot.
  if (input.wordCount !== null && input.wordCount > 0 && input.durationSec > 0) {
    const rate = input.wordCount / input.durationSec;
    const rateScore = rate < 2.3 ? falling(2.3 - rate, 0, 1.5) : rate > 3.8 ? falling(rate - 3.8, 0, 1.5) : 100;
    const score = still ? clamp(0.6 * rateScore + 0.4 * falling(still.value!, 3, 12)) : rateScore;
    factors.push(factor('PACING', score, 'MEASURED', `${one(rate)} words a second${still ? `; longest shot ${one(still.value!)} s` : ''}.`));
    if (rate < 1.8) weaknesses.push({ factor: 'PACING', detail: `Only ${one(rate)} words a second: long quiet stretches lose viewers.` });
  } else factors.push(missing('PACING', 'No word count for the speaking pace.'));

  const captions = check('CAPTION_PACE');
  if (captions) {
    const words = captions.value!;
    // Captions under the player's own title or top bar are partly hidden on the phone.
    const safe = check('SAFE_ZONE');
    const covered = safe && !safe.ok;
    const score = clamp((words <= 4 ? 100 : words <= 6 ? 80 : 80 - (words - 6) * 12) - (covered ? 30 : 0));
    factors.push(factor('CAPTIONS', score, 'MEASURED',
      `Up to ${words} words on screen at once${covered ? `; partly under the Shorts title for ${one(safe.value!)} s` : safe ? '; clear of the Shorts title' : ''}.`));
    if (covered) weaknesses.push({ factor: 'CAPTIONS', atSec: safe.atSec, detail: safe.detail });
  } else factors.push(missing('CAPTIONS', 'No caption measurements stored for this render.'));

  // Sound is measured on the finished file (reviewFinishedRender): distance from about -14 LUFS, and peaks that
  // distort; with music, how far the bed sits under the voice (reviewMusicLevel). Without music there is no balance
  // to judge, so the level alone counts.
  const loudness = check('LOUDNESS');
  const music = check('MUSIC_LEVEL');
  if (loudness) {
    const off = Math.max(0, Math.abs(loudness.value! - LOUDNESS_TARGET_LUFS) - 1);
    const level = clamp(100 - off * 15);
    const inRange = Math.abs(loudness.value! - LOUDNESS_TARGET_LUFS) <= LOUDNESS_TOLERANCE_LU;
    const levelScore = !loudness.ok && inRange ? Math.min(level, 60) : level;
    // Each dB the music is closer than the minimum gap costs 12 points.
    const balance = music ? clamp(100 - Math.max(0, MIN_MUSIC_GAP_LU - music.value!) * 12) : null;
    const score = balance === null ? levelScore : Math.min(levelScore, balance);
    const mix = music ? `; music ${one(music.value!)} dB under the voice` : '; no music bed';
    factors.push(factor('SOUND', score, 'MEASURED', `${one(loudness.value!)} LUFS${!loudness.ok && inRange ? ', with peaks that may distort' : ''}${mix}.`));
    if (!loudness.ok) weaknesses.push({ factor: 'SOUND', detail: loudness.detail });
    if (music && !music.ok) weaknesses.push({ factor: 'SOUND', detail: music.detail });
  } else factors.push(missing('SOUND', 'Loudness is measured on the finished clip; this render has no measurement.'));

  const ending = check('ENDING');
  if (ending) {
    factors.push(factor('PAYOFF', falling(ending.value!, 1.5, 6), 'MEASURED', `Ends ${one(ending.value!)} s after the last word.`));
    if (!ending.ok) weaknesses.push({ factor: 'PAYOFF', atSec: ending.atSec, detail: `Runs ${one(ending.value!)} s past the last word.` });
  } else factors.push(missing('PAYOFF', 'No timed last word to judge the ending.'));

  // Replay: quiet on both sides of the loop point (after the last word plus before the first) is a pause each time
  // the clip starts again. Whether the last line leads back into the first one is not judged, so it is an estimate.
  if (ending && hookCheck) {
    const seam = ending.value! + hookCheck.value!;
    factors.push(factor('REPLAY', falling(seam, 0.6, 3.5), 'ESTIMATED', `${one(seam)} s of quiet where the end loops back to the start.`));
  } else factors.push(missing('REPLAY', 'Needs the timed first and last words to judge the loop.'));

  if (hookCheck && !hookCheck.ok) weaknesses.unshift({ factor: 'HOOK', atSec: 0, detail: `The first word only lands at ${one(hookCheck.value!)} s.` });
  for (const item of factors) {
    if (item.score !== null && item.score < WEAK_FACTOR && !weaknesses.some((weak) => weak.factor === item.id)) {
      weaknesses.push({ factor: item.id, detail: item.evidence });
    }
  }

  const present = factors.filter((item) => item.score !== null);
  const coverage = present.reduce((sum, item) => sum + item.weight, 0);
  const total = coverage >= MIN_VIRAL_COVERAGE
    ? clamp(present.reduce((sum, item) => sum + item.weight * item.score!, 0) / coverage) : null;
  const measured = present.filter((item) => item.source === 'MEASURED').reduce((sum, item) => sum + item.weight, 0);
  const confidence = coverage >= 85 && measured >= 50 ? 'HIGH' : coverage >= 60 ? 'MEDIUM' : 'LOW';
  return { total, tier: total === null ? null : viralTier(total), coverage, confidence, factors, weaknesses };
}
