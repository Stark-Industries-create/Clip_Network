'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { Search } from 'lucide-react';
import { Dialog } from '@/components/ui/dialog';
import { cn } from '@/lib/utils';
import { matchDestinations, type Destination } from './quick-jump-destinations';

/**
 * "Go to" for every signed-in page: Ctrl+K (Cmd+K on a Mac) or the header's search button opens one box that finds
 * any page or common action by name, then Enter goes there. Up and Down move through the answers. On the Clips page
 * Ctrl+K stays that page's own clip search, and the header button still opens this box.
 */
export function QuickJump() {
  const router = useRouter();
  const pathname = usePathname() ?? '';
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [at, setAt] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const listId = React.useId();

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key.toLowerCase() !== 'k' || !(e.ctrlKey || e.metaKey) || e.altKey) return;
      if (pathname === '/clips' || document.querySelector('dialog[open]')) return;
      e.preventDefault();
      setOpen(true);
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [pathname]);

  useEffect(() => {
    if (!open) return;
    setQuery('');
    setAt(0);
    window.requestAnimationFrame(() => input.current?.focus());
  }, [open]);

  const results = useMemo(() => matchDestinations(query), [query]);
  const go = (d: Destination | undefined) => {
    if (!d) return;
    setOpen(false);
    router.push(d.href);
  };

  return (
    <>
      <button type="button" onClick={() => setOpen(true)} aria-label="Go to a page or action" aria-keyshortcuts="Control+K Meta+K"
        className="hidden h-8 items-center gap-2 rounded-md border border-border px-2.5 text-xs text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring md:inline-flex">
        <Search aria-hidden className="h-3.5 w-3.5" /> Go to
        <kbd className="rounded border border-border px-1 font-mono text-[10px]">Ctrl K</kbd>
      </button>
      {/* A phone has the menu for this, and no room beside the plan, progress and notification buttons. */}
      <button type="button" onClick={() => setOpen(true)} aria-label="Go to a page or action"
        className="hidden h-8 w-8 items-center justify-center rounded-md text-muted-foreground hover:bg-secondary hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:h-11 pointer-coarse:w-11 sm:inline-flex md:hidden">
        <Search aria-hidden className="h-4 w-4" />
      </button>
      <Dialog open={open} onClose={() => setOpen(false)} title="Go to" className="max-w-lg">
        <input
          ref={input}
          value={query}
          onChange={(e) => { setQuery(e.target.value); setAt(0); }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') { e.preventDefault(); setAt((n) => Math.min(n + 1, results.length - 1)); }
            else if (e.key === 'ArrowUp') { e.preventDefault(); setAt((n) => Math.max(n - 1, 0)); }
            else if (e.key === 'Enter') { e.preventDefault(); go(results[at]); }
          }}
          role="combobox" aria-expanded aria-controls={listId} aria-activedescendant={results[at] ? `${listId}-${at}` : undefined}
          aria-label="Page or action" placeholder="Type a page or an action, e.g. calendar, upload, billing"
          autoComplete="off" spellCheck={false}
          className="h-11 w-full rounded-md border border-border bg-background px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:text-base"
        />
        <ul id={listId} role="listbox" aria-label="Results" className="mt-3 max-h-80 space-y-0.5 overflow-y-auto">
          {results.length === 0 && <li className="px-2.5 py-3 text-sm text-muted-foreground">Nothing matches. Try another word.</li>}
          {results.map((d, i) => (
            <li key={`${d.group}-${d.href}-${d.label}`} id={`${listId}-${i}`} role="option" aria-selected={i === at}
              onMouseEnter={() => setAt(i)} onClick={() => go(d)}
              className={cn('flex min-h-10 cursor-pointer items-center justify-between gap-3 rounded-md px-2.5 text-sm pointer-coarse:min-h-11',
                i === at ? 'bg-secondary text-foreground' : 'text-muted-foreground')}>
              <span className="truncate">{d.label}</span>
              <span className="shrink-0 text-xs text-muted-foreground">{d.group}</span>
            </li>
          ))}
        </ul>
      </Dialog>
    </>
  );
}
