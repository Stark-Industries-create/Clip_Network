import { execFile } from 'node:child_process';
import { access } from 'node:fs/promises';
import { promisify } from 'node:util';
import { tryFetchYouTubeChannelVideos, type ParsedFeedVideo } from '../../integrations/scheduler.js';
import { youTubeAccessArgs } from './yt-dlp-access.js';

const run = promisify(execFile);

/** YouTube channel tabs read by discovery, and the kind of video each lists. */
export const YOUTUBE_TABS = ['videos', 'streams', 'shorts'] as const;
export type YouTubeTab = typeof YOUTUBE_TABS[number];
/** Newest entries read from each tab on a first scan (or when its cursor is unknown). */
const TAB_DEPTH: Record<YouTubeTab, number> = { videos: 15, streams: 15, shorts: 10 };

/**
 * Discovery cursors, one per tab, kept in CreatorAccount.discoveryCursor as "videos=ID,streams=ID,shorts=ID".
 * A plain video ID (the format before tabs) is the cursor of the videos tab.
 */
export function parseTabCursors(cursor: string | null | undefined): Partial<Record<YouTubeTab, string>> {
  if (!cursor) return {};
  if (/^[\w-]{11}$/.test(cursor)) return { videos: cursor };
  const cursors: Partial<Record<YouTubeTab, string>> = {};
  for (const part of cursor.split(',')) {
    const [tab, id] = part.split('=');
    if ((YOUTUBE_TABS as readonly string[]).includes(tab ?? '') && id && /^[\w-]{11}$/.test(id)) cursors[tab as YouTubeTab] = id;
  }
  return cursors;
}

export function formatTabCursors(cursors: Partial<Record<YouTubeTab, string>>) {
  return YOUTUBE_TABS.flatMap(tab => cursors[tab] ? [`${tab}=${cursors[tab]}`] : []).join(',') || null;
}

/** The kind of a listed YouTube video, from the tab it was listed on, its live state and its length. */
export function youTubeVideoKind(tab: YouTubeTab, liveStatus: string | null, durationSec?: number): 'VIDEO' | 'STREAM' | 'SHORT' | 'LIVE' {
  if (liveStatus === 'is_live' || liveStatus === 'post_live') return 'LIVE';
  if (tab === 'shorts') return 'SHORT';
  if (tab === 'streams' || liveStatus === 'was_live') return 'STREAM';
  return typeof durationSec === 'number' && durationSec > 0 && durationSec < 180 ? 'SHORT' : 'VIDEO';
}

async function listYouTubeTab(base: string, tab: YouTubeTab, cursor?: string): Promise<ParsedFeedVideo[]> {
  // Exit code 101 means --break-match-filters stopped at the cursor: caught up, not a failure.
  const stdout = await run(process.env['YOUTUBE_SOURCE_PYTHON'] || 'python3', [
    '-m', 'yt_dlp', '--ignore-config', '--js-runtimes', 'node', ...youTubeAccessArgs(), '--flat-playlist',
    ...(cursor ? ['--break-match-filters', `id != ${cursor}`, '--playlist-end', '50'] : ['--playlist-end', String(TAB_DEPTH[tab])]),
    '--socket-timeout', '10', '--retries', '0', '--no-warnings', '--output-na-placeholder', 'null',
    '--print', '[%(id)j,%(live_status)j,%(title)j,%(timestamp)j,%(duration)j]', `${base}/${tab}`,
  ], { timeout: 90_000, maxBuffer: 4 * 1024 * 1024 }).then(result => result.stdout, (error: { code?: number; stdout?: string; stderr?: string }) => {
    if (error.code === 101 && typeof error.stdout === 'string') return error.stdout;
    // A channel without this tab (no Shorts, never streamed) is not an error.
    if (/does not have an? .*tab/i.test(String(error.stderr ?? ''))) return '';
    throw error;
  });
  // One time for every video without a date, so sorting by date keeps the tab's own newest-first order.
  const listedAt = Date.now();
  return stdout.trim().split(/\r?\n/).flatMap((line) => {
    if (!line.startsWith('[')) return [];
    const [id, status, title, timestamp, duration] = JSON.parse(line) as [string, string | null, string, number | null, unknown];
    if (!/^[\w-]{11}$/.test(id) || !title || status === 'is_upcoming') return [];
    if (tab === 'streams' && status && !['is_live', 'post_live', 'was_live'].includes(status)) return [];
    const durationSec = typeof duration === 'number' && Number.isFinite(duration) && duration > 0 ? duration : undefined;
    const streamStatus = status === 'is_live' ? 'LIVE' as const : status === 'post_live' ? 'FINALIZING' as const : 'REPLAY' as const;
    return [{ externalVideoId: id, videoUrl: `https://www.youtube.com/watch?v=${id}`,
      title, streamStatus, kind: youTubeVideoKind(tab, status, durationSec), discoveryTab: tab,
      publishedAt: new Date(typeof timestamp === 'number' ? timestamp * 1000 : listedAt),
      ...(durationSec ? { durationSec } : {}) }];
  });
}

/** When each channel's tabs were last read in full, in this process. */
const lastTabScan = new Map<string, number>();

/**
 * Longest wait between full reads of a channel's tabs (YOUTUBE_FULL_SCAN_MS, default 30 minutes). In between, the
 * channel's public upload feed decides: the tabs are read only when it shows a video the cursors have not seen.
 * A broadcast that is live, or a premiere still to come, is never a cursor, so those channels keep being read on
 * every scan. This keeps yt-dlp's requests to YouTube few, which keeps the shared proxy address from being flagged.
 */
function fullScanEveryMs() {
  const value = Number(process.env['YOUTUBE_FULL_SCAN_MS']);
  return Number.isFinite(value) && value >= 0 ? value : 30 * 60_000;
}

/** Test hook: forget when channels were read. */
export function resetYouTubeScanTimes() {
  lastTabScan.clear();
}

/**
 * A channel's newest uploads, broadcasts and Shorts, read from its Videos, Live and Shorts tabs. A link to one tab
 * (/@name/streams) reads only that tab. With cursors, each tab stops at the last video it already listed. Between
 * full reads, an upload feed whose newest video is already a cursor means nothing is new: no tab is read.
 */
export async function discoverYouTubeReplays(channelUrl: string, cursor?: string | null,
  readFeed: (url: string) => Promise<ParsedFeedVideo[] | null> = tryFetchYouTubeChannelVideos): Promise<ParsedFeedVideo[]> {
  const channel = new URL(channelUrl);
  if (channel.protocol !== 'https:' || !['youtube.com', 'www.youtube.com', 'm.youtube.com'].includes(channel.hostname) ||
    channel.username || channel.password || channel.port) return [];
  const path = channel.pathname.match(/^(\/(?:@[^/]+|channel\/UC[\w-]+))(?:\/(streams|videos|shorts))?\/?$/);
  if (!path) return [];
  const base = new URL(path[1]!, 'https://www.youtube.com').href;
  const tabs: readonly YouTubeTab[] = path[2] ? [path[2] as YouTubeTab] : YOUTUBE_TABS;
  const cursors = parseTabCursors(cursor);
  const seenIds = new Set(Object.values(cursors));
  const readAt = lastTabScan.get(base);
  if (seenIds.size && readAt !== undefined && Date.now() - readAt < fullScanEveryMs()) {
    const feed = await readFeed(channelUrl).catch(() => null);
    if (feed?.[0] && seenIds.has(feed[0].externalVideoId)) return [];
  }
  // One tab after another rather than all at once: fewer requests to YouTube at the same moment.
  // Only the first tab must work; a failing Live or Shorts tab leaves those kinds for the next scan.
  const lists: ParsedFeedVideo[][] = [];
  for (const [index, tab] of tabs.entries()) {
    lists.push(await listYouTubeTab(base, tab, cursors[tab])
      .catch((error: unknown) => { if (index === 0) throw error; return [] as ParsedFeedVideo[]; }));
  }
  lastTabScan.set(base, Date.now());
  // Newest first across tabs; a video listed on two tabs keeps its first entry.
  const seen = new Set<string>();
  return lists.flat().filter(video => !seen.has(video.externalVideoId) && Boolean(seen.add(video.externalVideoId)))
    .sort((a, b) => b.publishedAt.getTime() - a.publishedAt.getTime());
}

/** Where a broadcast stands now: live, ended but still being processed, or over. */
export type LiveState = 'LIVE' | 'FINALIZING' | 'ENDED';

/** yt-dlp's live_status of one video as a LiveState; null when it says nothing usable. */
export function liveStateOf(status: string | null | undefined): LiveState | null {
  if (status === 'is_live') return 'LIVE';
  if (status === 'post_live') return 'FINALIZING';
  if (status === 'was_live' || status === 'not_live') return 'ENDED';
  return null;
}

/**
 * Asks YouTube whether one broadcast is still live (one yt-dlp metadata read, nothing downloaded). Null when the
 * answer is unknown (YouTube unreachable, a bot check, a removed video): the caller then changes nothing.
 */
export async function youTubeLiveState(videoUrl: string): Promise<LiveState | null> {
  try {
    const { stdout } = await run(process.env['YOUTUBE_SOURCE_PYTHON'] || 'python3', [
      '-m', 'yt_dlp', '--ignore-config', '--js-runtimes', 'node', ...youTubeAccessArgs(), '--no-playlist', '--skip-download',
      '--socket-timeout', '10', '--retries', '0', '--no-warnings', '--print', '%(live_status)s', videoUrl,
    ], { timeout: 60_000, maxBuffer: 64 * 1024 });
    return liveStateOf(stdout.trim().split(/\r?\n/).pop());
  } catch {
    return null;
  }
}

/**
 * Read scene changes, pause ends and loud audio moments from one FFmpeg analysis pass.
 * Times are converted from chunk-relative to recording seconds.
 */
export function readRecordingSignals(log: string, start: number, end: number) {
  const scenes: number[] = [];
  const pauses: number[] = [];
  const levels: { t: number; db: number }[] = [];
  let pendingLevelTime: number | undefined;
  for (const line of log.split(/\r?\n/)) {
    if (line.includes('Parsed_showinfo')) {
      const match = /pts_time:([0-9.]+)/.exec(line);
      if (match) scenes.push(start + Number(match[1]));
    } else if (line.includes('Parsed_ametadata')) {
      const time = /pts_time:([0-9.]+)/.exec(line);
      if (time) pendingLevelTime = Number(time[1]);
      const level = /RMS_level=(-?inf|-?[0-9.]+)/.exec(line);
      if (level && pendingLevelTime !== undefined) {
        levels.push({ t: start + pendingLevelTime, db: /inf/.test(level[1]!) ? -120 : Number(level[1]) });
        pendingLevelTime = undefined;
      }
    } else {
      const match = /silence_end: ([0-9.]+)/.exec(line);
      if (match) pauses.push(start + Number(match[1]));
    }
  }
  const sorted = levels.map(level => level.db).sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)] ?? -120;
  const peaks: number[] = [];
  for (const [i, level] of levels.entries()) {
    const louder = level.db >= median + 9 && level.db > -30 &&
      level.db >= (levels[i - 1]?.db ?? -Infinity) && level.db > (levels[i + 1]?.db ?? -Infinity);
    if (louder && level.t - (peaks.at(-1) ?? -Infinity) >= 4) peaks.push(level.t);
  }
  const inRange = (t: number) => Number.isFinite(t) && t >= start && t <= end;
  return {
    beats: [...scenes, ...pauses].filter(inRange).sort((a, b) => a - b),
    peaks: peaks.filter(inRange),
    scenes: scenes.filter(inRange),
  };
}

/** Check the worker's media tools. Without a local model (hosted transcription only), whisper is not needed. */
export async function checkYouTubeSourceTools(modelPath?: string) {
  const python = process.env['YOUTUBE_SOURCE_PYTHON'] || 'python3';
  if (!modelPath) {
    await Promise.all([run(python, ['-m', 'yt_dlp', '--version'], { timeout: 10_000 }), run('ffmpeg', ['-version'], { timeout: 10_000 })]);
    return;
  }
  await access(modelPath);
  const cli = process.env['YOUTUBE_WHISPER_CLI']?.trim();
  if (cli) {
    const vad = process.env['YOUTUBE_WHISPER_VAD_MODEL']?.trim();
    if (!vad) throw new Error('YOUTUBE_WHISPER_VAD_MODEL is required with whisper-cli');
    await access(vad);
  }
  const [, { stdout }] = await Promise.all([
    run(python, ['-m', 'yt_dlp', '--version'], { timeout: 10_000 }),
    cli ? run(cli, ['--help'], { timeout: 10_000 }) : run('ffmpeg', ['-hide_banner', '-filters'], { timeout: 10_000 }),
  ]);
  if (!cli && !/\bwhisper\s+A->A\b/.test(stdout)) throw new Error('Configure whisper-cli or an FFmpeg build with the whisper filter');
}
