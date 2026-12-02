import { SCORE_DIMENSIONS, type ScoreDimension } from '@clip-network/shared';

/**
 * Learned ranking weights (docs/RANKING_FUNNEL_RESEARCH.md, Phase 2). Pure math, no database.
 *
 * A clip's score dimensions (hook, emotion, duration fit, ...) predict its normalized outcome with a
 * small linear model. Per-creator data is far too thin to fit alone, so models are fitted in a
 * hierarchy, global → workspace → creator: each level's own fit is pulled toward its parent with
 * ridge regression, then blended with the parent by its credibility Z = n / (n + K), where K
 * (within-group variance ÷ between-group variance) is estimated from the data.
 */

export type DimensionScores = Partial<Record<ScoreDimension, number>>;

export interface LinearModel {
  intercept: number;
  /** Per dimension, applied to the score scaled to 0-1. */
  weights: Record<ScoreDimension, number>;
}

export interface Example {
  /** Score dimensions, 0-100, as stored on Highlight.scoresJson. */
  scores: DimensionScores;
  /** The rule total (Highlight.totalScore), the baseline the learned model has to beat. */
  ruleScore: number;
  /** Normalized outcome (services/clip-outcomes.ts) or a review label. */
  reward: number;
  /** Review labels count less than measured outcomes. */
  weight: number;
  kind: 'OUTCOME' | 'REVIEW';
  workspaceId: string;
  creatorId: string;
  /** When the label was observed (publishing or review time). */
  at: Date;
}

/** A dimension a clip has no score for counts as average. */
const MISSING_SCORE = 50;
/** Ridge penalty: how strongly each fit is pulled toward its parent. */
export const RIDGE_LAMBDA = 2;
/** Credibility constant when the data cannot estimate one, and its bounds. */
export const DEFAULT_K = 20;
const MIN_K = 1;
const MAX_K = 200;

export function featuresOf(scores: DimensionScores): number[] {
  return SCORE_DIMENSIONS.map((d) => (scores[d] ?? MISSING_SCORE) / 100);
}

export function zeroModel(): LinearModel {
  return { intercept: 0, weights: Object.fromEntries(SCORE_DIMENSIONS.map((d) => [d, 0])) as Record<ScoreDimension, number> };
}

export function predict(model: LinearModel, scores: DimensionScores): number {
  const x = featuresOf(scores);
  // Weights fitted before a dimension existed have no entry for it: it then counts zero.
  return SCORE_DIMENSIONS.reduce((sum, d, i) => sum + (model.weights[d] ?? 0) * x[i]!, model.intercept);
}

/** Solve A·x = b by Gaussian elimination with partial pivoting. A is square and, with ridge, invertible. */
export function solve(A: number[][], b: number[]): number[] {
  const n = b.length;
  const m = A.map((row, i) => [...row, b[i]!]);
  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let r = col + 1; r < n; r++) if (Math.abs(m[r]![col]!) > Math.abs(m[pivot]![col]!)) pivot = r;
    [m[col], m[pivot]] = [m[pivot]!, m[col]!];
    const p = m[col]![col]!;
    if (Math.abs(p) < 1e-12) throw new RangeError('Singular system');
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const f = m[r]![col]! / p;
      if (f) for (let c = col; c <= n; c++) m[r]![c]! -= f * m[col]![c]!;
    }
  }
  return m.map((row, i) => row[n]! / row[i]!);
}

/**
 * Weighted ridge regression whose dimension weights are pulled toward `prior` (zero when absent).
 * The intercept is not penalized. Minimizes Σ wᵢ(yᵢ − xᵢβ)² + λ‖β − β₀‖² over the dimension weights.
 */
export function fitRidge(examples: readonly Example[], lambda = RIDGE_LAMBDA, prior: LinearModel = zeroModel()): LinearModel {
  const p = SCORE_DIMENSIONS.length + 1;
  const A = Array.from({ length: p }, () => new Array<number>(p).fill(0));
  const b = new Array<number>(p).fill(0);
  const priorVec = [prior.intercept, ...SCORE_DIMENSIONS.map((d) => prior.weights[d] ?? 0)];
  for (const ex of examples) {
    const x = [1, ...featuresOf(ex.scores)];
    for (let i = 0; i < p; i++) {
      b[i]! += ex.weight * x[i]! * ex.reward;
      for (let j = 0; j < p; j++) A[i]![j]! += ex.weight * x[i]! * x[j]!;
    }
  }
  for (let i = 1; i < p; i++) {
    A[i]![i]! += lambda;
    b[i]! += lambda * priorVec[i]!;
  }
  // With no data the intercept row is all zero; keep the prior's intercept instead of failing.
  if (A[0]![0]! < 1e-12) {
    A[0]![0] = 1;
    b[0] = prior.intercept;
  }
  const beta = solve(A, b);
  return { intercept: beta[0]!, weights: Object.fromEntries(SCORE_DIMENSIONS.map((d, i) => [d, beta[i + 1]!])) as Record<ScoreDimension, number> };
}

/** z·own + (1 − z)·parent, weight by weight. */
export function blend(own: LinearModel, parent: LinearModel, z: number): LinearModel {
  return {
    intercept: z * own.intercept + (1 - z) * parent.intercept,
    weights: Object.fromEntries(SCORE_DIMENSIONS.map((d) => [d, z * (own.weights[d] ?? 0) + (1 - z) * (parent.weights[d] ?? 0)])) as Record<ScoreDimension, number>,
  };
}

/**
 * Bühlmann credibility constant K = expected within-group variance ÷ variance of the group means,
 * from groups with at least two labels. Between-group variance at or below zero means groups do not
 * differ measurably, so K is as large as allowed (lean on the parent).
 */
export function credibilityK(groups: ReadonlyMap<string, readonly number[]>): number {
  const usable = [...groups.values()].filter((g) => g.length >= 2);
  if (usable.length < 2) return DEFAULT_K;
  const mean = (xs: readonly number[]) => xs.reduce((s, x) => s + x, 0) / xs.length;
  const variance = (xs: readonly number[]) => { const m = mean(xs); return xs.reduce((s, x) => s + (x - m) ** 2, 0) / (xs.length - 1); };
  const within = mean(usable.map(variance));
  const avgSize = mean(usable.map((g) => g.length));
  const between = variance(usable.map(mean)) - within / avgSize;
  if (between <= 0) return MAX_K;
  return Math.min(MAX_K, Math.max(MIN_K, within / between));
}

/** Spearman rank correlation; null with fewer than 3 pairs or when either side is constant. */
export function spearman(xs: readonly number[], ys: readonly number[]): number | null {
  if (xs.length !== ys.length || xs.length < 3) return null;
  const ranks = (vs: readonly number[]) => {
    const order = vs.map((v, i) => [v, i] as const).sort((a, b) => a[0] - b[0]);
    const r = new Array<number>(vs.length);
    for (let i = 0; i < order.length;) {
      let j = i;
      while (j + 1 < order.length && order[j + 1]![0] === order[i]![0]) j++;
      for (let k = i; k <= j; k++) r[order[k]![1]] = (i + j) / 2 + 1;
      i = j + 1;
    }
    return r;
  };
  const rx = ranks(xs);
  const ry = ranks(ys);
  const mx = rx.reduce((s, v) => s + v, 0) / rx.length;
  const my = ry.reduce((s, v) => s + v, 0) / ry.length;
  let num = 0, dx = 0, dy = 0;
  for (let i = 0; i < rx.length; i++) {
    num += (rx[i]! - mx) * (ry[i]! - my);
    dx += (rx[i]! - mx) ** 2;
    dy += (ry[i]! - my) ** 2;
  }
  return dx && dy ? num / Math.sqrt(dx * dy) : null;
}

export type Scope = 'GLOBAL' | 'WORKSPACE' | 'CREATOR';

export interface ScopeFit {
  scope: Scope;
  /** Workspace or creator id; "" for GLOBAL. */
  scopeId: string;
  workspaceId: string | null;
  model: LinearModel;
  n: number;
  k: number;
  z: number;
}

/** Fewer labels than this in a scope and it gets no row of its own (its parent's model applies). */
export const MIN_SCOPE_EXAMPLES = 3;

function groupBy<T>(items: readonly T[], key: (item: T) => string) {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const k = key(item);
    (groups.get(k) ?? groups.set(k, []).get(k)!).push(item);
  }
  return groups;
}

/** Fit every level of the hierarchy from one set of labels. */
export function fitHierarchy(examples: readonly Example[], lambda = RIDGE_LAMBDA): ScopeFit[] {
  if (!examples.length) return [];
  const global = fitRidge(examples, lambda);
  const fits: ScopeFit[] = [{ scope: 'GLOBAL', scopeId: '', workspaceId: null, model: global, n: examples.length, k: 0, z: 1 }];
  const byWorkspace = groupBy(examples, (e) => e.workspaceId);
  const byCreator = groupBy(examples, (e) => e.creatorId);
  const rewards = (groups: Map<string, Example[]>) => new Map([...groups].map(([id, list]) => [id, list.map((e) => e.reward)]));
  const kWorkspace = credibilityK(rewards(byWorkspace));
  const kCreator = credibilityK(rewards(byCreator));
  const workspaceModels = new Map<string, LinearModel>();
  for (const [workspaceId, list] of byWorkspace) {
    const z = list.length / (list.length + kWorkspace);
    const model = blend(fitRidge(list, lambda, global), global, z);
    workspaceModels.set(workspaceId, model);
    if (list.length >= MIN_SCOPE_EXAMPLES) fits.push({ scope: 'WORKSPACE', scopeId: workspaceId, workspaceId, model, n: list.length, k: kWorkspace, z });
  }
  for (const [creatorId, list] of byCreator) {
    if (list.length < MIN_SCOPE_EXAMPLES) continue;
    const workspaceId = list[0]!.workspaceId;
    const parent = workspaceModels.get(workspaceId) ?? global;
    const z = list.length / (list.length + kCreator);
    fits.push({ scope: 'CREATOR', scopeId: creatorId, workspaceId, model: blend(fitRidge(list, lambda, parent), parent, z), n: list.length, k: kCreator, z });
  }
  return fits;
}

export interface HoldoutResult {
  /** Measured outcomes in the holdout for this scope. */
  n: number;
  /** Spearman of the learned prediction (fitted without the holdout) with the outcome. */
  learned: number | null;
  /** Spearman of the rule total with the outcome. */
  rules: number | null;
  passed: boolean;
}

export const HOLDOUT_DAYS = 60;
/** The holdout must have this many outcomes before a comparison counts. */
export const MIN_HOLDOUT = 20;
/** Learned must beat the rules' rank correlation by at least this much. */
export const PASS_MARGIN = 0.05;

function inScope(fit: Pick<ScopeFit, 'scope' | 'scopeId'>, e: Example) {
  return fit.scope === 'GLOBAL' || (fit.scope === 'WORKSPACE' ? e.workspaceId === fit.scopeId : e.creatorId === fit.scopeId);
}

/**
 * Compare learned and rule rankings on the last HOLDOUT_DAYS of measured outcomes, with models fitted
 * only on older labels. Review labels are never scored: the comparison is about real performance.
 */
export function evaluateHoldout(examples: readonly Example[], now: Date, scopes: readonly Pick<ScopeFit, 'scope' | 'scopeId'>[]): Map<string, HoldoutResult> {
  const cutoff = now.getTime() - HOLDOUT_DAYS * 86_400_000;
  const train = examples.filter((e) => e.at.getTime() < cutoff);
  const holdout = examples.filter((e) => e.at.getTime() >= cutoff && e.kind === 'OUTCOME');
  const trained = fitHierarchy(train);
  const modelFor = (e: Example, scope: Pick<ScopeFit, 'scope' | 'scopeId'>) => {
    const find = (s: Scope, id: string) => trained.find((f) => f.scope === s && f.scopeId === id)?.model;
    const global = find('GLOBAL', '');
    if (scope.scope === 'GLOBAL') return global;
    if (scope.scope === 'WORKSPACE') return find('WORKSPACE', e.workspaceId) ?? global;
    return find('CREATOR', e.creatorId) ?? find('WORKSPACE', e.workspaceId) ?? global;
  };
  const results = new Map<string, HoldoutResult>();
  for (const scope of scopes) {
    const rows = holdout.filter((e) => inScope(scope, e));
    const preds = rows.map((e) => modelFor(e, scope));
    const usable = preds.every((m) => m) && rows.length > 0;
    const rewards = rows.map((e) => e.reward);
    const learned = usable ? spearman(rows.map((e, i) => predict(preds[i]!, e.scores)), rewards) : null;
    const rules = spearman(rows.map((e) => e.ruleScore), rewards);
    results.set(`${scope.scope}:${scope.scopeId}`, {
      n: rows.length, learned, rules,
      passed: rows.length >= MIN_HOLDOUT && learned !== null && learned - (rules ?? 0) >= PASS_MARGIN,
    });
  }
  return results;
}
