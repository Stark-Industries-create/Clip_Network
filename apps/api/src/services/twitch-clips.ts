/**
 * Clips that viewers made of a Twitch broadcast, as a highlight signal (docs/ENGINE_SOTA_PLAN.md, A).
 *
 * A viewer clip is a person saying "this moment" while watching, so the moments many viewers clipped, and the clips
 * many people watched, are the closest thing to human highlight labels a past broadcast has. Twitch has no VOD chat
 * API, but Get Clips returns every clip of a channel in a time range with `video_id`, `vod_offset` (where the clip
 * starts in the replay), `duration` and `view_count`.
 *
 * Off unless TWITCH_VIEWER_CLIPS=on and app credentials are set (TWITCH_CLIENT_ID with TWITCH_CLIENT_SECRET, or a
 * ready TWITCH_APP_ACCESS_TOKEN). Every failure (no credentials, a refused token, a deleted replay, a timeout, an
 * unexpected body) gives no peaks: this signal only ever adds to the analysis, it never blocks it.
 */

const HELIX = 'https://api.twitch.tv/helix';
const TOKEN_URL = 'https://id.twitch.tv/oauth2/token';
/** Get Clips pages hold at most 100 clips; a broadcast with more than this many pages is read in part. */
const MAX_PAGES = 10;
const REQUEST_TIMEOUT_MS = 10_000;
/** The whole read (token, video, every page) gives up after this: the analysis waits for it. */
const TOTAL_TIMEOUT_MS = 30_000;
/** Clips made this long after the broadcast ended are not read (old replays would otherwise ask for years). */
const CLIPS_AFTER_END_MS = 7 * 24 * 3600_000;

/**
 * Where the moment sits inside a viewer clip, as a share of its length. A clip covers the seconds before the viewer
 * pressed the button (the default clip ends about where the press was), so the moment that made someone clip is
 * late in it. 0.7 is an estimate, not a measured value: tune it against reviewed clips.
 */
export const CLIP_MOMENT_SHARE = 0.7;
/** Viewer clips whose moments are this close are one moment (several viewers clipping the same reaction). */
export const CLIP_CLUSTER_SEC = 20;

export interface ViewerClip {
  /** Seconds from the start of the replay where the clip starts. */
  vodOffsetSec: number;
  durationSec: number;
  viewCount: number;
}

export interface ViewerClipPeak {
  /** Recording seconds of the moment. */
  atSec: number;
  /** How many viewer clips landed on it. */
  clips: number;
  /** Strength: the sum over its clips of 1 + log10(1 + views). */
  weight: number;
}

/** "3h2m1s", "45m", "59s" (Helix video durations) in seconds, or null. */
export function parseTwitchDuration(text: string): number | null {
  const trimmed = text.trim();
  const match = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/.exec(trimmed);
  if (!match || !trimmed) return null;
  const [, h, m, s] = match;
  return Number(h ?? 0) * 3600 + Number(m ?? 0) * 60 + Number(s ?? 0);
}

/** The numeric id Helix wants from a stored Twitch video id ("v123456789" or "123456789"), or null. */
export function helixVideoId(externalVideoId: string): string | null {
  const match = /^v?(\d{5,15})$/.exec(externalVideoId.trim());
  return match ? match[1]! : null;
}

/**
 * Viewer clips as moments in the recording, strongest first: each clip's moment (CLIP_MOMENT_SHARE into it), moments
 * within CLIP_CLUSTER_SEC of each other merged, and at most `max` kept. Clips outside the recording are ignored.
 */
export function viewerClipPeaks(clips: readonly ViewerClip[], recordingSec: number, max = 24): ViewerClipPeak[] {
  const moments = clips
    .filter((clip) => Number.isFinite(clip.vodOffsetSec) && clip.vodOffsetSec >= 0 && Number.isFinite(clip.durationSec) && clip.durationSec > 0)
    .map((clip) => ({ atSec: clip.vodOffsetSec + clip.durationSec * CLIP_MOMENT_SHARE, weight: 1 + Math.log10(1 + Math.max(0, clip.viewCount || 0)) }))
    .filter((moment) => moment.atSec <= recordingSec)
    .sort((a, b) => a.atSec - b.atSec);
  const clusters: { sum: number; weighted: number; clips: number; last: number }[] = [];
  for (const moment of moments) {
    const open = clusters.at(-1);
    if (open && moment.atSec - open.last <= CLIP_CLUSTER_SEC) {
      open.sum += moment.weight;
      open.weighted += moment.atSec * moment.weight;
      open.clips += 1;
      open.last = moment.atSec;
    } else {
      clusters.push({ sum: moment.weight, weighted: moment.atSec * moment.weight, clips: 1, last: moment.atSec });
    }
  }
  return clusters
    .map((c) => ({ atSec: Math.round((c.weighted / c.sum) * 10) / 10, clips: c.clips, weight: Math.round(c.sum * 1000) / 1000 }))
    .sort((a, b) => b.weight - a.weight || a.atSec - b.atSec)
    .slice(0, Math.max(0, max));
}

export interface TwitchAppCredentials { clientId: string; clientSecret?: string; accessToken?: string }

/** Credentials from the environment when the signal is switched on, else null. */
export function twitchClipCredentials(env: NodeJS.ProcessEnv = process.env): TwitchAppCredentials | null {
  if (env['TWITCH_VIEWER_CLIPS']?.trim().toLowerCase() !== 'on') return null;
  const clientId = env['TWITCH_CLIENT_ID']?.trim();
  const clientSecret = env['TWITCH_CLIENT_SECRET']?.trim();
  const accessToken = env['TWITCH_APP_ACCESS_TOKEN']?.trim();
  if (!clientId || (!clientSecret && !accessToken)) return null;
  return { clientId, ...(clientSecret ? { clientSecret } : {}), ...(accessToken ? { accessToken } : {}) };
}

let cachedToken: { clientId: string; token: string; expiresAt: number } | null = null;

/** Forget the cached app token (tests, or after Twitch refuses it). */
export function resetTwitchTokenCache() { cachedToken = null; }

async function appToken(credentials: TwitchAppCredentials, fetchImpl: typeof fetch, now: number, deadline: AbortSignal): Promise<string | null> {
  if (!credentials.clientSecret) return credentials.accessToken ?? null;
  if (cachedToken && cachedToken.clientId === credentials.clientId && cachedToken.expiresAt > now + 60_000) return cachedToken.token;
  const body = new URLSearchParams({ client_id: credentials.clientId, client_secret: credentials.clientSecret, grant_type: 'client_credentials' });
  const response = await fetchImpl(TOKEN_URL, { method: 'POST', redirect: 'error', body, signal: AbortSignal.any([deadline, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]) });
  if (!response.ok) return credentials.accessToken ?? null;
  const json = await response.json() as { access_token?: unknown; expires_in?: unknown };
  if (typeof json.access_token !== 'string' || !json.access_token) return credentials.accessToken ?? null;
  const ttlSec = typeof json.expires_in === 'number' && json.expires_in > 0 ? json.expires_in : 3600;
  cachedToken = { clientId: credentials.clientId, token: json.access_token, expiresAt: now + ttlSec * 1000 };
  return json.access_token;
}

async function helix(path: string, credentials: TwitchAppCredentials, token: string, fetchImpl: typeof fetch, deadline: AbortSignal): Promise<unknown> {
  const response = await fetchImpl(`${HELIX}${path}`, {
    redirect: 'error', signal: AbortSignal.any([deadline, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]),
    headers: { Authorization: `Bearer ${token}`, 'Client-Id': credentials.clientId },
  });
  if (response.status === 401) resetTwitchTokenCache();
  if (!response.ok) throw new Error(`Twitch ${path.split('?')[0]} answered ${response.status}`);
  return response.json();
}

/**
 * Viewer clips of one Twitch replay: looks the video up (its channel, start and length), then reads the channel's
 * clips made since the broadcast started and keeps those that point into this replay. Throws on a failed request;
 * callers use `twitchViewerClipPeaks`, which turns failures into no peaks.
 */
export async function fetchViewerClips(externalVideoId: string, credentials: TwitchAppCredentials,
  fetchImpl: typeof fetch = fetch, now = Date.now()): Promise<{ clips: ViewerClip[]; recordingSec: number | null }> {
  const id = helixVideoId(externalVideoId);
  if (!id) return { clips: [], recordingSec: null };
  const deadline = AbortSignal.timeout(TOTAL_TIMEOUT_MS);
  const token = await appToken(credentials, fetchImpl, now, deadline);
  if (!token) return { clips: [], recordingSec: null };
  const video = await helix(`/videos?id=${id}`, credentials, token, fetchImpl, deadline) as { data?: { user_id?: unknown; created_at?: unknown; duration?: unknown }[] };
  const row = video.data?.[0];
  const broadcaster = typeof row?.user_id === 'string' ? row.user_id : null;
  const startedMs = typeof row?.created_at === 'string' ? Date.parse(row.created_at) : NaN;
  const recordingSec = typeof row?.duration === 'string' ? parseTwitchDuration(row.duration) : null;
  if (!broadcaster || !/^\d+$/.test(broadcaster) || !Number.isFinite(startedMs) || !recordingSec) return { clips: [], recordingSec };
  // Clips can be made from the replay after the broadcast ends, so the range runs to now, but at most a week past the end.
  const startedAt = new Date(startedMs).toISOString();
  const endMs = startedMs + recordingSec * 1000;
  const endedAt = new Date(Math.max(endMs, Math.min(now, endMs + CLIPS_AFTER_END_MS))).toISOString();
  const clips: ViewerClip[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < MAX_PAGES; page++) {
    const query = new URLSearchParams({ broadcaster_id: broadcaster, started_at: startedAt, ended_at: endedAt, first: '100' });
    if (cursor) query.set('after', cursor);
    const body = await helix(`/clips?${query.toString()}`, credentials, token, fetchImpl, deadline) as {
      data?: { video_id?: unknown; vod_offset?: unknown; duration?: unknown; view_count?: unknown }[]; pagination?: { cursor?: unknown };
    };
    for (const clip of body.data ?? []) {
      if (clip.video_id !== id || typeof clip.vod_offset !== 'number' || typeof clip.duration !== 'number') continue;
      clips.push({ vodOffsetSec: clip.vod_offset, durationSec: clip.duration, viewCount: typeof clip.view_count === 'number' ? clip.view_count : 0 });
    }
    cursor = typeof body.pagination?.cursor === 'string' && body.pagination.cursor ? body.pagination.cursor : null;
    if (!cursor) break;
  }
  return { clips, recordingSec };
}

/**
 * Recording seconds of the moments viewers clipped in a Twitch replay, strongest first, or [] when the signal is
 * off, unavailable or fails. Logs one structured warning on failure.
 */
export async function twitchViewerClipPeaks(externalVideoId: string, recordingSec: number, options: {
  env?: NodeJS.ProcessEnv; fetchImpl?: typeof fetch; max?: number;
} = {}): Promise<number[]> {
  const credentials = twitchClipCredentials(options.env);
  if (!credentials) return [];
  try {
    const { clips } = await fetchViewerClips(externalVideoId, credentials, options.fetchImpl ?? fetch);
    return viewerClipPeaks(clips, recordingSec, options.max).map((peak) => peak.atSec);
  } catch (error) {
    console.warn(JSON.stringify({ level: 'warn', event: 'TWITCH_VIEWER_CLIPS_UNAVAILABLE', reason: (error instanceof Error ? error.message : 'unknown').slice(0, 200) }));
    return [];
  }
}
