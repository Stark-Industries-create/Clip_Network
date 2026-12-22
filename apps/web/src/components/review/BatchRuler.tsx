import * as React from 'react';
import { cn } from '@/lib/utils';
import { type RulerSlot } from './review-ui';

export { RULER_SLOTS, rulerSlots, slotClass, type RulerSlot } from './review-ui';

export interface BatchRulerProps {
  /** One entry per clip in the batch (up to 20), in queue order. */
  slots: RulerSlot[];
  /** 1-based batch number, for the caption. */
  batch: number;
  /** Clips still waiting in the whole queue, so a short batch counts to its real end. */
  waiting: number;
  className?: string;
}

/**
 * Progress through the current batch as one quiet bar that fills as clips are decided (goal-gradient: the end is
 * always in sight), with "{done} of {size} decided" beside it. One bar instead of twenty
 * segments: the count says which clip is up, and the bar only has to show how far along the batch is.
 */
export function BatchRuler({ slots, batch, waiting, className }: BatchRulerProps) {
  const done = slots.filter((slot) => slot === 'approved' || slot === 'rejected' || slot === 'pending').length;
  // The batch holds 20 places; with fewer clips waiting, the goal is the clips there are, not 20.
  const size = Math.min(slots.length, done + waiting);
  return (
    <div className={cn('flex items-center gap-3', className)}>
      <span className="whitespace-nowrap text-sm tabular-nums text-muted-foreground">
        {done} of {size} decided<span className="sr-only">, batch {batch}</span>
      </span>
      <span aria-hidden="true" className="h-1 w-full min-w-24 overflow-hidden rounded-full bg-border md:w-40">
        <span className="block h-full rounded-full bg-primary transition-[width] duration-300 ease-out motion-reduce:transition-none"
          style={{ width: `${size ? (done / size) * 100 : 0}%` }} />
      </span>
    </div>
  );
}
