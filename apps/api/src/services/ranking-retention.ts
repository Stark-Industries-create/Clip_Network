import type { PrismaClient } from '@prisma/client';

/** Ranking decisions and metric snapshots older than this may be pruned (once a fit has used them). */
export const RANKING_RETENTION_DAYS = 90;
/** Rows read and deleted per batch, and batches per workspace per run, so one run stays short. */
const BATCH = 2000;
const MAX_BATCHES = 25;

export interface RankingRetentionResult {
  workspaces: number;
  rankDecisions: number;
  metricSnapshots: number;
}

/**
 * Daily upkeep: delete `RankDecision` and `PostMetricSnapshot` rows older than RANKING_RETENTION_DAYS, per
 * workspace, and only rows older than that workspace's last ranking fit (the newest `RankingWeights.fittedAt`
 * of its workspace and creator scopes), so every pruned row has been through at least one fit. A workspace
 * that was never fitted keeps everything. Each post's newest snapshot and its newest scheduled live snapshot
 * are always kept: the first is what the app shows for the post, the second is its outcome label for fits.
 */
export async function pruneRankingData(prisma: PrismaClient, now = new Date(), retentionDays = RANKING_RETENTION_DAYS): Promise<RankingRetentionResult> {
  const cutoff = new Date(now.getTime() - retentionDays * 86_400_000);
  const fits = await prisma.rankingWeights.groupBy({ by: ['workspaceId'], where: { workspaceId: { not: null } }, _max: { fittedAt: true } });
  const result: RankingRetentionResult = { workspaces: 0, rankDecisions: 0, metricSnapshots: 0 };
  for (const fit of fits) {
    const workspaceId = fit.workspaceId;
    const lastFit = fit._max.fittedAt;
    if (!workspaceId || !lastFit) continue;
    // Never newer than the last fit, never newer than the retention window.
    const before = new Date(Math.min(cutoff.getTime(), lastFit.getTime()));
    const decisions = await prisma.rankDecision.deleteMany({ where: { workspaceId, createdAt: { lt: before } } });
    const snapshots = await pruneSnapshots(prisma, workspaceId, before);
    result.rankDecisions += decisions.count;
    result.metricSnapshots += snapshots;
    if (decisions.count || snapshots) result.workspaces++;
  }
  return result;
}

async function pruneSnapshots(prisma: PrismaClient, workspaceId: string, before: Date) {
  let deleted = 0;
  let afterId: string | undefined;
  for (let batch = 0; batch < MAX_BATCHES; batch++) {
    const old = await prisma.postMetricSnapshot.findMany({
      where: { workspaceId, capturedAt: { lt: before }, ...(afterId ? { id: { gt: afterId } } : {}) },
      orderBy: { id: 'asc' }, take: BATCH, select: { id: true, publishPostId: true },
    });
    if (!old.length) break;
    afterId = old[old.length - 1]!.id;
    const postIds = [...new Set(old.map((row) => row.publishPostId))];
    const [newest, outcome] = await Promise.all([
      prisma.postMetricSnapshot.findMany({
        where: { publishPostId: { in: postIds } }, orderBy: [{ publishPostId: 'asc' }, { capturedAt: 'desc' }, { id: 'desc' }],
        distinct: ['publishPostId'], select: { id: true },
      }),
      prisma.postMetricSnapshot.findMany({
        where: { publishPostId: { in: postIds }, sourceMode: 'LIVE_PLATFORM_API', stage: { not: null } },
        orderBy: [{ publishPostId: 'asc' }, { stage: 'desc' }, { capturedAt: 'desc' }, { id: 'desc' }],
        distinct: ['publishPostId'], select: { id: true },
      }),
    ]);
    const keep = new Set([...newest, ...outcome].map((row) => row.id));
    const ids = old.map((row) => row.id).filter((id) => !keep.has(id));
    if (ids.length) deleted += (await prisma.postMetricSnapshot.deleteMany({ where: { id: { in: ids }, capturedAt: { lt: before } } })).count;
    if (old.length < BATCH) break;
  }
  return deleted;
}
