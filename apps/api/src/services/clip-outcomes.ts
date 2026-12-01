import type { PrismaClient } from '@prisma/client';

/**
 * How well a published clip did, relative to what is normal for its creator on that platform
 * (docs/RANKING_FUNNEL_RESEARCH.md, Phase 0). Raw views mostly measure audience size, so every metric
 * is compared, as a log ratio, against the median of the creator's earlier posts at the same checkpoint.
 * Engagement counts become per-view rates first so they say something views do not.
 */

export const OUTCOME_METRICS = ['views', 'likeRate', 'commentRate', 'shareRate', 'saveRate', 'avgViewPct', 'hookHoldPct', 'skipRatePct'] as const;
export type OutcomeMetric = (typeof OUTCOME_METRICS)[number];
export type OutcomeValues = Partial<Record<OutcomeMetric, number>>;

/**
 * Weight of each metric in the combined reward. Watch behaviour counts most, likes least (they track
 * views closely); a high skip rate counts against the clip.
 */
export const OUTCOME_WEIGHTS: Readonly<Record<OutcomeMetric, number>> = {
  views: 1, likeRate: 0.5, commentRate: 0.5, shareRate: 1, saveRate: 1, avgViewPct: 1.5, hookHoldPct: 1.5, skipRatePct: -1,
};

/** Added to both sides of each ratio so tiny or zero values do not explode the log. */
const SMOOTHING: Readonly<Record<OutcomeMetric, number>> = {
  views: 10, likeRate: 0.002, commentRate: 0.0005, shareRate: 0.0005, saveRate: 0.0005, avgViewPct: 1, hookHoldPct: 1, skipRatePct: 1,
};

/** Earlier posts compared against. */
export const BASELINE_POSTS = 30;
/** A metric is scored only when the baseline has at least this many values for it. */
export const MIN_BASELINE_POSTS = 5;

export interface SnapshotLike {
  views: number;
  likes: number;
  comments: number;
  shares: number;
  sharesReported?: boolean | null;
  saves?: number | null;
  avgViewPct?: number | null;
  hookHoldPct?: number | null;
  skipRatePct?: number | null;
}

/** The comparable values of one snapshot. Metrics the platform did not report are left out, never 0. */
export function outcomeValues(snapshot: SnapshotLike): OutcomeValues {
  const values: OutcomeValues = { views: snapshot.views };
  if (snapshot.views > 0) {
    values.likeRate = snapshot.likes / snapshot.views;
    values.commentRate = snapshot.comments / snapshot.views;
    if (snapshot.sharesReported !== false) values.shareRate = snapshot.shares / snapshot.views;
    if (snapshot.saves !== null && snapshot.saves !== undefined) values.saveRate = snapshot.saves / snapshot.views;
  }
  for (const key of ['avgViewPct', 'hookHoldPct', 'skipRatePct'] as const) {
    const value = snapshot[key];
    if (value !== null && value !== undefined) values[key] = value;
  }
  return values;
}

export interface Baseline {
  scope: 'CREATOR' | 'WORKSPACE';
  /** Posts in the baseline. */
  n: number;
  medians: OutcomeValues;
  /** How many baseline posts reported each metric. */
  counts: Partial<Record<OutcomeMetric, number>>;
}

export function median(values: readonly number[]): number | undefined {
  if (!values.length) return undefined;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

export function buildBaseline(rows: readonly OutcomeValues[], scope: Baseline['scope']): Baseline {
  const medians: OutcomeValues = {};
  const counts: Baseline['counts'] = {};
  for (const metric of OUTCOME_METRICS) {
    const values = rows.map((row) => row[metric]).filter((v): v is number => v !== undefined);
    counts[metric] = values.length;
    const m = median(values);
    if (m !== undefined) medians[metric] = m;
  }
  return { scope, n: rows.length, medians, counts };
}

export interface NormalizedOutcome {
  /** Weighted mean of the log ratios; 0 means a typical post for this creator, +0.69 about twice as good. Null when nothing could be compared. */
  reward: number | null;
  /** Log ratio against the baseline median, per metric that both sides reported. */
  parts: OutcomeValues;
}

export function normalizedOutcome(values: OutcomeValues, baseline: Baseline | null,
  weights: Readonly<Record<OutcomeMetric, number>> = OUTCOME_WEIGHTS): NormalizedOutcome {
  const parts: OutcomeValues = {};
  if (!baseline) return { reward: null, parts };
  let sum = 0;
  let total = 0;
  for (const metric of OUTCOME_METRICS) {
    const value = values[metric];
    const typical = baseline.medians[metric];
    if (value === undefined || typical === undefined || (baseline.counts[metric] ?? 0) < MIN_BASELINE_POSTS) continue;
    const eps = SMOOTHING[metric];
    const part = Math.log((value + eps) / (typical + eps));
    parts[metric] = part;
    sum += weights[metric] * part;
    total += Math.abs(weights[metric]);
  }
  return { reward: total > 0 ? sum / total : null, parts };
}

export interface PostOutcome extends NormalizedOutcome {
  postId: string;
  /** Checkpoint compared: 1 = 24 h, 2 = 72 h, 3 = 7 days. */
  stage: number;
  baseline: Pick<Baseline, 'scope' | 'n'> | null;
}

/**
 * The outcome of one published post at its latest scheduled checkpoint, against the same creator's
 * previous posts on the same platform at that checkpoint. With fewer than MIN_BASELINE_POSTS of those,
 * the whole workspace's posts on that platform are the baseline instead. Only posts published before
 * this one count, so a post is never compared against its own future. Null until a scheduled
 * snapshot from the platform exists.
 */
export async function postOutcome(prisma: PrismaClient, postId: string): Promise<PostOutcome | null> {
  const post = await prisma.publishPost.findUnique({
    where: { id: postId },
    select: {
      id: true, workspaceId: true, platform: true, publishedAt: true, clipJob: { select: { creatorId: true } },
      metricSnapshots: { where: { sourceMode: 'LIVE_PLATFORM_API', stage: { not: null } }, orderBy: [{ stage: 'desc' }, { capturedAt: 'desc' }], take: 1 },
    },
  });
  const snapshot = post?.metricSnapshots[0];
  const publishedAt = post?.publishedAt;
  if (!post || !snapshot || snapshot.stage === null || !publishedAt) return null;

  const peers = (creatorId?: string) => prisma.postMetricSnapshot.findMany({
    where: {
      sourceMode: 'LIVE_PLATFORM_API', stage: snapshot.stage,
      publishPost: {
        workspaceId: post.workspaceId, platform: post.platform, id: { not: post.id }, publishedAt: { lt: publishedAt },
        ...(creatorId ? { clipJob: { creatorId } } : {}),
      },
    },
    orderBy: { capturedAt: 'desc' }, take: BASELINE_POSTS,
  });
  let rows = await peers(post.clipJob.creatorId);
  let scope: Baseline['scope'] = 'CREATOR';
  if (rows.length < MIN_BASELINE_POSTS) {
    rows = await peers();
    scope = 'WORKSPACE';
  }
  const baseline = rows.length >= MIN_BASELINE_POSTS ? buildBaseline(rows.map(outcomeValues), scope) : null;
  return {
    postId: post.id, stage: snapshot.stage,
    ...normalizedOutcome(outcomeValues(snapshot), baseline),
    baseline: baseline ? { scope: baseline.scope, n: baseline.n } : null,
  };
}
