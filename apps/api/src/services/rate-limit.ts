import { createHash } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { PrismaClient } from '@prisma/client';
import { SlidingWindowRateLimiter } from '../auth.js';

export interface RateCheck { allowed: boolean; remaining: number; retryAfterSec: number }

/** Rows older than this are deleted now and then. */
const KEEP_MS = 24 * 60 * 60_000;
const SWEEP_EVERY = 500;

/**
 * A rate limit shared by every API process, kept in the database.
 *
 * Sliding-window counter: requests are counted in fixed windows, and the limit applies to the current
 * window plus the share of the previous window still inside the last `windowMs`. Counting is one atomic
 * upsert-and-increment, so two processes never both see room for the last request. A refused request is
 * taken back off the count, so retrying while blocked does not extend the block.
 *
 * Keys are hashed before they are stored (they contain email addresses and IP addresses). If the database
 * cannot be reached the limiter falls back to this process's own memory, so signing in keeps working.
 */
export class SharedRateLimiter {
  private readonly fallback: SlidingWindowRateLimiter;
  private checks = 0;

  constructor(
    private readonly prisma: PrismaClient,
    private readonly name: string,
    private readonly maxRequests: number,
    private readonly windowMs: number,
    private readonly now: () => number = Date.now,
  ) {
    this.fallback = new SlidingWindowRateLimiter(maxRequests, windowMs);
  }

  private hash(key: string) {
    return createHash('sha256').update(`${this.name}:${key}`).digest('hex');
  }

  async check(key: string): Promise<RateCheck> {
    const now = this.now();
    const windowStart = Math.floor(now / this.windowMs) * this.windowMs;
    const id = this.hash(key);
    try {
      const current = await this.prisma.rateLimitBucket.upsert({
        where: { key_windowStart: { key: id, windowStart: new Date(windowStart) } },
        create: { key: id, windowStart: new Date(windowStart), count: 1 },
        update: { count: { increment: 1 } },
        select: { count: true },
      });
      const previous = await this.prisma.rateLimitBucket.findUnique({
        where: { key_windowStart: { key: id, windowStart: new Date(windowStart - this.windowMs) } },
        select: { count: true },
      });
      void this.sweep(now);
      const carried = (previous?.count ?? 0) * (1 - (now - windowStart) / this.windowMs);
      const used = carried + current.count;
      if (used <= this.maxRequests) {
        return { allowed: true, remaining: Math.max(0, Math.floor(this.maxRequests - used)), retryAfterSec: 0 };
      }
      await this.prisma.rateLimitBucket.updateMany({
        where: { key: id, windowStart: new Date(windowStart), count: { gt: 0 } },
        data: { count: { decrement: 1 } },
      });
      return { allowed: false, remaining: 0, retryAfterSec: this.retryAfter(now, windowStart, previous?.count ?? 0, current.count - 1) };
    } catch (error) {
      console.warn('Shared rate limit unavailable; using this process only', error instanceof Error ? error.message : error);
      return this.fallback.check(key);
    }
  }

  /** Seconds until one more request fits, as the previous window's share fades out. */
  private retryAfter(now: number, windowStart: number, previous: number, current: number) {
    const windowEnd = windowStart + this.windowMs;
    // Room appears when previous * (1 - elapsed/window) + current + 1 <= max.
    if (previous > 0 && current + 1 <= this.maxRequests) {
      const elapsedNeeded = this.windowMs * (1 - (this.maxRequests - current - 1) / previous);
      return Math.max(1, Math.ceil((windowStart + elapsedNeeded - now) / 1000));
    }
    // Otherwise the current window must end; its count then carries over and fades the same way.
    return Math.max(1, Math.ceil((windowEnd - now) / 1000));
  }

  private async sweep(now: number) {
    if (++this.checks % SWEEP_EVERY !== 0) return;
    await this.prisma.rateLimitBucket.deleteMany({ where: { windowStart: { lt: new Date(now - KEEP_MS) } } }).catch(() => undefined);
  }
}

/**
 * Limits on actions that cost real money or time (downloads, rendering, model calls, platform API calls,
 * big exports), per signed-in session or developer key (per address when neither is sent). Several routes
 * can share one budget. Method plus route pattern, as Fastify registers it.
 *
 * `public` routes need no sign-in, so a credential header proves nothing there and is ignored: they count per
 * address only (otherwise a made-up Authorization value on each request would get a fresh budget).
 */
export const COSTLY_ROUTE_LIMITS: Record<string, { name: string; max: number; windowMs: number; public?: true }> = {
  'POST /api/v1/monitor/scan': { name: 'channel-scan', max: 10, windowMs: 10 * 60_000 },
  'POST /api/v1/analytics/sync-metrics': { name: 'metrics-sync', max: 20, windowMs: 10 * 60_000 },
  'GET /api/v1/analytics/export': { name: 'export', max: 30, windowMs: 10 * 60_000 },
  'GET /api/v1/campaigns/:id/report': { name: 'export', max: 30, windowMs: 10 * 60_000 },
  'POST /api/v1/editing-styles/plan': { name: 'style-plan', max: 30, windowMs: 10 * 60_000 },
  // Each signs a reference upload of up to 150 MB, or reads one with FFmpeg.
  'POST /api/v1/editing-styles/reference': { name: 'style-reference', max: 20, windowMs: 60 * 60_000 },
  'POST /api/v1/editing-styles/reference/:referenceId/plan': { name: 'style-reference', max: 20, windowMs: 60 * 60_000 },
  'POST /api/v1/clips/:clipId/versions': { name: 'clip-render', max: 60, windowMs: 60 * 60_000 },
  'POST /api/v1/clips/:clipId/regenerate': { name: 'clip-render', max: 60, windowMs: 60 * 60_000 },
  'POST /api/v1/clips/bulk': { name: 'clip-bulk', max: 30, windowMs: 10 * 60_000 },
  // Each starts a download, an analysis or a render. Quota is reserved atomically elsewhere; these stop a loop of
  // retries or re-queues (a failed render refunds its clip, a failed analysis is not charged) from using compute freely.
  'POST /api/v1/clips/ingest': { name: 'clip-start', max: 60, windowMs: 60 * 60_000 },
  'POST /api/v1/clips/:clipId/retry': { name: 'clip-start', max: 60, windowMs: 60 * 60_000 },
  'POST /api/v1/highlights/:highlightId/clip': { name: 'clip-start', max: 60, windowMs: 60 * 60_000 },
  'POST /api/v1/monitor/videos/:videoId/clip': { name: 'clip-start', max: 60, windowMs: 60 * 60_000 },
  'POST /api/v1/monitor/videos/:videoId/queue': { name: 'clip-start', max: 60, windowMs: 60 * 60_000 },
  'POST /api/v1/replays/:videoId/more': { name: 'clip-start', max: 60, windowMs: 60 * 60_000 },
  'POST /api/v1/monitor/videos/:videoId/clip-part': { name: 'clip-start', max: 60, windowMs: 60 * 60_000 },
  // Each reads a link's metadata from the platform.
  'POST /api/v1/replays': { name: 'link-lookup', max: 60, windowMs: 10 * 60_000 },
  'POST /api/v1/replays/preview': { name: 'link-lookup', max: 60, windowMs: 10 * 60_000 },
  // Each signs an upload of up to 2 GB.
  'POST /api/v1/uploads': { name: 'upload', max: 20, windowMs: 60 * 60_000 },
  'POST /api/v1/creators': { name: 'creator-add', max: 30, windowMs: 60 * 60_000 },
  'POST /api/v1/monitor/videos/:videoId/skip': { name: 'queue-edit', max: 300, windowMs: 10 * 60_000 },
  'POST /api/v1/creators/:id/clear-queue': { name: 'queue-edit', max: 300, windowMs: 10 * 60_000 },
  'POST /api/v1/monitor/clear-queue': { name: 'queue-edit', max: 300, windowMs: 10 * 60_000 },
  'POST /api/v1/monitor/pause': { name: 'queue-edit', max: 300, windowMs: 10 * 60_000 },
  // Each import downloads up to 2 GB to disk and stores it again.
  'POST /api/v1/uploads/from-link': { name: 'link-import', max: 10, windowMs: 60 * 60_000 },
  'POST /api/v1/client-errors': { name: 'client-errors', max: 20, windowMs: 10 * 60_000, public: true },
  'POST /api/v1/waitlist': { name: 'waitlist', max: 5, windowMs: 10 * 60_000, public: true },
  'POST /api/v1/waitlist/me': { name: 'waitlist-me', max: 30, windowMs: 10 * 60_000, public: true },
};

export function registerCostlyRouteLimits(app: FastifyInstance, prisma: PrismaClient) {
  const limiters = new Map<string, SharedRateLimiter>();
  for (const { name, max, windowMs } of Object.values(COSTLY_ROUTE_LIMITS)) {
    if (!limiters.has(name)) limiters.set(name, new SharedRateLimiter(prisma, `costly:${name}`, max, windowMs));
  }
  app.addHook('onRequest', async (request, reply) => {
    const limit = COSTLY_ROUTE_LIMITS[`${request.method} ${request.routeOptions.url ?? ''}`];
    if (!limit) return;
    const header = limit.public ? undefined : request.headers['authorization'] ?? request.headers['x-api-key'];
    const caller = typeof header === 'string' && header ? `cred:${createHash('sha256').update(header).digest('hex')}` : `ip:${request.ip}`;
    const rate = await limiters.get(limit.name)!.check(caller);
    if (rate.allowed) return;
    void reply.header('Retry-After', String(rate.retryAfterSec)).status(429).send({
      success: false, errorCode: 'RATE_LIMITED',
      error: `You're doing that too often. Try again in ${rate.retryAfterSec < 90 ? `${rate.retryAfterSec} seconds` : `${Math.ceil(rate.retryAfterSec / 60)} minutes`}.`,
    });
    return reply;
  });
}
