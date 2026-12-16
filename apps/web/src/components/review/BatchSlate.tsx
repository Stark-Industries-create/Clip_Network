'use client';

import * as React from 'react';
import { Button } from '@/components/ui/button';
import { timecode } from '@/components/momentum/SessionReel';
import { Kbd } from '@/components/review/Kbd';
import { cn } from '@/lib/utils';

export interface BatchSlateProps {
  /** Seconds since the sitting started, shown as a timecode. */
  seconds: number;
  /** Decisions made in the batch just finished. */
  approved: number;
  rejected: number;
  /** "Next 20 clips": the page raises what is shown and starts the next batch. Enter does the same. */
  onNext(): void;
  /** "Stop here": the page scrolls to the top and keeps the slate. */
  onStop(): void;
  className?: string;
}

/**
 * Shown in place of the stage when the last clip of a batch of 20 is decided and more are waiting. A short pause
 * turns one long queue into small, finishable runs; "Next 20 clips" is the only lime action while it shows.
 */
export function BatchSlate({ seconds, approved, rejected, onNext, onStop, className }: BatchSlateProps) {
  const nextRef = React.useRef<HTMLButtonElement>(null);
  // Focus lands on the way forward, so Enter or Space continues without reaching for the mouse.
  React.useEffect(() => { nextRef.current?.focus({ preventScroll: true }); }, []);
  return (
    <section aria-labelledby="batch-slate-title" className={cn('surface rounded-lg border border-border p-8', className)}>
      <p className="font-mono text-xs tabular-nums text-muted-foreground">{timecode(seconds)}</p>
      <h2 id="batch-slate-title" className="mt-3 font-display text-2xl font-semibold">Batch done.</h2>
      <p className="mt-1.5 text-sm text-muted-foreground">{approved} approved, {rejected} rejected.</p>
      <div className="mt-6 flex flex-wrap gap-2">
        <Button ref={nextRef} className="h-12 gap-3 md:h-11" onClick={onNext}>
          Next 20 clips <Kbd>Enter</Kbd>
        </Button>
        <Button variant="outline" className="h-12 md:h-11" onClick={onStop}>Stop here</Button>
      </div>
    </section>
  );
}
