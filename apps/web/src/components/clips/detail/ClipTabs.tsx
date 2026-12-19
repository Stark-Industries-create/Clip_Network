'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { cn } from '@/lib/utils';
import { REVEAL_EVENT, revealFold } from './Fold';

export interface ClipTab {
  key: string;
  label: string;
  /** Ids of the parts inside, so a link to one of them opens this tab first. */
  anchors?: string[];
  /** Something inside needs a look: a small dot on the tab. */
  attention?: boolean;
  content: React.ReactNode;
}

/**
 * The clip page's parts as tabs, so each purpose is one click away instead of a long scroll. A tab's content mounts
 * the first time it is opened and then stays mounted, so its loaded data and edits survive switching. A link to a
 * part inside a closed tab (an #anchor or revealFold) opens that tab, then brings the part into view.
 */
export function ClipTabs({ tabs, label }: { tabs: ClipTab[]; label: string }) {
  const [active, setActive] = useState(tabs[0]?.key ?? '');
  const [mounted, setMounted] = useState<Set<string>>(() => new Set(tabs[0] ? [tabs[0].key] : []));
  const buttons = useRef<Record<string, HTMLButtonElement | null>>({});
  const current = tabs.some((tab) => tab.key === active) ? active : tabs[0]?.key ?? '';

  const open = useCallback((key: string) => {
    setActive(key);
    setMounted((seen) => (seen.has(key) ? seen : new Set(seen).add(key)));
  }, []);

  // A part asked for by id: open the tab holding it, then reveal it once it has rendered.
  useEffect(() => {
    const onReveal = (event: Event) => {
      const { id, focus } = (event as CustomEvent<{ id: string; focus?: boolean }>).detail;
      const tab = tabs.find((t) => t.anchors?.includes(id));
      if (!tab || tab.key === current) return;
      open(tab.key);
      window.setTimeout(() => revealFold(id, focus), 60);
    };
    window.addEventListener(REVEAL_EVENT, onReveal);
    return () => window.removeEventListener(REVEAL_EVENT, onReveal);
  }, [tabs, current, open]);

  // Arrow keys, Home and End move between tabs, as in any tab list.
  const onKeyDown = (event: React.KeyboardEvent) => {
    const index = tabs.findIndex((tab) => tab.key === current);
    const next = event.key === 'ArrowRight' ? index + 1 : event.key === 'ArrowLeft' ? index - 1
      : event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : null;
    if (next === null) return;
    event.preventDefault();
    const tab = tabs[(next + tabs.length) % tabs.length]!;
    open(tab.key);
    buttons.current[tab.key]?.focus();
  };

  return (
    <div className="space-y-4">
      <div role="tablist" aria-label={label} onKeyDown={onKeyDown}
        // Underlined tabs, as in YouTube Studio: a known pattern, with 44px tall targets that share the row's width.
        className="z-10 flex overflow-x-auto overflow-y-hidden [scrollbar-width:none] border-b border-border bg-background/95 backdrop-blur-sm lg:sticky lg:top-14">
        {tabs.map((tab) => {
          const selected = tab.key === current;
          return (
            <button key={tab.key} ref={(el) => { buttons.current[tab.key] = el; }} type="button" role="tab"
              id={`clip-tab-${tab.key}`} aria-controls={`clip-panel-${tab.key}`} aria-selected={selected} tabIndex={selected ? 0 : -1}
              onClick={() => open(tab.key)}
              className={cn(
                'relative -mb-px inline-flex min-h-11 flex-1 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap border-b-2 px-3 text-sm font-medium outline-none transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring motion-reduce:transition-none',
                selected ? 'border-foreground text-foreground' : 'border-transparent text-muted-foreground hover:border-border hover:text-foreground',
              )}>
              {tab.label}
              {tab.attention && <span aria-hidden className="h-1.5 w-1.5 rounded-full bg-warning" />}
              {tab.attention && <span className="sr-only"> (needs a look)</span>}
            </button>
          );
        })}
      </div>
      {tabs.map((tab) => (
        <div key={tab.key} role="tabpanel" id={`clip-panel-${tab.key}`} aria-labelledby={`clip-tab-${tab.key}`}
          hidden={tab.key !== current} className="space-y-4 focus-visible:outline-none">
          {mounted.has(tab.key) || tab.key === current ? tab.content : null}
        </div>
      ))}
    </div>
  );
}
