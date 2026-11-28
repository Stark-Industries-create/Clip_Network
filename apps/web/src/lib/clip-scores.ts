import { type ScoreDimension } from '@/lib/scoring';

/** Minutes and seconds, such as 12:05. */
export const clock = (sec: number) => `${Math.floor(sec / 60)}:${String(Math.round(sec % 60)).padStart(2, '0')}`;

/** Green for strong moments, amber for middling, muted for the rest. */
export function scoreTone(score: number) {
  if (score >= 80) return 'text-emerald-400';
  if (score >= 60) return 'text-amber-400';
  return 'text-muted-foreground';
}

/** A school-style grade for one quality, so strengths read at a glance. */
export function grade(score: number) {
  const steps: [number, string][] = [[93, 'A+'], [87, 'A'], [80, 'A-'], [75, 'B+'], [70, 'B'], [65, 'B-'], [60, 'C+'], [55, 'C'], [50, 'C-']];
  return steps.find(([min]) => score >= min)?.[1] ?? 'D';
}

export interface Headline { key: string; label: string; score: number; help: string; reason?: string | undefined }

/**
 * Four headline grades from the per-quality scores, each with what it measures and, when known, why:
 * Hook (the opening), Flow (makes sense alone), Value (laughs, facts, feelings) and Trend (fits viewers,
 * topics and campaigns). A grade is left out when nothing behind it was scored: no made-up grades.
 */
export function headlines(scores: Record<string, number> | undefined, reasons: Record<string, string> | undefined): Headline[] {
  const s = scores ?? {};
  const r = reasons ?? {};
  const scored = (key: ScoreDimension) => (Number.isFinite(s[key]) ? s[key]! : null);
  const average = (keys: ScoreDimension[]) => {
    const values = keys.map(scored).filter((value): value is number => value !== null);
    return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
  };
  const hook = scored('hook');
  const flow = scored('context');
  const value = average(['entertainment', 'information', 'emotion']);
  const trend = average(['audience', 'topic', 'campaign']);
  const rows: Headline[] = [];
  if (hook !== null) rows.push({ key: 'hook', label: 'Hook', score: hook, help: 'How strongly the first seconds make people stay.', reason: r['hook'] });
  if (flow !== null) {
    rows.push({ key: 'flow', label: 'Flow', score: flow, help: 'Makes sense without the rest of the recording.',
      reason: [r['flowCheck'], r['flow']].filter(Boolean).join(' ') || undefined });
  }
  if (value !== null) rows.push({ key: 'value', label: 'Value', score: value, help: 'What viewers get from it: a laugh, a fact or a feeling.', reason: r['value'] });
  if (trend !== null) rows.push({ key: 'trend', label: 'Trend', score: trend, help: 'Fits short-video viewers, the creator\'s topics and active campaigns.', reason: r['trend'] });
  return rows;
}
