'use client';

import React, { useId, useRef, useState } from 'react';
import { ChevronDown, Search } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';
import { STATUS_PARAMS, type StageCounts, type StatusParam } from '@/lib/clip-stages';
import { CLIP_GROUPINGS, type ClipGrouping } from '@/lib/clip-groups';
import type { LibrarySort } from './useLibraryUrlState';

/** Order choices, in the rail and the phone's Filters sheet. */
export const SORT_OPTIONS: { value: LibrarySort; label: string }[] = [
  { value: 'score', label: 'Best score first' },
  { value: 'recent', label: 'Newest first' },
];

// One row style for every choice list in the rail: the chosen row gets a soft fill and a bar on its left edge, never
// lime (lime is kept for New clip). Rows grow to 40 px on touch screens.
const rowClass = (on: boolean) => cn(
  'flex h-8 w-full items-center justify-between gap-2 rounded-md px-2 text-left text-sm outline-none transition-colors',
  'hover:bg-foreground/[0.05] focus-visible:ring-2 focus-visible:ring-ring [@media(hover:none)]:h-10',
  on ? 'bg-foreground/[0.08] font-medium text-foreground shadow-[inset_2px_0_0_hsl(var(--foreground))]' : 'text-muted-foreground',
);

export const railLabel = 'text-xs font-medium text-muted-foreground';

/**
 * A single-choice list drawn as rows (role radiogroup): click a row, or move with the arrow keys. `trailing` puts
 * something on the right of a row (the Status counts).
 */
export function ChoiceRows<T extends string>({ label, options, value, onChange, trailing }: {
  label: string;
  options: readonly { value: T; label: string }[];
  value: T;
  onChange: (value: T) => void;
  trailing?: (value: T) => React.ReactNode;
}) {
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  function onKey(e: React.KeyboardEvent, index: number) {
    const step = e.key === 'ArrowDown' || e.key === 'ArrowRight' ? 1 : e.key === 'ArrowUp' || e.key === 'ArrowLeft' ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const next = (index + step + options.length) % options.length;
    refs.current[next]?.focus();
    onChange(options[next]!.value);
  }
  return (
    <div role="radiogroup" aria-label={label} className="space-y-0.5">
      {options.map((option, index) => {
        const on = option.value === value;
        return (
          <button key={option.value} ref={(el) => { refs.current[index] = el; }} type="button" role="radio" aria-checked={on}
            tabIndex={on ? 0 : -1} onClick={() => onChange(option.value)} onKeyDown={(e) => onKey(e, index)} className={rowClass(on)}>
            <span className="truncate">{option.label}</span>
            {trailing?.(option.value)}
          </button>
        );
      })}
    </div>
  );
}

/** A Status row's count: mono, fixed width so nothing shifts when the numbers arrive ("--" until then). */
function Count({ value, warn }: { value: number | null; warn?: boolean }) {
  return (
    <span className={cn('w-6 shrink-0 text-right font-mono text-[12px] tabular-nums', warn && value ? 'text-destructive' : 'text-muted-foreground')}>
      {value === null ? '--' : value}
    </span>
  );
}

/**
 * The Status filter: the everyday rows, then an Other statuses disclosure for Approved (all), Rejected, Disqualified and
 * Archived, which opens by itself when one of those is chosen. `counts` is null while the clips load.
 */
export function StatusList({ value, onChange, counts }: {
  value: StatusParam; onChange: (value: StatusParam) => void; counts: StageCounts | null;
}) {
  const moreChosen = STATUS_PARAMS.some((s) => s.more && s.value === value);
  const [open, setOpen] = useState(false);
  const showMore = open || moreChosen;
  const options = STATUS_PARAMS.filter((s) => !s.more || showMore);
  const moreId = useId();
  return (
    <div id={moreId} className="space-y-1">
      <ChoiceRows label="Status" options={options} value={value} onChange={onChange}
        trailing={(v) => <Count value={counts ? counts[v] : null} warn={v === 'fix'} />} />
      {/* Named for what it opens rather than plain "More", so it is never mistaken for a clip's More menu. */}
      <button type="button" aria-expanded={showMore} aria-controls={moreId} disabled={moreChosen}
        onClick={() => setOpen((o) => !o)}
        className="flex h-8 w-full items-center gap-1 rounded-md px-2 text-left text-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60 [@media(hover:none)]:h-10">
        <ChevronDown aria-hidden className={cn('h-3.5 w-3.5 transition-transform motion-reduce:transition-none', showMore && 'rotate-180')} />
        <span>{showMore ? 'Fewer statuses' : 'Other statuses'}</span>
      </button>
    </div>
  );
}

/** The search box of the rail (and, larger, of the phone's bar). "/" jumps to it from anywhere on the page. */
export const SearchBox = React.forwardRef<HTMLInputElement, {
  value: string; onChange: (value: string) => void; large?: boolean; className?: string;
}>(function SearchBox({ value, onChange, large = false, className }, ref) {
  // Esc clears the search; a second Esc (with nothing left to clear) leaves the box.
  function onKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key !== 'Escape') return;
    e.preventDefault();
    e.stopPropagation();
    if (value) onChange('');
    else e.currentTarget.blur();
  }
  return (
    <div className={cn('relative', className)}>
      <Search aria-hidden className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
      <Input ref={ref} type="text" value={value} onChange={(e) => onChange(e.target.value)} onKeyDown={onKeyDown}
        placeholder="Search titles, creators, what was said" aria-label="Search clips" aria-keyshortcuts="/ Control+K Meta+K"
        autoComplete="off" spellCheck={false}
        className={cn('rounded-md pl-8 pr-8', large ? 'h-11 text-base' : 'h-9 text-sm')} />
      {!large && (
        <kbd aria-hidden className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 font-mono text-[12px] text-muted-foreground">/</kbd>
      )}
    </div>
  );
});

export interface RailProps {
  qInput: string;
  setQInput: (value: string) => void;
  status: StatusParam;
  setStatus: (value: StatusParam) => void;
  counts: StageCounts | null;
  group: ClipGrouping;
  setGroup: (value: ClipGrouping) => void;
  sort: LibrarySort;
  setSort: (value: LibrarySort) => void;
  canClear: boolean;
  onClear: () => void;
  searchRef?: React.Ref<HTMLInputElement>;
}

/**
 * The left rail on tablets and up: search, Status with counts, the Ready to post goal line, Group by, Order and
 * Clear filters. It sticks under the header while the clips scroll (the header is 56 px tall, plus 16 px of air).
 */
export function FilterRail({ qInput, setQInput, status, setStatus, counts, group, setGroup, sort, setSort, canClear, onClear, searchRef }: RailProps) {
  const ready = counts?.ready ?? 0;
  return (
    <aside aria-label="Filters"
      className="sticky top-[72px] hidden max-h-[calc(100vh-88px)] space-y-6 self-start overflow-y-auto border-r border-border pr-4 md:block">
      <SearchBox ref={searchRef} value={qInput} onChange={setQInput} />
      <div className="space-y-2">
        <p className={railLabel}>Status</p>
        <StatusList value={status} onChange={setStatus} counts={counts} />
      </div>
      {ready > 0 && (
        <p className="text-sm text-muted-foreground">
          {ready} approved {ready === 1 ? 'clip' : 'clips'} not posted yet.{' '}
          <button type="button" onClick={() => setStatus('ready')} className="text-foreground underline underline-offset-2 hover:no-underline">Show them</button>
        </p>
      )}
      <div className="space-y-2">
        <p className={railLabel}>Group by</p>
        <ChoiceRows label="Group by" options={CLIP_GROUPINGS} value={group} onChange={setGroup} />
      </div>
      <div className="space-y-2">
        <p className={railLabel}>Order</p>
        <ChoiceRows label="Order" options={SORT_OPTIONS} value={sort} onChange={setSort} />
      </div>
      {canClear && <Button variant="ghost" size="sm" onClick={onClear}>Clear filters</Button>}
    </aside>
  );
}
