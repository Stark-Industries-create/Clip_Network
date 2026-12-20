/**
 * Builds a post caption from a clip's title, the moment it shows and the search-trend terms that fit it.
 * Deterministic: fixed templates, a choice among them keyed on the clip, and no language model.
 */
import { renderCaptionTemplate } from '@clip-network/shared';
import { PLATFORM_PUBLISHING_LIMITS } from '../../integrations/publishing.js';
import { creatorNameWords, words, type ScoredTrendTerm } from './trend-scoring.js';

/** Hashtags a post carries at most, per platform. YouTube shows only the first three above a Short's title. */
const MAX_HASHTAGS: Record<string, number> = {
  X: 3, YOUTUBE_SHORTS: 3, FACEBOOK_REELS: 4, INSTAGRAM_REELS: 5, TIKTOK: 5,
};

/** Platforms whose caption is long enough for a second line after the hook. */
const SECOND_LINE = new Set(['TIKTOK', 'INSTAGRAM_REELS', 'FACEBOOK_REELS']);

/** YouTube uses the first 100 characters of the caption as the video title (see integrations/direct-video.ts). */
export const YOUTUBE_TITLE = 100;

/**
 * A second line per moment category. Each is a complete sentence that reads right for any clip of that kind and
 * says nothing about who is in it, so it can never misgender anyone or claim something the clip does not show.
 * No bait ("Watch till the end" is on the clickbait list) and no claims about an audience the clip may not have.
 */
export const CATEGORY_LINES: Record<string, readonly string[]> = {
  FUNNY: ['Watch it twice. It gets funnier.', 'The timing on this is perfect.'],
  REACTION: ['The reaction says it all.', 'Watch the face at the end.'],
  GAMEPLAY: ['The ending is the best part.', 'Look at the last few seconds.'],
  EMOTIONAL: ['Sound on for this one.', 'A moment people will remember.'],
  STORY: ['Wait for the ending.', 'Stay for the last part.'],
  HOT_TAKE: ['Agree or disagree?', 'This take split the chat.'],
  INSIGHT: ['Most people miss this.', 'Worth hearing twice.'],
  TUTORIAL: ['Save this for later.', 'Worth saving.'],
  ANNOUNCEMENT: ['Big news.', 'It is official.'],
  OTHER: ['Wait for it.', 'Sound on for this one.'],
};

/** How the trend label and the clip title are put together into the caption's first line. */
export const HOOK_PATTERNS: readonly ((label: string, title: string) => string)[] = [
  (label, title) => `${label}: ${title}`,
  (label, title) => `${title} | ${label}`,
  (label, title) => `${title} (${label})`,
];

/** A small stable hash so the same clip always gets the same pattern and line, and different clips vary. */
export function stableIndex(seed: string, length: number): number {
  let hash = 2166136261;
  for (let i = 0; i < seed.length; i++) hash = Math.imul(hash ^ seed.charCodeAt(i), 16777619);
  return (hash >>> 0) % Math.max(1, length);
}

const TAGS_PLACEHOLDER = /\{\s*tags\s*\}/i;

const SMALL_WORDS = new Set(['a', 'an', 'and', 'at', 'by', 'for', 'in', 'of', 'on', 'or', 'the', 'to', 'vs', 'with']);

/**
 * A trend query as a readable label: the creator's name as the creator writes it, other words capitalised
 * ("ishowspeed speaking chinese" -> "IShowSpeed Speaking Chinese", "world cup ishowspeed" -> "World Cup IShowSpeed").
 */
export function trendLabel(query: string, creatorName: string): string {
  const nameWords = creatorNameWords([creatorName]);
  const compactName = words(creatorName).join('');
  let named = false;
  const out: string[] = [];
  for (const [index, word] of words(query).entries()) {
    if (word === compactName || (nameWords.has(word) && words(creatorName).length === 1)) {
      if (!named) out.push(creatorName.replace(/^@/, '').trim());
      named = true;
      continue;
    }
    out.push(index > 0 && SMALL_WORDS.has(word) ? word : word.charAt(0).toUpperCase() + word.slice(1));
  }
  return out.join(' ');
}

/** A trend query as one hashtag: "#ishowspeedchina". Letters and digits only. */
export function trendHashtag(query: string): string {
  return `#${words(query).join('')}`;
}

/** Whether the title already says the whole topic (then a label would repeat it). */
export function titleCovers(title: string, term: ScoredTrendTerm): boolean {
  const titleWords = new Set(words(title));
  return words(term.topic).every((word) => titleWords.has(word));
}

/**
 * The trend hashtags of one of a clip's posts, so accounts do not all carry the same ones: the strongest stays on
 * every post and the rest take turns. When all would fit, later posts leave one out, or they would carry the same set.
 * With room for one only, that one takes turns. `variant` counts the clip's
 * posts before this one; 0 is the plain best-first list.
 */
export function hashtagMix<T>(tags: readonly T[], variant: number, count: number): T[] {
  if (count <= 0 || !tags.length) return [];
  const turn = (list: readonly T[]) => list.map((_, i) => list[(i + variant) % list.length]!);
  if (count === 1) return turn(tags).slice(0, 1);
  const most = variant && tags.length > 2 ? Math.min(count, tags.length - 1) : count;
  return [tags[0]!, ...turn(tags.slice(1))].slice(0, most);
}

/** Trend terms a clip's later posts pick hashtags from; the first post uses the top three. */
const VARIANT_TERMS = 7;

export type TrendCaption = {
  captionText: string;
  /** The trend queries the caption uses (in its first line or as hashtags); empty when none fit. */
  trendTerms: string[];
};

/**
 * The caption for one post. `terms` are the clip's scored trend terms, best first (see scoreTrendTerms). With no
 * terms the caption is exactly what the posting rule's template gives for the title and tags, as before.
 *
 * The richest caption that fits the platform wins, tried in this order: label in the first line, a second line for
 * the moment (TikTok, Instagram, Facebook) and trend hashtags; then without the second line; then with fewer trend
 * hashtags; then the title alone with one trend hashtag; then the plain caption. On YouTube the first line must
 * also fit the 100-character video title.
 */
export function assembleTrendCaption(params: {
  template: string;
  title: string;
  /** The creator's, rule's and campaign's hashtags, each starting with #. Always kept. */
  tags: readonly string[];
  terms: readonly ScoredTrendTerm[];
  creatorName: string;
  category?: string | null;
  platform: string;
  /** Keys the choice of pattern and line (the clip ID), so a clip's caption does not change between runs. */
  seed: string;
  /** A line the clip says, for the template's {quote} (clipQuote). */
  quote?: string;
  /** A first line chosen already (one of titleOptions), with the trend query in it; built from the best term otherwise. */
  headline?: { text: string; query: string | null };
  /** How many of the clip's posts come before this one; changes the hashtags and second line (0 changes nothing). */
  variant?: number;
}): TrendCaption {
  const maxLength = PLATFORM_PUBLISHING_LIMITS[params.platform]?.maxCaptionLength ?? 280;
  const tags = [...new Set(params.tags)];
  const plain = renderCaptionTemplate(params.template, { hook: params.headline?.text ?? params.title, tags: tags.join(' '), quote: params.quote ?? '' });
  const variant = params.variant ?? 0;
  const terms = params.terms.slice(0, variant ? VARIANT_TERMS : 3);
  const best = terms[0];
  if (!best) return { captionText: plain, trendTerms: [] };

  const maxTags = MAX_HASHTAGS[params.platform] ?? 3;
  const taken = new Set(tags.map((tag) => tag.toLowerCase()));
  const allTrendTags = terms.map((term) => ({ query: term.query, tag: trendHashtag(term.query) }))
    .filter(({ tag }) => tag.length > 2 && !taken.has(tag.toLowerCase()) && taken.add(tag.toLowerCase()));
  // The creator's own tags come first; trend tags fill what is left, but at least one always goes on.
  const room = Math.max(1, maxTags - tags.length);
  const trendTags = variant ? hashtagMix(allTrendTags, variant, room) : allTrendTags;

  const label = params.headline || titleCovers(params.title, best) ? null : trendLabel(best.query, params.creatorName);
  const pattern = HOOK_PATTERNS[stableIndex(`${params.seed}:hook`, HOOK_PATTERNS.length)]!;
  const lines = CATEGORY_LINES[params.category ?? ''] ?? CATEGORY_LINES['OTHER']!;
  const secondLine = SECOND_LINE.has(params.platform)
    ? lines[(stableIndex(`${params.seed}:line`, lines.length) + variant) % lines.length]! : null;
  const labelQuery = params.headline ? params.headline.query : label ? best.query : null;

  type Candidate = { firstLine: string; secondLine: string | null; tagCount: number; usesLabel: boolean };
  const firstLine = label ? pattern(label, params.title) : params.headline?.text ?? params.title;
  const candidates: Candidate[] = [];
  for (let count = Math.min(room, trendTags.length); count >= 1; count--) {
    if (secondLine) candidates.push({ firstLine, secondLine, tagCount: count, usesLabel: !!labelQuery });
    candidates.push({ firstLine, secondLine: null, tagCount: count, usesLabel: !!labelQuery });
  }
  if (label) candidates.push({ firstLine: params.title, secondLine: null, tagCount: Math.min(1, trendTags.length), usesLabel: false });

  for (const candidate of candidates) {
    if (params.platform === 'YOUTUBE_SHORTS' && candidate.firstLine.length > YOUTUBE_TITLE) continue;
    const usedTags = trendTags.slice(0, candidate.tagCount);
    const hook = candidate.secondLine ? `${candidate.firstLine}\n${candidate.secondLine}` : candidate.firstLine;
    const captionText = renderCaptionTemplate(params.template, { hook, tags: [...tags, ...usedTags.map(({ tag }) => tag)].join(' '), quote: params.quote ?? '' });
    if (captionText.length > maxLength) continue;
    const used = new Set(TAGS_PLACEHOLDER.test(params.template) ? usedTags.map(({ query }) => query) : []);
    if (candidate.usesLabel && labelQuery) used.add(labelQuery);
    // A template without {tags} and a title that already says the topic leave nothing of the trend in the caption.
    if (!used.size || captionText === plain) continue;
    return { captionText, trendTerms: terms.map((term) => term.query).filter((query) => used.has(query)) };
  }
  return { captionText: plain, trendTerms: params.headline?.query ? [params.headline.query] : [] };
}
