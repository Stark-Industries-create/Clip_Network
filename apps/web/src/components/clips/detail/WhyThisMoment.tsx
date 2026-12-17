import React from 'react';
import { grade, headlines, scoreTone } from '@/lib/clip-scores';
import { SCORE_DIMENSION_LABELS, SCORE_DIMENSIONS } from '@/lib/scoring';
import { cn } from '@/lib/utils';

export type MomentPick = {
  category: string; totalScore: number; rankedBy: string; reason: string | null; scores: Record<string, number>;
  /** Why each headline grade is what it is (hook, flow, value, trend, flowCheck). */
  reasons?: Record<string, string>;
};

/** Why an automatic clip's moment was picked: the reason, a grade per quality, and every score on demand. */
export function WhyThisMoment({ highlight }: { highlight: MomentPick }) {
  const grades = headlines(highlight.scores, highlight.reasons);
  return (
    <div className="space-y-4 p-5 text-sm">
      <p className="leading-relaxed">
        {highlight.reason} <span className="text-muted-foreground">{highlight.rankedBy === 'RULES' ? 'Picked by our rules.' : 'Picked by AI.'}</span>
      </p>
      {grades.length > 0 && (
        <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-2">
          {grades.map((g) => (
            <div key={g.key}>
              <dt className="flex items-center justify-between text-xs font-medium">
                <span>{g.label}</span><span className={cn('font-mono', scoreTone(g.score))}>{grade(g.score)}</span>
              </dt>
              <dd className="mt-0.5 text-xs text-muted-foreground">{g.reason ?? g.help}</dd>
            </div>
          ))}
        </dl>
      )}
      <details className="text-xs">
        <summary className="inline-flex min-h-10 cursor-pointer items-center rounded-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">Every score</summary>
        <ul className="mt-2 grid gap-x-6 gap-y-1.5 sm:grid-cols-2">
          {SCORE_DIMENSIONS.filter((d) => typeof highlight.scores[d] === 'number').map((d) => (
            <li key={d} className="flex items-center gap-2">
              <span className="w-32 shrink-0">{SCORE_DIMENSION_LABELS[d].label}</span>
              <span className="h-1.5 flex-1 overflow-hidden rounded bg-muted" aria-hidden>
                <span className="block h-full bg-foreground/60" style={{ width: `${highlight.scores[d]}%` }} />
              </span>
              <span className="w-8 text-right font-mono">{highlight.scores[d]}</span>
            </li>
          ))}
        </ul>
      </details>
    </div>
  );
}
