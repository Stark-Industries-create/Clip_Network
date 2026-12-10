import { execFile } from 'node:child_process';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { currentYouTubeProxy, isYouTubeBlocked, noteYouTubeBlocked, youTubeAccessArgs, youTubeFetch } from './yt-dlp-access.js';

/**
 * Fetching stretches of a YouTube broadcast that is still live (docs/LIVE_CLIPPING_PLAN.md, spike results).
 *
 * yt-dlp gives the live HLS playlist (`-g`). The playlist lists only the last 30 s to 15 minutes, but every segment
 * URL carries `/sq/N/`, and replacing N fetches older segments as far back as the stream's DVR reaches. Stream time
 * is N x the segment length (#EXT-X-TARGETDURATION: 2 s and 5 s seen, so it is always read, never assumed); the live
 * edge is the last listed segment. Segments are requested at a steady pace (30 a second by default): an unpaced
 * burst of about 100 requests gets HTTP 401 for a while. Segments are joined with ffmpeg's concat demuxer.
 *
 * Every request goes the way yt-dlp-access.ts sends YouTube traffic: yt-dlp with youTubeAccessArgs() and each
 * playlist and segment through youTubeFetch (the WARP proxy in production). The media URLs only work from the
 * address that asked for them, so nothing here ever fetches YouTube media straight from the server, and one fetch
 * keeps one proxy from the yt-dlp call to its last segment (`proxy`), even if YouTube benches that proxy meanwhile.
 */

const execFileAsync = promisify(execFile);

/** Audio only, HLS: the cheapest format that lists numbered segments while the broadcast is live. */
export const LIVE_AUDIO_FORMAT = 'ba[protocol^=m3u8]/233/234';
/** Video for rendering: HLS video up to 1080p plus HLS audio, or one muxed HLS format. */
export const LIVE_VIDEO_FORMAT = 'bv*[protocol^=m3u8][height<=1080]+ba[protocol^=m3u8]/b[protocol^=m3u8][height<=1080]';

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;
export type RunLike = (file: string, args: readonly string[], options: { timeout: number; maxBuffer: number; cwd?: string })
  => Promise<{ stdout: string; stderr: string }>;

export interface LiveFetchDeps {
  /** Every playlist and segment request (default youTubeFetch: through the proxy when one is set). */
  fetch?: FetchLike;
  /** Runs yt-dlp and ffmpeg (default execFile). */
  run?: RunLike;
  /** Segment requests per second (default LIVE_SEGMENTS_PER_SEC or 30). */
  perSecond?: number;
  sleep?: (ms: number) => Promise<void>;
  signal?: AbortSignal;
  /**
   * The proxy for yt-dlp and every request (null: none). Left out, the current one is read once at the start of a
   * probe or a download and kept to its end: the signed playlist and segment URLs work only from the address that
   * asked for them.
   */
  proxy?: string | null;
}

/** `deps` with its proxy fixed to the current one when the caller did not choose one. */
export function pinProxy<T extends LiveFetchDeps>(deps: T): T {
  return deps.proxy === undefined ? { ...deps, proxy: currentYouTubeProxy() } : deps;
}

const defaultRun: RunLike = async (file, args, options) => {
  const result = await execFileAsync(file, [...args], options);
  return { stdout: String(result.stdout), stderr: String(result.stderr) };
};

function depsOf(deps: LiveFetchDeps) {
  const configured = Number(process.env['LIVE_SEGMENTS_PER_SEC'] ?? 30);
  return {
    fetch: deps.fetch ?? ((url: string, init?: RequestInit) => youTubeFetch(url, init ?? {}, deps.proxy)),
    run: deps.run ?? defaultRun,
    perSecond: deps.perSecond ?? (Number.isFinite(configured) && configured > 0 && configured <= 40 ? configured : 30),
    sleep: deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))),
    signal: deps.signal,
  };
}

/** A live HLS media playlist, read once. */
export interface LivePlaylist {
  /** Seconds per segment (#EXT-X-TARGETDURATION). */
  segmentSec: number;
  /** Media sequence of the first listed segment. */
  firstSeq: number;
  /** Media sequence of the newest listed segment: the live edge. */
  lastSeq: number;
  /** One segment URL, used as a template: its `/sq/N/` part selects the segment. */
  template: string;
}

/** Thrown when the stream is not (or no longer) a live HLS stream this module understands. */
export class NotLiveError extends Error {}

/** Thrown when YouTube refuses this server (a bot check); the caller backs off without counting a failure. */
export class LiveBlockedError extends Error {}

/** Reads a live HLS media playlist. Pure. */
export function parseLivePlaylist(text: string, playlistUrl = 'https://invalid.example/'): LivePlaylist {
  const segmentSec = Number(/#EXT-X-TARGETDURATION:(\d+(?:\.\d+)?)/.exec(text)?.[1]);
  const firstSeq = Number(/#EXT-X-MEDIA-SEQUENCE:(\d+)/.exec(text)?.[1]);
  const uris = text.split(/\r?\n/).map((line) => line.trim()).filter((line) => line && !line.startsWith('#'))
    .map((line) => new URL(line, playlistUrl).href);
  if (/#EXT-X-ENDLIST/.test(text)) throw new NotLiveError('The playlist has ended: the broadcast is no longer live');
  if (!(segmentSec > 0) || !Number.isInteger(firstSeq) || !uris[0] || !/\/sq\/\d+/.test(uris[0])) {
    throw new NotLiveError('Not a live HLS playlist with numbered segments');
  }
  return { segmentSec, firstSeq, lastSeq: firstSeq + uris.length - 1, template: uris[0] };
}

/** The URL of segment `seq`. Pure. */
export function segmentUrl(template: string, seq: number) {
  return template.replace(/\/sq\/\d+/, `/sq/${seq}`);
}

/** Stream seconds at the live edge: the end of the newest listed segment. Pure. */
export function liveEdgeSec(list: Pick<LivePlaylist, 'lastSeq' | 'segmentSec'>) {
  return (list.lastSeq + 1) * list.segmentSec;
}

/** Segments that cover [fromSec, toSec) of stream time, as [first, end) sequence numbers. Pure. */
export function segmentRange(list: Pick<LivePlaylist, 'segmentSec' | 'lastSeq'>, fromSec: number, toSec: number) {
  const first = Math.max(0, Math.floor(fromSec / list.segmentSec));
  const end = Math.min(list.lastSeq + 1, Math.ceil(toSec / list.segmentSec));
  return { first, end };
}

/** Playlist URLs for a live YouTube broadcast from yt-dlp (one per stream: video then audio, or one). */
export async function livePlaylistUrls(videoUrl: string, format: string, deps: LiveFetchDeps = {}) {
  const { run } = depsOf(deps);
  const args = ['-m', 'yt_dlp', '--ignore-config', '--no-playlist', '--socket-timeout', '15', '--js-runtimes', 'node',
    ...youTubeAccessArgs(deps.proxy), '-f', format, '-g', videoUrl];
  try {
    const { stdout } = await run(process.env['YOUTUBE_SOURCE_PYTHON'] || 'python3', args, { timeout: 90_000, maxBuffer: 1024 * 1024 });
    const urls = stdout.trim().split(/\r?\n/).map((line) => line.trim()).filter((line) => /^https?:\/\//.test(line));
    if (!urls.length) throw new NotLiveError('yt-dlp returned no live playlist');
    return urls;
  } catch (error) {
    const stderr = String((error as { stderr?: unknown })?.stderr ?? '');
    if (isYouTubeBlocked(stderr)) {
      noteYouTubeBlocked(args);
      throw new LiveBlockedError('YouTube asked this server for a bot check');
    }
    if (/is not currently live|requested format is not available|not available/i.test(stderr)) throw new NotLiveError('The broadcast is not live');
    throw error;
  }
}

export async function readLivePlaylist(playlistUrl: string, deps: LiveFetchDeps = {}): Promise<LivePlaylist> {
  const { fetch, signal } = depsOf(deps);
  const response = await fetch(playlistUrl, { redirect: 'follow', ...(signal ? { signal } : {}) });
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    throw new Error(`Live playlist request failed: HTTP ${response.status}`);
  }
  return parseLivePlaylist(await response.text(), playlistUrl);
}

/** Whether the server still serves segment `seq` (its body is read and dropped). */
async function served(list: LivePlaylist, seq: number, deps: ReturnType<typeof depsOf>) {
  const response = await deps.fetch(segmentUrl(list.template, seq), deps.signal ? { signal: deps.signal } : {});
  await response.arrayBuffer().catch(() => undefined);
  return response.ok;
}

/**
 * The oldest segment the server still serves: how far back the stream's DVR reaches. Binary search between
 * sequence 0 and the first listed segment, assuming the DVR is one unbroken stretch, paced like every request.
 */
export async function oldestServedSeq(list: LivePlaylist, deps: LiveFetchDeps = {}) {
  const resolved = depsOf(deps);
  const pause = () => resolved.sleep(1000 / resolved.perSecond);
  if (await served(list, 0, resolved)) return 0;
  let lo = 0;
  let hi = list.firstSeq;
  while (hi - lo > 1) {
    await pause();
    const mid = Math.floor((lo + hi) / 2);
    if (await served(list, mid, resolved)) hi = mid; else lo = mid;
  }
  return hi;
}

/** Where a live broadcast stands now: its live edge, segment length and the oldest second its DVR still serves. */
export interface LiveProbe {
  edgeSec: number;
  segmentSec: number;
  dvrStartSec: number;
  /** The signed audio playlist URL, so the window's download needs no second yt-dlp call (valid about 6 hours). */
  audioPlaylistUrl: string;
  /** The proxy that asked for it (null: none): the window's download must use the same one. */
  proxy: string | null;
}

export async function probeLiveStream(videoUrl: string, given: LiveFetchDeps = {}): Promise<LiveProbe> {
  const deps = pinProxy(given);
  const [audioPlaylistUrl] = await livePlaylistUrls(videoUrl, LIVE_AUDIO_FORMAT, deps);
  const list = await readLivePlaylist(audioPlaylistUrl!, deps);
  const oldest = await oldestServedSeq(list, deps);
  return { edgeSec: liveEdgeSec(list), segmentSec: list.segmentSec, dvrStartSec: oldest * list.segmentSec, audioPlaylistUrl: audioPlaylistUrl!, proxy: deps.proxy ?? null };
}

/**
 * Downloads segments [first, end) of a live playlist into `dir`, paced at `perSecond` requests a second. A segment
 * that fails is tried again (twice, at a slower pace) before the download gives up: a gap would shift every later
 * time in the window. Returns the files in stream order.
 */
export async function downloadLiveSegments(list: LivePlaylist, first: number, end: number, dir: string, name: string,
  deps: LiveFetchDeps = {}): Promise<string[]> {
  const resolved = depsOf(deps);
  await mkdir(dir, { recursive: true });
  const files = new Map<number, string>();
  const fetchOne = async (seq: number) => {
    const response = await resolved.fetch(segmentUrl(list.template, seq), resolved.signal ? { signal: resolved.signal } : {});
    if (!response.ok) {
      await response.arrayBuffer().catch(() => undefined);
      return response.status;
    }
    const file = join(dir, `${name}.${seq}.seg`);
    await writeFile(file, Buffer.from(await response.arrayBuffer()));
    files.set(seq, file);
    return 200;
  };
  let pending = Array.from({ length: Math.max(0, end - first) }, (_, i) => first + i);
  for (let round = 0; round < 3 && pending.length; round++) {
    // Later rounds go at half the pace, after a pause: a 401 burst passes after a while.
    const perSecond = round ? Math.max(1, resolved.perSecond / 2) : resolved.perSecond;
    if (round) await resolved.sleep(2000 * round);
    const jobs: Promise<number>[] = [];
    for (const [i, seq] of pending.entries()) {
      if (i) await resolved.sleep(1000 / perSecond);
      if (resolved.signal?.aborted) throw resolved.signal.reason ?? new Error('Aborted');
      jobs.push(fetchOne(seq).catch(() => 0));
    }
    const statuses = await Promise.all(jobs);
    pending = pending.filter((_, i) => statuses[i] !== 200);
  }
  if (pending.length) throw new Error(`${pending.length} live segments could not be fetched`);
  return Array.from({ length: Math.max(0, end - first) }, (_, i) => files.get(first + i)!);
}

/** Joins segment files with ffmpeg's concat demuxer, without re-encoding. */
export async function joinSegments(files: readonly string[], dir: string, output: string, deps: LiveFetchDeps = {}) {
  const { run } = depsOf(deps);
  const list = join(dir, `${output}.txt`);
  await writeFile(list, files.map((file) => `file '${file.replace(/\\/g, '/').replace(/'/g, "'\\''")}'`).join('\n'));
  await run('ffmpeg', ['-y', '-v', 'error', '-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', output],
    { cwd: dir, timeout: 300_000, maxBuffer: 1024 * 1024 });
  await Promise.all([...files, list].map((file) => rm(file, { force: true })));
  return join(dir, output);
}

/**
 * The audio of [fromSec, toSec) of a live broadcast as `output` in `dir` (an .m4a). Returns where the file starts in
 * stream time (the start of its first segment, at most one segment before `fromSec`).
 */
export async function fetchLiveAudioWindow(videoUrl: string, fromSec: number, toSec: number, dir: string, output: string,
  given: LiveFetchDeps & { playlistUrl?: string } = {}) {
  const deps = pinProxy(given);
  const playlistUrl = deps.playlistUrl ?? (await livePlaylistUrls(videoUrl, LIVE_AUDIO_FORMAT, deps))[0]!;
  const list = await readLivePlaylist(playlistUrl, deps);
  const { first, end } = segmentRange(list, fromSec, toSec);
  if (end <= first) throw new Error('The live window is not available yet');
  const work = join(dir, 'live-audio');
  try {
    const files = await downloadLiveSegments(list, first, end, work, 'a', deps);
    await rename(await joinSegments(files, work, output, deps), join(dir, output));
  } finally {
    await rm(work, { recursive: true, force: true });
  }
  return { startSec: first * list.segmentSec, segmentSec: list.segmentSec };
}

/**
 * `source.mp4` in `directory` for [fromSec, toSec] of a live broadcast, for rendering: the matching HLS video (up to
 * 1080p) and audio fetched by segment number and muxed. Returns where the file starts in stream time.
 */
export async function fetchLiveSection(videoUrl: string, fromSec: number, toSec: number, directory: string, given: LiveFetchDeps = {}) {
  const deps = pinProxy(given);
  const urls = await livePlaylistUrls(videoUrl, LIVE_VIDEO_FORMAT, deps);
  const { run } = depsOf(deps);
  const work = join(directory, 'live-section');
  try {
    const lists = await Promise.all(urls.slice(0, 2).map((url) => readLivePlaylist(url, deps)));
    // Both streams start on the same segment boundary: use the longer segment length so the cut lines up.
    const startSec = Math.max(...lists.map((list) => Math.floor(fromSec / list.segmentSec) * list.segmentSec));
    const joined: string[] = [];
    for (const [i, list] of lists.entries()) {
      const { first, end } = segmentRange(list, startSec, toSec);
      if (end <= first) throw new Error('This part of the broadcast is not available yet');
      const files = await downloadLiveSegments(list, first, end, work, `s${i}`, deps);
      joined.push(await joinSegments(files, work, `stream${i}.ts`, deps));
    }
    const inputs = joined.flatMap((file) => ['-i', file]);
    const maps = joined.length === 2 ? ['-map', '0:v:0', '-map', '1:a:0'] : ['-map', '0:v:0', '-map', '0:a:0?'];
    await run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...inputs, ...maps, '-c:v', 'copy',
      '-af', 'aresample=async=1:first_pts=0', '-c:a', 'aac', '-movflags', '+faststart', join(directory, 'source.mp4')],
    { cwd: directory, timeout: 180_000, maxBuffer: 1024 * 1024 });
    return { startSec };
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}
