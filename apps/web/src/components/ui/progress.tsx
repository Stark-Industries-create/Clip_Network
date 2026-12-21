import * as React from 'react';
import { cn } from '@/lib/utils';

const TONES = {
  default: 'bg-foreground/75',
  primary: 'bg-primary',
  warning: 'bg-warning',
  destructive: 'bg-destructive',
} as const;

/**
 * shadcn/ui's Progress as plain spans, so it can sit inside a paragraph. `value` is 0-100; `null` means work is
 * running but how far is not known, and a short bar pulses. Give `barClassName` a transition when the value moves
 * in steps (a poll), so the bar creeps rather than jumps.
 */
export function Progress({ value, label, tone = 'default', className, barClassName }: {
  value: number | null;
  label: string;
  tone?: keyof typeof TONES;
  className?: string;
  barClassName?: string;
}) {
  const known = value !== null;
  const width = known ? Math.max(0, Math.min(100, value)) : undefined;
  const pct = width === undefined ? undefined : Math.round(width);
  return (
    <span
      data-slot="progress"
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={pct}
      className={cn('block h-1.5 w-full overflow-hidden rounded-full bg-secondary', className)}
    >
      <span
        data-slot="progress-indicator"
        className={cn(
          'block h-full rounded-full transition-[width] duration-150 ease-out motion-reduce:transition-none',
          TONES[tone],
          // Unknown: a short pulsing bar; with motion reduced, a faint full bar, so it never reads as a third done.
          !known && 'w-1/3 animate-pulse motion-reduce:w-full motion-reduce:animate-none motion-reduce:opacity-30',
          barClassName,
        )}
        style={width === undefined ? undefined : { width: `${width}%` }}
      />
    </span>
  );
}
