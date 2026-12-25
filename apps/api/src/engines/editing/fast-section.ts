import { execFile } from 'node:child_process';
import { open } from 'node:fs/promises';
import { promisify } from 'node:util';
import { runPool } from '../../services/run-pool.js';
import { rangeUrl } from './fast-audio.js';

/**
 * Fast clip sections from YouTube.
 *
 * yt-dlp's `--download-sections` hands the media URLs to ffmpeg, which reads them over one connection at the
 * rate YouTube allows it: 37 s for 32 s of an 11-hour broadcast, measured in the worker container (ffmpeg on
 * the direct URLs alone took 77 s). YouTube's adaptive MP4 files are fragmented and start with an index (the
 * `sidx` box) listing every fragment's byte size and duration, so the fragments that cover the clip are known
 * before any media is read. Those bytes are fetched in parallel ranges, written after the file's header
 * (`ftyp` + `moov`), and ffmpeg cuts the exact section from that small file.
 *
 * Only MP4 with a `sidx` index is handled; WebM, HLS (Twitch, Kick) and anything unexpected throw, and the
 * caller falls back to yt-dlp.
 */

export interface SidxReference {
  /** Byte offset of the fragment in the file. */
  offset: number;
  size: number;
  /** Seconds from the start of the media. */
  startSec: number;
  durationSec: number;
}

export interface Mp4Index {
  /** Bytes of `ftyp` and `moov`, written before the fragments. */
  headerEnd: number;
  references: SidxReference[];
}

interface Box { type: string; start: number; size: number; headerSize: number }

/** Top-level boxes in `buffer` (the start of a file); the last may run past the end of the buffer. Pure. */
export function readTopBoxes(buffer: Buffer): Box[] {
  const boxes: Box[] = [];
  let at = 0;
  while (at + 8 <= buffer.length) {
    let size = buffer.readUInt32BE(at);
    const type = buffer.toString('latin1', at + 4, at + 8);
    let headerSize = 8;
    if (size === 1) {
      if (at + 16 > buffer.length) break;
      size = Number(buffer.readBigUInt64BE(at + 8));
      headerSize = 16;
    }
    if (size < headerSize) break;
    boxes.push({ type, start: at, size, headerSize });
    at += size;
  }
  return boxes;
}

/**
 * The header end and fragment list of a fragmented MP4 from its first bytes, or how many bytes to read when
 * the index is not all there yet. Throws when the file has no usable index. Pure, for tests.
 */
export function parseMp4Index(buffer: Buffer): { index: Mp4Index } | { needBytes: number } {
  const boxes = readTopBoxes(buffer);
  const moov = boxes.find((box) => box.type === 'moov');
  const sidx = boxes.find((box) => box.type === 'sidx');
  if (boxes.some((box) => box.type === 'moof' || box.type === 'mdat') && (!moov || !sidx)) throw new Error('Media has no fragment index');
  if (!moov || !sidx) {
    const last = boxes[boxes.length - 1];
    const needBytes = last ? last.start + last.size : 0;
    if (needBytes <= buffer.length) throw new Error('Media has no fragment index');
    return { needBytes };
  }
  if (sidx.start + sidx.size > buffer.length) return { needBytes: sidx.start + sidx.size };
  if (moov.start > sidx.start) throw new Error('Unexpected box order');
  let at = sidx.start + sidx.headerSize;
  const version = buffer.readUInt8(at);
  at += 8; // version and flags, reference_ID
  const timescale = buffer.readUInt32BE(at); at += 4;
  let earliest: number;
  let firstOffset: number;
  if (version === 0) {
    earliest = buffer.readUInt32BE(at); firstOffset = buffer.readUInt32BE(at + 4); at += 8;
  } else {
    earliest = Number(buffer.readBigUInt64BE(at)); firstOffset = Number(buffer.readBigUInt64BE(at + 8)); at += 16;
  }
  at += 2; // reserved
  const count = buffer.readUInt16BE(at); at += 2;
  if (!timescale || !count) throw new Error('Empty fragment index');
  if (at + count * 12 > sidx.start + sidx.size) throw new Error('Fragment index is cut short');
  let offset = sidx.start + sidx.size + firstOffset;
  let time = earliest;
  const references: SidxReference[] = [];
  for (let i = 0; i < count; i++) {
    const word = buffer.readUInt32BE(at);
    if (word >>> 31) throw new Error('Nested fragment index');
    const size = word & 0x7fffffff;
    const duration = buffer.readUInt32BE(at + 4);
    references.push({ offset, size, startSec: time / timescale, durationSec: duration / timescale });
    offset += size;
    time += duration;
    at += 12;
  }
  // The header is everything before the index: ftyp and moov (YouTube writes nothing else there).
  return { index: { headerEnd: sidx.start, references } };
}

/** The bytes of the fragments that cover [fromSec, toSec], or null outside the media. Pure, for tests. */
export function pickFragments(references: readonly SidxReference[], fromSec: number, toSec: number) {
  const chosen = references.filter((ref) => ref.startSec + ref.durationSec > fromSec && ref.startSec < toSec);
  if (!chosen.length) return null;
  const first = chosen[0]!;
  const last = chosen[chosen.length - 1]!;
  return { from: first.offset, to: last.offset + last.size - 1, startSec: first.startSec };
}

/** Parallel range requests for one stream of a section (`SECTION_DOWNLOAD_CONNECTIONS`, 1-32, default 8). */
export function sectionConnections() {
  const value = Number(process.env['SECTION_DOWNLOAD_CONNECTIONS'] ?? 8);
  return Number.isInteger(value) && value >= 1 && value <= 32 ? value : 8;
}

/** Only direct HTTPS media on YouTube's CDN; anything else goes to yt-dlp. */
export function isYouTubeMediaUrl(url: string) {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' && parsed.hostname.endsWith('.googlevideo.com');
  } catch {
    return false;
  }
}

type FetchOptions = { signal?: AbortSignal; fetchImpl?: typeof fetch };

async function fetchRange(url: string, from: number, to: number, options: FetchOptions, exact = true) {
  const doFetch = options.fetchImpl ?? fetch;
  let lastError: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const response = await doFetch(rangeUrl(url, from, to), {
        redirect: 'follow', signal: AbortSignal.any([AbortSignal.timeout(60_000), ...(options.signal ? [options.signal] : [])]),
      });
      if (!response.ok) throw new Error(`Section range request failed (${response.status})`);
      const body = Buffer.from(await response.arrayBuffer());
      // The first read of a file may be longer than the file; every later range must come back whole.
      if (exact ? body.length !== to - from + 1 : !body.length) throw new Error('Section range came back short');
      return body;
    } catch (error) {
      lastError = error;
      if (options.signal?.aborted) throw error;
    }
  }
  throw lastError;
}

/** Pieces of a section request: small, so a 15-20 MB section still spreads over every connection. */
const SECTION_PIECE_BYTES = 2 * 1024 * 1024;

/**
 * Write the header and the fragments covering [fromSec, toSec] of one YouTube MP4 stream to `path`.
 * Returns where the written media starts (seconds from the start of the recording).
 */
export async function downloadMp4Section(url: string, fromSec: number, toSec: number, path: string,
  options: FetchOptions & { connections?: number } = {}) {
  if (!isYouTubeMediaUrl(url)) throw new Error('Not a YouTube media URL');
  let head = await fetchRange(url, 0, 256 * 1024 - 1, options, false);
  let parsed = parseMp4Index(head);
  if ('needBytes' in parsed) {
    if (parsed.needBytes > 8 * 1024 * 1024) throw new Error('Media header too large');
    head = await fetchRange(url, 0, parsed.needBytes - 1, options);
    parsed = parseMp4Index(head);
    if ('needBytes' in parsed) throw new Error('Media header incomplete');
  }
  const { index } = parsed;
  const span = pickFragments(index.references, fromSec, toSec);
  if (!span) throw new Error('Section is outside the recording');
  const pieces: { from: number; to: number }[] = [];
  for (let from = span.from; from <= span.to; from += SECTION_PIECE_BYTES) pieces.push({ from, to: Math.min(span.to, from + SECTION_PIECE_BYTES - 1) });
  const file = await open(path, 'w');
  try {
    await file.write(head, 0, index.headerEnd, 0);
    await runPool(pieces, options.connections ?? sectionConnections(), async ({ from, to }) => {
      const body = await fetchRange(url, from, to, options);
      await file.write(body, 0, body.length, index.headerEnd + (from - span.from));
    });
  } finally {
    await file.close();
  }
  return span.startSec;
}

/**
 * ffmpeg arguments that cut [fromSec, toSec] from the two partial files (video and audio, each starting at its
 * own `startSec` in the recording) into `out`: video copied from the keyframe before the cut, as yt-dlp's
 * sections are; audio re-encoded with its clock starting at zero. Pure, for tests.
 */
export function sectionMuxArgs(video: { path: string; startSec: number }, audio: { path: string; startSec: number },
  fromSec: number, toSec: number, out: string) {
  const offset = (startSec: number) => Math.max(0, fromSec - startSec).toFixed(3);
  return ['-hide_banner', '-loglevel', 'error',
    '-ss', offset(video.startSec), '-i', video.path,
    '-ss', offset(audio.startSec), '-i', audio.path,
    '-t', (toSec - fromSec).toFixed(3), '-map', '0:v:0', '-map', '1:a:0',
    '-c:v', 'copy', '-af', 'aresample=async=1:first_pts=0', '-c:a', 'aac', out];
}

/**
 * Fast clip sections from Twitch and Kick recordings (HLS).
 *
 * yt-dlp hands the playlist to ffmpeg, which reads the segments one after another: 9.4 s for 32 s of a
 * 7.9-hour Twitch broadcast in the worker container. The media playlist lists every segment and its length,
 * so the few segments covering the clip are fetched in parallel, joined and cut by ffmpeg: 4.0 s for the same
 * section. MPEG-TS segments join byte for byte. fMP4 segments (EXT-X-MAP, which Twitch serves for newer
 * recordings at every quality) join the same way after their init segment, written once at the start. Master
 * playlists, encryption, byte ranges and a discontinuity or a change of init segment inside the section throw,
 * and the caller falls back to yt-dlp.
 */

export interface HlsSegment {
  uri: string;
  startSec: number;
  durationSec: number;
  /** A timestamp jump before this segment (EXT-X-DISCONTINUITY), or a new init segment. */
  discontinuity: boolean;
  /** The fMP4 init segment (EXT-X-MAP URI) this segment needs in front of it; absent for MPEG-TS. */
  map?: string;
}

/** The URI of an EXT-X-MAP tag. Byte-range init segments are refused like other byte ranges. */
function mapUri(line: string) {
  if (/BYTERANGE=/.test(line)) throw new Error('Unsupported HLS segments');
  const uri = /URI="([^"]+)"/.exec(line)?.[1];
  if (!uri) throw new Error('Unsupported HLS segments');
  return uri;
}

/** The segments of an HLS media playlist with their times. Throws for anything this path cannot join. Pure. */
export function parseHlsPlaylist(text: string): HlsSegment[] {
  const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  if (lines[0] !== '#EXTM3U') throw new Error('Not an HLS playlist');
  const segments: HlsSegment[] = [];
  let time = 0;
  let duration: number | null = null;
  let discontinuity = false;
  let map: string | undefined;
  for (const line of lines.slice(1)) {
    if (line.startsWith('#EXT-X-STREAM-INF')) throw new Error('Master playlist');
    if (line.startsWith('#EXT-X-BYTERANGE')) throw new Error('Unsupported HLS segments');
    if (line.startsWith('#EXT-X-MAP')) {
      const next = mapUri(line);
      // A different init segment cannot be joined to the fragments before it.
      if (map !== undefined && next !== map) discontinuity = true;
      map = next;
      continue;
    }
    if (line.startsWith('#EXT-X-KEY') && !/METHOD=NONE/.test(line)) throw new Error('Encrypted HLS');
    if (line.startsWith('#EXT-X-DISCONTINUITY')) discontinuity = true;
    else if (line.startsWith('#EXTINF:')) {
      const value = Number.parseFloat(line.slice(8));
      if (!Number.isFinite(value) || value <= 0 || value > 600) throw new Error('Bad segment length');
      duration = value;
    } else if (!line.startsWith('#')) {
      if (duration === null) throw new Error('Segment without a length');
      segments.push({ uri: line, startSec: time, durationSec: duration, discontinuity, ...(map ? { map } : {}) });
      time += duration;
      duration = null;
      discontinuity = false;
    }
  }
  if (!segments.length) throw new Error('Empty HLS playlist');
  return segments;
}

/** The segments covering [fromSec, toSec], or null outside the media or across a discontinuity. Pure. */
export function pickHlsSegments(segments: readonly HlsSegment[], fromSec: number, toSec: number) {
  const chosen = segments.filter((segment) => segment.startSec + segment.durationSec > fromSec && segment.startSec < toSec);
  if (!chosen.length || chosen.slice(1).some((segment) => segment.discontinuity)) return null;
  return { segments: chosen, startSec: chosen[0]!.startSec };
}

/** Twitch's and Kick's video CDNs, over HTTPS only; anything else goes to yt-dlp. */
export function isHlsMediaUrl(url: string) {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' && !parsed.username && !parsed.password && !parsed.port
      && /(^|\.)(cloudfront\.net|ttvnw\.net|live-video\.net|kick\.com)$/.test(parsed.hostname);
  } catch {
    return false;
  }
}

async function fetchWhole(url: string, options: FetchOptions) {
  const doFetch = options.fetchImpl ?? fetch;
  let lastError: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const response = await doFetch(url, {
        redirect: 'error', signal: AbortSignal.any([AbortSignal.timeout(60_000), ...(options.signal ? [options.signal] : [])]),
      });
      if (!response.ok) throw new Error(`HLS request failed (${response.status})`);
      const body = Buffer.from(await response.arrayBuffer());
      if (!body.length) throw new Error('HLS request came back empty');
      return body;
    } catch (error) {
      lastError = error;
      if (options.signal?.aborted) throw error;
    }
  }
  throw lastError;
}

/** At most this many bytes of segments for one section (about 10 minutes of 1080p60). */
const MAX_HLS_SECTION_BYTES = 1024 * 1024 * 1024;

/**
 * Write the segments covering [fromSec, toSec] of an HLS recording to `path`, joined in order (after the init
 * segment for fMP4).
 * Returns where the written media starts (seconds from the start of the recording).
 */
export async function downloadHlsSection(playlistUrl: string, fromSec: number, toSec: number, path: string,
  options: FetchOptions & { connections?: number } = {}) {
  if (!isHlsMediaUrl(playlistUrl)) throw new Error('Not an HLS media URL');
  const playlist = parseHlsPlaylist((await fetchWhole(playlistUrl, options)).toString('utf8'));
  const span = pickHlsSegments(playlist, fromSec, toSec);
  if (!span) throw new Error('Section is outside the recording or crosses a discontinuity');
  const urls = span.segments.map((segment) => new URL(segment.uri, playlistUrl).href);
  const init = initUrl(span.segments, playlistUrl);
  if (!urls.every(isHlsMediaUrl) || (init && !isHlsMediaUrl(init))) throw new Error('Segment is not on the media CDN');
  if (init) urls.unshift(init);
  const bodies: Buffer[] = new Array(urls.length);
  let total = 0;
  await runPool(urls.map((url, index) => ({ url, index })), options.connections ?? sectionConnections(), async ({ url, index }) => {
    const body = await fetchWhole(url, options);
    total += body.length;
    if (total > MAX_HLS_SECTION_BYTES) throw new Error('Recording section is too large');
    bodies[index] = body;
  });
  const file = await open(path, 'w');
  try {
    for (const body of bodies) await file.write(body);
  } finally {
    await file.close();
  }
  return span.startSec;
}

/** The init segment the segments share, resolved against the playlist; null for MPEG-TS. */
function initUrl(segments: readonly HlsSegment[], playlistUrl: string) {
  const map = segments[0]?.map;
  if (!map) return null;
  if (segments.some((segment) => segment.map !== map)) throw new Error('Segments use different init segments');
  return new URL(map, playlistUrl).href;
}

/**
 * ffmpeg arguments that write joined segments starting at `startSec` into `out`, up to `toSec`. The file keeps the
 * whole first segment, which starts on a keyframe: seeking into MPEG-TS while copying drops the picture up to the
 * next keyframe but not the sound, so clips opened on a frozen picture or came out short. Pure.
 */
export function hlsCutArgs(input: { path: string; startSec: number }, toSec: number, out: string, searchArgs: readonly string[] = []) {
  return ['-hide_banner', '-loglevel', 'error', '-y', ...searchArgs, '-i', input.path,
    '-t', (toSec - input.startSec).toFixed(3), '-map', '0:v:0', '-map', '0:a:0',
    '-c:v', 'copy', '-af', 'aresample=async=1:first_pts=0', '-c:a', 'aac', out];
}

/** Reads up to two minutes of a file to find its streams, where ffmpeg otherwise stops after about five seconds. */
export const LONG_STREAM_SEARCH = ['-probesize', '400M', '-analyzeduration', '120M'];

/**
 * Cut joined segments into `source.mp4` in `directory`. A section whose sound starts late (the streamer's encoder sent
 * picture only at first) looks silent to ffmpeg's short search, and the cut failed with "matches no streams": such a
 * section is searched again in full. The full search costs CPU, so it is not the default.
 */
export async function cutHlsSection(input: { path: string; startSec: number }, toSec: number, directory: string, timeout = 120_000) {
  const cut = (searchArgs: readonly string[] = []) => promisify(execFile)('ffmpeg', hlsCutArgs(input, toSec, 'source.mp4', searchArgs),
    { cwd: directory, timeout, maxBuffer: 256 * 1024 });
  try {
    await cut();
  } catch (error) {
    if (!/matches no streams/.test(String((error as { stderr?: unknown }).stderr ?? ''))) throw error;
    await cut(LONG_STREAM_SEARCH);
  }
}

/** Segments fetched together when downloading a whole HLS stream; each batch is written in order before the next. */
const HLS_BATCH_SEGMENTS = 64;

/**
 * Write every segment of an HLS media playlist to `path`, in order, fetched in parallel (`connections` at a time,
 * in batches so memory stays bounded). For recording audio on Twitch and Kick: 7.9 hours of Twitch's audio-only
 * stream (2,843 segments) in about 25 s in the worker container, against 158 s through yt-dlp. Returns the bytes
 * written. Throws for playlists `parseHlsPlaylist` refuses and hosts off the platforms' CDNs; the caller falls back.
 */
export async function downloadHlsMedia(playlistUrl: string, path: string,
  options: FetchOptions & { connections?: number; maxBytes?: number } = {}) {
  if (!isHlsMediaUrl(playlistUrl)) throw new Error('Not an HLS media URL');
  const segments = parseHlsPlaylist((await fetchWhole(playlistUrl, options)).toString('utf8'));
  const urls = segments.map((segment) => new URL(segment.uri, playlistUrl).href);
  const init = initUrl(segments, playlistUrl);
  if (!urls.every(isHlsMediaUrl) || (init && !isHlsMediaUrl(init))) throw new Error('Segment is not on the media CDN');
  if (init) urls.unshift(init);
  const connections = options.connections ?? Math.max(16, sectionConnections());
  const maxBytes = options.maxBytes ?? 4 * 1024 * 1024 * 1024;
  let written = 0;
  const file = await open(path, 'w');
  try {
    for (let start = 0; start < urls.length; start += HLS_BATCH_SEGMENTS) {
      const batch = urls.slice(start, start + HLS_BATCH_SEGMENTS);
      const bodies = await runPool(batch, connections, (url) => fetchWhole(url, options));
      for (const body of bodies) {
        written += body.length;
        if (written > maxBytes) throw new Error('Recording audio is too large');
        await file.write(body);
      }
    }
  } finally {
    await file.close();
  }
  return written;
}

/**
 * The HLS playlist of the audio format printed by AUDIO_SOURCE_PRINTS (format, protocol, extension, size, URL), when
 * it is HLS on Twitch's or Kick's CDN (Twitch's `Audio_Only`); null otherwise. Pure, for tests.
 */
export function hlsAudioPlaylist(lines: readonly (string | undefined)[]) {
  const [formatId, protocol, , , url] = lines.map((line) => (line ?? '').trim());
  if (!formatId || formatId === 'null' || !/^m3u8/.test(protocol ?? '') || !url || !isHlsMediaUrl(url)) return null;
  return new URL(url).pathname.endsWith('.m3u8') ? url : null;
}
