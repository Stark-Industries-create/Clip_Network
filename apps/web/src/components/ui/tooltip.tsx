'use client';

import * as React from 'react';
import { cn } from '@/lib/utils';

/**
 * A short hint shown on hover and keyboard focus, in CSS so it works in lists without per-item timers.
 * `side` picks where it opens; `align` keeps it on screen near a page edge.
 *
 * Accessibility (WCAG 1.4.13 and 4.1.2): the hint describes the focusable child itself (`aria-describedby` goes
 * on the child, where screen readers read it), Escape hides it without moving focus, and the pointer can move
 * onto the hint without it closing (a transparent bridge covers the gap).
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
  const [dismissed, setDismissed] = React.useState(false);
  const single = React.isValidElement<{ 'aria-describedby'?: string }>(children) ? children : null;
  const child = single
    ? React.cloneElement(single, {
      'aria-describedby': [single.props['aria-describedby'], id].filter(Boolean).join(' '),
    })
    : children;
  return (
    <span
      className={cn('group/tooltip relative inline-flex', className)}
      aria-describedby={single ? undefined : id}
      onKeyDown={(event) => { if (event.key === 'Escape') setDismissed(true); }}
      onMouseLeave={() => setDismissed(false)}
      onBlur={() => setDismissed(false)}
    >
      {child}
      <span
        id={id}
        role="tooltip"
        className={cn(
          'absolute z-50 w-max max-w-[min(16rem,calc(100vw-2rem))]',
          // display:none while closed, so a hidden hint near the right edge never widens the page on a phone.
          dismissed ? 'hidden' : 'hidden group-hover/tooltip:block group-focus-within/tooltip:block',
          // The padding is the bridge between the trigger and the hint, so moving onto the hint keeps it open.
          side === 'top' ? 'bottom-full pb-2' : 'top-full pt-2',
          align === 'start' ? 'left-0' : align === 'end' ? 'right-0' : 'left-1/2 -translate-x-1/2',
        )}
      >
        <span className="block rounded-md border border-border bg-card px-2.5 py-1.5 text-xs leading-snug text-card-foreground shadow-lg">
          {content}
        </span>
      </span>
    </span>
  );
}
