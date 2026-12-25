import * as React from 'react';
import { cn } from '@/lib/utils';

/** A grey placeholder block with a soft light passing over it while content loads. Size it with classes like the real content. */
export function Skeleton({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return <div aria-hidden="true" className={cn('cn-shimmer rounded-lg bg-secondary/80', className)} {...props} />;
}

/** A loading region: announced once to screen readers, with visual placeholders inside. A quick load ends before they show. */
export function SkeletonRegion({ label = 'Loading', className, children }: { label?: string; className?: string; children: React.ReactNode }) {
  return (
    <div role="status" aria-live="polite" aria-busy="true" className={cn('cn-appear cn-appear-late', className)}>
      <span className="sr-only">{label}…</span>
      {children}
    </div>
  );
}

/** Placeholder for a row of number tiles (dashboard and analytics KPIs). */
export function SkeletonTiles({ count = 4, className }: { count?: number; className?: string }) {
  // The shape of StatStrip (components/ui/section.tsx): one ruled sheet, so nothing moves when the numbers arrive.
  return (
    <div className={cn('grid grid-cols-2 overflow-hidden rounded-lg border border-border surface', count >= 4 ? 'lg:grid-cols-4' : 'sm:grid-cols-3', className)}>
      {Array.from({ length: count }, (_, i) => (
        <div key={i} className={cn('px-4 py-3.5', i % 2 === 1 && 'border-l border-border', i >= 2 && 'border-t border-border lg:border-t-0', i % 4 !== 0 && 'lg:border-l')}>
          <Skeleton className="h-3 w-24" />
          <Skeleton className="mt-2.5 h-6 w-16" />
          <Skeleton className="mt-1.5 h-3 w-32" />
        </div>
      ))}
    </div>
  );
}

/** Placeholder for a grid of clip cards (ClipCard): a vertical frame, the score row and the title. */
export function SkeletonClipGrid({ count = 10, className }: { count?: number; className?: string }) {
  return (
    <div className={cn('grid grid-cols-2 gap-x-4 gap-y-7 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 2xl:grid-cols-7', className)}>
      {Array.from({ length: count }, (_, i) => (
        <div key={i} className="space-y-2">
          <Skeleton className="aspect-[9/16] w-full rounded-xl" />
          <Skeleton className="h-6 w-10" />
          <Skeleton className="h-4 w-3/4" />
        </div>
      ))}
    </div>
  );
}

/** Placeholder for a stack of text lines (a card body). */
export function SkeletonLines({ lines = 3, className }: { lines?: number; className?: string }) {
  return (
    <div className={cn('space-y-2', className)}>
      {Array.from({ length: lines }, (_, i) => (
        <Skeleton key={i} className={cn('h-3', i === lines - 1 ? 'w-2/3' : 'w-full')} />
      ))}
    </div>
  );
}
