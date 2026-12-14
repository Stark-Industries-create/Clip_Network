/**
 * Ranked title and hashtag choices for one clip, scored 0-100 like its moment so a person can compare them at a
 * glance. The first of each is what automatic captions use, so picking nothing keeps the top-rated choice.
 */
import { renderCaptionTemplate } from '@clip-network/shared';
import { validatePostForPlatform } from '../../integrations/publishing.js';
import { HOOK_PATTERNS, stableIndex, titleCovers, trendHashtag, trendLabel } from './trend-caption.js';
import type { ScoredTrendTerm, TrendKind } from './trend-scoring.js';

export type TrendSource = { query: string; kind: TrendKind; value: number };
export type TitleOption = { text: string; score: number; trend: TrendSource | null };
export type HashtagOption = { tag: string; score: number; trend: TrendSource };

/** At most this many of each, so the choice stays quick to scan. */
export const MAX_TITLE_OPTIONS = 4;
export const MAX_HASHTAG_OPTIONS = 7;
/** How many trend hashtags are picked when nobody has chosen. */
export const DEFAULT_HASHTAGS = 3;
/** The clip's own title with no trend in it: a fair choice, but below any trend that fits. */
const PLAIN_TITLE_SCORE = 30;

/** A trend score (about 0.3 to 5) on the 0-100 scale moments use. Rounded; never 0 or 100. */
export function trendScore100(raw: number): number {
  return Math.min(99, Math.max(1, Math.round(100 * (1 - Math.exp(-Math.max(0, raw) / 2)))));
}

const source = (term: ScoredTrendTerm): TrendSource => ({ query: term.query, kind: term.kind, value: term.value });

/** Title choices best first: the clip title with each fitting trend (as captions write it), then the title alone. */
export function titleOptions(params: { title: string; terms: readonly ScoredTrendTerm[]; creatorName: string; seed: string }): TitleOption[] {
  const pattern = HOOK_PATTERNS[stableIndex(`${params.seed}:hook`, HOOK_PATTERNS.length)]!;
  const options: TitleOption[] = [];
  const seen = new Set<string>([params.title]);
  for (const term of params.terms) {
    if (options.length >= MAX_TITLE_OPTIONS - 1) break;
    if (titleCovers(params.title, term)) continue;
    const text = pattern(trendLabel(term.query, params.creatorName), params.title);
    if (seen.has(text)) continue;
    seen.add(text);
    options.push({ text, score: trendScore100(term.score), trend: source(term) });
  }
  options.push({ text: params.title, score: PLAIN_TITLE_SCORE, trend: null });
  return options.sort((a, b) => b.score - a.score);
}

/** Hashtag choices best first, one per trend, without the creator's own tags (those always stay on). */
export function hashtagOptions(terms: readonly ScoredTrendTerm[], ownTags: readonly string[]): HashtagOption[] {
  const taken = new Set(ownTags.map((tag) => tag.toLowerCase()));
  const options: HashtagOption[] = [];
  for (const term of terms) {
    const tag = trendHashtag(term.query);
    if (tag.length <= 2 || taken.has(tag.toLowerCase())) continue;
    taken.add(tag.toLowerCase());
    options.push({ tag, score: trendScore100(term.score), trend: source(term) });
    if (options.length >= MAX_HASHTAG_OPTIONS) break;
  }
  return options;
}

const HASHTAG = /#[\p{L}\p{N}_]+/gu;

/** A hashtag a person may send: # then letters, digits or underscores. */
export function isHashtag(tag: string): boolean {
  return /^#[\p{L}\p{N}_]{1,60}$/u.test(tag);
}

/**
 * A post's new caption from the chosen title and trend hashtags. Hashtags the post already has that are not trend
 * choices (the creator's, the rule's, a campaign's or one a person typed) stay; trend choices not picked go.
 * Chosen hashtags are dropped from the end until the caption fits the platform; null when even none fit.
 */
export function captionFromChoice(params: {
  template: string; currentCaption: string; title: string; chosen: readonly string[]; optionTags: readonly string[];
  platform: string; durationSec: number;
}): string | null {
  const optionSet = new Set(params.optionTags.map((tag) => tag.toLowerCase()));
  const kept = [...new Set(params.currentCaption.match(HASHTAG) ?? [])].filter((tag) => !optionSet.has(tag.toLowerCase()));
  const keptSet = new Set(kept.map((tag) => tag.toLowerCase()));
  const chosen = params.chosen.filter((tag) => !keptSet.has(tag.toLowerCase()));
  for (let count = chosen.length; count >= 0; count--) {
    const captionText = renderCaptionTemplate(params.template, { hook: params.title, tags: [...kept, ...chosen.slice(0, count)].join(' ') });
    if (validatePostForPlatform({ platform: params.platform, durationSec: params.durationSec, captionText }).valid) return captionText;
  }
  return null;
}
