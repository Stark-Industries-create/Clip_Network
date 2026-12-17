import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { ParsedFeedVideo } from '../../integrations/scheduler.js';
import { isCreatorPlatformUrl } from '../../integrations/source-connector.js';
import { discoverYouTubeReplays } from './youtube-source.js';
import { youTubeAccessArgs } from './yt-dlp-access.js';

const run = promisify(execFile);

export type RecordingPlatform = 'YOUTUBE' | 'TWITCH' | 'KICK';

const python = () => process.env['YOUTUBE_SOURCE_PYTHON'] || 'python3';
// Missing fields print as JSON null instead of yt-dlp's default "NA", which is not valid JSON.
const ytDlp = ['-m', 'yt_dlp', '--ignore-config', '--socket-timeout', '15', '--retries', '1', '--no-warnings',
  '--output-na-placeholder', 'null'];

/** The channel slug from a Twitch or Kick channel URL, e.g. https://www.twitch.tv/nasa -> "nasa". */
export function channelSlug(platform: 'TWITCH' | 'KICK', channelUrl: string): string | null {
  if (!isCreatorPlatformUrl(platform, channelUrl)) return null;
  const match = new URL(channelUrl).pathname.match(/^\/([A-Za-z0-9_-]{2,40})(?:\/(?:videos)?)?\/?$/);
  return match ? match[1]!.toLowerCase() : null;
}

/** Listing and live URLs for a channel. Kept separate so they can be tested without the network. */
export function recordingUrls(platform: 'TWITCH' | 'KICK', slug: string) {
  return platform === 'TWITCH'
    ? { list: `https://www.twitch.tv/${slug}/videos?filter=archives&sort=time`, live: `https://www.twitch.tv/${slug}` }
    : { list: `https://kick.com/${slug}/videos`, live: `https://kick.com/${slug}` };
}

/** What Twitch reports while it has not made a recording's picture yet: a question mark, the same for every channel. */
export const TWITCH_PLACEHOLDER_PATH = '/404_processing';

/** An https thumbnail URL from a listing, with Twitch's size placeholders filled in. Null while there is no real one. */
function listingThumbnail(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.includes(TWITCH_PLACEHOLDER_PATH)) return null;
  // 1280x720: the cards show these large enough that smaller sizes look soft.
  const filled = raw.replace('%{width}', '1280').replace('%{height}', '720').replace('{width}', '1280').replace('{height}', '720')
    // Looked up on its own, a Twitch recording names the full-size picture, several times as heavy.
    .replace(/(\/thumb\d+)-0x0\./, '$1-1280x720.');
  try {
    const url = new URL(filled);
    return url.protocol === 'https:' && !url.username && !url.password && filled.length < 2000 ? url.href : null;
  } catch { return null; }
}

/**
 * Twitch's flat listing has no date, but VOD thumbnails end with the broadcast's start time in Unix
 * seconds (".../hash_login_streamid_1795550348//thumb/..."). Returns milliseconds, or null.
 */
export function thumbnailEpoch(thumbnail: unknown): number | null {
  if (typeof thumbnail !== 'string') return null;
  const seconds = Number(/_(\d{10})\/+thumb\//.exec(thumbnail)?.[1]);
  // Only plausible times: after Twitch VODs existed (2011) and not in the future.
  return Number.isFinite(seconds) && seconds > 1_300_000_000 && seconds * 1000 <= Date.now() + 86_400_000 ? seconds * 1000 : null;
}

/**
 * Parse one `--print` line from a flat channel listing. Kick URLs carry a yt-dlp fragment that is
 * stripped so the stored URL is the plain public VOD page.
 */
export function parseListingLine(platform: 'TWITCH' | 'KICK', slug: string, line: string): ParsedFeedVideo | null {
  if (!line.startsWith('[')) return null;
  let id: unknown, title: string | null, timestamp: number | null, thumbnail: unknown, duration: unknown;
  try {
    // yt-dlp log lines also start with "[" (e.g. "[download] ..."); only our printed JSON arrays parse.
    [id, title, timestamp, thumbnail, duration] = JSON.parse(line) as [unknown, string | null, number | null, unknown, unknown];
  } catch {
    return null;
  }
  if (typeof id !== 'string') return null;
  const valid = platform === 'TWITCH' ? /^v\d{5,15}$/.test(id) : /^[0-9a-f-]{36}$/.test(id);
  if (!valid) return null;
  const videoUrl = platform === 'TWITCH'
    ? `https://www.twitch.tv/videos/${id.slice(1)}`
    : `https://kick.com/${slug}/videos/${id}`;
  return {
    externalVideoId: id, videoUrl, title: (title || `${slug} broadcast`).slice(0, 300), streamStatus: 'REPLAY', kind: 'STREAM',
    publishedAt: new Date(typeof timestamp === 'number' ? timestamp * 1000 : (thumbnailEpoch(thumbnail) ?? Date.now())),
    thumbnailUrl: listingThumbnail(thumbnail),
    ...(typeof duration === 'number' && Number.isFinite(duration) && duration > 0 ? { durationSec: duration } : {}),
  };
}

/**
 * Run a yt-dlp channel listing. Exit code 101 means `--break-match-filters` stopped at the cursor, which
 * is the normal "caught up" outcome, so its output is returned rather than treated as a failure.
 */
export async function runListing(args: string[], timeout = 90_000) {
  try {
    return (await run(python(), args, { timeout, maxBuffer: 4 * 1024 * 1024 })).stdout;
  } catch (error) {
    const failed = error as { code?: number; stdout?: string };
    if (failed.code === 101 && typeof failed.stdout === 'string') return failed.stdout;
    throw error;
  }
}

/** True while the channel is broadcasting. yt-dlp reports an offline channel as an error. */
async function isLive(url: string) {
  try {
    const { stdout } = await run(python(), [...ytDlp, '--skip-download', '--print', '%(is_live)j', url],
      { timeout: 60_000, maxBuffer: 64 * 1024 });
    return stdout.trim().split(/\r?\n/).at(-1) === 'true';
  } catch (error) {
    const stderr = String((error as { stderr?: string }).stderr ?? '');
    if (/not currently live|is offline|not live/i.test(stderr)) return false;
    throw error;
  }
}

/**
 * Newest-first recordings for a tagged channel on any supported platform. With a cursor, listing stops
 * at the last recording already seen, so missed uploads are caught up after downtime.
 *
 * Twitch and Kick: the archive being recorded during a live broadcast is listed first, so while the
 * channel is live that entry is reported as LIVE and only becomes a REPLAY once the broadcast ends.
 */
export async function discoverRecordings(platform: string, channelUrl: string, cursor?: string | null): Promise<ParsedFeedVideo[]> {
  if (platform === 'YOUTUBE') return discoverYouTubeReplays(channelUrl, cursor);
  if (platform !== 'TWITCH' && platform !== 'KICK') return [];
  const slug = channelSlug(platform, channelUrl);
  if (!slug) throw new Error(`Use a ${platform === 'TWITCH' ? 'twitch.tv' : 'kick.com'} channel URL.`);
  const urls = recordingUrls(platform, slug);
  const knownCursor = cursor && (platform === 'TWITCH' ? /^v\d{5,15}$/ : /^[0-9a-f-]{36}$/).test(cursor) ? cursor : null;
  const [stdout, live] = await Promise.all([
    runListing([...ytDlp, '--flat-playlist',
      ...(knownCursor ? ['--break-match-filters', `id != ${knownCursor}`, '--playlist-end', '50'] : ['--playlist-end', '15']),
      '--print', '[%(id)j,%(title)j,%(timestamp)j,%(thumbnail)j,%(duration)j]', urls.list]),
    isLive(urls.live),
  ]);
  const videos = stdout.trim().split(/\r?\n/).flatMap(line => {
    const parsed = parseListingLine(platform, slug, line.trim());
    return parsed ? [parsed] : [];
  });
  if (live && videos[0]) videos[0] = { ...videos[0], streamStatus: 'LIVE', kind: 'LIVE' };
  return videos;
}

/** A single replay pasted by a person: which platform it is on, and the channel slug when the link shows it. */
export type RecordingLink = { platform: RecordingPlatform; videoUrl: string; slug: string | null };

/**
 * Reads a pasted replay link: twitch.tv/videos/123, youtube.com/watch?v=..., youtu.be/..., youtube.com/live/...,
 * kick.com/name/videos/<id>. Returns null for channel links and anything else. The URL is normalised to https.
 */
export function parseRecordingLink(raw: string): RecordingLink | null {
  let url: URL;
  try {
    url = new URL(/^https?:\/\//i.test(raw.trim()) ? raw.trim() : `https://${raw.trim()}`);
  } catch {
    return null;
  }
  if (url.username || url.password || url.port) return null;
  const host = url.hostname.toLowerCase().replace(/^(www\.|m\.)/, '');
  const parts = url.pathname.split('/').filter(Boolean);
  if (host === 'twitch.tv') {
    const id = parts[0] === 'videos' ? parts[1] : parts[1] === 'videos' ? parts[2] : undefined;
    if (id && /^\d{5,15}$/.test(id)) {
      return { platform: 'TWITCH', videoUrl: `https://www.twitch.tv/videos/${id}`, slug: parts[0] === 'videos' ? null : parts[0]!.toLowerCase() };
    }
  }
  if (host === 'youtube.com' || host === 'youtu.be') {
    const id = host === 'youtu.be' ? parts[0]
      : parts[0] === 'watch' ? url.searchParams.get('v') ?? undefined
        : parts[0] === 'live' ? parts[1] : undefined;
    if (id && /^[\w-]{11}$/.test(id)) return { platform: 'YOUTUBE', videoUrl: `https://www.youtube.com/watch?v=${id}`, slug: null };
  }
  if (host === 'kick.com' && parts[1] === 'videos' && parts[2] && /^[0-9a-f-]{36}$/.test(parts[2]) && /^[\w-]{2,40}$/.test(parts[0]!)) {
    return { platform: 'KICK', videoUrl: `https://kick.com/${parts[0]!.toLowerCase()}/videos/${parts[2]}`, slug: parts[0]!.toLowerCase() };
  }
  return null;
}

/** What a pasted replay is: enough to show it, check it against the plan, and tag its channel. */
export interface RecordingInfo {
  platform: RecordingPlatform;
  externalVideoId: string;
  videoUrl: string;
  title: string;
  /** 0 when the platform did not report a length. */
  durationSec: number;
  thumbnailUrl: string | null;
  publishedAt: Date | null;
  live: boolean;
  channel: { handle: string; displayName: string; channelUrl: string };
}

/** The `--print` fields read for one replay, in order. */
export const RECORDING_FIELDS = '[%(id)j,%(title)j,%(duration)j,%(thumbnail)j,%(timestamp)j,%(live_status)j,%(uploader_id)j,%(uploader)j,%(channel_id)j,%(channel)j]';

/** Parses the printed fields for one replay; null when they do not describe a usable recording. Pure, for tests. */
export function parseRecordingInfo(link: RecordingLink, output: string): RecordingInfo | null {
  const line = output.trim().split(/\r?\n/).reverse().find((row) => row.startsWith('['));
  if (!line) return null;
  let fields: unknown[];
  try { fields = JSON.parse(line) as unknown[]; } catch { return null; }
  const [id, title, duration, thumbnail, timestamp, liveStatus, uploaderId, uploader, channelId, channel] = fields;
  const text = (value: unknown) => (typeof value === 'string' && value.trim() ? value.trim() : null);
  if (!text(id)) return null;
  const externalVideoId = link.platform === 'TWITCH' && /^\d+$/.test(String(id)) ? `v${String(id)}` : String(id);
  let handle: string | null = null;
  let channelUrl: string | null = null;
  if (link.platform === 'YOUTUBE') {
    const at = text(uploaderId);
    if (at && /^@[\w.-]{3,30}$/.test(at)) { handle = at.slice(1); channelUrl = `https://www.youtube.com/${at}`; }
    else if (text(channelId) && /^UC[\w-]{20,}$/.test(String(channelId))) { handle = String(channelId); channelUrl = `https://www.youtube.com/channel/${String(channelId)}`; }
  } else {
    const slug = (link.slug ?? text(uploaderId) ?? text(channel))?.toLowerCase() ?? null;
    if (slug && /^[\w-]{2,40}$/.test(slug)) {
      handle = slug;
      channelUrl = link.platform === 'TWITCH' ? `https://www.twitch.tv/${slug}` : `https://kick.com/${slug}`;
    }
  }
  if (!handle || !channelUrl) return null;
  const seconds = typeof duration === 'number' && Number.isFinite(duration) && duration > 0 ? Math.round(duration) : 0;
  return {
    platform: link.platform, externalVideoId, videoUrl: link.videoUrl,
    title: (text(title) ?? `${handle} broadcast`).slice(0, 300), durationSec: seconds,
    thumbnailUrl: listingThumbnail(thumbnail),
    publishedAt: typeof timestamp === 'number' && Number.isFinite(timestamp) ? new Date(timestamp * 1000) : null,
    live: ['is_live', 'is_upcoming', 'post_live'].includes(String(liveStatus)),
    channel: { handle, displayName: (text(uploader) ?? text(channel) ?? handle).slice(0, 100), channelUrl },
  };
}

/** Looks a pasted replay up on its platform (no download). Throws when the platform cannot be reached. */
export async function lookupRecording(link: RecordingLink): Promise<RecordingInfo | null> {
  const { stdout } = await run(python(), [...ytDlp, ...(link.platform === 'YOUTUBE' ? ['--js-runtimes', 'node', ...youTubeAccessArgs()] : []), '--skip-download', '--no-playlist',
    '--print', RECORDING_FIELDS, link.videoUrl],
    { timeout: 60_000, maxBuffer: 1024 * 1024 });
  return parseRecordingInfo(link, stdout);
}
