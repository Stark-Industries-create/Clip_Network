'use client';

import Link from 'next/link';
import { ChevronRight } from 'lucide-react';
import { Panel } from '@/components/ui/section';
import { approvedCount, nextMilestone, streak, weekTally, type MomentumClip } from '@/lib/momentum';
import { cn } from '@/lib/utils';

/** Tallest bar, in px; every day is scaled against the busiest one. */
const BAR = 56;

/**
 * Home's "This week": a tally of the last seven days (clips approved, posts out), the run of days in a row with
 * either, and a ruler to the next round number of approved clips. It answers "am I moving?" at a glance and
 * always ends in one next step, so a good day invites one more clip instead of a wall of numbers.
 */
export function OnAirWeek({ clips, waiting, approved, compact = false }: {
  clips: MomentumClip[]; waiting: number;
  /**
   * Clips approved in all, when `clips` does not hold every clip (the summary's stand-ins cover only 90 days).
   * Counted from `clips` when left out.
   */
  approved?: number;
  /** Stacked for a side column: the run of days moves from the header into the body. */
  compact?: boolean;
}) {
  const days = weekTally(clips);
  const run = streak(clips);
  const activeToday = days[6].approved + days[6].posted > 0;
  const busiest = Math.max(1, ...days.map((d) => d.approved + d.posted));
  const weekApproved = days.reduce((sum, d) => sum + d.approved, 0);
  const weekPosted = days.reduce((sum, d) => sum + d.posted, 0);
  const total = approved ?? approvedCount(clips);
  const goal = nextMilestone(total);
  const goalShare = goal ? (total - goal.from) / (goal.to - goal.from) : 1;

  const streakLine = run === 0
    ? 'Approve a clip today to start a run.'
    : activeToday
      ? `${run} ${run === 1 ? 'day' : 'days'} in a row`
      : `${run} ${run === 1 ? 'day' : 'days'} in a row. Approve one today to keep it going.`;

  const onAir = (
    <span className="flex items-center gap-2 text-xs text-muted-foreground">
      {/* The on-air light: lime only while today already counts. */}
      <span aria-hidden className={cn('h-2 w-2 shrink-0 rounded-[2px]', activeToday ? 'bg-primary' : 'border border-muted-foreground/60')} />
      <span className={cn(activeToday && 'text-foreground')}>{streakLine}</span>
    </span>
  );

  return (
    <Panel
      title="This week"
      action={compact ? undefined : onAir}
      bodyClassName={compact
        ? 'space-y-5 px-5 py-4'
        : 'grid gap-6 px-5 py-4 md:grid-cols-[minmax(0,1fr)_minmax(0,18rem)] md:items-end'}
    >
      {compact && onAir}
      <figure className="relative min-w-0">
        {weekApproved + weekPosted === 0 && (
          <p className="absolute inset-x-0 top-6 text-center text-xs text-muted-foreground">
            A quiet week so far. Each clip you approve lands here.
          </p>
        )}
        <ol className={cn('grid grid-cols-7 items-end', compact ? 'gap-1.5' : 'gap-2')} aria-label="Clips approved and posts out, each of the last seven days">
          {days.map((day, index) => {
            const done = day.approved + day.posted;
            const height = done ? Math.max(6, Math.round((done / busiest) * BAR)) : 2;
            const postedShare = done ? day.posted / done : 0;
            return (
              <li key={day.key} className="flex min-w-0 flex-col items-center gap-1.5">
                <span aria-hidden className="h-4 font-mono text-xs tabular-nums text-muted-foreground">{done || ''}</span>
                <span aria-hidden className="flex w-full max-w-12 flex-col justify-end" style={{ height: BAR }}>
                  <span
                    className={cn('flex w-full flex-col overflow-hidden rounded-[3px]', done && 'animate-tally-rise')}
                    style={{ height, animationDelay: `${index * 45}ms` }}
                  >
                    {done ? (<>
                      <span className="bg-foreground/85" style={{ height: `${postedShare * 100}%` }} />
                      <span className="flex-1 bg-foreground/35" />
                    </>) : <span className="h-full bg-border" />}
                  </span>
                </span>
                <span aria-hidden className={cn('w-full border-t pt-1 text-center font-mono text-xs',
                  day.today ? 'border-primary text-foreground' : 'border-border text-muted-foreground')}>
                  {day.today ? 'Today' : day.label}
                </span>
                <span className="sr-only">
                  {day.today ? 'Today' : day.date.toLocaleDateString(undefined, { weekday: 'long' })}: {day.approved} approved, {day.posted} posted.
                </span>
              </li>
            );
          })}
        </ol>
        <figcaption className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
          <span className="flex items-center gap-1.5"><span aria-hidden className="h-2 w-2 rounded-[2px] bg-foreground/35" />{weekApproved} approved</span>
          <span className="flex items-center gap-1.5"><span aria-hidden className="h-2 w-2 rounded-[2px] bg-foreground/85" />{weekPosted} posted</span>
        </figcaption>
      </figure>

      <div className="space-y-2.5">
        {goal ? (<>
          <p className="flex items-baseline justify-between gap-3 text-sm">
            <span>Next: <span className="font-medium">{goal.to.toLocaleString()} clips approved</span></span>
            <span className="font-mono text-xs tabular-nums text-muted-foreground">{total.toLocaleString()} / {goal.to.toLocaleString()}</span>
          </p>
          <div
            role="progressbar" aria-label={`Approved clips toward ${goal.to}`}
            aria-valuemin={goal.from} aria-valuemax={goal.to} aria-valuenow={total}
            className="relative h-2 overflow-hidden rounded-[3px] bg-secondary"
          >
            <span className="animate-segment-fill absolute inset-y-0 left-0 rounded-[3px] bg-foreground/80" style={{ width: `${Math.max(2, goalShare * 100)}%` }} />
            {/* Where you are on the ruler: the one lime mark. */}
            <span aria-hidden className="absolute inset-y-0 w-0.5 bg-primary" style={{ left: `calc(${Math.max(2, goalShare * 100)}% - 2px)` }} />
          </div>
          <p className="text-xs text-muted-foreground">
            {goal.to - total === 1 ? 'One more clip to go.' : `${(goal.to - total).toLocaleString()} more to go.`}
          </p>
        </>) : (
          <p className="text-sm">{total.toLocaleString()} clips approved. Every milestone reached.</p>
        )}
        {waiting > 0 ? (
          <Link href="/approvals" className="group inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline">
            Review {waiting} waiting {waiting === 1 ? 'clip' : 'clips'}
            <ChevronRight aria-hidden className="h-3.5 w-3.5 transition-transform duration-150 group-hover:translate-x-0.5 motion-reduce:transition-none" />
          </Link>
        ) : (
          <button type="button" onClick={() => document.getElementById('quick-start-link')?.focus()}
            className="group inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline">
            Paste another stream
            <ChevronRight aria-hidden className="h-3.5 w-3.5 transition-transform duration-150 group-hover:translate-x-0.5 motion-reduce:transition-none" />
          </button>
        )}
      </div>
    </Panel>
  );
}
