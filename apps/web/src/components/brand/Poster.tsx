import React from 'react';
import { cn } from '@/lib/utils';

/**
 * The landing hero's type, shared by every page: condensed heavy capitals with the last word marked in lime.
 * Public pages put it on a lime block (lime type on dark); inside the signed-in app (`html.app-calm`) it is a
 * low marker stroke, easier on the eyes over a long session.
 * The heading's text stays the plain title, so screen readers and search read it normally.
 */
export function PosterTitle({
  text,
  as: Tag = 'h1',
  className,
}: {
  text: string;
  as?: 'h1' | 'h2' | 'div';
  className?: string;
}) {
  const words = text.trim().split(/\s+/);
  const last = words.pop() ?? '';
  const head = words.join(' ');
  return (
    <Tag className={cn('font-poster [overflow-wrap:anywhere]', className)}>
      {head && `${head} `}
      <PosterMark>{last}</PosterMark>
    </Tag>
  );
}

/** The lime highlight on its own, for a word inside a longer poster line. */
export function PosterMark({ children }: { children: React.ReactNode }) {
  return (
    <span className="poster-mark bg-primary px-[0.12em] text-primary-foreground [box-decoration-break:clone] dark:bg-transparent dark:px-0 dark:text-[hsl(var(--primary))]">
      {children}
    </span>
  );
}

/**
 * Section marker from the landing page: a timecode, a short rule and a label, as if the page were a stream
 * being scrubbed. `onLime` is for bands that stay light on both themes (lime or paper).
 */
export function Timecode({ code, label, onLime = false, className }: { code: string; label: string; onLime?: boolean; className?: string }) {
  return (
    <p className={cn('flex items-center gap-3 font-mono text-xs', onLime ? 'text-black/60' : 'text-muted-foreground', className)}>
      <span className={onLime ? 'rounded-sm bg-black px-1.5 py-0.5 text-[hsl(75_95%_52%)]' : 'text-primary'}>{code}</span>
      <span aria-hidden className={cn('h-px w-6', onLime ? 'bg-black/30' : 'bg-border')} />
      <span>{label}</span>
    </p>
  );
}
