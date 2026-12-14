/**
 * Trend-aware captions for clip posts: which of a creator's trending searches fit a clip (trend-scoring), how
 * they go into a caption (trend-caption) and where the searches come from (trend-source).
 */
import { renderCaptionTemplate } from '@clip-network/shared';
import { assembleTrendCaption } from './trend-caption.js';
import { scoreTrendTerms, type ClipForTrends, type ScoredTrendTerm, type TrendTerm } from './trend-scoring.js';

export { creatorTrends, trendsConfig, type CreatorTrends } from './trend-source.js';
export type { TrendTerm, ScoredTrendTerm } from './trend-scoring.js';

/** The trend terms that fit one clip, with what the caption needs to use them. */
export type ClipTrends = { terms: ScoredTrendTerm[]; creatorName: string; category: string | null };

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
  const terms = scoreTrendTerms({ terms: trends.terms, clip, creatorNames: [creator.displayName, creator.handle], blockedWords });
  return terms.length ? { terms, creatorName: creator.displayName.trim() || creator.handle.replace(/^@/, ''), category: clip.category ?? null } : null;
}

/**
 * The caption for one post: with trends that fit, the trend caption when `accept` takes it (the creator's rules
 * and the platform's limits); otherwise the plain caption from the template, exactly as before trends.
 */
export function postCaption(params: {
  template: string; title: string; tags: readonly string[]; platform: string; clipId: string;
  trends: ClipTrends | null | undefined; accept?: (captionText: string) => boolean;
}): { captionText: string; trendTerms: string[] } {
  const plain = renderCaptionTemplate(params.template, { hook: params.title, tags: params.tags.join(' ') });
  if (!params.trends) return { captionText: plain, trendTerms: [] };
  const built = assembleTrendCaption({
    template: params.template, title: params.title, tags: params.tags, terms: params.trends.terms,
    creatorName: params.trends.creatorName, category: params.trends.category, platform: params.platform, seed: params.clipId,
  });
  if (built.trendTerms.length && (!params.accept || params.accept(built.captionText))) return built;
  return { captionText: plain, trendTerms: [] };
}
