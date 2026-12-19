import { speechTitle } from '../editing/clip-titles.js';
import { contentWords } from './topic-segments.js';

/**
 * Series planner: from the moments picked in one long recording (a podcast, a Twitch VOD), group the ones
 * that continue the same story or topic into a numbered series. Each part keeps its own moment; the series
 * gives them an order (Part 1, 2, 3), a shared title, and a line at the end of every part but the last that
 * points to the next one. Parts post in that order, spaced apart (see seriesPartWait).
 *
 * Moments are linked by what is said in them (shared content words, as in topic-segments.ts), by the topics
 * the creative signals found, and by their category, and only when they sit close enough together in the
 * recording to be the same conversation. Cheap and deterministic: no model call.
 */

export interface SeriesMoment {
  id: string;
  startSec: number;
  endSec: number;
  transcript: string;
  /** Highlight category: FUNNY, STORY, INSIGHT, ... */
  category?: string | null;
  /** Topics from the creative signals, if any. */
  topics?: readonly string[];
  /** The moment's current title, used for the series title when it is a real line. */
  title?: string | null;
}

export interface SeriesOptions {
  /** Fewest parts that make a series. */
  minParts?: number;
  /** Most parts in one series; a longer story starts a new series. */
  maxParts?: number;
  /** Largest gap between the end of one part and the start of the next. */
  maxGapSec?: number;
  /** Lowest link score (0-1) for two moments to be parts of one series. */
  minLinkScore?: number;
}

/** Why a viewer would watch the next part when this one ends. */
export type EndingHook = 'QUESTION' | 'TURN' | 'UNFINISHED' | 'TEASER';

export interface PlannedPart {
  momentId: string;
  part: number;
  title: string;
  ending: EndingHook;
  /** The line that points to the next part; null for the last part. */
  teaser: string | null;
}

export interface PlannedSeries {
  title: string;
  /** Mean link score between consecutive parts. */
  strength: number;
  parts: PlannedPart[];
}

const DEFAULTS: Required<SeriesOptions> = { minParts: 2, maxParts: 5, maxGapSec: 15 * 60, minLinkScore: 0.2 };
const MAX_TITLE = 100;

/** Categories that carry a thread from one moment to the next. Pure reactions and gameplay rarely do. */
const NARRATIVE = new Set(['STORY', 'INSIGHT', 'HOT_TAKE', 'EMOTIONAL', 'TUTORIAL', 'ANNOUNCEMENT']);

function counts(words: readonly string[]) {
  const map = new Map<string, number>();
  for (const w of words) map.set(w, (map.get(w) ?? 0) + 1);
  return map;
}

function cosine(a: ReadonlyMap<string, number>, b: ReadonlyMap<string, number>) {
  let dot = 0, na = 0, nb = 0;
  for (const [w, x] of a) { na += x * x; const y = b.get(w); if (y) dot += x * y; }
  for (const y of b.values()) nb += y * y;
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}

function jaccard(a: readonly string[], b: readonly string[]) {
  const left = new Set(a.map((t) => t.toLowerCase()));
  const right = new Set(b.map((t) => t.toLowerCase()));
  if (!left.size || !right.size) return 0;
  let shared = 0;
  for (const t of left) if (right.has(t)) shared++;
  return shared / (left.size + right.size - shared);
}

/**
 * How strongly `next` continues `previous` (0-1). Zero when they overlap (the same footage twice), when
 * `next` comes first, or when the gap between them is longer than `maxGapSec`.
 */
export function linkScore(previous: SeriesMoment, next: SeriesMoment, maxGapSec = DEFAULTS.maxGapSec) {
  const gap = next.startSec - previous.endSec;
  if (gap < 0 || gap > maxGapSec) return 0;
  const words = cosine(counts(contentWords(previous.transcript)), counts(contentWords(next.transcript)));
  const topics = jaccard(previous.topics ?? [], next.topics ?? []);
  // Category alone never links two moments: it only adds to words or topics they already share.
  if (!words && !topics) return 0;
  const sameKind = previous.category && previous.category === next.category && previous.category !== 'OTHER' ? 0.05 : 0;
  const narrative = NARRATIVE.has(previous.category ?? '') && NARRATIVE.has(next.category ?? '') ? 0.05 : 0;
  // Moments right after each other are more likely the same conversation than ones fifteen minutes apart.
  const nearness = 1 - 0.3 * (gap / Math.max(1, maxGapSec));
  return Math.min(1, (words + 0.5 * topics + sameKind + narrative) * nearness);
}

const TURN_WORDS = /\b(but|until|then|suddenly|turns out|guess what|wait|here'?s the thing|the crazy part|that'?s when|plot twist|you won'?t believe|what happened next|and so)\b/i;

/** The last sentence of a transcript, without caption marks. */
function lastSentence(transcript: string) {
  const clean = transcript.replace(/>>+/g, ' ').replace(/\[[^\]]*\]/g, ' ').replace(/\s+/g, ' ').trim();
  const sentences = clean.split(/(?<=[.!?…])\s+/).filter(Boolean);
  return sentences[sentences.length - 1] ?? '';
}

/**
 * Why the next part is worth watching when this one ends: a question left open, a turn in the story
 * ("but then..."), a sentence cut off, or, when the part ends cleanly, the teaser line alone.
 */
export function endingHook(transcript: string): EndingHook {
  const last = lastSentence(transcript);
  if (!last) return 'TEASER';
  if (/\?["')\]]*$/.test(last)) return 'QUESTION';
  if (TURN_WORDS.test(last.split(/\s+/).slice(-8).join(' '))) return 'TURN';
  if (!/[.!…]["')\]]*$/.test(last)) return 'UNFINISHED';
  return 'TEASER';
}

/** A title without a part number another planner or the duplicate-title rule added. */
function withoutPart(title: string) {
  return title.replace(/\s*\([Pp]art \d+(?: of \d+)?\)$/, '').trim();
}

/** "<title> (Part N)", the title shortened on a word boundary so the whole stays within 100 characters. */
export function partTitle(seriesTitle: string, part: number) {
  const suffix = ` (Part ${part})`;
  let base = withoutPart(seriesTitle.replace(/\s+/g, ' ').trim()) || 'Series';
  if (base.length > MAX_TITLE - suffix.length) {
    base = `${base.slice(0, MAX_TITLE - suffix.length - 1).replace(/\s+\S*$/, '').replace(/[,;:\s]+$/, '')}…`;
  }
  return `${base}${suffix}`;
}

/** The series title: the first part's own line when it has one, else the best line said in it. */
function seriesTitleOf(first: SeriesMoment) {
  const own = first.title ? withoutPart(first.title) : '';
  return own || speechTitle(first.transcript) || 'Series';
}

/** "Part 2 is next: <what it is about>", within 100 characters. */
export function teaserLine(nextPart: number, next: SeriesMoment) {
  const lead = `Part ${nextPart} is next`;
  const about = speechTitle(next.transcript);
  if (!about) return `${lead}.`;
  const room = MAX_TITLE - lead.length - 2;
  const text = about.length > room ? `${about.slice(0, room - 1).replace(/\s+\S*$/, '')}…` : about;
  return `${lead}: ${text}`;
}

/**
 * Group moments into numbered series. Moments are walked in recording order; each one continues the
 * series whose latest part it links to most strongly (above `minLinkScore`), or starts a new one. Series
 * shorter than `minParts` are dropped, so their moments stay single clips. Each moment is in at most one
 * series. Series come back in the order they start in the recording.
 */
export function planSeries(moments: readonly SeriesMoment[], options: SeriesOptions = {}): PlannedSeries[] {
  const { minParts, maxParts, maxGapSec, minLinkScore } = { ...DEFAULTS, ...options };
  const ordered = [...moments].sort((a, b) => a.startSec - b.startSec || a.endSec - b.endSec);
  const chains: { parts: SeriesMoment[]; links: number[] }[] = [];
  for (const moment of ordered) {
    let best: { chain: (typeof chains)[number]; score: number } | null = null;
    for (const chain of chains) {
      if (chain.parts.length >= maxParts) continue;
      const score = linkScore(chain.parts[chain.parts.length - 1]!, moment, maxGapSec);
      if (score >= minLinkScore && (!best || score > best.score)) best = { chain, score };
    }
    if (best) { best.chain.parts.push(moment); best.chain.links.push(best.score); }
    else chains.push({ parts: [moment], links: [] });
  }
  return chains.filter((chain) => chain.parts.length >= Math.max(2, minParts)).map((chain) => {
    const title = seriesTitleOf(chain.parts[0]!);
    return {
      title,
      strength: chain.links.reduce((s, x) => s + x, 0) / chain.links.length,
      parts: chain.parts.map((moment, i) => {
        const next = chain.parts[i + 1];
        return {
          momentId: moment.id, part: i + 1, title: partTitle(title, i + 1),
          ending: next ? endingHook(moment.transcript) : 'TEASER',
          teaser: next ? teaserLine(i + 2, next) : null,
        };
      }),
    };
  });
}

/** Hours between parts of a series on one account: SERIES_PART_SPACING_HOURS, 24 by default. */
export function seriesSpacingMs(env: NodeJS.ProcessEnv = process.env) {
  const raw = env['SERIES_PART_SPACING_HOURS']?.trim();
  const hours = raw ? Number(raw) : NaN;
  return (Number.isFinite(hours) && hours >= 0 ? hours : 24) * 3_600_000;
}

/** Whether Autopilot plans series for the clips it makes: SERIES_AUTOPILOT=true. Off by default. */
export function seriesAutopilotEnabled(env: NodeJS.ProcessEnv = process.env) {
  return /^(1|true|yes|on)$/i.test(env['SERIES_AUTOPILOT']?.trim() ?? '');
}

/** The previous part's post to the same account, as far as ordering needs it. */
export interface PreviousPartPost {
  status: string;
  publishedAt: Date | null;
  scheduledFor: Date | null;
}

const LIVE = new Set(['PUBLISHED_LIVE', 'PUBLISHED_SANDBOX', 'SUBMITTED']);
const PENDING = new Set(['AWAITING_APPROVAL', 'SCHEDULED', 'PUBLISHING']);

/**
 * When a part may post, given the previous part's post to the same account: null when it may post now,
 * else the earliest time. A part never goes out before the previous part, and waits `spacingMs` after it.
 * A previous part that will not post (failed, cancelled, blocked) or has no post there holds nothing back,
 * so one missing part never stops the rest of the series for good.
 */
export function seriesPartWait(previous: PreviousPartPost | null, now: Date, spacingMs: number): Date | null {
  if (!previous) return null;
  if (LIVE.has(previous.status)) {
    // A post the platform holds until its scheduled time goes live then, not when it was uploaded.
    const times = [previous.publishedAt, previous.scheduledFor].filter((t): t is Date => Boolean(t)).map((t) => t.getTime());
    const liveAt = times.length ? Math.max(...times) : now.getTime();
    const at = liveAt + spacingMs;
    return at > now.getTime() ? new Date(at) : null;
  }
  if (PENDING.has(previous.status)) {
    const base = previous.scheduledFor && previous.scheduledFor.getTime() > now.getTime() ? previous.scheduledFor.getTime() : now.getTime();
    // Checked again then; if the previous part still has not posted, it waits again.
    return new Date(base + Math.max(spacingMs, 15 * 60_000));
  }
  return null;
}
