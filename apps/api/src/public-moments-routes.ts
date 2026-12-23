import { execFile } from 'node:child_process';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import type { PrismaClient } from '@prisma/client';
import { parseRecordingLink } from './engines/editing/recording-sources.js';
import {
  captionDownloadArgs, captionLanguages, chooseCaptionFile, draftMoments, parseJson3Words, ytDlpArgs, type DraftMoment,
} from './engines/editing/recording-analysis.js';
import { SharedRateLimiter } from './services/rate-limit.js';

/** How many moments the public finder shows: enough to prove the point, the rest is behind sign-up. */
export const PUBLIC_MOMENTS_SHOWN = 3;
/** Checks per address per day. Each one runs one caption download; nothing is transcribed. */
export const PUBLIC_MOMENTS_PER_DAY = 5;
/**
 * Caption downloads per hour across all visitors. They leave from the same address as customers' own downloads, so
 * a busy day on the public pages must not get that address limited by YouTube.
 */
export const PUBLIC_MOMENTS_PER_HOUR = 60;
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
/** Answers kept per video so a link shared around does not download its captions again. */
const CACHE_MS = 6 * 3_600_000;
const CACHE_MAX = 500;
/** Caption downloads running at once, across all visitors of this process. */
const MAX_RUNNING = 2;

export type PublicMomentsAnswer =
  | { supported: false; platform: string }
  | { supported: true; platform: 'YOUTUBE'; videoUrl: string; moments: DraftMoment[]; reason: 'NO_CAPTIONS' | null };

/** Every line passes with a fixed quality score: public use has no creator rules, and selection ranks the hooks itself. */
const neutralScore = (text: string) => (text.trim() ? 80 : 0);

/** The first moments of a captioned recording, best first, cut to what the public page shows. Pure, for tests. */
export function publicMoments(json3: unknown): DraftMoment[] {
  const words = parseJson3Words(json3);
  if (words.length < 20) return [];
  const durationSec = Math.ceil(words[words.length - 1]!.endSec);
  return draftMoments(words, durationSec, 0, neutralScore).slice(0, PUBLIC_MOMENTS_SHOWN);
}

/**
 * The public moment finder (/tools/moment-finder on the site): paste a replay link, see its best moments before
 * signing up. YouTube only for now, from the video's own captions, so a check costs one caption download and no
 * transcription. Twitch and Kick answer `supported: false`, and the page sends the person to sign up with the link
 * kept. Limited per address, cached per video and capped in parallel, because it needs no account.
 */
export function registerPublicMomentRoutes(app: FastifyInstance, prisma: PrismaClient, deps: {
  fetchCaptions?: (videoUrl: string) => Promise<unknown | null>;
} = {}) {
  const limiter = new SharedRateLimiter(prisma, 'public-moments', PUBLIC_MOMENTS_PER_DAY, DAY_MS);
  const everyone = new SharedRateLimiter(prisma, 'public-moments-all', PUBLIC_MOMENTS_PER_HOUR, HOUR_MS);
  const cache = new Map<string, { at: number; answer: PublicMomentsAnswer }>();
  let running = 0;
  const fetchCaptions = deps.fetchCaptions ?? downloadCaptions;

  app.post('/api/v1/public/moments', async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    const raw = (request.body as { url?: unknown } | null | undefined)?.url;
    const link = typeof raw === 'string' && raw.length <= 500 ? parseRecordingLink(raw) : null;
    if (!link) {
      return reply.status(400).send({ success: false, error: 'Paste a link to one past broadcast or video on Twitch, YouTube or Kick.' });
    }
    if (link.platform !== 'YOUTUBE') return { success: true, data: { supported: false, platform: link.platform } satisfies PublicMomentsAnswer };

    const hit = cache.get(link.videoUrl);
    if (hit && Date.now() - hit.at < CACHE_MS) return { success: true, data: hit.answer };

    const rate = await limiter.check(request.ip);
    if (!rate.allowed) {
      return reply.status(429).send({
        success: false, errorCode: 'RATE_LIMITED',
        error: `That is today's ${PUBLIC_MOMENTS_PER_DAY} free checks. Sign up free to find moments in every stream.`,
      });
    }
    if (running >= MAX_RUNNING || !(await everyone.check('all')).allowed) {
      return reply.status(503).send({ success: false, errorCode: 'BUSY', error: 'Many people are checking streams right now. Try again in a minute.' });
    }
    running += 1;
    try {
      const json3 = await fetchCaptions(link.videoUrl);
      const moments = json3 ? publicMoments(json3) : [];
      const answer: PublicMomentsAnswer = { supported: true, platform: 'YOUTUBE', videoUrl: link.videoUrl, moments, reason: moments.length ? null : 'NO_CAPTIONS' };
      if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value!);
      cache.set(link.videoUrl, { at: Date.now(), answer });
      return { success: true, data: answer };
    } catch (error) {
      request.log.warn({ err: error instanceof Error ? error.message.slice(0, 200) : 'unknown' }, 'Public moments failed');
      return reply.status(503).send({ success: false, error: 'YouTube did not answer. Try again in a minute.' });
    } finally {
      running -= 1;
    }
  });
}

/** The video's captions as json3, or null when it has none. One yt-dlp run with no video download. */
async function downloadCaptions(videoUrl: string): Promise<unknown | null> {
  const python = process.env['YOUTUBE_SOURCE_PYTHON'] || 'python3';
  const directory = await mkdtemp(join(tmpdir(), 'cn-public-moments-'));
  try {
    const args = captionDownloadArgs(ytDlpArgs('YOUTUBE'), captionLanguages('en'), videoUrl);
    await new Promise<void>((resolve) => {
      execFile(python, args, { cwd: directory, timeout: 60_000, maxBuffer: 1024 * 1024 }, () => resolve());
    });
    const chosen = chooseCaptionFile(await readdir(directory));
    return chosen ? JSON.parse(await readFile(join(directory, chosen), 'utf8')) : null;
  } finally {
    await rm(directory, { recursive: true, force: true }).catch(() => undefined);
  }
}
