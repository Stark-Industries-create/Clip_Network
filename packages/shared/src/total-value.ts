/**
 * Total Value of a clip candidate (docs/RANKING_FUNNEL_RESEARCH.md, Phase 3), on a 0-1-ish scale:
 *
 *   TotalValue = Engagement × PlatformFit + CampaignValue − QualityPenalty − Fatigue
 *
 * Engagement is the learned prediction once that model has beaten the rules on held-out outcomes,
 * otherwise the rule score. Hard disqualifiers (failed compliance) are filtered before this; the
 * penalty only separates passing clips. Fatigue discounts clips about something the creator posted
 * a lot of lately. Thompson sampling then decides the order, exploring a little where it matters.
 */

export const TOTAL_VALUE_WEIGHTS = {
  /** Most a campaign match can add. */
  campaign: 0.2,
  /** Most a compliance shortfall (score 0 instead of 100) can take away. */
  penalty: 0.5,
  /** Fatigue per recent similar clip, how fast it fades (days), how far back it looks and its ceiling. */
  fatigueLambda: 0.05,
  fatigueTauDays: 3,
  fatigueWindowDays: 14,
  fatigueCap: 0.3,
} as const;

/** A learned prediction (a log-ratio reward around 0) on the same 0-1 scale as a rule score. */
export function engagementFromLearned(prediction: number) {
  return 0.5 + 0.5 * Math.tanh(prediction);
}

export interface TotalValueInput {
  /** 0-1: learned engagement (engagementFromLearned) or the rule total / 100. */
  engagement: number;
  /** Duration fit score 0-100; absent counts as a perfect fit. */
  durationFit?: number | undefined;
  /** Campaign score 0-100; absent means no campaign asks for anything. */
  campaign?: number | undefined;
  /** Compliance score 0-100 of a clip that passed. */
  complianceScore: number;
  fatigue: number;
}

export interface TotalValue {
  value: number;
  engagement: number;
  platformFit: number;
  campaignValue: number;
  penalty: number;
  fatigue: number;
}

const clamp01 = (n: number) => Math.min(1, Math.max(0, n));
const round4 = (n: number) => Math.round(n * 1e4) / 1e4;

export function totalValue(input: TotalValueInput): TotalValue {
  const engagement = clamp01(input.engagement);
  const platformFit = 0.5 + 0.5 * clamp01((input.durationFit ?? 100) / 100);
  const campaignValue = TOTAL_VALUE_WEIGHTS.campaign * clamp01((input.campaign ?? 0) / 100);
  const penalty = TOTAL_VALUE_WEIGHTS.penalty * clamp01((100 - input.complianceScore) / 100);
  const fatigue = Math.min(TOTAL_VALUE_WEIGHTS.fatigueCap, Math.max(0, input.fatigue));
  return {
    value: round4(engagement * platformFit + campaignValue - penalty - fatigue),
    engagement: round4(engagement), platformFit: round4(platformFit), campaignValue: round4(campaignValue), penalty: round4(penalty), fatigue: round4(fatigue),
  };
}

export interface RecentClip {
  category: string;
  topics: readonly string[];
  at: Date;
}

/**
 * Topic fatigue: λ Σ exp(−Δdays / τ) over the creator's clips from the last fatigueWindowDays that share
 * the candidate's category or one of its topics. Near-duplicates across recordings fade each other.
 */
export function fatigueOf(candidate: { category: string; topics: readonly string[] }, recent: readonly RecentClip[], now: Date) {
  const { fatigueLambda, fatigueTauDays, fatigueWindowDays } = TOTAL_VALUE_WEIGHTS;
  const topics = new Set(candidate.topics);
  let sum = 0;
  for (const clip of recent) {
    const days = (now.getTime() - clip.at.getTime()) / 86_400_000;
    if (days < 0 || days > fatigueWindowDays) continue;
    // OTHER and GAMEPLAY are catch-alls, not a subject a viewer tires of.
    const sameCategory = clip.category === candidate.category && candidate.category !== 'OTHER' && candidate.category !== 'GAMEPLAY';
    if (sameCategory || clip.topics.some((t) => topics.has(t))) sum += Math.exp(-days / fatigueTauDays);
  }
  return fatigueLambda * sum;
}

export const EXPLORATION_LEVELS = ['OFF', 'LOW', 'NORMAL'] as const;
export type ExplorationLevel = (typeof EXPLORATION_LEVELS)[number];
/** Spread of the Thompson sample around each candidate's Total Value. */
export const EXPLORATION_SD: Readonly<Record<ExplorationLevel, number>> = { OFF: 0, LOW: 0.03, NORMAL: 0.08 };

export interface SampledOrder {
  /** Candidate indexes, best first. */
  order: number[];
  /** Probability each candidate lands in the first `k` (Monte Carlo); 1 or 0 when nothing is sampled. */
  propensities: number[];
  /** True for a chosen candidate (in the first `k`) that a deterministic ranking would have left out. */
  explored: boolean[];
}

function normal(random: () => number) {
  const u = Math.max(random(), 1e-12);
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * random());
}

/**
 * Order candidates by a Thompson sample of their Total Value. Only the upper half (by value) is
 * sampled; the rest keep their order behind it, so exploration never promotes a weak clip. When all
 * candidates fit in `k` slots, or sd is 0, the order is deterministic and nothing is explored.
 */
export function thompsonOrder(values: readonly number[], k: number, sd: number, random: () => number = Math.random, draws = 200): SampledOrder {
  const n = values.length;
  const byValue = values.map((_, i) => i).sort((a, b) => values[b]! - values[a]! || a - b);
  const deterministicRank = new Array<number>(n);
  byValue.forEach((index, rank) => { deterministicRank[index] = rank; });
  const slots = Math.max(0, Math.min(k, n));
  if (sd <= 0 || slots >= n) {
    return { order: byValue, propensities: byValue.map((_, i) => (deterministicRank[i]! < slots ? 1 : 0)), explored: new Array<boolean>(n).fill(false) };
  }
  const explorable = byValue.slice(0, Math.ceil(n / 2));
  const rest = byValue.slice(explorable.length);
  const sample = () => explorable.map((i) => ({ i, s: values[i]! + sd * normal(random) })).sort((a, b) => b.s - a.s).map((x) => x.i);
  const counts = new Array<number>(n).fill(0);
  for (let d = 0; d < draws; d++) for (const i of [...sample(), ...rest].slice(0, slots)) counts[i]!++;
  const order = [...sample(), ...rest];
  const chosen = new Set(order.slice(0, slots));
  return {
    order,
    propensities: counts.map((c) => c / draws),
    explored: values.map((_, i) => chosen.has(i) && deterministicRank[i]! >= slots),
  };
}
