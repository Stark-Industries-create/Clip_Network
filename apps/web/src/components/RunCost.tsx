import React from 'react';
import { clipsForRun } from '@clip-network/shared';
import { Progress } from '@/components/ui/progress';
import type { RunPlan } from '@/lib/replay-preview';
import { resetDay } from '@/lib/upgrade';
import { length } from './replay-length';

/**
 * What a run costs, before it starts: the time it uses, what is left of the month after it, and the clips it can make.
 * It follows the part being chosen, so a shorter part visibly costs less. Nothing here is charged until the button is
 * pressed. A month with no room left is said by LimitReached instead.
 */
export function RunCost({ plan, lengthSec }: {
  plan: RunPlan;
  /** Seconds this run checks: the chosen part, else the whole video. 0 when the length is not known. */
  lengthSec: number;
}) {
  const { clipsLeft } = plan;
  const free = plan.alreadyCharged === true;
  const left = plan.secondsLeft;
  const { most } = clipsForRun(lengthSec, plan.clipsPerRun ?? null, clipsLeft);
  if (lengthSec <= 0) {
    return <p className="text-sm text-muted-foreground">{plan.message} {clipsLeft} {clipsLeft === 1 ? 'clip' : 'clips'} left this month.</p>;
  }
  const after = left === undefined ? null : Math.max(0, left - lengthSec);
  const month = (plan.monthlyHours ?? 0) * 3600;
  return (
    <div className="space-y-2 text-sm">
      <p className="flex items-baseline justify-between gap-3">
        <span className="font-medium">{free ? 'Uses no more time' : <>Uses <span className="tabular-nums">{length(lengthSec)}</span></>}</span>
        {most > 0 && <span className="text-muted-foreground">Up to {most} {most === 1 ? 'clip' : 'clips'}</span>}
      </p>
      {!free && after !== null && month > 0 && (
        <Progress className="h-1" value={Math.min(100, (1 - after / month) * 100)} tone={after / month <= 0.2 ? 'warning' : 'primary'}
          label="This month’s video time used after this video" />
      )}
      <p className="text-muted-foreground">
        {free ? 'This month already counted this video.' : after === null ? 'It comes off your monthly hours.' : <>
          <span className="tabular-nums">{after < 60 ? 'Nothing' : length(after)}</span>{month > 0 && <> of {length(month)}</>} left after it. Resets {resetDay()}.
        </>}
      </p>
    </div>
  );
}
