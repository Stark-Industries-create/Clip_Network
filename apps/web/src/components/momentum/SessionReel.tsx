'use client';

import Link from 'next/link';
import { CalendarDays, Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

export type Decision = 'APPROVED' | 'REJECTED';

/** Above this many clips the reel is one continuous bar instead of a segment per clip. */
const MAX_SEGMENTS = 40;

/** Seconds as a broadcast timecode, mm:ss or h:mm:ss. */
export function timecode(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  const pad = (n: number) => String(n).padStart(2, '0');
  const h = Math.floor(s / 3600);
  return h ? `${h}:${pad(Math.floor((s % 3600) / 60))}:${pad(s % 60)}` : `${pad(Math.floor(s / 60))}:${pad(s % 60)}`;
}

function tally(decisions: Decision[]) {
  const approved = decisions.filter((d) => d === 'APPROVED').length;
  return { approved, rejected: decisions.length - approved };
}

/**
 * The approval queue's progress through one sitting: a segment per clip, filled as each is decided, the newest one
 * in lime when it was approved. It turns a long queue into a run of small wins and shows the end is near.
 */
export function SessionReel({ decisions, remaining }: { decisions: Decision[]; remaining: number }) {
  if (decisions.length === 0 || remaining === 0) return null;
  const { approved, rejected } = tally(decisions);
  const total = decisions.length + remaining;
  const segmented = total <= MAX_SEGMENTS;
  return (
    <div className="space-y-2 rounded-lg border border-border bg-card/60 px-4 py-3" role="status" aria-live="polite">
      <p className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 text-xs">
        <span className="text-foreground">
          This session:{' '}
          {approved > 0 && <span className="font-medium">{approved} approved</span>}
          {approved > 0 && rejected > 0 && <span className="text-muted-foreground"> · </span>}
          {rejected > 0 && <span className="text-muted-foreground">{rejected} passed on</span>}
        </span>
        <span className="font-mono tabular-nums text-muted-foreground">{remaining} left</span>
      </p>
      {segmented ? (
        <ol aria-hidden className="flex gap-1">
          {Array.from({ length: total }, (_, index) => {
            const decision = decisions[index];
            const latest = index === decisions.length - 1;
            return (
              <li key={index} className="h-1.5 flex-1 overflow-hidden rounded-[2px] bg-secondary">
                {decision && (
                  <span className={cn('block h-full', latest && 'animate-segment-fill',
                    decision === 'REJECTED' ? 'bg-foreground/25' : latest ? 'bg-primary' : 'bg-foreground/80')} />
                )}
              </li>
            );
          })}
        </ol>
      ) : (
        <div aria-hidden className="h-1.5 overflow-hidden rounded-[2px] bg-secondary">
          <span className="relative block h-full bg-foreground/80 transition-[width] duration-300 ease-out motion-reduce:transition-none"
            style={{ width: `${(decisions.length / total) * 100}%` }}>
            <span className="absolute inset-y-0 right-0 w-1 bg-primary" />
          </span>
        </div>
      )}
    </div>
  );
}

/**
 * The end of a sitting: the queue is empty after you decided at least one clip. A slate with how long it took
 * (as a timecode), what you approved, and the next thing to make, with one lime sweep across it.
 */
export function QueueClear({ decisions, seconds }: { decisions: Decision[]; seconds: number }) {
  const { approved, rejected } = tally(decisions);
  return (
    <section aria-labelledby="queue-clear-title" className="relative overflow-hidden rounded-lg border border-border bg-card/60 px-6 py-7">
      <span aria-hidden className="animate-wrap-sweep pointer-events-none absolute inset-x-0 top-0 h-[3px] bg-primary" />
      <p className="animate-stamp-in font-mono text-xs tabular-nums text-muted-foreground">
        <span className="mr-2 inline-block h-2 w-2 rounded-[2px] bg-primary align-middle" aria-hidden />
        {timecode(seconds)}<span className="ml-3">Session wrapped</span>
      </p>
      <h2 id="queue-clear-title" className="mt-3 text-2xl font-semibold tracking-tight">That&rsquo;s a wrap.</h2>
      <p className="mt-1.5 max-w-prose text-sm text-muted-foreground">
        {approved > 0
          ? <>You approved <span className="text-foreground">{approved} {approved === 1 ? 'clip' : 'clips'}</span>{rejected > 0 && <> and passed on {rejected}</>}. {approved === 1 ? 'It posts' : 'They post'} on the schedule.</>
          : <>You passed on {rejected} {rejected === 1 ? 'clip' : 'clips'}. Nothing is waiting for you.</>}
      </p>
      <div className="mt-5 flex flex-wrap gap-2">
        <Button asChild><Link href="/clips/new"><Plus className="mr-1.5 h-4 w-4" aria-hidden />Make more clips</Link></Button>
        <Button variant="secondary" asChild><Link href="/calendar"><CalendarDays className="mr-1.5 h-4 w-4" aria-hidden />See what goes out</Link></Button>
      </div>
    </section>
  );
}
