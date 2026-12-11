import * as React from 'react';
import { cn } from '@/lib/utils';

/**
 * A short hint shown on hover and keyboard focus. Pure CSS, so it works in lists without per-item state.
 * `side` picks where it opens; `align` keeps it on screen near a page edge.
 */
export function Tooltip({
  content, children, side = 'top', align = 'center', className,
}: {
  content: React.ReactNode;
  children: React.ReactNode;
  side?: 'top' | 'bottom';
  align?: 'start' | 'center' | 'end';
  className?: string;
}) {
  const id = React.useId();
  return (
    <span className={cn('group/tooltip relative inline-flex', className)} aria-describedby={id}>
      {children}
      <span
        id={id}
        role="tooltip"
        className={cn(
          'pointer-events-none absolute z-50 w-max max-w-[min(16rem,calc(100vw-2rem))] rounded-md border border-border bg-card px-2.5 py-1.5 text-xs leading-snug text-card-foreground shadow-lg',
          // display:none while closed, so a hidden hint near the right edge never widens the page on a phone.
          'hidden group-hover/tooltip:block group-focus-within/tooltip:block',
          side === 'top' ? 'bottom-full mb-2' : 'top-full mt-2',
          align === 'start' ? 'left-0' : align === 'end' ? 'right-0' : 'left-1/2 -translate-x-1/2',
        )}
      >
        {content}
      </span>
    </span>
  );
}
