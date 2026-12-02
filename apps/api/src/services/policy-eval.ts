import type { PrismaClient } from '@prisma/client';
import { postOutcome } from './clip-outcomes.js';

/**
 * Offline policy evaluation (docs/RANKING_FUNNEL_RESEARCH.md, Phase 3): how would other ranking policies
 * have done on the decisions already made, using the probability each logged clip or post had of being
 * chosen (RankDecision.propensity) and the normalized outcome it then earned.
 *
 * Estimators: inverse propensity scoring (IPS, with capped weights), its self-normalized form (SNIPS) and a
 * doubly robust estimate (a reward model fitted on the logged rows, corrected by the IPS residual).
 * Policies compared:
 * - LIVE: what was actually done (the mean reward of the logged decisions).
 * - GREEDY: the same Total Value without exploration (a logged pick it would also have made counts; an
 *   explored pick does not).
 * - RULES_ONLY: the rule total alone, ranking each batch (one recording's choice, or one day's posts) by
 *   rule score and taking as many as were chosen.
 * Only candidates that became clips are logged, so RULES_ONLY can only re-rank what was chosen: it is
 * measured on the decisions it overlaps with ("coverage"), not on candidates nobody clipped.
 */

export interface EvalRow {
  /** Realized normalized outcome. */
  reward: number;
  /** Probability the logging policy gave this choice. */
  logProb: number;
  /** Probability the evaluated policy gives it. */
  targetProb: number;
  /** Reward model's prediction for this choice (doubly robust). */
  predicted: number;
}

export interface Estimate {
  n: number;
  ips: number | null;
  snips: number | null;
  doublyRobust: number | null;
  /** Effective sample size of the importance weights: small means the estimate rests on few decisions. */
  ess: number;
}

/** Importance weights above this are capped (variance control). */
export const MAX_WEIGHT = 20;
const round4 = (n: number) => Math.round(n * 1e4) / 1e4;

export function estimate(rows: readonly EvalRow[], maxWeight = MAX_WEIGHT): Estimate {
  const usable = rows.filter((r) => r.logProb > 0 && Number.isFinite(r.reward));
  if (!usable.length) return { n: 0, ips: null, snips: null, doublyRobust: null, ess: 0 };
  const weights = usable.map((r) => Math.min(maxWeight, r.targetProb / r.logProb));
  const sumW = weights.reduce((s, w) => s + w, 0);
  const sumW2 = weights.reduce((s, w) => s + w * w, 0);
  const ips = usable.reduce((s, r, i) => s + weights[i]! * r.reward, 0) / usable.length;
  const dr = usable.reduce((s, r, i) => s + r.targetProb * r.predicted + weights[i]! * (r.reward - r.predicted), 0) / usable.length;
  return {
    n: usable.length, ips: round4(ips), snips: sumW > 0 ? round4(usable.reduce((s, r, i) => s + weights[i]! * r.reward, 0) / sumW) : null,
    doublyRobust: round4(dr), ess: sumW2 > 0 ? round4((sumW * sumW) / sumW2) : 0,
  };
}

/** Least-squares line y = a + b·x (the doubly robust reward model); a flat line through the mean when x does not vary. */
export function fitLine(xs: readonly number[], ys: readonly number[]) {
  const n = xs.length;
  if (!n) return { a: 0, b: 0 };
  const mx = xs.reduce((s, x) => s + x, 0) / n;
  const my = ys.reduce((s, y) => s + y, 0) / n;
  let sxx = 0, sxy = 0;
  for (let i = 0; i < n; i++) { sxx += (xs[i]! - mx) ** 2; sxy += (xs[i]! - mx) * (ys[i]! - my); }
  const b = sxx > 1e-12 ? sxy / sxx : 0;
  return { a: my - b * mx, b };
}

export interface LoggedDecision {
  batch: string;
  reward: number;
  propensity: number;
  explored: boolean;
  /** What the live policy valued it at (Total Value, or PredEngagement for publishing). */
  value: number;
  /** The rule score it had (rule total / 100); the value when none was logged. */
  ruleScore: number;
  /** Slots the batch had (how many a policy may take). */
  slots: number;
}

/** Target probabilities per policy for logged decisions (pure). */
export function targetProbabilities(decisions: readonly LoggedDecision[]) {
  const greedy = decisions.map((d) => (d.explored ? 0 : 1));
  const rules = new Array<number>(decisions.length).fill(0);
  const batches = new Map<string, number[]>();
  decisions.forEach((d, i) => (batches.get(d.batch) ?? batches.set(d.batch, []).get(d.batch)!).push(i));
  for (const indexes of batches.values()) {
    const take = Math.min(indexes.length, Math.max(1, decisions[indexes[0]!]!.slots));
    [...indexes].sort((a, b) => decisions[b]!.ruleScore - decisions[a]!.ruleScore || a - b).slice(0, take).forEach((i) => { rules[i] = 1; });
  }
  return { greedy, rules };
}

export interface PolicyComparison {
  decisions: number;
  withOutcome: number;
  live: { n: number; meanReward: number | null };
  greedy: Estimate;
  rulesOnly: Estimate & { coverage: number };
  /** Live minus rules-only (doubly robust), when both are defined. */
  liveMinusRules: number | null;
}

/** Compare the policies on logged decisions (pure). */
export function comparePolicies(decisions: readonly LoggedDecision[]): Omit<PolicyComparison, 'decisions' | 'withOutcome'> {
  if (!decisions.length) {
    const empty = { n: 0, ips: null, snips: null, doublyRobust: null, ess: 0 };
    return { live: { n: 0, meanReward: null }, greedy: empty, rulesOnly: { ...empty, coverage: 0 }, liveMinusRules: null };
  }
  const model = fitLine(decisions.map((d) => d.value), decisions.map((d) => d.reward));
  const predicted = decisions.map((d) => model.a + model.b * d.value);
  const { greedy, rules } = targetProbabilities(decisions);
  const rowsFor = (target: number[]) => decisions.map((d, i) => ({ reward: d.reward, logProb: d.propensity, targetProb: target[i]!, predicted: predicted[i]! }));
  const meanReward = round4(decisions.reduce((s, d) => s + d.reward, 0) / decisions.length);
  const rulesEstimate = estimate(rowsFor(rules));
  return {
    live: { n: decisions.length, meanReward },
    greedy: estimate(rowsFor(greedy)),
    rulesOnly: { ...rulesEstimate, coverage: round4(rules.filter((p) => p > 0).length / decisions.length) },
    liveMinusRules: rulesEstimate.doublyRobust === null ? null : round4(meanReward - rulesEstimate.doublyRobust),
  };
}

const parse = (json: string) => { try { return JSON.parse(json) as Record<string, unknown>; } catch { return {}; } };
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);

/**
 * Logged decisions with a realized outcome, from the database. CHOOSE decisions earn the mean outcome of the
 * clip's measured posts; PUBLISH decisions the outcome of their post. Decisions without a propensity, or
 * whose posts have no measured outcome yet, are left out.
 */
export async function loggedDecisions(prisma: PrismaClient, params: { stage: 'CHOOSE' | 'PUBLISH'; since: Date; workspaceId?: string; limit?: number }) {
  const rows = await prisma.rankDecision.findMany({
    where: { stage: params.stage, propensity: { gt: 0 }, createdAt: { gte: params.since }, ...(params.workspaceId ? { workspaceId: params.workspaceId } : {}) },
    select: {
      workspaceId: true, clipId: true, propensity: true, explored: true, predictedValue: true, featuresJson: true, createdAt: true,
      clip: { select: { sourceVideoId: true, creatorId: true, publishPosts: { select: { id: true } } } },
    },
    orderBy: { createdAt: 'desc' }, take: params.limit ?? 5000,
  });
  const outcomeCache = new Map<string, number | null>();
  const rewardOf = async (postId: string) => {
    if (!outcomeCache.has(postId)) outcomeCache.set(postId, (await postOutcome(prisma, postId))?.reward ?? null);
    return outcomeCache.get(postId)!;
  };
  const decisions: LoggedDecision[] = [];
  for (const row of rows) {
    const f = parse(row.featuresJson);
    let reward: number | null = null;
    if (params.stage === 'PUBLISH') {
      if (typeof f['postId'] === 'string') reward = await rewardOf(f['postId']);
    } else {
      const rewards = (await Promise.all(row.clip.publishPosts.map((p) => rewardOf(p.id)))).filter((r): r is number => r !== null);
      reward = rewards.length ? rewards.reduce((s, r) => s + r, 0) / rewards.length : null;
    }
    if (reward === null) continue;
    const day = row.createdAt.toISOString().slice(0, 10);
    const ruleTotal = num(f['ruleTotal']);
    decisions.push({
      batch: params.stage === 'CHOOSE' ? `${row.clip.sourceVideoId ?? row.clipId}:${row.createdAt.toISOString().slice(0, 16)}` : `${row.workspaceId}:${row.clip.creatorId}:${day}`,
      reward, propensity: row.propensity!, explored: row.explored, value: row.predictedValue,
      ruleScore: ruleTotal !== undefined ? ruleTotal / 100 : row.predictedValue, slots: num(f['slots']) ?? 1,
    });
  }
  return { decisions, total: rows.length };
}

export async function evaluatePolicies(prisma: PrismaClient, params: { stage: 'CHOOSE' | 'PUBLISH'; since: Date; workspaceId?: string }): Promise<PolicyComparison> {
  const { decisions, total } = await loggedDecisions(prisma, params);
  return { decisions: total, withOutcome: decisions.length, ...comparePolicies(decisions) };
}
