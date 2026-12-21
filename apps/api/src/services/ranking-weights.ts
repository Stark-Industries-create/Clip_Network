import type { PrismaClient } from '@prisma/client';
import { buildBaseline, BASELINE_POSTS, MIN_BASELINE_POSTS, normalizedOutcome, outcomeValues } from './clip-outcomes.js';
import { evaluateHoldout, fitHierarchy, predict, type DimensionScores, type Example, type LinearModel, type Scope } from './ranking-fit.js';

/**
 * The learned-weights job (docs/RANKING_FUNNEL_RESEARCH.md, Phase 2). Upkeep workers refit every few
 * hours from measured outcomes and review decisions; the weights are only logged next to the rule
 * score (shadow mode) until a later phase lets them rank.
 */

export const LEARNED_POLICY_VERSION = 'ridge-v1';
/** Labels older than this are not used. */
const WINDOW_DAYS = 365;
/** A fit needs at least this many measured outcomes overall; below it nothing is written. */
export const MIN_GLOBAL_OUTCOMES = 20;
/** Upkeep workers check often; a fit newer than this is not redone (several replicas may run the check). */
export const REFIT_EVERY_MS = 6 * 3_600_000;
/** Weights not refitted for this long are ignored (their scope stopped getting labels or the job stopped). */
const STALE_AFTER_MS = 14 * 86_400_000;
/** Review decisions as labels: a small reward toward approval, counted at a quarter of a measured outcome. */
const REVIEW_REWARD = 0.2;
const REVIEW_WEIGHT = 0.25;
/** Passing the holdout this many refits in a row makes a scope's weights eligible to rank (a later phase). */
export const LIVE_AFTER_PASSES = 2;

const DAY = 86_400_000;
const parseScores = (json: string) => { try { return JSON.parse(json) as DimensionScores; } catch { return {}; } };

/**
 * Labels for fitting. Each published post with a scheduled snapshot becomes one example: its normalized
 * outcome against the same creator's earlier posts on that platform at the same checkpoint (the same rule
 * as postOutcome, computed in memory for all posts at once). Clips without a measured post but with an
 * approve or reject decision become a weaker review example.
 */
export async function loadExamples(prisma: PrismaClient, now = new Date()): Promise<Example[]> {
  const since = new Date(now.getTime() - WINDOW_DAYS * DAY);
  const snapshots = await prisma.postMetricSnapshot.findMany({
    where: { sourceMode: 'LIVE_PLATFORM_API', stage: { not: null }, publishPost: { publishedAt: { gte: since } } },
    select: {
      stage: true, capturedAt: true, views: true, likes: true, comments: true, shares: true, sharesReported: true,
      saves: true, avgViewPct: true, hookHoldPct: true, skipRatePct: true,
      publishPost: { select: { id: true, platform: true, workspaceId: true, publishedAt: true, clipJob: {
        select: { id: true, creatorId: true, highlight: { select: { scoresJson: true, totalScore: true } } },
      } } },
    },
    orderBy: { capturedAt: 'desc' }, take: 50_000,
  });
  type Snap = (typeof snapshots)[number];
  // The latest snapshot of each post at each checkpoint.
  const byPost = new Map<string, Map<number, Snap>>();
  for (const snap of snapshots) {
    const stages = byPost.get(snap.publishPost.id) ?? byPost.set(snap.publishPost.id, new Map()).get(snap.publishPost.id)!;
    if (!stages.has(snap.stage!)) stages.set(snap.stage!, snap);
  }
  const posts = [...byPost.values()].map((stages) => stages.get(Math.max(...stages.keys()))!);
  const peersOf = (post: Snap, stage: number, sameCreator: boolean) => [...byPost.values()]
    .map((stages) => stages.get(stage))
    .filter((peer): peer is Snap => !!peer && peer.publishPost.id !== post.publishPost.id
      && peer.publishPost.workspaceId === post.publishPost.workspaceId && peer.publishPost.platform === post.publishPost.platform
      && (!sameCreator || peer.publishPost.clipJob.creatorId === post.publishPost.clipJob.creatorId)
      && peer.publishPost.publishedAt !== null && post.publishPost.publishedAt !== null
      && peer.publishPost.publishedAt < post.publishPost.publishedAt)
    .sort((a, b) => b.capturedAt.getTime() - a.capturedAt.getTime())
    .slice(0, BASELINE_POSTS);

  const examples: Example[] = [];
  const measuredClips = new Set<string>();
  for (const post of posts) {
    const highlight = post.publishPost.clipJob.highlight;
    if (!highlight || !post.publishPost.publishedAt) continue;
    let peers = peersOf(post, post.stage!, true);
    let scope: 'CREATOR' | 'WORKSPACE' = 'CREATOR';
    if (peers.length < MIN_BASELINE_POSTS) { peers = peersOf(post, post.stage!, false); scope = 'WORKSPACE'; }
    if (peers.length < MIN_BASELINE_POSTS) continue;
    const { reward } = normalizedOutcome(outcomeValues(post), buildBaseline(peers.map(outcomeValues), scope));
    if (reward === null) continue;
    measuredClips.add(post.publishPost.clipJob.id);
    examples.push({
      scores: parseScores(highlight.scoresJson), ruleScore: highlight.totalScore, reward, weight: 1, kind: 'OUTCOME',
      workspaceId: post.publishPost.workspaceId, creatorId: post.publishPost.clipJob.creatorId, at: post.publishPost.publishedAt,
    });
  }

  const reviews = await prisma.reviewEvent.findMany({
    where: { action: { in: ['APPROVE', 'REJECT'] }, createdAt: { gte: since } },
    select: { clipId: true, action: true, createdAt: true, workspaceId: true,
      clip: { select: { creatorId: true, highlight: { select: { scoresJson: true, totalScore: true } } } } },
    orderBy: { createdAt: 'desc' }, take: 50_000,
  });
  const reviewed = new Set<string>();
  for (const review of reviews) {
    // The latest decision about a clip wins; a measured outcome beats any decision.
    if (reviewed.has(review.clipId) || measuredClips.has(review.clipId) || !review.clip.highlight) continue;
    reviewed.add(review.clipId);
    examples.push({
      scores: parseScores(review.clip.highlight.scoresJson), ruleScore: review.clip.highlight.totalScore,
      reward: review.action === 'APPROVE' ? REVIEW_REWARD : -REVIEW_REWARD, weight: REVIEW_WEIGHT, kind: 'REVIEW',
      workspaceId: review.workspaceId, creatorId: review.clip.creatorId, at: review.createdAt,
    });
  }
  return examples;
}

export type RankingFitResult =
  | { status: 'RECENT' }
  | { status: 'NOT_ENOUGH_DATA'; outcomes: number }
  | { status: 'FITTED'; outcomes: number; reviews: number; scopes: number; passed: number };

/** Refit every scope and store the weights. Idempotent; skips when another worker fitted recently. */
export async function runRankingFit(prisma: PrismaClient, now = new Date(), force = false): Promise<RankingFitResult> {
  if (!force) {
    const last = await prisma.rankingWeights.findUnique({ where: { scope_scopeId_platform: { scope: 'GLOBAL', scopeId: '', platform: '' } }, select: { fittedAt: true } });
    if (last && now.getTime() - last.fittedAt.getTime() < REFIT_EVERY_MS) return { status: 'RECENT' };
  }
  const examples = await loadExamples(prisma, now);
  const outcomes = examples.filter((e) => e.kind === 'OUTCOME').length;
  if (outcomes < MIN_GLOBAL_OUTCOMES) return { status: 'NOT_ENOUGH_DATA', outcomes };
  const fits = fitHierarchy(examples);
  const holdout = evaluateHoldout(examples, now, fits);
  const previous = new Map((await prisma.rankingWeights.findMany({ where: { platform: '' }, select: { scope: true, scopeId: true, passStreak: true } }))
    .map((row) => [`${row.scope}:${row.scopeId}`, row.passStreak]));
  let passed = 0;
  for (const fit of fits) {
    const key = `${fit.scope}:${fit.scopeId}`;
    const result = holdout.get(key)!;
    if (result.passed) passed++;
    const data = {
      workspaceId: fit.workspaceId, weightsJson: JSON.stringify(fit.model), n: fit.n, k: fit.k, z: fit.z,
      holdoutJson: JSON.stringify(result), passStreak: result.passed ? (previous.get(key) ?? 0) + 1 : 0,
      policyVersion: LEARNED_POLICY_VERSION, fittedAt: now,
    };
    await prisma.rankingWeights.upsert({
      where: { scope_scopeId_platform: { scope: fit.scope, scopeId: fit.scopeId, platform: '' } },
      create: { scope: fit.scope, scopeId: fit.scopeId, platform: '', ...data }, update: data,
    });
  }
  return { status: 'FITTED', outcomes, reviews: examples.length - outcomes, scopes: fits.length, passed };
}

export interface LearnedModel {
  model: LinearModel;
  scope: Scope;
  /** True once this scope beat the rules on LIVE_AFTER_PASSES refits in a row; from then on its prediction ranks (source-automation). */
  eligible: boolean;
  policyVersion: string;
}

/** The most specific current weights for a creator: their own, else their workspace's, else global. */
export async function loadLearnedModel(prisma: PrismaClient, workspaceId: string, creatorId: string, now = new Date()): Promise<LearnedModel | null> {
  const rows = await prisma.rankingWeights.findMany({
    where: {
      platform: '', fittedAt: { gte: new Date(now.getTime() - STALE_AFTER_MS) },
      OR: [{ scope: 'CREATOR', scopeId: creatorId }, { scope: 'WORKSPACE', scopeId: workspaceId }, { scope: 'GLOBAL', scopeId: '' }],
    },
  });
  const row = (['CREATOR', 'WORKSPACE', 'GLOBAL'] as const).map((scope) => rows.find((r) => r.scope === scope)).find(Boolean);
  if (!row) return null;
  return { model: JSON.parse(row.weightsJson) as LinearModel, scope: row.scope as Scope, eligible: row.passStreak >= LIVE_AFTER_PASSES, policyVersion: row.policyVersion };
}

/** What the learned model would have scored a clip; logged with ranking decisions in shadow mode. */
export function shadowPrediction(learned: LearnedModel | null, scores: DimensionScores) {
  if (!learned) return null;
  return { value: Math.round(predict(learned.model, scores) * 1e4) / 1e4, scope: learned.scope, eligible: learned.eligible, policyVersion: learned.policyVersion };
}
