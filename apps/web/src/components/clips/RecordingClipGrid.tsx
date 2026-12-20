'use client';

import { DislikeReasonBar } from './DislikeReasonBar';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { LayoutGrid, List, Search, X } from 'lucide-react';
import { type ClipListItem } from '@/lib/saas-types';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { Button } from '@/components/ui/button';
import { SkeletonClipGrid, SkeletonRegion } from '@/components/ui/skeleton';
import { cn } from '@/lib/utils';
import { ClipCard } from './ClipCard';
import { ClipRow, ClipRowSkeletons } from './ClipRow';
import { findMoments, rankByScore, sortClips, type ClipSort } from './clip-search';
import { awaitingApproval, useClipActions, type ClipActions } from './useClipActions';
import { GroupSeriesButton, seriesLabel } from './ClipSeries';

type Show = 'all' | 'waiting' | 'approved' | 'making';

/** Which clips the "Show" control keeps. */
const keeps: Record<Show, (clip: ClipListItem) => boolean> = {
  all: () => true,
  waiting: awaitingApproval,
  approved: (clip) => clip.approvalStatus === 'APPROVED',
  making: (clip) => clip.executionStatus !== 'COMPLETED' && clip.executionStatus !== 'FAILED',
};

/**
 * Every clip made from one recording, best moments first: ranked rows (score and grades, the clip, where it
 * is in the recording and what is said, and the actions) or a grid of vertical cards. A wide search box
 * finds moments by what they are about, matching every word against the title, the transcript and why each
 * moment was picked; "/" or Ctrl/Cmd+K jumps to it. `loading` shows placeholders of the same size until the
 * clips arrive. `summary` names what the list is (the recording), shown above it with the count.
 *
 * `clips` may already be narrowed by the caller (the Clips library passes the recording's clips under the Status
 * chosen in its rail); this grid's own Show and search narrow further. `actions` lets the library share its clip
 * actions, so a change here reads back only that clip; without it the grid makes its own and calls `onChanged`.
 */
export function RecordingClipGrid({ clips, onChanged, actions: shared, loading = false, expected = 3, summary }: {
  clips: ClipListItem[];
  onChanged?: () => Promise<void> | void;
  actions?: ClipActions;
  loading?: boolean;
  /** How many placeholders to show while loading. */
  expected?: number;
  summary?: string | undefined;
}) {
  const own = useClipActions(onChanged);
  const actions = shared ?? own;
  // The recording these clips come from, so its connected clips can be grouped into a series.
  const videoId = clips.find((clip) => clip.sourceVideo?.id)?.sourceVideo?.id;
  const [view, setView] = useState<'grid' | 'list'>('list');
  const [sort, setSort] = useState<ClipSort>('score');
  const [show, setShow] = useState<Show>('all');
  const [query, setQuery] = useState('');
  const search = useRef<HTMLInputElement>(null);
  const [mac, setMac] = useState(false);

  // "/" or Ctrl/Cmd+K focuses the search, unless the person is already typing somewhere.
  useEffect(() => {
    setMac(/Mac|iPhone|iPad/.test(navigator.platform));
    function onKey(e: KeyboardEvent) {
      const target = e.target as HTMLElement | null;
      const typing = target?.closest('input, textarea, select, [contenteditable="true"]');
      const shortcut = (e.key === 'k' && (e.ctrlKey || e.metaKey)) || (e.key === '/' && !typing && !e.ctrlKey && !e.metaKey && !e.altKey);
      if (!shortcut) return;
      e.preventDefault();
      search.current?.focus();
      search.current?.select();
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const ranks = useMemo(() => rankByScore(clips), [clips]);
  const shown = useMemo(() => sortClips(findMoments(clips.filter(keeps[show]), query), sort), [clips, query, sort, show]);
  const narrowed = query.trim().length > 0 || show !== 'all';

  function clear() {
    setQuery('');
    setShow('all');
  }

  return (
    <div className="space-y-5">
      {/* The search: wide and central, the main way into a long recording */}
      <div className="relative mx-auto w-full max-w-2xl">
        <Search className="pointer-events-none absolute left-4 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
        <Input ref={search} type="text" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Find moments about a topic"
          onKeyDown={(e) => { if (e.key === 'Escape' && query) { e.preventDefault(); setQuery(''); } }}
          aria-label="Search moments by what they are about" aria-keyshortcuts="/ Control+K Meta+K" aria-controls="recording-clips"
          className="h-12 rounded-md pl-11 pr-20 text-base sm:text-sm" />
        <span className="absolute right-2 top-1/2 flex -translate-y-1/2 items-center gap-1">
          {query ? (
            <button type="button" onClick={() => setQuery('')} aria-label="Clear the search"
              className="flex h-8 w-8 items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-secondary hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">
              <X className="h-4 w-4" />
            </button>
          ) : (
            <kbd className="pointer-events-none hidden rounded-md border border-border bg-secondary px-1.5 py-0.5 font-mono text-[12px] text-muted-foreground sm:inline-block"
              aria-hidden="true">{mac ? '⌘K' : 'Ctrl K'}</kbd>
          )}
        </span>
      </div>

      {/* Layout on the left, what this is in the middle, narrowing and order on the right */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex rounded-md bg-secondary p-1" role="group" aria-label="Show clips as">
          {([['list', List, 'Rows'], ['grid', LayoutGrid, 'Grid']] as const).map(([value, Icon, label]) => (
            <button key={value} type="button" aria-pressed={view === value} onClick={() => setView(value)}
              className={cn('flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring',
                view === value ? 'bg-background text-foreground shadow-xs' : 'text-muted-foreground hover:text-foreground')}>
              <Icon className="h-3.5 w-3.5" aria-hidden="true" /> {label}
            </button>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {videoId && <GroupSeriesButton videoId={videoId} onChanged={onChanged} />}
          <label className="flex items-center gap-2 text-xs text-muted-foreground">
            Show
            <Select size="sm" value={show} onChange={(e) => setShow(e.target.value as Show)} className="w-auto">
              <option value="all">All clips</option>
              <option value="waiting">Waiting for approval</option>
              <option value="approved">Approved</option>
              <option value="making">Still being made</option>
            </Select>
          </label>
          <label className="flex items-center gap-2 text-xs text-muted-foreground">
            Sort
            <Select size="sm" value={sort} onChange={(e) => setSort(e.target.value as ClipSort)} className="w-auto">
              <option value="score">Score</option>
              <option value="timeline">Timeline</option>
            </Select>
          </label>
        </div>
      </div>

      {loading ? (
        <SkeletonRegion label="Loading the clips">
          {view === 'list' ? <ClipRowSkeletons count={expected} /> : <SkeletonClipGrid count={expected} />}
        </SkeletonRegion>
      ) : (
        <>
          <div className="space-y-0.5 text-center">
            {summary && <p className="truncate font-display text-sm font-semibold">{summary} <span className="text-muted-foreground">({clips.length})</span></p>}
            <p className="text-xs text-muted-foreground" aria-live="polite">
              {narrowed ? `${shown.length} of ${clips.length} clips` : `${clips.length} ${clips.length === 1 ? 'clip' : 'clips'}`}
              {sort === 'timeline' ? ', in recording order' : ', strongest first'}
            </p>
          </div>
          {shown.length === 0 ? (
            <div className="space-y-3 rounded-md border border-border p-10 text-center">
              <p className="break-words text-sm font-medium">{query.trim() ? `No moments match "${query.trim()}"` : 'No clips here yet'}</p>
              {query.trim() && <p className="text-xs text-muted-foreground">Every word has to appear in a clip&apos;s title, what is said, or why it was picked.</p>}
              <Button size="sm" variant="outline" onClick={clear}>{show !== 'all' ? 'Show all clips' : 'Clear the search'}</Button>
            </div>
          ) : view === 'grid' ? (
            <ul id="recording-clips" className="grid grid-cols-2 gap-x-4 gap-y-7 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 2xl:grid-cols-7">
              {shown.map((clip) => <ClipCard key={clip.id} clip={clip} actions={actions} />)}
            </ul>
          ) : (
            <ul id="recording-clips" className="space-y-4" aria-label="Clips, ranked by score">
              {shown.map((clip) => <ClipRow key={clip.id} clip={clip} actions={actions} rank={ranks.get(clip.id)} query={query} />)}
            </ul>
          )}
        </>
      )}
      {/* A page that shares its actions shows the question itself, once. */}
      {!shared && <DislikeReasonBar actions={actions} />}
    </div>
  );
}
