import type { Prisma, PrismaClient } from '@prisma/client';
import { readDirectCredential } from '../../integrations/direct-social.js';
import { fetchDirectMetrics, MetricsPermissionError } from '../../integrations/post-metrics.js';
import { refreshAccount } from './publish-clip.js';
import { logSafeError } from './pipeline.js';

const HOUR = 3600_000;
/** On-demand refreshes reuse any fetch from the last six hours. */
export const METRICS_CACHE_MS = 6 * HOUR;
/** A failed fetch is not retried by the schedule for an hour. */
const RETRY_AFTER_MS = HOUR;
/** Scheduled fetches stop after this many failures in a row; an on-demand dashboard refresh can still try. */
export const MAX_METRICS_FAILURES = 6;

/** Scheduled checkpoints, as hours after publishing. A snapshot taken for checkpoint i stores stage i + 1. */
export const METRICS_CHECKPOINT_HOURS = [24, 72, 168] as const;

/** The checkpoint a post of this age has reached: 0 before 24 h, 1, 2, then 3 from 7 days on. */
export function checkpointForAge(ageMs: number) {
  return METRICS_CHECKPOINT_HOURS.filter((hours) => ageMs >= hours * HOUR).length;
}

/**
 * Posts due for a scheduled snapshot: 24 hours after publishing, then 72 hours, then 7 days (YouTube
 * Analytics needs 48-72 h to process, so the 7 day snapshot is the first with settled watch metrics).
 * Engagement is not polled in between; dashboards refresh on demand.
 */
export function dueMetricsWhere(now = new Date()) {
  const ago = (ms: number) => new Date(now.getTime() - ms);
  return {
    status: 'PUBLISHED_LIVE', directProvider: { not: null }, externalPostId: { not: null },
    OR: METRICS_CHECKPOINT_HOURS.map((hours, stage) => ({ metricsStage: stage, publishedAt: { lte: ago(hours * HOUR) } })),
    AND: [{ OR: [{ metricsCheckedAt: null }, { metricsCheckedAt: { lte: ago(RETRY_AFTER_MS) } }] }],
    metricsFailures: { lt: MAX_METRICS_FAILURES },
  } satisfies Prisma.PublishPostWhereInput;
}

/**
 * Claim a due snapshot (compare-and-set on metricsCheckedAt) so two workers never fetch the same post.
 * Returns false when it is no longer due, for example because another worker claimed it first.
 */
export async function claimDueMetricPost(prisma: PrismaClient, postId: string, now = new Date()) {
  const claimed = await prisma.publishPost.updateMany({ where: { id: postId, ...dueMetricsWhere(now) }, data: { metricsCheckedAt: now } });
  return claimed.count > 0;
}

export function dueMetricPosts(prisma: PrismaClient, workspaceId: string, take = 10, now = new Date()) {
  return prisma.publishPost.findMany({
    where: { workspaceId, ...dueMetricsWhere(now) }, orderBy: { publishedAt: 'asc' }, take, select: { id: true },
  });
}

/** Simulated growth for sandbox posts only, so demo workspaces still show charts. */
function sandboxMetrics(postId: string, previous?: { views: number; likes: number; comments: number; shares: number; completionRatePct: number }) {
  const seed = postId.split('').reduce((acc, ch) => acc + ch.charCodeAt(0), 0);
  const delta = 450 + (seed % 1400);
  return {
    views: (previous?.views ?? 1200) + delta,
    likes: (previous?.likes ?? 95) + Math.round(delta * 0.085),
    comments: (previous?.comments ?? 12) + Math.round(delta * 0.011),
    shares: (previous?.shares ?? 19) + Math.round(delta * 0.018),
    watchTimeAvgSec: 16.4,
    completionRatePct: Math.min(98, (previous?.completionRatePct ?? 64) + 1.5),
  };
}

export type MetricsOutcome = 'LIVE' | 'SIMULATED' | 'NOT_YET' | 'NEEDS_RECONNECT' | 'UNSUPPORTED' | 'FAILED';

/**
 * Fetch one post's engagement and store a snapshot. Real posts only ever get numbers from their
 * platform; nothing is estimated. When `advanceSchedule` is set, a successful fetch also moves the
 * post past its 24 h, 72 h or 7 day checkpoint and tags the snapshot with that stage.
 */
export async function refreshPostMetrics(prisma: PrismaClient, postId: string, advanceSchedule = false): Promise<MetricsOutcome> {
  const post = await prisma.publishPost.findUnique({
    where: { id: postId },
    include: { socialAccount: true, metricSnapshots: { orderBy: { capturedAt: 'desc' }, take: 1 }, clipJob: { select: { durationSec: true } } },
  });
  if (!post) return 'FAILED';
  const now = new Date();
  const mark = (data: { metricsError: string | null; metricsStage?: number }) =>
    prisma.publishPost.update({ where: { id: post.id }, data: { metricsCheckedAt: now, metricsFailures: 0, ...data } });
  /** A failed fetch counts towards giving up, so a post that can never be read is not retried hourly forever. */
  const fail = async (metricsError: string, cause: string) => {
    const failures = post.metricsFailures + 1;
    const givingUp = failures >= MAX_METRICS_FAILURES;
    await prisma.publishPost.update({ where: { id: post.id }, data: {
      metricsCheckedAt: now, metricsFailures: { increment: 1 },
      metricsError: givingUp ? `${metricsError} We stopped checking automatically. Refresh the dashboard to try again.` : metricsError,
    } });
    console.warn('Post metrics failed', post.id, `attempt ${failures}${givingUp ? ' (giving up)' : ''}`, cause);
  };

  if (post.status === 'PUBLISHED_SANDBOX') {
    await prisma.postMetricSnapshot.create({
      data: { workspaceId: post.workspaceId, publishPostId: post.id, sourceMode: 'SANDBOX_SIMULATED', ...sandboxMetrics(post.id, post.metricSnapshots[0]) },
    });
    await mark({ metricsError: null });
    return 'SIMULATED';
  }
  if (post.status !== 'PUBLISHED_LIVE' || !post.externalPostId) return 'NOT_YET';

  const credential = readDirectCredential(post.socialAccount.encryptedToken);
  if (!post.directProvider) {
    // Not a failure: posts not sent through a direct connection (simulated ones) have no metrics source. Taken off the schedule at once, with no
    // "failed attempts" wording and no warning in the logs.
    await prisma.publishPost.update({ where: { id: post.id }, data: {
      metricsCheckedAt: now, metricsFailures: MAX_METRICS_FAILURES,
      metricsError: 'Stats aren\'t available for this account yet.',
    } });
    return 'UNSUPPORTED';
  }
  if (!credential || credential.provider !== post.directProvider) {
    await fail('Reconnect this social account to see its stats.', 'no matching direct credential');
    return 'NEEDS_RECONNECT';
  }
  try {
    const fresh = await refreshAccount(prisma, post.socialAccountId, post.socialAccount.encryptedToken!, credential);
    const metrics = await fetchDirectMetrics(fresh, post.externalPostId, { durationSec: post.clipJob.durationSec, publishedAt: post.publishedAt, now, expectPublic: post.socialAccount.visibility === 'public' });
    if (!metrics) {
      await mark({ metricsError: null });
      return 'NOT_YET';
    }
    const ageMs = now.getTime() - (post.publishedAt ?? now).getTime();
    // A scheduled snapshot records the checkpoint it belongs to, so outcomes compare like with like.
    const stage = advanceSchedule ? Math.max(checkpointForAge(ageMs), post.metricsStage, 1) : null;
    await prisma.postMetricSnapshot.create({
      data: {
        workspaceId: post.workspaceId, publishPostId: post.id, sourceMode: 'LIVE_PLATFORM_API',
        views: metrics.views, likes: metrics.likes, comments: metrics.comments, shares: metrics.shares,
        watchTimeAvgSec: metrics.watchTimeAvgSec ?? 0, completionRatePct: 0,
        sharesReported: metrics.sharesReported ?? true,
        saves: metrics.saves ?? null, reach: metrics.reach ?? null,
        avgViewSec: metrics.avgViewSec ?? null, avgViewPct: metrics.avgViewPct ?? null,
        hookHoldPct: metrics.hookHoldPct ?? null, skipRatePct: metrics.skipRatePct ?? null,
        retentionJson: metrics.retention ? JSON.stringify(metrics.retention) : null,
        stage, metricsVersion: 2,
      },
    });
    if (metrics.notice) console.warn('Post metrics notice', post.id, post.platform, metrics.notice);
    await mark({ metricsError: metrics.notice ?? null, ...(stage !== null ? { metricsStage: stage } : {}) });
    return 'LIVE';
  } catch (error) {
    const permission = error instanceof MetricsPermissionError;
    await fail(permission
      ? 'Reconnect this account once to allow analytics.'
      : 'Could not read stats from the platform. We\'ll try again automatically.', logSafeError(error));
    return permission ? 'NEEDS_RECONNECT' : 'FAILED';
  }
}

/**
 * Dashboard refresh: fetch only published posts not checked in the last six hours, newest first,
 * at most `limit` per request. Everything else is served from stored snapshots.
 */
export async function refreshStaleMetrics(prisma: PrismaClient, workspaceId: string, limit = 50, now = new Date()) {
  const posts = await prisma.publishPost.findMany({
    where: {
      workspaceId, status: { in: ['PUBLISHED_SANDBOX', 'PUBLISHED_LIVE'] },
      OR: [{ metricsCheckedAt: null }, { metricsCheckedAt: { lte: new Date(now.getTime() - METRICS_CACHE_MS) } }],
    },
    orderBy: { publishedAt: 'desc' }, take: limit, select: { id: true },
  });
  const outcomes: Record<MetricsOutcome, number> = { LIVE: 0, SIMULATED: 0, NOT_YET: 0, NEEDS_RECONNECT: 0, UNSUPPORTED: 0, FAILED: 0 };
  for (const post of posts) outcomes[await refreshPostMetrics(prisma, post.id)]++;
  return { refreshed: posts.length, outcomes };
}
