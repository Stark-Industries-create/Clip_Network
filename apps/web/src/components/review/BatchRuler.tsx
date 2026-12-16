import * as React from 'react';
import { cn } from '@/lib/utils';
import { rulerSlots, slotClass, type RulerSlot } from './review-ui';

export { RULER_SLOTS, rulerSlots, slotClass, type RulerSlot } from './review-ui';

export interface BatchRulerProps {
  /** One entry per clip in the batch (up to 20), in queue order. */
  slots: RulerSlot[];
  /** 1-based batch number, for the caption. */
  batch: number;
  /** Clips still waiting in the whole queue, for the caption. */
  waiting: number;
  className?: string;
}

/** Progress through the current batch of 20, with "Batch {n} · {waiting} waiting" under it. */
export function BatchRuler({ slots, batch, waiting, className }: BatchRulerProps) {
  return (
    <div className={cn('flex flex-col gap-1.5', className)}>
      {/* The caption says the same in words, so the segments are hidden from screen readers. */}
      <ol aria-hidden="true" className="flex h-1 w-full gap-px md:w-40">
        {rulerSlots(slots).map((slot, index) => (
          <li key={index} className={cn('h-full flex-1', slotClass(slot))} />
        ))}
      </ol>
      <p className="font-mono text-xs tabular-nums text-muted-foreground">Batch {batch} · {waiting} waiting</p>
    </div>
  );
}
