'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { CheckCircle2, Clapperboard, Grid2x2, History, List, Plus, Radio, Search, SearchX, type LucideIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { EmptyState } from '@/components/ui/empty-state';
import { AppShell } from '@/components/layout/AppShell';
import { useAuth } from '@/components/providers/AuthProvider';
import { apiRequest, type ClipListItem } from '@/lib/saas-types';
import { humanize } from '@/lib/humanize';
import { RecordingClipGrid } from './ClassicRecordingClipGrid';
import { ClipCard } from './ClassicClipCard';
import { ClipRow, ClipRowSkeletons } from './ClassicClipRow';
import { awaitingApproval, useClipActions } from '@/components/clips/useClipActions';
import { ClipHistoryTable } from './ClassicClipHistoryTable';
import { SkeletonClipGrid, SkeletonRegion } from '@/components/ui/skeleton';
import { PageStack, Section, SectionTitle } from '@/components/ui/section';
import { Thumbnail } from '@/components/ui/profile-photo';
import { CLIP_GROUPINGS, groupClips, groupingFromParam, type ClipGrouping } from '@/lib/clip-groups';

type ClipView = 'grid' | 'list' | 'history';
const viewFromParam = (v: string | null): ClipView => (v === 'list' || v === 'history' ? v : 'grid');

/** Filters used every day, shown as chips with counts. */
const MAIN_FILTERS = ['ALL', 'AWAITING_APPROVAL', 'APPROVED', 'DRAFT'] as const;
/** Rarely used filters, kept in a small dropdown next to the chips. */
const MORE_FILTERS: readonly string[] = ['REJECTED', 'DISQUALIFIED', 'ARCHIVED'];
const filterLabel = (st: string) => (st === 'ALL' ? 'All' : st === 'AWAITING_APPROVAL' ? 'To review' : humanize(st));

/**
 * The Clips library as it was before the redesign (docs/CLIPS_LIBRARY_PLAN.md), kept whole for one release so
 * anyone can fall back to it with ?layout=classic, and so switching the new layout off gives everyone this page.
 * It and its classic copies (ClassicClipCard, ClassicClipRow, ClassicRecordingClipGrid, ClassicClipHistoryTable)
 * are frozen: change the new library instead, and delete this folder after one clean release.
 * app/clips/page.tsx renders it inside its Suspense boundary, which useSearchParams needs.
 */
export function ClassicClipLibrary() {
  const { token } = useAuth();
  const [clips, setClips] = useState<ClipListItem[]>([]);
  const searchParams = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  // `?view=history` (or `list`) opens that view; switching views keeps the address in step.
  const viewParam = searchParams.get('view');
  const [view, setViewState] = useState<ClipView>(() => viewFromParam(viewParam));
  useEffect(() => {
    setViewState(viewFromParam(viewParam));
  }, [viewParam]);
  const setView = (next: ClipView) => {
    setViewState(next);
    const params = new URLSearchParams(searchParams.toString());
    if (next === 'grid') params.delete('view');
    else params.set('view', next);
    const query = params.toString();
    router.replace(query ? `${pathname}?${query}` : pathname, { scroll: false });
  };
  // `?group=date` (or `source`, `none`) picks how the library is split into sections; by score otherwise.
  const grouping = groupingFromParam(searchParams.get('group'));
  const setGrouping = (next: ClipGrouping) => {
    const params = new URLSearchParams(searchParams.toString());
    if (next === 'score') params.delete('group');
    else params.set('group', next);
    const query = params.toString();
    router.replace(query ? `${pathname}?${query}` : pathname, { scroll: false });
  };
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [loadState, setLoadState] = useState<'loading' | 'ready' | 'error'>('loading');
  // `?recording=<id>` (from the Livestreams page) shows only the clips made from that recording.
  const recording = searchParams.get('recording');
  const history = view === 'history';

  const load = useCallback(async () => {
    if (!token) return;
    try {
      // The light list shape: every clip still comes back, so search, the chips and the groups work as before.
      const res = await apiRequest<ClipListItem[]>('/api/v1/clips?view=list', { token });
      if (res.ok && res.json.data) {
        setClips(res.json.data);
        setLoadState('ready');
      } else {
        setLoadState('error');
      }
    } catch {
      setLoadState('error');
    }
  }, [token]);

  useEffect(() => {
    void load();
  }, [load]);
  const actions = useClipActions(load);

  const q = search.trim().toLowerCase();
  // Search and the recording filter apply first, so each chip's count matches what it would show.
  const searched = clips.filter((c) => {
    if (recording && c.sourceVideo?.id !== recording) return false;
    return !q || c.title.toLowerCase().includes(q) || (c.creator?.displayName ?? '').toLowerCase().includes(q);
  });
  const matchesStatus = (c: ClipListItem, st: string) => {
    // Archived clips only show under their own filter.
    if (st === 'ARCHIVED') return Boolean(c.archivedAt);
    if (c.archivedAt) return false;
    // "To review" is the approval queue: finished clips waiting for a decision, so it matches the Review count.
    if (st === 'AWAITING_APPROVAL') return awaitingApproval(c);
    return st === 'ALL' || c.approvalStatus === st;
  };
  const filtered = searched.filter((c) => matchesStatus(c, statusFilter));
  const countFor = (st: string) => searched.filter((c) => matchesStatus(c, st)).length;
  // Same count as Home and the approval queue: finished clips waiting for a decision.
  const toReview = clips.filter(awaitingApproval).length;
  const filtersActive = statusFilter !== 'ALL' || q.length > 0;
  const clearFilters = () => { setStatusFilter('ALL'); setSearch(''); };

  const viewButton = (v: ClipView, label: string, Icon: LucideIcon, title?: string) => (
    <button
      type="button"
      onClick={() => setView(v)}
      aria-label={label}
      aria-pressed={view === v}
      title={title ?? label}
      className={`p-2 transition-colors duration-150 ease-out motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring ${view === v ? 'bg-secondary text-foreground' : 'text-muted-foreground hover:text-foreground'}`}
    >
      <Icon className="h-3.5 w-3.5" aria-hidden="true" />
    </button>
  );

  return (
    <AppShell
      title="Clips"
      subtitle="Every clip you have made."
      actions={
        <>
          {/* Always here: the approval queue has no rail entry of its own any more. */}
          <Button size="sm" variant="outline" asChild>
            <Link href="/approvals"><CheckCircle2 className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" /> {toReview > 0 ? `Review ${toReview}` : 'Review'}</Link>
          </Button>
          <Button size="sm" asChild>
            <Link href="/clips/new"><Plus className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" /> New clip</Link>
          </Button>
        </>
      }
    >
      <PageStack>
      <Section
        title={history ? 'History' : 'All clips'}
        count={!history && loadState === 'ready' ? filtered.length : undefined}
        description={history ? 'Every clip with its status and brand-check score.' : undefined}
        action={
          <div className="flex overflow-hidden rounded-md border border-border" role="group" aria-label="View">
            {viewButton('grid', 'Grid view', Grid2x2)}
            {viewButton('list', 'List view', List)}
            {viewButton('history', 'History view', History, 'History: every clip with its status and brand-check score')}
          </div>
        }
      >
        {/* One compact row directly above the list: search, the everyday filters with counts, then rarer filters. */}
        {!history && (
        <div className="flex flex-wrap items-center gap-2">
            <>
              <div className="relative w-full sm:w-64">
                <Search className="absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
                <Input
                  placeholder="Search clips or creators..."
                  aria-label="Search clips or creators"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  className="h-9 pl-9 text-xs"
                />
              </div>
              <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Filter by status">
                {MAIN_FILTERS.map((st) => {
                  const active = statusFilter === st;
                  return (
                    <Button
                      key={st}
                      size="sm"
                      variant={active ? 'selected' : 'outline'}
                      aria-pressed={active}
                      onClick={() => setStatusFilter(st)}
                      className="h-8 gap-1.5 text-xs"
                    >
                      {filterLabel(st)}
                      {loadState === 'ready' && (
                        <span className={`tabular-nums ${active ? 'opacity-80' : 'text-muted-foreground'}`}>{countFor(st)}</span>
                      )}
                    </Button>
                  );
                })}
                <Select
                  size="sm"
                  aria-label="More filters"
                  value={MORE_FILTERS.includes(statusFilter) ? statusFilter : ''}
                  onChange={(e) => setStatusFilter(e.target.value || 'ALL')}
                  className="w-auto text-xs"
                >
                  <option value="">More filters</option>
                  {MORE_FILTERS.map((st) => (
                    <option key={st} value={st}>{filterLabel(st)}{loadState === 'ready' ? ` (${countFor(st)})` : ''}</option>
                  ))}
                </Select>
              </div>
              <label className="flex items-center gap-2 text-xs text-muted-foreground sm:ml-auto">
                Group by
                <Select size="sm" value={grouping} onChange={(e) => setGrouping(e.target.value as ClipGrouping)} className="w-auto text-xs text-foreground">
                  {CLIP_GROUPINGS.map((g) => <option key={g.value} value={g.value}>{g.label}</option>)}
                </Select>
              </label>
            </>
        </div>
        )}

        {recording && !history && (
          <p className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <span>Showing clips from one recording{filtered[0]?.sourceVideo ? `: ${filtered[0].sourceVideo.title}` : ''}.</span>
            <Link href="/clips" className="text-primary hover:underline">Show all clips</Link>
          </p>
        )}

        {history ? (
          <ClipHistoryTable clips={clips} loadState={loadState} onRetry={() => void load()} />
        ) : (
        <>
        {loadState === 'error' && (
          <div role="alert" className="flex items-center gap-3 text-sm">
            <span>Could not load your clips.</span>
            <Button size="sm" variant="outline" onClick={() => void load()}>Retry</Button>
          </div>
        )}
        {filtered.length === 0 ? loadState === 'loading' ? (
          <SkeletonRegion label="Loading clips">{view === 'list' ? <ClipRowSkeletons /> : <SkeletonClipGrid />}</SkeletonRegion>
        ) : loadState === 'ready' && (clips.length === 0 ? (
          <EmptyState
            icon={Clapperboard}
            title="No clips yet"
            description="Make a clip from a stream or a recording, then post it to your accounts."
            action={{ label: 'New clip', href: '/clips/new', icon: Plus }}
            secondary={{ label: 'See broadcasts', href: '/livestreams', icon: Radio }}
          />
        ) : statusFilter === 'AWAITING_APPROVAL' && !q ? (
          <EmptyState
            icon={CheckCircle2}
            title="Nothing to review"
            description="Every clip has been reviewed. Post an approved clip, or make a new one."
            action={{ label: 'See approved clips', onClick: () => setStatusFilter('APPROVED') }}
            secondary={{ label: 'New clip', href: '/clips/new', icon: Plus }}
          />
        ) : (
          <EmptyState
            icon={SearchX}
            title="No clips match"
            description={filtersActive ? 'Try another filter or search.' : 'No clips from this recording are here yet.'}
            action={filtersActive ? { label: 'Clear filters', onClick: clearFilters } : { label: 'Show all clips', href: '/clips' }}
            secondary={{ label: 'New clip', href: '/clips/new', icon: Plus }}
          />
        )) : recording ? (
          <RecordingClipGrid clips={filtered} onChanged={load} summary={filtered[0]?.sourceVideo?.title} />
        ) : (
          // One section per day, score band or source video, each with its own header and count.
          <div className="space-y-10">
            {groupClips(filtered, grouping).map((group) => {
              const items = view === 'grid' ? (
                <ul className="grid grid-cols-2 gap-x-4 gap-y-7 sm:grid-cols-3 lg:grid-cols-5 2xl:grid-cols-6" aria-label={group.label || 'Clips'}>
                  {group.clips.map((c) => <ClipCard key={c.id} clip={c} actions={actions} showCreator />)}
                </ul>
              ) : (
                // Rows: score and grades, the clip, what is said and the actions.
                <ul className="space-y-4" aria-label={group.label || 'Clips'}>
                  {group.clips.map((c) => <ClipRow key={c.id} clip={c} actions={actions} query={search} showCreator />)}
                </ul>
              );
              if (!group.label) return <React.Fragment key={group.key}>{items}</React.Fragment>;
              return (
                <section key={group.key} className="space-y-4">
                  <div className="flex items-center gap-3 border-b border-border pb-2">
                    {grouping === 'source' && group.sourceId && (
                      <Thumbnail src={group.thumbnailUrl} className="aspect-video h-9 w-auto shrink-0 rounded-[4px] border border-border" />
                    )}
                    <div className="min-w-0 flex-1">
                      <SectionTitle as="h3" title={group.label} count={group.clips.length} className="text-sm" />
                      {group.detail && <p className="truncate text-xs text-muted-foreground">{group.detail}</p>}
                    </div>
                    {group.sourceId && (
                      <Link href={`/clips?recording=${group.sourceId}`} className="shrink-0 text-xs text-muted-foreground hover:text-foreground hover:underline">
                        Open recording
                      </Link>
                    )}
                  </div>
                  {items}
                </section>
              );
            })}
          </div>
        )}
        </>
        )}
      </Section>
      </PageStack>
    </AppShell>
  );
}
