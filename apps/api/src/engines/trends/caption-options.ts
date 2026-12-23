/**
 * Ranked title and hashtag choices for one clip, scored 0-100 like its moment so a person can compare them at a
 * glance. The first of each is what automatic captions use, so picking nothing keeps the top-rated choice.
 */
import { renderCaptionTemplate } from '@clip-network/shared';
import { validatePostForPlatform } from '../../integrations/publishing.js';
import { HOOK_PATTERNS, stableIndex, titleCovers, trendHashtag, trendLabel, YOUTUBE_TITLE } from './trend-caption.js';
import { words, type ScoredTrendTerm, type TrendKind } from './trend-scoring.js';
import { youtubeCaption } from './youtube-caption.js';

export type TrendSource = { query: string; kind: TrendKind; value: number };
export type TitleOption = { text: string; score: number; trend: TrendSource | null };
export type HashtagOption = { tag: string; score: number; trend: TrendSource };

/** At most this many of each, so the choice stays quick to scan. */
export const MAX_TITLE_OPTIONS = 6;
/** At most this many of the titles each carry a different trend. */
const MAX_TREND_TITLES = 3;
export const MAX_HASHTAG_OPTIONS = 7;
/** How many trend hashtags are picked when nobody has chosen. */
export const DEFAULT_HASHTAGS = 3;
/** The clip's own title with no trend in it: a fair choice, but below any trend that fits. */
const PLAIN_TITLE_SCORE = 30;
/** The same words in another order: gives accounts different titles, but reaches nobody new. */
const REWORDED_TITLE_SCORE = 20;

/** A trend score (about 0.3 to 5) on the 0-100 scale moments use. Rounded; never 0 or 100. */
export function trendScore100(raw: number): number {
  return Math.min(99, Math.max(1, Math.round(100 * (1 - Math.exp(-Math.max(0, raw) / 2)))));
}

const source = (term: ScoredTrendTerm): TrendSource => ({ query: term.query, kind: term.kind, value: term.value });

/**
 * Title choices best first: the clip title with each fitting trend (as captions write it), the title alone, then
 * rewordings (the best trend or the creator's name placed differently) so several accounts can each have their own.
 * Every choice contains the clip's title.
 */
export function titleOptions(params: { title: string; terms: readonly ScoredTrendTerm[]; creatorName: string; seed: string }): TitleOption[] {
  const first = stableIndex(`${params.seed}:hook`, HOOK_PATTERNS.length);
  const pattern = HOOK_PATTERNS[first]!;
  const options: TitleOption[] = [];
  const seen = new Set<string>([params.title]);
  for (const term of params.terms) {
    if (options.length >= MAX_TREND_TITLES) break;
    if (titleCovers(params.title, term)) continue;
    const text = pattern(trendLabel(term.query, params.creatorName), params.title);
    if (seen.has(text)) continue;
    seen.add(text);
    options.push({ text, score: trendScore100(term.score), trend: source(term) });
  }
  options.push({ text: params.title, score: PLAIN_TITLE_SCORE, trend: null });
  options.sort((a, b) => b.score - a.score);

  const reword = (text: string, trend: TrendSource | null) => {
    if (options.length >= MAX_TITLE_OPTIONS || seen.has(text)) return;
    seen.add(text);
    options.push({ text, score: REWORDED_TITLE_SCORE, trend });
  };
  const best = params.terms.find((term) => !titleCovers(params.title, term));
  if (best) {
    const label = trendLabel(best.query, params.creatorName);
    HOOK_PATTERNS.forEach((_, i) => reword(HOOK_PATTERNS[(first + i) % HOOK_PATTERNS.length]!(label, params.title), source(best)));
  }
  const name = params.creatorName.replace(/^@/, '').trim();
  const titleWords = new Set(words(params.title));
  if (name && !words(name).every((word) => titleWords.has(word))) {
    // Never "Name: title": that reads as a quote, and someone else may be the one speaking.
    reword(`${params.title} | ${name}`, null);
    reword(`${params.title} (${name})`, null);
  }
  return options;
}

/** The title choice a caption uses: the longest one it contains, since every choice contains the clip's title. */
export function titleIn(captionText: string, titles: readonly TitleOption[]): string | null {
  return titles.reduce<string | null>((best, { text }) =>
    (captionText.includes(text) && text.length > (best?.length ?? 0) ? text : best), null);
}

/**
 * Title choices in the order one post should try them: best first among those the clip's other posts do not use,
 * then the used ones, taking turns. On YouTube a title over its 100 characters comes after any that fits.
 */
export function titlesForPost(titles: readonly TitleOption[], otherCaptions: readonly string[], platform: string): TitleOption[] {
  const used = new Set(otherCaptions.map((caption) => titleIn(caption, titles)));
  const free = titles.filter((option) => !used.has(option.text));
  const rest = titles.filter((option) => used.has(option.text));
  const ordered = [...free, ...rest.map((_, i) => rest[(i + otherCaptions.length) % rest.length]!)];
  if (platform !== 'YOUTUBE_SHORTS') return ordered;
  return [...ordered.filter((o) => o.text.length <= YOUTUBE_TITLE), ...ordered.filter((o) => o.text.length > YOUTUBE_TITLE)];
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

/** The hashtags in a caption, each once. */
export function hashtagsIn(captionText: string): string[] {
  return [...new Set(captionText.match(HASHTAG) ?? [])];
}

/** A hashtag a person may send: # then letters, digits or underscores. */
export function isHashtag(tag: string): boolean {
  return /^#[\p{L}\p{N}_]{1,60}$/u.test(tag);
}

/**
 * A post's new caption from the chosen title and trend hashtags. Hashtags the post already has that are not trend
 * choices (the creator's, the rule's, a campaign's or one a person typed) stay; trend choices not picked go.
 * On YouTube a caption in our layout (title, then description) gets that layout again, chosen hashtags first.
 * Chosen hashtags are dropped from the end until the caption fits the platform; null when even none fit.
 */
export function captionFromChoice(params: {
  template: string; currentCaption: string; title: string; chosen: readonly string[]; optionTags: readonly string[];
  platform: string; durationSec: number;
  /** The clip's own title, creator and kind of moment, for the YouTube layout. */
  youtube?: { clipId: string; clipTitle: string; creatorName: string; category: string | null };
}): string | null {
  const optionSet = new Set(params.optionTags.map((tag) => tag.toLowerCase()));
  const kept = hashtagsIn(params.currentCaption).filter((tag) => !optionSet.has(tag.toLowerCase()));
  const keptSet = new Set(kept.map((tag) => tag.toLowerCase()));
  const chosen = params.chosen.filter((tag) => !keptSet.has(tag.toLowerCase()));
  for (let count = chosen.length; count >= 0; count--) {
    const picks = chosen.slice(0, count);
    const layout = params.youtube && params.platform === 'YOUTUBE_SHORTS' && params.currentCaption.includes('\n');
    const tags = layout ? [...kept.slice(0, 1), ...picks, ...kept.slice(1)] : [...kept, ...picks];
    const plain = renderCaptionTemplate(params.template, { hook: params.title, tags: tags.join(' ') });
    const captionText = layout
      ? youtubeCaption({ caption: plain, title: params.youtube!.clipTitle, creatorName: params.youtube!.creatorName, category: params.youtube!.category, seed: params.youtube!.clipId })
      : plain;
    if (validatePostForPlatform({ platform: params.platform, durationSec: params.durationSec, captionText }).valid) return captionText;
  }
  return null;
}
