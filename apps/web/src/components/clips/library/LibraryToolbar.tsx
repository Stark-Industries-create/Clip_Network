'use client';

import React from 'react';
import { SlidersHorizontal } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { STATUS_PARAMS, type StageCounts, type StatusParam } from '@/lib/clip-stages';
import { SearchBox } from './filters';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';

/** The statuses people switch between most, one tap away; the rest are behind Filters. */
const QUICK: readonly StatusParam[] = ['all', 'review', 'fix', 'ready', 'posted'];

/** The chips to show: the quick ones, plus the chosen status when it came from Filters or a link. */
export function quickStatuses(status: StatusParam) {
  return STATUS_PARAMS.filter((s) => QUICK.includes(s.value) || s.value === status);
}

/**
 * The library's one row of controls, stuck under the header at every width: search, the quick statuses and the
 * Filters button (every status, Group by and Order). On phones the statuses take a second row that scrolls sideways.
 * `showSearch` is off in recording mode, where the clip grid has its own search. `counts` is null while clips load.
 */
export function LibraryToolbar({ qInput, setQInput, status, setStatus, counts, partial = false, activeCount, onOpenFilters, showSearch, searchRef, top }: {
  qInput: string;
  setQInput: (value: string) => void;
  status: StatusParam;
  setStatus: (value: StatusParam) => void;
  counts: StageCounts | null;
  /** More clips exist than were counted, so each count is a least number ("314+"). */
  partial?: boolean;
  /** Filters set behind the button. */
  activeCount: number;
  onOpenFilters: () => void;
  showSearch: boolean;
  searchRef?: React.Ref<HTMLInputElement>;
  /** The header's height: on phones it grows a row for the page actions, so the bar sticks under its real bottom. */
  top: number;
}) {
  return (
    <div style={{ top }} className="sticky z-10 -mx-4 flex flex-wrap items-center gap-2 border-b border-border bg-background px-4 py-2 sm:-mx-8 sm:px-8 lg:mx-0 lg:px-0">
      {showSearch && <SearchBox ref={searchRef} value={qInput} onChange={setQInput} className="min-w-0 flex-1 md:w-64 md:flex-none" />}
      <ToggleGroup quiet aria-label="Status" value={status} onValueChange={(v) => setStatus(v as StatusParam)}
        className="order-last w-full snap-x flex-nowrap gap-1 overflow-x-auto md:order-none md:w-auto md:min-w-0 md:flex-1">
        {quickStatuses(status).map((s) => (
          <ToggleGroupItem key={s.value} value={s.value} size="default" className="h-9 shrink-0 snap-start gap-1.5 rounded-md px-3 text-sm">
            {s.label}
            {counts && counts[s.value] > 0 && <span className="font-mono text-[12px] tabular-nums opacity-70">{counts[s.value]}{partial && '+'}</span>}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
      <Button variant="outline" className="ml-auto h-9 shrink-0 rounded-md pointer-coarse:h-11" onClick={onOpenFilters} aria-haspopup="dialog">
        <SlidersHorizontal aria-hidden className="h-4 w-4" /> Filters
        {activeCount > 0 && <span className="font-mono text-[12px] tabular-nums text-muted-foreground"><span className="sr-only">, set: </span>{activeCount}</span>}
      </Button>
    </div>
  );
}
