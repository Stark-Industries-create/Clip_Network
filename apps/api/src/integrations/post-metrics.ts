import { bearer, META_VERSION, providerRequest, type DirectCredential } from './direct-social.js';

/** One point of a retention curve: [position in the clip 0-1, share of viewers still watching 0-1]. */
export type RetentionPoint = [number, number];
export interface Retention { kind: 'curve' | 'quartiles'; points: RetentionPoint[] }

/**
 * Engagement read from the destination platform itself. The four counts are always present; every
 * other field is set only when the platform reported it, so a missing value never becomes 0.
 */
export interface LiveMetrics {
  views: number;
  likes: number;
  comments: number;
  shares: number;
  /** False when the platform gave no share count (YouTube without Analytics access); `shares` is then 0. */
  sharesReported?: boolean;
  watchTimeAvgSec?: number;
  saves?: number;
  reach?: number;
  avgViewSec?: number;
  avgViewPct?: number;
  hookHoldPct?: number;
  skipRatePct?: number;
  retention?: Retention;
  /** Something the person should know about these numbers, shown next to them (a video nobody can watch). */
  notice?: string;
}

/** What the fetchers know about the post besides its ID. */
export interface MetricsContext {
  /** Length of the posted clip, used to turn watch time into a share of the clip and to find the 3 s point. */
  durationSec?: number | null;
  publishedAt?: Date | null;
  now?: Date;
  /** The account posts publicly, so a video the platform keeps private is a problem worth saying. */
  expectPublic?: boolean;
}

/** For a video that went up private because the account is set to post that way. */
export const YOUTUBE_SET_PRIVATE_NOTICE = 'This video is private on YouTube, so nobody can watch it. Make it public in YouTube Studio.';
export const YOUTUBE_PRIVATE_NOTICE = 'YouTube is keeping this video private, so nobody can watch it. Check its visibility in YouTube Studio.';
export const PRIVATE_NOTICES: readonly string[] = [YOUTUBE_PRIVATE_NOTICE, YOUTUBE_SET_PRIVATE_NOTICE];

/**
 * A notice when YouTube shows the video as private: such a video collects no views, whoever made it private. The
 * words differ when the account itself is set to post privately (or unlisted). YouTube locks every
 * upload from a Google project that has not passed its API audit to private.
 * A video waiting for its own publish time is private on purpose and gets no notice.
 */
export function youtubePrivacyNotice(body: unknown, context: MetricsContext): string | undefined {
  const status = (body as { items?: { status?: { privacyStatus?: string; publishAt?: string } }[] })?.items?.[0]?.status;
  if (context.expectPublic === undefined || status?.privacyStatus !== 'private') return undefined;
  const now = context.now ?? new Date();
  if (status.publishAt && new Date(status.publishAt).getTime() > now.getTime()) return undefined;
  return context.expectPublic ? YOUTUBE_PRIVATE_NOTICE : YOUTUBE_SET_PRIVATE_NOTICE;
}

/** The account's authorization does not include analytics; the user must reconnect it once. */
export class MetricsPermissionError extends Error {}

/** Viewers still watching this many seconds in count as "hooked". */
export const HOOK_HOLD_SEC = 3;
const DAY = 86_400_000;
/** X serves non-public and organic metrics only for posts younger than this. */
const X_PRIVATE_METRICS_MS = 30 * DAY;

const count = (value: unknown) => {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? Math.round(n) : 0;
};
/** A non-negative number, or undefined when the value is missing or not a number. */
const maybe = (value: unknown) => {
  if (value === null || value === undefined || value === '') return undefined;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : undefined;
};
const round1 = (n: number) => Math.round(n * 10) / 10;
const pct = (n: number) => round1(Math.min(100, Math.max(0, n)));
/** Average seconds watched as a share of the clip, when the clip length is known. */
const watchedPct = (avgViewSec: number | undefined, durationSec: number | null | undefined) =>
  avgViewSec !== undefined && durationSec && durationSec > 0 ? pct((avgViewSec / durationSec) * 100) : undefined;
/** Drop undefined fields so callers can spread the result. */
function defined<T extends object>(value: T): { [K in keyof T]?: Exclude<T[K], undefined> } {
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as { [K in keyof T]?: Exclude<T[K], undefined> };
}

export function parseYouTubeStatistics(body: unknown): LiveMetrics | null {
  const stats = (body as { items?: { statistics?: Record<string, unknown> }[] })?.items?.[0]?.statistics;
  if (!stats) return null;
  return { views: count(stats['viewCount']), likes: count(stats['likeCount']), comments: count(stats['commentCount']), shares: 0, sharesReported: false };
}

/** YouTube Analytics reports: `{ columnHeaders: [{ name }], rows: [[...]] }`. */
function analyticsRows(body: unknown) {
  const report = body as { columnHeaders?: { name?: string }[]; rows?: unknown[][] };
  const names = (report?.columnHeaders ?? []).map((h) => h.name ?? '');
  return (report?.rows ?? []).map((row) => new Map(names.map((name, i) => [name, row[i]])));
}

/** Totals for one video: shares, average view duration and percentage. Null when the report has no rows yet. */
export function parseYouTubeAnalytics(body: unknown): Partial<LiveMetrics> | null {
  const row = analyticsRows(body)[0];
  if (!row) return null;
  const shares = maybe(row.get('shares'));
  const avgViewPct = maybe(row.get('averageViewPercentage'));
  return defined({
    ...(shares !== undefined ? { shares: Math.round(shares), sharesReported: true } : {}),
    avgViewSec: maybe(row.get('averageViewDuration')),
    avgViewPct: avgViewPct !== undefined ? pct(avgViewPct) : undefined,
  });
}

/** Share still watching at `ratio`, interpolated between curve points (the curve starts after 0). */
export function retentionAt(points: readonly RetentionPoint[], ratio: number): number | undefined {
  if (!points.length) return undefined;
  if (ratio <= points[0]![0]) return points[0]![1];
  for (let i = 1; i < points.length; i++) {
    const [x1, y1] = points[i]!;
    if (ratio <= x1) {
      const [x0, y0] = points[i - 1]!;
      return x1 === x0 ? y1 : y0 + ((y1 - y0) * (ratio - x0)) / (x1 - x0);
    }
  }
  return points.at(-1)![1];
}

/**
 * The YouTube retention curve (`elapsedVideoTimeRatio` × `audienceWatchRatio`) and the share still
 * watching at HOOK_HOLD_SEC. audienceWatchRatio can exceed 1 when parts are rewatched; it is capped at 1.
 */
export function parseYouTubeRetention(body: unknown, durationSec?: number | null): Pick<LiveMetrics, 'retention' | 'hookHoldPct'> | null {
  const points = analyticsRows(body)
    .map((row) => [maybe(row.get('elapsedVideoTimeRatio')), maybe(row.get('audienceWatchRatio'))] as const)
    .filter((p): p is readonly [number, number] => p[0] !== undefined && p[1] !== undefined)
    .map(([x, y]) => [x, Math.min(1, y)] as RetentionPoint)
    .sort((a, b) => a[0] - b[0]);
  if (!points.length) return null;
  const hold = durationSec && durationSec > 0 ? retentionAt(points, Math.min(1, HOOK_HOLD_SEC / durationSec)) : undefined;
  return defined({ retention: { kind: 'curve' as const, points }, hookHoldPct: hold !== undefined ? pct(hold * 100) : undefined });
}

/** Meta insights: `data: [{ name, values: [{ value }] }]` or `{ name, total_value: { value } }`. */
function metaValues(body: unknown) {
  const rows = (body as { data?: { name?: string; values?: { value?: unknown }[]; total_value?: { value?: unknown } }[] })?.data ?? [];
  const values = new Map<string, unknown>();
  for (const row of rows) {
    if (row.name) values.set(row.name, row.total_value?.value ?? row.values?.at(-1)?.value);
  }
  return values;
}

export function parseInstagramInsights(body: unknown): LiveMetrics {
  const v = metaValues(body);
  return { views: count(v.get('views') ?? v.get('plays')), likes: count(v.get('likes')), comments: count(v.get('comments')), shares: count(v.get('shares')), sharesReported: true };
}

/**
 * Instagram Reels outcome metrics: saves, reach, average watch time (milliseconds) and skip rate
 * (a percentage; Meta labels it "in development", so treat it as an estimate).
 */
export function parseInstagramOutcomes(body: unknown, durationSec?: number | null): Partial<LiveMetrics> {
  const v = metaValues(body);
  const saves = maybe(v.get('saved'));
  const reach = maybe(v.get('reach'));
  const avgMs = maybe(v.get('ig_reels_avg_watch_time'));
  const avgViewSec = avgMs !== undefined ? round1(avgMs / 1000) : undefined;
  const skip = maybe(v.get('reels_skip_rate'));
  return defined({
    saves: saves !== undefined ? Math.round(saves) : undefined,
    reach: reach !== undefined ? Math.round(reach) : undefined,
    avgViewSec, avgViewPct: watchedPct(avgViewSec, durationSec),
    skipRatePct: skip !== undefined ? pct(skip) : undefined,
  });
}

export function parseFacebookReelInsights(body: unknown): LiveMetrics {
  const v = metaValues(body);
  const reactions = v.get('post_video_likes_by_reaction_type');
  const social = v.get('post_video_social_actions') as Record<string, unknown> | undefined;
  const avgMs = Number(v.get('post_video_avg_time_watched'));
  return {
    views: count(v.get('blue_reels_play_count') ?? v.get('fb_reels_total_plays')),
    likes: reactions && typeof reactions === 'object' ? Object.values(reactions).reduce<number>((sum, n) => sum + count(n), 0) : 0,
    comments: count(social?.['COMMENT'] ?? social?.['comment']),
    shares: count(social?.['SHARE'] ?? social?.['share']),
    sharesReported: true,
    ...(Number.isFinite(avgMs) && avgMs > 0 ? { watchTimeAvgSec: Math.round(avgMs / 100) / 10 } : {}),
  };
}

export function parseTikTokVideoQuery(body: unknown): LiveMetrics | null {
  const video = (body as { data?: { videos?: Record<string, unknown>[] } })?.data?.videos?.[0];
  if (!video) return null;
  return { views: count(video['view_count']), likes: count(video['like_count']), comments: count(video['comment_count']), shares: count(video['share_count']), sharesReported: true };
}

export function parseXPublicMetrics(body: unknown): LiveMetrics | null {
  const metrics = (body as { data?: { public_metrics?: Record<string, unknown> } })?.data?.public_metrics;
  if (!metrics) return null;
  const bookmarks = maybe(metrics['bookmark_count']);
  return {
    views: count(metrics['impression_count']), likes: count(metrics['like_count']), comments: count(metrics['reply_count']),
    shares: count(metrics['retweet_count']) + count(metrics['quote_count']), sharesReported: true,
    ...(bookmarks !== undefined ? { saves: Math.round(bookmarks) } : {}),
  };
}

/**
 * X video playback quartiles (owner-only `non_public_metrics` on the attached media): the share of
 * starts reaching 25/50/75/100 %, and an estimated average share watched (trapezoid over the quartiles).
 */
export function parseXPlayback(body: unknown): Pick<LiveMetrics, 'retention' | 'avgViewPct'> | null {
  const media = (body as { includes?: { media?: { non_public_metrics?: Record<string, unknown> }[] } })?.includes?.media
    ?.find((m) => m.non_public_metrics && maybe(m.non_public_metrics['playback_0_count']));
  const m = media?.non_public_metrics;
  const starts = maybe(m?.['playback_0_count']);
  if (!m || !starts) return null;
  const share = (key: string) => Math.min(1, (maybe(m[key]) ?? 0) / starts);
  const [q25, q50, q75, q100] = ['playback_25_count', 'playback_50_count', 'playback_75_count', 'playback_100_count'].map(share) as [number, number, number, number];
  return {
    retention: { kind: 'quartiles', points: [[0, 1], [0.25, q25], [0.5, q50], [0.75, q75], [1, q100]] },
    avgViewPct: pct(25 * (0.5 + q25 + q50 + q75 + 0.5 * q100)),
  };
}

/** Provider requests that fail for missing permissions become MetricsPermissionError. */
async function request<T>(url: string, init: RequestInit = {}) {
  try {
    return await providerRequest<T>(url, init);
  } catch (error) {
    if (error instanceof Error && /HTTP (401|403)\b|rejected the request/.test(error.message)) {
      throw new MetricsPermissionError('Reconnect this account to allow analytics.');
    }
    throw error;
  }
}

/**
 * Extra outcome reads never fail the snapshot: an account connected before the analytics scope was
 * requested, a metric the platform no longer serves, or data that is not processed yet all just
 * leave those fields unset.
 */
async function optional<T>(read: () => Promise<T>): Promise<T | null> {
  try {
    return await read();
  } catch {
    return null;
  }
}

const isoDay = (d: Date) => d.toISOString().slice(0, 10);

async function youtubeMetrics(headers: Record<string, string>, videoId: string, context: MetricsContext): Promise<LiveMetrics | null> {
  const id = encodeURIComponent(videoId);
  const video = await request(`https://www.googleapis.com/youtube/v3/videos?part=statistics,status&id=${id}`, { headers });
  const base = parseYouTubeStatistics(video);
  if (!base) return null;
  const notice = youtubePrivacyNotice(video, context);
  // YouTube Analytics needs the yt-analytics.readonly scope; accounts connected earlier keep the Data API counts only.
  const now = context.now ?? new Date();
  const report = (extra: string) => 'https://youtubeanalytics.googleapis.com/v2/reports?ids=channel%3D%3DMINE'
    + `&startDate=${isoDay(context.publishedAt ?? new Date(now.getTime() - 30 * DAY))}&endDate=${isoDay(now)}&filters=video%3D%3D${id}${extra}`;
  const [totals, curve] = await Promise.all([
    optional(async () => parseYouTubeAnalytics(await providerRequest(report('&metrics=shares,averageViewDuration,averageViewPercentage'), { headers }))),
    optional(async () => parseYouTubeRetention(await providerRequest(report('&dimensions=elapsedVideoTimeRatio&metrics=audienceWatchRatio'), { headers }), context.durationSec)),
  ]);
  return { ...base, ...(totals ?? {}), ...(curve ?? {}), ...(notice ? { notice } : {}) };
}

/**
 * Current engagement for a post published through a direct connection. `externalPostId` is what
 * publishing stored: the Instagram media ID, the YouTube or Facebook video ID, or a TikTok publish ID
 * (resolved here to the public video ID). Returns null while the platform has nothing to report yet.
 */
export async function fetchDirectMetrics(credential: DirectCredential, externalPostId: string, context: MetricsContext = {}): Promise<LiveMetrics | null> {
  const id = encodeURIComponent(externalPostId);
  const headers = bearer(credential.accessToken);
  switch (credential.provider) {
    case 'youtube':
      return youtubeMetrics(headers, externalPostId, context);
    case 'instagram': {
      const base = parseInstagramInsights(await request(
        `https://graph.instagram.com/${META_VERSION}/${id}/insights?metric=views,likes,comments,shares&period=lifetime`, { headers }));
      // Asked separately: an unsupported metric name fails the whole insights request.
      const outcomes = await optional(async () => parseInstagramOutcomes(await providerRequest(
        `https://graph.instagram.com/${META_VERSION}/${id}/insights?metric=saved,reach,ig_reels_avg_watch_time,reels_skip_rate&period=lifetime`, { headers }), context.durationSec));
      return { ...base, ...(outcomes ?? {}) };
    }
    case 'facebook': {
      const metrics = parseFacebookReelInsights(await request(
        `https://graph.facebook.com/${META_VERSION}/${id}/video_insights?metric=blue_reels_play_count,post_video_likes_by_reaction_type,post_video_social_actions,post_video_avg_time_watched`,
        { headers }));
      return { ...metrics, ...defined({ avgViewSec: metrics.watchTimeAvgSec, avgViewPct: watchedPct(metrics.watchTimeAvgSec, context.durationSec) }) };
    }
    case 'tiktok': {
      // Inbox uploads return a publish ID; the public video ID appears once the creator posts it.
      const status = await request<{ data?: { publicaly_available_post_id?: (string | number)[] } }>(
        'https://open.tiktokapis.com/v2/post/publish/status/fetch/',
        { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json; charset=UTF-8' }, body: JSON.stringify({ publish_id: externalPostId }) });
      const videoId = status.data?.publicaly_available_post_id?.[0];
      if (videoId === undefined) return null;
      return parseTikTokVideoQuery(await request(
        'https://open.tiktokapis.com/v2/video/query/?fields=id,view_count,like_count,comment_count,share_count',
        { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json; charset=UTF-8' }, body: JSON.stringify({ filters: { video_ids: [String(videoId)] } }) }));
    }
    case 'x': {
      const base = parseXPublicMetrics(await request(`https://api.x.com/2/tweets/${id}?tweet.fields=public_metrics`, { headers }));
      if (!base) return null;
      const now = context.now ?? new Date();
      const young = !context.publishedAt || now.getTime() - context.publishedAt.getTime() < X_PRIVATE_METRICS_MS;
      const playback = young ? await optional(async () => parseXPlayback(await providerRequest(
        `https://api.x.com/2/tweets/${id}?expansions=attachments.media_keys&media.fields=non_public_metrics`, { headers }))) : null;
      return { ...base, ...(playback ?? {}) };
    }
  }
}
