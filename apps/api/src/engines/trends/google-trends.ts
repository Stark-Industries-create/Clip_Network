/**
 * Google Trends related queries, read from the same URLs the Trends website calls (free, no key):
 *
 * 1. `GET https://trends.google.com/trends/?geo=US` for the session cookie (NID) the API wants.
 * 2. `GET /trends/api/explore?req={comparisonItem, category, property}`: the widgets for the search, one of them
 *    RELATED_QUERIES with its own `request` and `token`.
 * 3. `GET /trends/api/widgetdata/relatedsearches?req=<widget request>&token=<token>`: the Top and Rising lists.
 *
 * Every response starts with the anti-JSON-hijacking prefix `)]}'` which is stripped before parsing. These URLs are
 * not a published API: Google answers 429 when asked too often (more so from servers), so callers rate limit,
 * cache and fall back (see trend-source.ts).
 */
import type { TrendKind, TrendTerm } from './trend-scoring.js';

/** Enough of fetch for these calls; tests pass a fake. */
export type FetchLike = (url: string, init?: {
  headers?: Record<string, string>; signal?: AbortSignal; redirect?: 'follow' | 'manual';
}) => Promise<{
  ok: boolean; status: number; text(): Promise<string>;
  headers?: { get(name: string): string | null; getSetCookie?(): string[] };
}>;

/** Where on Google the search happened: web search (''), YouTube, News, Images or Shopping. */
export type TrendsProperty = '' | 'youtube' | 'news' | 'images' | 'froogle';

export type GoogleTrendsQuery = {
  keyword: string;
  /** Country code ("US") or '' for worldwide. */
  geo: string;
  /** A Trends time range: "now 1-H", "now 4-H", "now 1-d", "now 7-d", "today 1-m", "today 3-m", "today 12-m", "today 5-y". */
  time: string;
  property: TrendsProperty;
  /** Interface language of the response, e.g. "en-US". */
  hl?: string;
};

/** Thrown when Google refuses with 429 Too Many Requests: back off before asking again. */
export class GoogleTrendsRateLimited extends Error {
  constructor() {
    super('Google Trends answered 429 Too Many Requests');
  }
}

const BASE = 'https://trends.google.com/trends';
/** A browser user agent: the Trends endpoints refuse most non-browser clients. Carries nothing about the user. */
export const BROWSER_USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const TIMEOUT_MS = 10_000;

/** Strips the `)]}'` prefix Google puts before JSON. */
export function stripXssiPrefix(text: string): string {
  return text.replace(/^\s*\)\]\}'\s*,?\s*/, '');
}

/** Time range for a number of days, as the Trends site names it. */
export function trendsTimeForDays(days: number): string {
  if (days <= 1) return 'now 1-d';
  if (days <= 7) return 'now 7-d';
  if (days <= 30) return 'today 1-m';
  if (days <= 90) return 'today 3-m';
  if (days <= 365) return 'today 12-m';
  return 'today 5-y';
}

/** The `req` parameter of the explore call. */
export function exploreRequest(query: GoogleTrendsQuery) {
  return { comparisonItem: [{ keyword: query.keyword, geo: query.geo, time: query.time }], category: 0, property: query.property };
}

/** The RELATED_QUERIES widget of an explore response: its request and token, or null when there is none. */
export function relatedQueriesWidget(explore: unknown): { request: unknown; token: string } | null {
  const widgets = (explore as { widgets?: unknown } | null)?.widgets;
  if (!Array.isArray(widgets)) return null;
  for (const widget of widgets as { id?: unknown; request?: unknown; token?: unknown }[]) {
    if (widget?.id === 'RELATED_QUERIES' && typeof widget.token === 'string' && widget.request) {
      return { request: widget.request, token: widget.token };
    }
  }
  return null;
}

type RankedKeyword = { query?: unknown; value?: unknown; formattedValue?: unknown };

/**
 * Top and Rising queries from a relatedsearches response. `default.rankedList[0]` is Top (relative interest 0-100),
 * `[1]` is Rising (growth in percent; "Breakout" above +5,000%).
 */
export function parseGoogleRelatedSearches(json: unknown): { top: TrendTerm[]; rising: TrendTerm[] } {
  const lists = (json as { default?: { rankedList?: { rankedKeyword?: unknown }[] } } | null)?.default?.rankedList;
  const keywords = (index: number) => {
    const list = Array.isArray(lists) ? lists[index]?.rankedKeyword : undefined;
    return (Array.isArray(list) ? list : []) as RankedKeyword[];
  };
  const clean = (query: unknown) => (typeof query === 'string' ? query.trim().toLowerCase() : '');
  const top: TrendTerm[] = [];
  for (const item of keywords(0)) {
    const query = clean(item.query);
    if (!query) continue;
    top.push({ query, kind: 'TOP', value: Number(item.value) || 0 });
  }
  const rising: TrendTerm[] = [];
  for (const item of keywords(1)) {
    const query = clean(item.query);
    if (!query) continue;
    const label = typeof item.formattedValue === 'string' ? item.formattedValue : '';
    const kind: TrendKind = /breakout/i.test(label) ? 'BREAKOUT' : 'RISING';
    const value = kind === 'BREAKOUT' ? Math.max(5000, Number(item.value) || 0) : Number(item.value) || Number(label.replace(/[^\d.]/g, '')) || 0;
    rising.push({ query, kind, value });
  }
  return { top, rising };
}

/** Name=value pairs from Set-Cookie headers, kept in a jar for the Cookie header. */
function cookiesFrom(headers: { get(name: string): string | null; getSetCookie?(): string[] } | undefined, jar: Map<string, string>) {
  if (!headers) return;
  const single = headers.get('set-cookie');
  const all = headers.getSetCookie?.() ?? (single ? [single] : []);
  for (const cookie of all) {
    const pair = cookie.split(';')[0] ?? '';
    const eq = pair.indexOf('=');
    if (eq > 0) jar.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim());
  }
}

/**
 * Related queries for one keyword, as the Trends Explore page shows them. `beforeRequest` runs before each call
 * (rate limiting). Throws GoogleTrendsRateLimited on 429 and Error on anything else unexpected.
 */
export async function fetchGoogleRelatedQueries(fetchImpl: FetchLike, query: GoogleTrendsQuery,
  beforeRequest: () => Promise<void> = async () => undefined): Promise<{ top: TrendTerm[]; rising: TrendTerm[] }> {
  const hl = query.hl ?? 'en-US';
  const jar = new Map<string, string>();
  const headers = (): Record<string, string> => ({
    'user-agent': BROWSER_USER_AGENT, 'accept-language': `${hl},en;q=0.9`, accept: 'application/json, text/plain, */*',
    ...(jar.size ? { cookie: [...jar].map(([name, value]) => `${name}=${value}`).join('; ') } : {}),
  });
  const get = async (url: string, redirect: 'follow' | 'manual' = 'follow') => {
    await beforeRequest();
    const response = await fetchImpl(url, { headers: headers(), signal: AbortSignal.timeout(TIMEOUT_MS), redirect });
    cookiesFrom(response.headers, jar);
    if (response.status === 429) throw new GoogleTrendsRateLimited();
    return response;
  };

  // 1. Session cookie. Redirects are followed by hand so each hop's cookies are kept.
  let url = `${BASE}/?geo=${encodeURIComponent(query.geo || 'US')}`;
  for (let hop = 0; hop < 4; hop++) {
    const response = await get(url, 'manual');
    const location = response.status >= 300 && response.status < 400 ? response.headers?.get('location') : null;
    if (!location) break;
    url = new URL(location, url).toString();
  }

  // 2. Explore: which widgets the search has, and the token for related queries.
  const explore = await get(`${BASE}/api/explore?${new URLSearchParams({ hl, tz: '0', req: JSON.stringify(exploreRequest(query)) })}`);
  if (!explore.ok) throw new Error(`Google Trends explore answered ${explore.status}`);
  const widget = relatedQueriesWidget(JSON.parse(stripXssiPrefix(await explore.text())));
  // Too little search volume: Trends shows no related queries at all.
  if (!widget) return { top: [], rising: [] };

  // 3. The Top and Rising lists.
  const related = await get(`${BASE}/api/widgetdata/relatedsearches?${new URLSearchParams({
    hl, tz: '0', req: JSON.stringify(widget.request), token: widget.token,
  })}`);
  if (!related.ok) throw new Error(`Google Trends related searches answered ${related.status}`);
  return parseGoogleRelatedSearches(JSON.parse(stripXssiPrefix(await related.text())));
}
