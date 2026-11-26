import { createWriteStream } from 'node:fs';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

/**
 * Stock cutaway footage from Pexels (free for commercial use, no attribution required by its licence).
 * Needs `PEXELS_API_KEY` (environment or Admin > Integrations). Without it only the workspace's own
 * uploaded footage is used, and the style editor says stock footage is not set up.
 */

const SEARCH_URL = 'https://api.pexels.com/videos/search';
const MAX_BYTES = 60 * 1024 * 1024;

export function isStockFootageConfigured() {
  return Boolean(process.env['PEXELS_API_KEY']?.trim());
}

interface PexelsFile { link?: string; width?: number; height?: number; file_type?: string }
interface PexelsVideo { id?: number; duration?: number; video_files?: PexelsFile[] }

/** The download link must stay on Pexels' own hosts (never follow it anywhere else). */
export function isPexelsMediaUrl(raw: string) {
  try {
    const url = new URL(raw);
    return url.protocol === 'https:' && !url.username && !url.password && (url.hostname === 'videos.pexels.com' || url.hostname.endsWith('.pexels.com'));
  } catch {
    return false;
  }
}

/**
 * Best portrait-friendly MP4 for a search term: at least 3 s long, a file at least 720 px tall and not
 * larger than 1920 px. Returns its link or null.
 */
export async function findStockClip(query: string, fetcher: typeof fetch = fetch): Promise<{ url: string; id: number } | null> {
  const key = process.env['PEXELS_API_KEY']?.trim();
  if (!key || !query.trim()) return null;
  const url = new URL(SEARCH_URL);
  url.search = new URLSearchParams({ query: query.slice(0, 60), orientation: 'portrait', size: 'medium', per_page: '8' }).toString();
  const res = await fetcher(url, { headers: { Authorization: key }, redirect: 'error', signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error(`Stock footage search failed (HTTP ${res.status})`);
  const body = await res.json() as { videos?: PexelsVideo[] };
  for (const video of body.videos ?? []) {
    if (!video.id || (video.duration ?? 0) < 3) continue;
    const file = (video.video_files ?? [])
      .filter((f) => f.file_type === 'video/mp4' && f.link && isPexelsMediaUrl(f.link) && (f.height ?? 0) >= 720 && (f.height ?? 0) <= 1920)
      .sort((a, b) => Math.abs((a.height ?? 0) - 1280) - Math.abs((b.height ?? 0) - 1280))[0];
    if (file?.link) return { url: file.link, id: video.id };
  }
  return null;
}

/** Downloads a stock clip to `path` (size capped, Pexels hosts only, no redirects off them). */
export async function downloadStockClip(link: string, path: string, fetcher: typeof fetch = fetch) {
  if (!isPexelsMediaUrl(link)) throw new Error('Stock footage link is not on Pexels');
  let res = await fetcher(link, { redirect: 'manual', signal: AbortSignal.timeout(60_000) });
  // Pexels may send one redirect to its CDN; follow it only when it stays on Pexels.
  const location = res.headers.get('location');
  if (res.status >= 300 && res.status < 400 && location) {
    const next = new URL(location, link).href;
    if (!isPexelsMediaUrl(next)) throw new Error('Stock footage redirected off Pexels');
    res = await fetcher(next, { redirect: 'error', signal: AbortSignal.timeout(60_000) });
  }
  if (!res.ok || !res.body) throw new Error(`Stock footage download failed (HTTP ${res.status})`);
  if (Number(res.headers.get('content-length') ?? 0) > MAX_BYTES) throw new Error('Stock footage file is too large');
  let bytes = 0;
  const limited = Readable.fromWeb(res.body as never);
  limited.on('data', (chunk: Buffer) => {
    bytes += chunk.length;
    if (bytes > MAX_BYTES) limited.destroy(new Error('Stock footage file is too large'));
  });
  await pipeline(limited, createWriteStream(path));
}
