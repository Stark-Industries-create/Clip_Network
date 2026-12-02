/**
 * How well highlight discovery finds the moments people would clip (docs/HIGHLIGHT_DISCOVERY_PLAN.md, D0).
 * Pure functions: predictions from the pipeline are matched one-to-one to labelled moments by temporal
 * overlap, then scored for recall, precision, boundary accuracy, standalone moments and duplicates.
 */

export interface Span {
  startSec: number;
  endSec: number;
}

/** A moment a person marked as worth clipping. */
export interface LabeledMoment extends Span {
  /** Would the moment make sense to someone who never saw the stream? Absent means not judged. */
  standalone?: boolean | undefined;
}

/** A moment the pipeline proposed, with the score it was ranked by (higher is better). */
export interface PredictedMoment extends Span {
  score: number;
  /** Transcript of the moment, used to spot near-duplicates that do not overlap in time. */
  text?: string | undefined;
}

/** Labelled and predicted moments count as the same moment from this temporal IoU on. */
export const DEFAULT_IOU = 0.5;
/** A prediction overlapping a better one by this much (of the shorter of the two) is a duplicate. */
const DUPLICATE_OVERLAP = 0.3;
/** Or sharing this share of its distinct words with a better one. */
const DUPLICATE_WORDS = 0.7;

const length = (s: Span) => Math.max(0, s.endSec - s.startSec);

export function temporalIoU(a: Span, b: Span): number {
  const inter = Math.max(0, Math.min(a.endSec, b.endSec) - Math.max(a.startSec, b.startSec));
  const union = length(a) + length(b) - inter;
  return union > 0 ? inter / union : 0;
}

/** Best first; ties keep the given order. */
export function ranked<T extends PredictedMoment>(predictions: readonly T[]): T[] {
  return predictions.map((p, i) => [p, i] as const).sort((a, b) => b[0].score - a[0].score || a[1] - b[1]).map(([p]) => p);
}

export interface Match {
  /** Index into the ranked predictions. */
  prediction: number;
  /** Index into the labels. */
  label: number;
  iou: number;
}

/**
 * Greedy one-to-one matching in rank order: each prediction takes the unmatched label it overlaps most,
 * if that overlap reaches `iou`. A second prediction of an already-found moment does not count again.
 */
export function matchMoments(rankedPredictions: readonly Span[], labels: readonly Span[], iou = DEFAULT_IOU): Match[] {
  const taken = new Set<number>();
  const matches: Match[] = [];
  rankedPredictions.forEach((p, prediction) => {
    let best = -1;
    let bestIou = 0;
    labels.forEach((l, label) => {
      if (taken.has(label)) return;
      const value = temporalIoU(p, l);
      if (value >= iou && value > bestIou) { best = label; bestIou = value; }
    });
    if (best >= 0) {
      taken.add(best);
      matches.push({ prediction, label: best, iou: bestIou });
    }
  });
  return matches;
}

function words(text: string | undefined) {
  return new Set((text ?? '').toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) ?? []);
}

/** Share of predictions that repeat a better-ranked one: overlapping in time, or saying mostly the same words. */
export function duplicateRate(rankedPredictions: readonly PredictedMoment[]): number {
  if (!rankedPredictions.length) return 0;
  let duplicates = 0;
  rankedPredictions.forEach((p, i) => {
    const mine = words(p.text);
    const repeats = rankedPredictions.slice(0, i).some((q) => {
      const inter = Math.max(0, Math.min(p.endSec, q.endSec) - Math.max(p.startSec, q.startSec));
      const shorter = Math.min(length(p), length(q));
      if (shorter > 0 && inter / shorter >= DUPLICATE_OVERLAP) return true;
      if (mine.size < 5) return false;
      const theirs = words(q.text);
      let shared = 0;
      for (const w of mine) if (theirs.has(w)) shared++;
      return shared / Math.min(mine.size, Math.max(1, theirs.size)) >= DUPLICATE_WORDS;
    });
    if (repeats) duplicates++;
  });
  return duplicates / rankedPredictions.length;
}

const median = (xs: readonly number[]) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};
const round3 = (n: number) => Math.round(n * 1000) / 1000;

export interface RecordingMetrics {
  labels: number;
  predictions: number;
  /** Share of labelled moments found in the top k predictions. */
  recallAt: Record<number, number>;
  /** Share of the top k predictions that are labelled moments. */
  precisionAt: Record<number, number>;
  /** Median absolute start and end error, in seconds, over every matched moment. Null without matches. */
  startErrorSec: number | null;
  endErrorSec: number | null;
  /** Of the matched moments people judged, the share they marked as standing on their own. */
  standaloneRate: number | null;
  /** Duplicates among the top max(k) predictions. */
  duplicateRate: number;
}

export function evaluateRecording(labels: readonly LabeledMoment[], predictions: readonly PredictedMoment[],
  ks: readonly number[] = [5, 10, 20], iou = DEFAULT_IOU): RecordingMetrics {
  const order = ranked(predictions);
  const matches = matchMoments(order, labels, iou);
  const recallAt: Record<number, number> = {};
  const precisionAt: Record<number, number> = {};
  for (const k of ks) {
    const found = matches.filter((m) => m.prediction < k).length;
    recallAt[k] = labels.length ? round3(found / labels.length) : 0;
    precisionAt[k] = round3(found / Math.max(1, Math.min(k, order.length)));
  }
  const startErrors = matches.map((m) => Math.abs(order[m.prediction]!.startSec - labels[m.label]!.startSec));
  const endErrors = matches.map((m) => Math.abs(order[m.prediction]!.endSec - labels[m.label]!.endSec));
  const judged = matches.map((m) => labels[m.label]!.standalone).filter((s): s is boolean => s !== undefined);
  const start = median(startErrors);
  const end = median(endErrors);
  return {
    labels: labels.length, predictions: order.length, recallAt, precisionAt,
    startErrorSec: start === null ? null : round3(start), endErrorSec: end === null ? null : round3(end),
    standaloneRate: judged.length ? round3(judged.filter(Boolean).length / judged.length) : null,
    duplicateRate: round3(duplicateRate(order.slice(0, Math.max(...ks, 1)))),
  };
}

export type MetricName = 'recall' | 'precision' | 'startErrorSec' | 'endErrorSec' | 'standaloneRate' | 'duplicateRate';

/** Mean over recordings that have the metric (macro average), keyed like `recall@10`. */
export function aggregate(results: readonly RecordingMetrics[]): Record<string, number | null> {
  const mean = (xs: readonly (number | null)[]) => {
    const vs = xs.filter((x): x is number => x !== null);
    return vs.length ? round3(vs.reduce((s, x) => s + x, 0) / vs.length) : null;
  };
  const out: Record<string, number | null> = {};
  const ks = [...new Set(results.flatMap((r) => Object.keys(r.recallAt).map(Number)))].sort((a, b) => a - b);
  for (const k of ks) {
    out[`recall@${k}`] = mean(results.map((r) => r.recallAt[k] ?? null));
    out[`precision@${k}`] = mean(results.map((r) => r.precisionAt[k] ?? null));
  }
  out['startErrorSec'] = mean(results.map((r) => r.startErrorSec));
  out['endErrorSec'] = mean(results.map((r) => r.endErrorSec));
  out['standaloneRate'] = mean(results.map((r) => r.standaloneRate));
  out['duplicateRate'] = mean(results.map((r) => r.duplicateRate));
  return out;
}

/** Metrics where a smaller number is better. */
const LOWER_IS_BETTER = new Set(['startErrorSec', 'endErrorSec', 'duplicateRate', 'usdPerRecording', 'wallSecPerRecordingHour']);

export interface MetricChange {
  metric: string;
  baseline: number | null;
  current: number | null;
  delta: number | null;
  verdict: 'IMPROVED' | 'REGRESSED' | 'SAME' | 'NEW' | 'MISSING';
}

/**
 * Compare two summaries. A change smaller than `tolerance` (absolute; seconds for the boundary errors,
 * fractions for the rates) is SAME, so noise does not fail a run.
 */
export function compareSummaries(baseline: Record<string, number | null>, current: Record<string, number | null>,
  tolerance: Readonly<Record<string, number>> = {}, defaultTolerance = 0.01): MetricChange[] {
  const metrics = [...new Set([...Object.keys(baseline), ...Object.keys(current)])].sort();
  return metrics.map((metric) => {
    const before = baseline[metric] ?? null;
    const after = current[metric] ?? null;
    if (before === null && after === null) return { metric, baseline: null, current: null, delta: null, verdict: 'SAME' };
    if (before === null) return { metric, baseline: null, current: after, delta: null, verdict: 'NEW' };
    if (after === null) return { metric, baseline: before, current: null, delta: null, verdict: 'MISSING' };
    const delta = round3(after - before);
    const better = LOWER_IS_BETTER.has(metric) ? -delta : delta;
    const threshold = tolerance[metric] ?? (metric.endsWith('Sec') ? 0.5 : defaultTolerance);
    return { metric, baseline: before, current: after, delta, verdict: Math.abs(delta) < threshold ? 'SAME' : better > 0 ? 'IMPROVED' : 'REGRESSED' };
  });
}
