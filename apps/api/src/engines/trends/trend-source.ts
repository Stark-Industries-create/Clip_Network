/**
 * Fetches what people search for together with a creator's name, so captions can use the words that are
 * trending this week. Results are cached per search term, region and ISO week in SearchTrendSnapshot and shared
 * by all workspaces; requests to the sources are rate limited per process.
 *
 * Sources, chosen by TRENDS_PROVIDER:
 * - `google` (default): Google Trends related queries for the past week on YouTube Search, with Top, Rising and
 *   Breakout, from the URLs the Trends site itself calls (google-trends.ts). Free and keyless. When Google answers
 *   429 it is left alone for an hour.
 * - `serpapi` (paid, needs SERPAPI_API_KEY): the same data through SerpApi.
 * - `suggest`: YouTube search suggestions for the name only. Free and keyless; no growth figures.
 * - `off`: no trends; captions are made as before. The default under tests.
 * `google` and `serpapi` fall back to YouTube suggestions when they fail or find nothing.
 */
import type { PrismaClient } from '@prisma/client';
import { words, type TrendKind, type TrendTerm } from './trend-scoring.js';
import { fetchGoogleRelatedQueries, GoogleTrendsRateLimited, stripXssiPrefix, type FetchLike } from './google-trends.js';

export type TrendsProvider = 'off' | 'google' | 'suggest' | 'serpapi';
export type TrendSourceName = 'GOOGLE_TRENDS' | 'SERPAPI_TRENDS' | 'YOUTUBE_SUGGEST';

export type TrendsConfig = { provider: TrendsProvider; region: string; serpApiKey: string | null };

/** Settings from the environment. TRENDS_REGION is a country code ("US") or empty for worldwide. */
export function trendsConfig(env: NodeJS.ProcessEnv = process.env): TrendsConfig {
  const isTest = env['NODE_ENV'] === 'test' || !!env['VITEST'];
  const raw = (env['TRENDS_PROVIDER'] ?? (isTest ? 'off' : 'google')).trim().toLowerCase();
  const serpApiKey = env['SERPAPI_API_KEY']?.trim() || null;
  const provider: TrendsProvider = raw === 'off' || raw === 'none' ? 'off'
    : raw === 'serpapi' && serpApiKey ? 'serpapi' : raw === 'suggest' ? 'suggest' : 'google';
  const region = (env['TRENDS_REGION'] ?? '').trim().toUpperCase();
  return { provider, region: /^[A-Z]{2}$/.test(region) ? region : '', serpApiKey };
}

/** ISO 8601 week of a date in UTC, e.g. "2026-W51". Trends are cached per week. */
export function isoWeek(date: Date): string {
  const day = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const weekday = day.getUTCDay() || 7;
  day.setUTCDate(day.getUTCDate() + 4 - weekday);
  const yearStart = Date.UTC(day.getUTCFullYear(), 0, 1);
  const week = Math.ceil(((day.getTime() - yearStart) / 86_400_000 + 1) / 7);
  return `${day.getUTCFullYear()}-W${String(week).padStart(2, '0')}`;
}

/** Words a channel adds to the person's name; people search for the person ("Kai Cenat Live" -> "kai cenat"). */
const CHANNEL_WORDS = new Set(['live', 'clips', 'official', 'shorts', 'vods']);

/** The creator's name without what the channel adds to it, when enough of a name is left. */
export function personName(displayName: string): string {
  const parts = displayName.replace(/^@/, '').trim().split(/\s+/);
  while (parts.length > 2 && CHANNEL_WORDS.has(parts[parts.length - 1]!.toLowerCase())) parts.pop();
  return parts.join(' ');
}

/** The search term for a creator: their name as people type it ("IShowSpeed" -> "ishowspeed"). */
export function trendSeed(creator: { displayName: string; handle: string }): string {
  const name = words(personName(creator.displayName)).join(' ') || words(creator.handle.replace(/^@/, '')).join(' ');
  return name.slice(0, 80);
}

/** Growth from a SerpApi value: "Breakout" or "+2,200%" (extracted_value is the plain number when present). */
function growthOf(item: { value?: unknown; extracted_value?: unknown }): { kind: TrendKind; value: number } {
  const text = typeof item.value === 'string' ? item.value : '';
  if (/breakout/i.test(text)) return { kind: 'BREAKOUT', value: 5000 };
  const extracted = Number(item.extracted_value);
  const parsed = Number(text.replace(/[^\d.]/g, ''));
  return { kind: 'RISING', value: Number.isFinite(extracted) && extracted > 0 ? extracted : Number.isFinite(parsed) ? parsed : 0 };
}

/** Related queries from a SerpApi Google Trends RELATED_QUERIES response: Rising (and Breakout) then Top. */
export function parseSerpApiRelatedQueries(json: unknown): TrendTerm[] {
  const related = (json as { related_queries?: { rising?: unknown; top?: unknown } } | null)?.related_queries;
  const list = (value: unknown) => (Array.isArray(value) ? value : []) as { query?: unknown; value?: unknown; extracted_value?: unknown }[];
  const terms: TrendTerm[] = [];
  for (const item of list(related?.rising)) {
    if (typeof item.query !== 'string' || !item.query.trim()) continue;
    terms.push({ query: item.query.trim().toLowerCase(), ...growthOf(item) });
  }
  for (const item of list(related?.top)) {
    if (typeof item.query !== 'string' || !item.query.trim()) continue;
    const value = Number(item.extracted_value ?? item.value);
    terms.push({ query: item.query.trim().toLowerCase(), kind: 'TOP', value: Number.isFinite(value) ? value : 0 });
  }
  return terms.slice(0, 50);
}

/** Suggestions from a suggestqueries response: ["query", ["suggestion", ...], ...]. */
export function parseSuggestResponse(json: unknown): string[] {
  if (!Array.isArray(json) || !Array.isArray(json[1])) return [];
  return (json[1] as unknown[]).filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
    .map((item) => item.trim().toLowerCase());
}

/** Suggestions as terms, worth 100 for the first and less by rank, without the bare seed and without repeats. */
export function suggestionsToTerms(seed: string, lists: readonly (readonly string[])[]): TrendTerm[] {
  const seen = new Set<string>([seed]);
  const terms: TrendTerm[] = [];
  for (const list of lists) {
    for (const query of list) {
      if (seen.has(query)) continue;
      seen.add(query);
      terms.push({ query, kind: 'SUGGEST', value: Math.max(10, 100 - terms.length * 5) });
    }
  }
  return terms.slice(0, 30);
}

const USER_AGENT = 'Mozilla/5.0 (compatible; ClipNetworkTrends/1.0)';
const REQUEST_TIMEOUT_MS = 6000;

async function getJson(fetchImpl: FetchLike, url: string): Promise<unknown> {
  const response = await fetchImpl(url, { headers: { 'user-agent': USER_AGENT, accept: 'application/json' }, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  if (!response.ok) throw new Error(`Trend source answered ${response.status}`);
  return JSON.parse(stripXssiPrefix(await response.text())) as unknown;
}

async function fetchSuggest(fetchImpl: FetchLike, seed: string, region: string): Promise<TrendTerm[]> {
  const lists: string[][] = [];
  // The name alone and the name followed by a space return slightly different lists; both are cheap.
  for (const query of [seed, `${seed} `]) {
    const params = new URLSearchParams({ client: 'firefox', ds: 'yt', hl: 'en', q: query });
    if (region) params.set('gl', region);
    await limiter.take();
    lists.push(parseSuggestResponse(await getJson(fetchImpl, `https://suggestqueries.google.com/complete/search?${params}`)));
  }
  return suggestionsToTerms(seed, lists);
}

async function fetchSerpApi(fetchImpl: FetchLike, seed: string, region: string, apiKey: string): Promise<TrendTerm[]> {
  const params = new URLSearchParams({
    engine: 'google_trends', q: seed, data_type: 'RELATED_QUERIES', date: 'now 7-d', gprop: 'youtube', api_key: apiKey,
  });
  if (region) params.set('geo', region);
  await limiter.take();
  return parseSerpApiRelatedQueries(await getJson(fetchImpl, `https://serpapi.com/search.json?${params}`));
}

/**
 * Spaces requests to the trend sources: at least `minIntervalMs` apart and at most `perHour` an hour in this
 * process. `take` waits for its turn, or throws when the hour's budget is used up (the caller then keeps
 * whatever trends it has cached).
 */
export class RateLimiter {
  private next = 0;
  private stamps: number[] = [];
  constructor(private readonly minIntervalMs: number, private readonly perHour: number,
    private readonly now: () => number = Date.now, private readonly sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))) {}

  async take(): Promise<void> {
    const now = this.now();
    this.stamps = this.stamps.filter((stamp) => stamp > now - 3_600_000);
    if (this.stamps.length >= this.perHour) throw new Error('Trend lookups are over the hourly limit');
    const at = Math.max(now, this.next);
    this.next = at + this.minIntervalMs;
    this.stamps.push(at);
    if (at > now) await this.sleep(at - now);
  }
}

const limiter = new RateLimiter(1500, 120);
/** Google Trends lookups are spaced further apart: Google answers 429 quickly to servers. */
const googleLimiter = new RateLimiter(5000, 30);
/** After a 429, Google Trends is not asked again until this time. */
let googleBlockedUntil = 0;
const GOOGLE_BLOCK_MS = 60 * 60_000;

async function fetchGoogle(fetchImpl: FetchLike, seed: string, region: string, now: number): Promise<TrendTerm[]> {
  if (googleBlockedUntil > now) return [];
  try {
    const { top, rising } = await fetchGoogleRelatedQueries(fetchImpl, { keyword: seed, geo: region, time: 'now 7-d', property: 'youtube' },
      () => googleLimiter.take());
    return [...rising, ...top];
  } catch (error) {
    if (error instanceof GoogleTrendsRateLimited) googleBlockedUntil = now + GOOGLE_BLOCK_MS;
    return [];
  }
}

/** Keys that failed recently, so a source that is down is not asked again on every clip. */
const failedUntil = new Map<string, number>();
type Fetched = { terms: TrendTerm[]; source: TrendSourceName };
const inFlight = new Map<string, Promise<Fetched | null>>();
const FAILURE_BACKOFF_MS = 30 * 60_000;
/** An older week's trends still beat none while this week's are being fetched or the source is down. */
const STALE_MAX_AGE_MS = 14 * 86_400_000;
/** Suggestions stored because Google Trends was refused are replaced: it is asked again after this long, not next week. */
const RETRY_TRENDS_MS = 12 * 3_600_000;

export type CreatorTrends = { terms: TrendTerm[]; source: string; week: string; stale: boolean };

type TrendsPrisma = Pick<PrismaClient, 'searchTrendSnapshot'>;

async function refresh(prisma: TrendsPrisma, key: { seed: string; region: string; week: string }, config: TrendsConfig,
  fetchImpl: FetchLike, now: number): Promise<Fetched | null> {
  const id = `${key.seed}|${key.region}|${key.week}`;
  if ((failedUntil.get(id) ?? 0) > now) return null;
  const running = inFlight.get(id);
  if (running) return running;
  const work = (async () => {
    let terms: TrendTerm[] = [];
    let source: TrendSourceName = 'YOUTUBE_SUGGEST';
    try {
      if (config.provider === 'google') {
        terms = await fetchGoogle(fetchImpl, key.seed, key.region, now);
        source = 'GOOGLE_TRENDS';
      }
      if (config.provider === 'serpapi' && config.serpApiKey) {
        try {
          terms = await fetchSerpApi(fetchImpl, key.seed, key.region, config.serpApiKey);
          source = 'SERPAPI_TRENDS';
        } catch {
          terms = [];
        }
      }
      if (!terms.length) {
        terms = await fetchSuggest(fetchImpl, key.seed, key.region);
        source = 'YOUTUBE_SUGGEST';
      }
    } catch {
      failedUntil.set(id, now + FAILURE_BACKOFF_MS);
      return null;
    }
    const termsJson = JSON.stringify(terms);
    // Upsert: another process may have stored this week's trends meanwhile; either copy is fine.
    await prisma.searchTrendSnapshot.upsert({
      where: { seed_region_week: key }, create: { ...key, source, termsJson }, update: { source, termsJson, fetchedAt: new Date(now) },
    });
    return { terms, source };
  })().finally(() => inFlight.delete(id));
  inFlight.set(id, work);
  return work;
}

function parseTerms(json: string): TrendTerm[] {
  try {
    const value = JSON.parse(json) as unknown;
    return Array.isArray(value) ? value.filter((term): term is TrendTerm => typeof term?.query === 'string' && typeof term?.kind === 'string'
      && typeof term?.value === 'number') : [];
  } catch {
    return [];
  }
}

/**
 * This week's related searches for a creator, from the cache or the source. With `wait: false` (request paths, and
 * inside transactions) only the cache is read: a missing week is fetched in the background and the latest earlier
 * week is returned meanwhile. Never throws; null when trends are off or nothing is known yet.
 */
export async function creatorTrends(prisma: TrendsPrisma, creator: { displayName: string; handle: string }, options: {
  wait?: boolean; now?: Date; config?: TrendsConfig; fetchImpl?: FetchLike;
} = {}): Promise<CreatorTrends | null> {
  const config = options.config ?? trendsConfig();
  if (config.provider === 'off') return null;
  const seed = trendSeed(creator);
  if (!seed) return null;
  const now = options.now ?? new Date();
  const key = { seed, region: config.region, week: isoWeek(now) };
  const fetchImpl = options.fetchImpl ?? (globalThis.fetch as unknown as FetchLike);
  try {
    const cached = await prisma.searchTrendSnapshot.findUnique({ where: { seed_region_week: key } });
    if (cached && cached.source === 'YOUTUBE_SUGGEST' && config.provider !== 'suggest' && now.getTime() - cached.fetchedAt.getTime() > RETRY_TRENDS_MS) {
      void refresh(prisma, key, config, fetchImpl, now.getTime()).catch(() => undefined);
    }
    if (cached) return { terms: parseTerms(cached.termsJson), source: cached.source, week: cached.week, stale: false };
    if (options.wait) {
      const fetched = await refresh(prisma, key, config, fetchImpl, now.getTime());
      if (fetched) return { ...fetched, week: key.week, stale: false };
    } else {
      void refresh(prisma, key, config, fetchImpl, now.getTime()).catch(() => undefined);
    }
    const older = await prisma.searchTrendSnapshot.findFirst({
      where: { seed, region: config.region, fetchedAt: { gte: new Date(now.getTime() - STALE_MAX_AGE_MS) } }, orderBy: { fetchedAt: 'desc' },
    });
    return older ? { terms: parseTerms(older.termsJson), source: older.source, week: older.week, stale: true } : null;
  } catch {
    return null;
  }
}

/** For tests: forget failures and requests in progress. */
export function resetTrendSourceState() {
  failedUntil.clear();
  inFlight.clear();
  googleBlockedUntil = 0;
}
