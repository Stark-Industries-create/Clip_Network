'use client';

import React from 'react';
import { SlidersHorizontal } from 'lucide-react';
import { Button } from '@/components/ui/button';
import type { StatusParam } from '@/lib/clip-stages';
import { SearchBox } from './FilterRail';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';

/** The four statuses people switch between most, one tap away on a phone; the rest are in the Filters sheet. */
const QUICK: { value: StatusParam; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'review', label: 'To review' },
  { value: 'ready', label: 'Ready to post' },
  { value: 'posted', label: 'Posted' },
];

/**
 * The phone's filter bar, stuck under the header: search (16 px text, so iOS does not zoom) and Filters with how
 * many are set, then the quick statuses. `showSearch` is off in recording mode, where the clip grid has its own.
 */
export function MobileFilterBar({ qInput, setQInput, status, setStatus, activeCount, onOpenFilters, showSearch, searchRef, top }: {
  qInput: string;
  setQInput: (value: string) => void;
  status: StatusParam;
  setStatus: (value: StatusParam) => void;
  activeCount: number;
  onOpenFilters: () => void;
  showSearch: boolean;
  searchRef?: React.Ref<HTMLInputElement>;
  /** The header's height: on phones it grows a row for the page actions, so the bar sticks under its real bottom. */
  top: number;
}) {
  return (
    <div style={{ top }} className="sticky z-10 -mx-4 space-y-2 border-b border-border bg-background px-4 py-2 sm:-mx-8 sm:px-8 md:hidden">
      <div className="flex gap-2">
        {showSearch && <SearchBox ref={searchRef} large value={qInput} onChange={setQInput} className="min-w-0 flex-1" />}
        <Button variant="outline" className="h-11 shrink-0 rounded-md" onClick={onOpenFilters} aria-haspopup="dialog">
          <SlidersHorizontal aria-hidden className="h-4 w-4" /> Filters
          {activeCount > 0 && <span className="font-mono text-[12px] tabular-nums text-muted-foreground">{activeCount}</span>}
        </Button>
      </div>
      <ToggleGroup quiet aria-label="Quick status" value={status} onValueChange={(v) => setStatus(v as StatusParam)}
        className="snap-x flex-nowrap gap-2 overflow-x-auto">
        {QUICK.map((q) => (
          <ToggleGroupItem key={q.value} value={q.value} size="default" className="h-9 shrink-0 snap-start rounded-md px-3 text-sm">
            {q.label}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
    </div>
  );
}
