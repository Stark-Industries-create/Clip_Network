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

/** The "All accounts" choice of the panel; any other value is the post being changed. */
export const ALL_ACCOUNTS = 'all';

export type CaptionChoice = { title: string | null; hashtags: string[] };

/** One waiting post and what its caption uses of the choices. */
export type CaptionPost = CaptionChoice & {
  id: string; platform: string; accountName: string; accountHandle: string; avatarUrl: string | null;
  captionText: string;
  /** Hashtags that stay on whatever is picked: the creator's, the posting rule's, a campaign's or typed ones. */
  keptTags: string[];
};

export function sameChoice(a: CaptionChoice, b: CaptionChoice | null | undefined): boolean {
  return Boolean(b) && a.title === b!.title && [...a.hashtags].sort().join(' ') === [...b!.hashtags].sort().join(' ');
}

export function titlesDiffer(posts: readonly CaptionPost[]): boolean {
  return posts.some((post) => post.title !== posts[0]!.title);
}

/**
 * What the panel opens on: the account being changed while it still waits; otherwise all accounts, or the first one
 * when they already have different titles, so one click does not replace them all.
 */
export function startingScope(posts: readonly CaptionPost[], keep?: string): string {
  if (keep && (keep === ALL_ACCOUNTS || posts.some((post) => post.id === keep))) return keep;
  return titlesDiffer(posts) ? posts[0]!.id : ALL_ACCOUNTS;
}
