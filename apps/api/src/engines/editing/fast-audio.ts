import { open } from 'node:fs/promises';
import { runPool } from '../../services/run-pool.js';

/**
 * Fast audio for recording analysis.
 *
 * Speech analysis needs 16 kHz mono, so the smallest audio-only format is enough: YouTube's 139 (HE-AAC,
 * ~49 kbps) or 249/250 (Opus, ~50-60 kbps) are 2.6x smaller than 140 (AAC, 129 kbps). One plain download of
 * that file runs at the rate YouTube allows a single connection (measured in the worker container on a 5.5 h
 * broadcast: format 140 in 30-145 s depending on the hour, format 139 in 39 s), but many 10 MB byte ranges at
 * once are not held back: format 139 in 8 parallel ranges took 3.7 s (8.5 s with resolving the URL).
 *
 * The URL comes from the yt-dlp call that already reads the recording's duration, so no extra extraction
 * is made. Only direct HTTPS media on YouTube's CDN is fetched this way; anything else (Twitch and Kick HLS,
 * unknown sizes, another host) falls back to yt-dlp with concurrent fragments.
 */

/** Smallest speech-grade audio first; plain best audio, then best overall, when those do not exist. */
export const ANALYSIS_AUDIO_FORMAT = '139/249/250/ba[protocol^=http][abr<=96]/ba[ext=m4a]/ba/b';

/** Extra yt-dlp arguments that print the chosen audio format after the fields the caller prints. */
export const AUDIO_SOURCE_PRINTS = ['-f', ANALYSIS_AUDIO_FORMAT, '--ignore-no-formats-error',
  '--print', '%(format_id)s', '--print', '%(protocol)s', '--print', '%(ext)s', '--print', '%(filesize)s', '--print', '%(url)s'];

export interface AudioSource {
  formatId: string;
  protocol: string;
  ext: string;
  sizeBytes: number;
  url: string;
}

/** One request covers at most this much: larger single requests are slowed down by YouTube. */
export const RANGE_PIECE_BYTES = 10 * 1024 * 1024;

/** Parallel range requests per download (`AUDIO_DOWNLOAD_CONNECTIONS`, 1-32, default 8). */
export function audioConnections() {
  const value = Number(process.env['AUDIO_DOWNLOAD_CONNECTIONS'] ?? 8);
  return Number.isInteger(value) && value >= 1 && value <= 32 ? value : 8;
}

/**
 * The audio format lines printed by AUDIO_SOURCE_PRINTS (format, protocol, extension, size, URL), or null when
 * they do not describe a direct HTTPS file on YouTube's CDN with a known size. Pure, for tests.
 */
export function parseAudioSource(lines: readonly (string | undefined)[]): AudioSource | null {
  const [formatId, protocol, ext, size, url] = lines.map((line) => (line ?? '').trim());
  const sizeBytes = Number(size);
  if (!formatId || formatId === 'null' || !url || !/^https?$/.test(protocol ?? '') || !(sizeBytes > 0) || !/^[a-z0-9]{2,5}$/.test(ext ?? '')) return null;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:' || !parsed.hostname.endsWith('.googlevideo.com')) return null;
  } catch {
    return null;
  }
  return { formatId, protocol: protocol!, ext: ext!, sizeBytes, url };
}

/** Inclusive byte ranges of at most `piece` bytes covering `size` bytes. Pure, for tests. */
export function planByteRanges(size: number, piece = RANGE_PIECE_BYTES) {
  const ranges: { from: number; to: number }[] = [];
  for (let from = 0; from < size; from += piece) ranges.push({ from, to: Math.min(size, from + piece) - 1 });
  return ranges;
}

/** googlevideo.com takes the range as a query parameter, which is served at full speed. */
export function rangeUrl(url: string, from: number, to: number) {
  const parsed = new URL(url);
  parsed.searchParams.set('range', `${from}-${to}`);
  return parsed.href;
}

/**
 * Download `source` into `path` in parallel byte ranges, each written at its own offset. Every range is
 * retried twice; a short or failed range fails the download (the caller then falls back to yt-dlp).
 */
export async function downloadAudioRanges(source: AudioSource, path: string,
  options: { connections?: number; signal?: AbortSignal; fetchImpl?: typeof fetch; pieceBytes?: number } = {}) {
  const doFetch = options.fetchImpl ?? fetch;
  const file = await open(path, 'w');
  try {
    await runPool(planByteRanges(source.sizeBytes, options.pieceBytes), options.connections ?? audioConnections(), async ({ from, to }) => {
      let lastError: unknown;
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          const response = await doFetch(rangeUrl(source.url, from, to), {
            redirect: 'follow', signal: AbortSignal.any([AbortSignal.timeout(60_000), ...(options.signal ? [options.signal] : [])]),
          });
          if (!response.ok) throw new Error(`Audio range request failed (${response.status})`);
          const body = Buffer.from(await response.arrayBuffer());
          if (body.length !== to - from + 1) throw new Error('Audio range came back short');
          await file.write(body, 0, body.length, from);
          return;
        } catch (error) {
          lastError = error;
          if (options.signal?.aborted) throw error;
        }
      }
      throw lastError;
    });
  } finally {
    await file.close();
  }
  return source.sizeBytes;
}

/** yt-dlp arguments for the fallback download: the same small format, fragments fetched in parallel (HLS, DASH). */
export function fallbackAudioArgs() {
  return ['--no-progress', '-N', String(audioConnections()), '-f', ANALYSIS_AUDIO_FORMAT];
}
