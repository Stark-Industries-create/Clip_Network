/** Pure helpers of the clip page's "Title and hashtags" panel (CaptionChoicesPanel). */

export type TrendKind = 'BREAKOUT' | 'RISING' | 'TOP' | 'SUGGEST';
export type TrendSource = { query: string; kind: TrendKind; value: number };

/** Why a choice ranks where it does, in the words Google Trends uses. */
export function trendNote(trend: TrendSource | null): string {
  if (!trend) return 'The clip’s own words, no trend';
  if (trend.kind === 'BREAKOUT') return `Breakout · ${trend.query}`;
  if (trend.kind === 'RISING') return `Rising +${trend.value.toLocaleString('en-US')}% · ${trend.query}`;
  if (trend.kind === 'TOP') return `Top search · ${trend.query}`;
  return `Suggested search · ${trend.query}`;
}

/** The caption a choice gives, as the posts will show it (the rule's own layout may differ slightly). */
export function previewCaption(title: string, ownTags: readonly string[], hashtags: readonly string[]) {
  return [title, [...ownTags, ...hashtags].join(' ')].filter(Boolean).join(' ');
}
