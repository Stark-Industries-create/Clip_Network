/**
 * Trend-aware captions for clip posts: which of a creator's trending searches fit a clip (trend-scoring), how
 * they go into a caption (trend-caption) and where the searches come from (trend-source).
 */
import { clipQuote, renderCaptionTemplate } from '@clip-network/shared';
import { titleOptions, titlesForPost } from './caption-options.js';
import { assembleTrendCaption, trendHashtag } from './trend-caption.js';
import { fillHashtags, youtubeCaption } from './youtube-caption.js';
import { generalSearches, scoreTrendTerms, type ClipForTrends, type ScoredTrendTerm, type TrendTerm } from './trend-scoring.js';

export { isHashtag } from './caption-options.js';
export { creatorTrends, trendsConfig, type CreatorTrends } from './trend-source.js';
export type { TrendTerm, ScoredTrendTerm } from './trend-scoring.js';

/** The trend terms that fit one clip, with what the caption needs to use them. */
export type ClipTrends = {
  terms: ScoredTrendTerm[]; creatorName: string; category: string | null;
  /** Searches that fit any clip of the creator ("jynxzi clips"): hashtags only, never in the title. */
  general?: string[];
};

/** Scores a creator's trends against one clip; null when there are none or none fit. */
export function clipTrends(trends: { terms: readonly TrendTerm[] } | null | undefined, clip: ClipForTrends,
  creator: { displayName: string; handle: string; bannedKeywordsJson?: string }): ClipTrends | null {
  if (!trends?.terms.length) return null;
  let blockedWords: string[] = [];
  try {
    blockedWords = JSON.parse(creator.bannedKeywordsJson ?? '[]') as string[];
  } catch {
    blockedWords = [];
  }
  const creatorNames = [creator.displayName, creator.handle];
  const terms = scoreTrendTerms({ terms: trends.terms, clip, creatorNames, blockedWords });
  const banned = blockedWords.map((word) => word.trim().toLowerCase()).filter(Boolean);
  const general = generalSearches(trends.terms, creatorNames, clip.category).filter((query) => !banned.some((word) => query.includes(word)));
  return terms.length || general.length ? { terms, general, creatorName: creator.displayName.trim() || creator.handle.replace(/^@/, ''), category: clip.category ?? null } : null;
}

/**
 * The caption for one post: with trends that fit, the trend caption when `accept` takes it (the creator's rules
 * and the platform's limits); otherwise the plain caption from the template, exactly as before trends.
 *
 * `otherCaptions` are the captions of the clip's other posts. With any, this post gets a title none of them use
 * and its own mix of trend hashtags, so one clip does not read the same on every account. Titles repeat only once
 * every choice is taken.
 */
type PostCaptionParams = {
  template: string; title: string; tags: readonly string[]; platform: string; clipId: string;
  /** What the clip says, for the template's {quote}. */
  transcript?: string;
  trends: ClipTrends | null | undefined; accept?: (captionText: string) => boolean;
  otherCaptions?: readonly string[]; creatorName?: string;
  /** The kind of moment (Highlight.category), for the YouTube emoji and hashtags; the trends' category otherwise. */
  category?: string | null | undefined;
};

/** Every hashtag in small letters ("#IShowSpeed" -> "#ishowspeed"), as people type and search them. */
export function lowercaseHashtags(text: string): string {
  return text.replace(/#[\p{L}\p{N}_]+/gu, (tag) => tag.toLowerCase());
}

/**
 * Hashtags are always in small letters, and a post with few gets more that fit the clip, as far as its platform takes
 * them. On YouTube the caption then takes the YouTube layout (youtube-caption.ts): an emoji title with about 3 hashtags,
 * and a description with about 10. When `accept` refuses that, the caption stays as the rules gave it.
 */
export function postCaption(params: PostCaptionParams): { captionText: string; trendTerms: string[] } {
  const ruled = ruleCaption(params);
  const base = { ...ruled, captionText: lowercaseHashtags(ruled.captionText) };
  const creatorName = params.trends?.creatorName ?? params.creatorName ?? '';
  const category = params.category ?? params.trends?.category ?? null;
  const searched = [...(params.trends?.terms.slice(0, 6).map((term) => term.query) ?? []), ...(params.trends?.general ?? [])].map(trendHashtag);
  if (params.platform !== 'YOUTUBE_SHORTS') {
    // A layout without {tags} asked for no hashtags.
    if (!/\{\s*tags\s*\}/i.test(params.template)) return base;
    const filled = fillHashtags({ caption: base.captionText, platform: params.platform, creatorName, category, title: params.title, searched });
    return !params.accept || params.accept(filled) ? { ...base, captionText: filled } : base;
  }
  const captionText = youtubeCaption({
    caption: base.captionText, title: params.title, creatorName, category, seed: params.clipId, searched,
    quote: clipQuote(params.transcript ?? '', params.title),
  });
  return !params.accept || params.accept(captionText) ? { ...base, captionText } : base;
}

function ruleCaption(params: PostCaptionParams): { captionText: string; trendTerms: string[] } {
  const quote = clipQuote(params.transcript ?? '', params.title);
  const plain = renderCaptionTemplate(params.template, { hook: params.title, tags: params.tags.join(' '), quote });
  const others = params.otherCaptions ?? [];
  if (others.length) {
    const creatorName = params.trends?.creatorName ?? params.creatorName ?? '';
    // With trends first; without any when the creator's rules or the platform refuse every one of those captions.
    for (const terms of params.trends ? [params.trends.terms, []] : [[]]) {
      const titles = titleOptions({ title: params.title, terms, creatorName, seed: params.clipId });
      for (const option of titlesForPost(titles, others, params.platform)) {
        const built = assembleTrendCaption({
          template: params.template, title: params.title, tags: params.tags, terms, creatorName, quote,
          category: params.trends?.category ?? null, platform: params.platform, seed: params.clipId,
          headline: { text: option.text, query: option.trend?.query ?? null }, variant: others.length,
        });
        if (!params.accept || params.accept(built.captionText)) return built;
      }
    }
    return { captionText: plain, trendTerms: [] };
  }
  if (!params.trends) return { captionText: plain, trendTerms: [] };
  const built = assembleTrendCaption({
    template: params.template, title: params.title, tags: params.tags, terms: params.trends.terms,
    creatorName: params.trends.creatorName, category: params.trends.category, platform: params.platform, seed: params.clipId, quote,
  });
  if (built.trendTerms.length && (!params.accept || params.accept(built.captionText))) return built;
  return { captionText: plain, trendTerms: [] };
}
