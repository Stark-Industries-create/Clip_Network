'use client';

import React, { useEffect, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { cn } from '@/lib/utils';

/**
 * One closed line with a short summary, for everything on the clip's page that is not the next thing to do. It opens
 * by itself when something in it is wrong. What is inside loads the first time it is opened, and then keeps its state.
 */
export function Fold({ id, title, summary, wrong = false, defaultOpen = false, children }: {
  /** Anchor for links to this part. */
  id?: string;
  title: string;
  summary?: React.ReactNode;
  wrong?: boolean;
  /** Starts open, for a part that is the main thing in its tab. */
  defaultOpen?: boolean;
  children: React.ReactNode;
}) {
  const [open, setOpen] = useState(wrong || defaultOpen);
  const [seen, setSeen] = useState(wrong || defaultOpen);
  // Only at the moment it goes wrong, so a person who closes it is not fought by the next refresh.
  useEffect(() => { if (wrong) { setOpen(true); setSeen(true); } }, [wrong]);
  return (
    <details id={id} open={open} className="group/fold scroll-mt-20 lg:scroll-mt-32"
      onToggle={(event) => {
        // A fold inside this one reports here too.
        if (event.target !== event.currentTarget) return;
        setOpen(event.currentTarget.open);
        if (event.currentTarget.open) setSeen(true);
      }}>
      <summary className="flex min-h-12 cursor-pointer list-none items-center gap-3 px-4 py-2 outline-none hover:bg-secondary/40 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
        <h2 className="shrink-0 text-sm font-medium">{title}</h2>
        <span className={cn('min-w-0 flex-1 truncate text-right text-xs', wrong ? 'text-warning' : 'text-muted-foreground')}>{summary}</span>
        <ChevronDown aria-hidden className="h-4 w-4 shrink-0 text-muted-foreground transition-transform group-open/fold:rotate-180 motion-reduce:transition-none" />
      </summary>
      {seen && <div className="border-t border-border">{children}</div>}
    </details>
  );
}

/** A few folds that belong together, as one ruled list. */
export function FoldGroup({ label, children }: { label: string; children: React.ReactNode }) {
  return <div role="group" aria-label={label} className="divide-y divide-border overflow-hidden rounded-lg border border-border surface">{children}</div>;
}

/** Sent when a part is asked for that is not on screen, so the tab holding it can open first. */
export const REVEAL_EVENT = 'clip-reveal-part';

/** Opens a part of the page when it is closed, and brings it into view. */
export function revealFold(id: string, focus = false) {
  const target = document.getElementById(id);
  // Not mounted yet, or inside a closed tab: ask the tabs to open the one holding it.
  if (!target || target.closest('[hidden]')) {
    window.dispatchEvent(new CustomEvent(REVEAL_EVENT, { detail: { id, focus } }));
    return;
  }
  if (target instanceof HTMLDetailsElement) target.open = true;
  const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  target.scrollIntoView({ behavior: still ? 'auto' : 'smooth', block: 'start' });
  if (focus) target.querySelector<HTMLElement>('summary')?.focus({ preventScroll: true });
}
