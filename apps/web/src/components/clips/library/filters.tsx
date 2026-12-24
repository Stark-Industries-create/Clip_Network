'use client';

import React, { useId, useRef, useState } from 'react';
import { ChevronDown, Search } from 'lucide-react';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';
import { STATUS_PARAMS, type StageCounts, type StatusParam } from '@/lib/clip-stages';
import type { ClipGrouping } from '@/lib/clip-groups';
import type { LibrarySort } from './useLibraryUrlState';

/** Order choices in the Filters panel. */
export const SORT_OPTIONS: { value: LibrarySort; label: string }[] = [
  { value: 'score', label: 'Best score first' },
  { value: 'recent', label: 'Newest first' },
];

// One row style for every choice list in the Filters panel: the chosen row gets a soft fill and a bar on its left edge, never
// lime (lime is kept for New clip). Rows grow to 40 px on touch screens.
const rowClass = (on: boolean) => cn(
  'flex h-8 w-full items-center justify-between gap-2 rounded-md px-2 text-left text-sm outline-none transition-colors',
  'hover:bg-foreground/[0.05] focus-visible:ring-2 focus-visible:ring-ring [@media(hover:none)]:h-10',
  on ? 'bg-foreground/[0.08] font-medium text-foreground shadow-[inset_2px_0_0_hsl(var(--foreground))]' : 'text-muted-foreground',
);

export const filterLabel = 'text-xs font-medium text-muted-foreground';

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
function Count({ value, warn, partial }: { value: number | null; warn?: boolean; partial?: boolean }) {
  return (
    <span className={cn('min-w-6 shrink-0 text-right font-mono text-[12px] tabular-nums', warn && value ? 'text-destructive' : 'text-muted-foreground')}>
      {value === null ? '--' : value}{partial && value ? '+' : ''}
    </span>
  );
}

/**
 * The Status filter: the everyday rows, then an Other statuses disclosure for Approved (all), Rejected, Disqualified and
 * Archived, which opens by itself when one of those is chosen. `counts` is null while the clips load.
 */
export function StatusList({ value, onChange, counts, partial = false }: {
  value: StatusParam; onChange: (value: StatusParam) => void; counts: StageCounts | null; partial?: boolean;
}) {
  const moreChosen = STATUS_PARAMS.some((s) => s.more && s.value === value);
  const [open, setOpen] = useState(false);
  const showMore = open || moreChosen;
  const options = STATUS_PARAMS.filter((s) => !s.more || showMore);
  const moreId = useId();
  return (
    <div id={moreId} className="space-y-1">
      <ChoiceRows label="Status" options={options} value={value} onChange={onChange}
        trailing={(v) => <Count value={counts ? counts[v] : null} warn={v === 'fix'} partial={partial} />} />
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

/** The library's search box: taller with 16 px text on touch screens, so iOS does not zoom. "/" jumps to it from anywhere on the page. */
export const SearchBox = React.forwardRef<HTMLInputElement, {
  value: string; onChange: (value: string) => void; className?: string;
}>(function SearchBox({ value, onChange, className }, ref) {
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
        placeholder="Search clips" aria-label="Search clips" aria-keyshortcuts="/ Control+K Meta+K"
        autoComplete="off" spellCheck={false}
        className={"h-9 rounded-md pl-8 pr-8 text-sm"} />
      <kbd aria-hidden className="pointer-coarse:hidden pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 font-mono text-[12px] text-muted-foreground">/</kbd>
    </div>
  );
});

/** What the Filters panel shows and changes. */
export interface FilterProps {
  status: StatusParam;
  setStatus: (value: StatusParam) => void;
  counts: StageCounts | null;
  /** More clips exist than were counted. */
  partial?: boolean;
  group: ClipGrouping;
  setGroup: (value: ClipGrouping) => void;
  sort: LibrarySort;
  setSort: (value: LibrarySort) => void;
  canClear: boolean;
  onClear: () => void;
}

