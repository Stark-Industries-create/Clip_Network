'use client';

import React, { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { usePathname, useSearchParams } from 'next/navigation';
import { Grid2x2, History, List, Plus, Send, type LucideIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Skeleton, SkeletonRegion } from '@/components/ui/skeleton';
import { PageStack, Section } from '@/components/ui/section';
import { Thumbnail } from '@/components/ui/profile-photo';
import { AppShell } from '@/components/layout/AppShell';
import { useAuth } from '@/components/providers/AuthProvider';
import { usePrefersReducedMotion } from '@/components/home/HeroClip';
import { apiRequest, type ClipListItem } from '@/lib/saas-types';
import { groupClips, type ClipGroup, type ClipGrouping } from '@/lib/clip-groups';
import { STATUS_PARAMS, awaitingApproval, inFilter, stageCounts, type StatusParam } from '@/lib/clip-stages';
import { cn } from '@/lib/utils';
import { ProfilePhoto } from '@/components/ui/profile-photo';
import { ClipRowSkeletons } from '../ClipRow';
import { ClipHistoryTable } from '../ClipHistoryTable';
import { PostClipDialog } from '../PostClipDialog';
import { BulkPostDialog } from '../BulkPostDialog';
import { ClipTable } from './ClipTable';
import { SplitBar } from '@/components/ui/viz';
import { RecordingClipGrid } from '../RecordingClipGrid';
import { searchWords, stamp } from '../clip-search';
import { useClipActions } from '../useClipActions';
import { ClipActionSheet } from './ClipActionSheet';
import { ClipPreviewDialog } from './ClipPreviewDialog';
import { ClipTile, type TileApi } from './ClipTile';
import { reviewHref } from './ClipTileActions';
import { FilterRail } from './FilterRail';
import { FilterSheet } from './FilterSheet';
import { MobileFilterBar } from './MobileFilterBar';
import { RecordingRailCard } from './RecordingRailCard';
import { SelectionBar } from './SelectionBar';
import { useBulkActions } from './useBulkActions';
import { useClipSelection } from './useClipSelection';
import { activeFilterCount, useLibraryUrlState, type LibrarySort, type LibraryView } from './useLibraryUrlState';
import { scrollKey, useScrollRestore } from './useScrollRestore';

/** True while a CSS media query matches; false on the server and the first render. */
function useMediaQuery(query: string) {
  const [matches, setMatches] = useState(false);
  useEffect(() => {
    const list = window.matchMedia(query);
    setMatches(list.matches);
    const change = () => setMatches(list.matches);
    list.addEventListener('change', change);
    return () => list.removeEventListener('change', change);
  }, [query]);
  return matches;
}

/**
 * What a search looks through in the browser while the server's answer is on its way: title, creator, why it was
 * picked and the id (so a pasted clip id still finds the clip). The list carries no transcripts; the server searches
 * what is said, across every clip, including ones not loaded yet.
 */
function searchText(clip: ClipListItem): string {
  const reasons = Object.values(clip.highlight?.reasons ?? {});
  return [clip.title, clip.creator?.displayName, clip.transcript, clip.highlight?.reason, clip.highlight?.category, ...reasons, clip.id]
    .filter(Boolean).join(' ').toLowerCase();
}

/** "Said at 01:12" when the server found a searched word in what is said but not in the title. */
function saidAtFor(saidAtSec: number | null | undefined): string | null {
  return typeof saidAtSec === 'number' ? `Said at ${stamp(saidAtSec)}` : null;
}

/**
 * Clips the library reads at a time (best first), and the most it reads in all; a search reaches every clip on the
 * server. Workspaces with fewer clips than a page see no difference.
 */
const FETCH_PAGE = 400;
const FETCH_MAX = 2000;
const SEARCH_LIMIT = 500;

const madeAt = (clip: ClipListItem) => (clip.createdAt ? new Date(clip.createdAt).getTime() || 0 : 0);
const byScore = (a: ClipListItem, b: ClipListItem) => (b.highlight?.totalScore ?? -1) - (a.highlight?.totalScore ?? -1) || madeAt(b) - madeAt(a);
const byRecent = (a: ClipListItem, b: ClipListItem) => madeAt(b) - madeAt(a);

/** Groups in order, each sorted by the chosen order. Score order is groupClips' own; newest first re-sorts inside. */
function orderedGroups(clips: ClipListItem[], grouping: ClipGrouping, sort: LibrarySort): ClipGroup<ClipListItem>[] {
  const groups = groupClips(clips, grouping);
  return groups.map((group) => (grouping === 'none' || sort === 'recent'
    ? { ...group, clips: [...group.clips].sort(sort === 'recent' ? byRecent : byScore) }
    : group));
}

/** An empty state in the page's own look: a ruled box, plain words, outline buttons (lime stays on New clip). */
function LibraryEmpty({ title, description, actions, alert = false }: {
  title: string; description?: string; actions?: React.ReactNode; alert?: boolean;
}) {
  return (
    <div role={alert ? 'alert' : undefined} className="flex flex-col items-center gap-3 rounded-md border border-border px-6 py-14 text-center">
      <p className="font-display text-[15px] font-semibold">{title}</p>
      {description && <p className="max-w-sm text-sm text-muted-foreground">{description}</p>}
      {actions && <div className="flex flex-wrap items-center justify-center gap-2">{actions}</div>}
    </div>
  );
}

const PAGE_GRID = 48;
const PAGE_GRID_PHONE = 32;
const PAGE_LIST = 24;

/**
 * The Clips library (docs/CLIPS_LIBRARY_PLAN.md): a sticky filter rail, a 9:16 grid with one status mark per clip,
 * actions only on the clip under the pointer or focus, paging in 48s, selection with bulk archive and download, and
 * every filter in the address. Back from a clip returns to the same filter, search, page count and scroll.
 *
 * The list is read once (GET /api/v1/clips?view=list). After an action only the changed clip is read back
 * (GET /api/v1/clips/:id); archive changes the screen at once and the server in the background.
 */
export function ClipLibraryV2() {
  const { token, notify, booting, user, workspace, permissions } = useAuth();
  const canPost = permissions.includes('post.schedule');
  const url = useLibraryUrlState();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const recording = url.recording;
  const recordingMode = Boolean(recording);

  const [clips, setClips] = useState<ClipListItem[]>([]);
  const [loadState, setLoadState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [loadedAt, setLoadedAt] = useState<Date | null>(null);
  const [refreshFailed, setRefreshFailed] = useState(false);
  const mergeRef = useRef<(fresh: ClipListItem[], current: ClipListItem[]) => ClipListItem[]>((fresh) => fresh);
  // How many clips to read, and how many there are in all (null in recording mode, where every clip is read).
  const [fetchLimit, setFetchLimit] = useState(FETCH_PAGE);
  const [total, setTotal] = useState<number | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);

  const load = useCallback(async () => {
    if (!token) return;
    const fail = () => {
      setRefreshFailed(true);
      setLoadState((state) => (state === 'ready' ? 'ready' : 'error'));
    };
    try {
      // One recording's clips come whole, with what is said, for its own search; the library reads a page of the
      // best clips without transcripts and asks the server to search.
      const path = recording
        ? `/api/v1/clips?view=list&sourceVideoId=${encodeURIComponent(recording)}`
        : `/api/v1/clips?view=list&transcript=none&count=1&limit=${fetchLimit}`;
      const res = await apiRequest<ClipListItem[]>(path, { token });
      if (res.ok && res.json.data) {
        const fresh = res.json.data;
        setTotal(recording ? null : (res.json as { meta?: { total?: number } }).meta?.total ?? null);
        setClips((current) => mergeRef.current(fresh, current));
        setLoadState('ready');
        setLoadedAt(new Date());
        setRefreshFailed(false);
      } else fail();
    } catch {
      fail();
    }
  }, [token, recording, fetchLimit]);
  useEffect(() => { void load(); }, [load]);
  const loadMore = useCallback(() => {
    setLoadingMore(true);
    setFetchLimit((n) => Math.min(n + FETCH_PAGE, FETCH_MAX));
  }, []);
  useEffect(() => { if (loadState !== 'loading') setLoadingMore(false); }, [clips, loadState]);

  const actions = useClipActions(load, { clips, setClips });
  mergeRef.current = actions.mergeFresh;
  const bulk = useBulkActions({ archive: actions.archive, download: actions.download, notify });

  const hoverNone = useMediaQuery('(hover: none)');
  const phone = useMediaQuery('(max-width: 767px)');
  const reducedMotion = usePrefersReducedMotion();

  // Recording mode narrows to one recording and leaves search, Group by and Order to the recording's own grid.
  const deferredQ = useDeferredValue(recordingMode ? '' : url.qInput);
  const words = useMemo(() => searchWords(deferredQ), [deferredQ]);
  const texts = useMemo(() => new Map(clips.map((clip) => [clip.id, searchText(clip)])), [clips]);
  const scoped = useMemo(
    () => (recording ? clips.filter((clip) => (clip.sourceVideo?.id ?? clip.sourceVideoId) === recording) : clips),
    [clips, recording],
  );
  // The server's search over every clip, with where each word is said; until it answers, the loaded clips are
  // searched by their titles and reasons. Clips the search found that are not loaded yet are shown too.
  const [hits, setHits] = useState<{ q: string; clips: ClipListItem[] } | null>(null);
  useEffect(() => {
    if (!token || recordingMode || !words.length) { setHits(null); return; }
    const q = words.join(' ');
    let live = true;
    void apiRequest<ClipListItem[]>(`/api/v1/clips?view=list&transcript=none&limit=${SEARCH_LIMIT}&q=${encodeURIComponent(q)}`, { token })
      .then((res) => { if (live && res.ok && res.json.data) setHits({ q, clips: res.json.data }); })
      .catch(() => undefined);
    return () => { live = false; };
  }, [token, recordingMode, words]);
  const serverHits = hits && hits.q === words.join(' ') ? hits.clips : null;
  const saidAt = useMemo(() => new Map((serverHits ?? []).map((clip) => [clip.id, clip.saidAtSec ?? null])), [serverHits]);
  const searched = useMemo(() => {
    if (!words.length) return scoped;
    if (!serverHits) return scoped.filter((clip) => { const text = texts.get(clip.id) ?? ''; return words.every((w) => text.includes(w)); });
    // The loaded copy wins: it carries changes made on this page since.
    const loaded = new Map(scoped.map((clip) => [clip.id, clip]));
    return serverHits.map((clip) => loaded.get(clip.id) ?? clip);
  }, [scoped, words, texts, serverHits]);
  // Counts follow the search and the recording, so each Status row says what choosing it would show.
  const counts = useMemo(() => stageCounts(searched), [searched]);
  const filtered = useMemo(() => searched.filter((clip) => inFilter(clip, url.status)), [searched, url.status]);
  const grouping: ClipGrouping = recordingMode ? 'none' : url.group;
  const groups = useMemo(() => orderedGroups(filtered, grouping, url.sort), [filtered, grouping, url.sort]);
  const orderedIds = useMemo(() => groups.flatMap((g) => g.clips.map((c) => c.id)), [groups]);
  const groupIds = useMemo(() => new Map(groups.map((g) => [g.key, g.clips.map((c) => c.id)])), [groups]);
  // The header's Review count is the review queue's own (same rule as /approvals and Home), for this recording when narrowed.
  const toReview = useMemo(() => scoped.filter(awaitingApproval).length, [scoped]);

  // Paging: 48 tiles (32 on phones, 24 rows in the list), then more as the end comes near.
  const view: LibraryView = url.view;
  const pageSize = view === 'list' ? PAGE_LIST : phone ? PAGE_GRID_PHONE : PAGE_GRID;
  // The first page's size is read once from the address and the screen; the first render shows skeletons anyway,
  // so reading the screen here cannot change what the server-built page showed.
  const [limit, setLimit] = useState(() => (url.view === 'list' ? PAGE_LIST
    : typeof window !== 'undefined' && window.matchMedia('(max-width: 767px)').matches ? PAGE_GRID_PHONE : PAGE_GRID));
  const query = searchParams.toString();
  const restoring = useScrollRestore({ key: scrollKey(`${pathname}${query ? `?${query}` : ''}`), ready: loadState === 'ready', limit, setLimit });
  const filterKey = `${url.status}|${deferredQ}|${url.sort}|${grouping}|${view}|${recording ?? ''}`;
  const lastFilterKey = useRef(filterKey);
  useEffect(() => {
    if (lastFilterKey.current === filterKey) return;
    lastFilterKey.current = filterKey;
    setLimit(pageSize);
  }, [filterKey, pageSize]);
  const left = Math.max(0, filtered.length - limit);
  // Clips in the workspace the library has not read yet (none while searching: the search covers every clip).
  const notLoaded = !recordingMode && !words.length && total !== null ? Math.max(0, total - clips.length) : 0;
  const step = Math.min(pageSize, left);
  const sentinel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = sentinel.current;
    if (!el || !left || restoring || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) setLimit((n) => n + pageSize);
    }, { rootMargin: '600px' });
    observer.observe(el);
    return () => observer.disconnect();
  }, [left, pageSize, restoring, view]);

  // Groups render in order inside the budget: a group's header shows once its first clip does, with the full count.
  const visibleGroups = useMemo(() => {
    let budget = limit;
    const out: (ClipGroup<ClipListItem> & { total: number })[] = [];
    for (const group of groups) {
      if (budget <= 0) break;
      out.push({ ...group, clips: group.clips.slice(0, budget), total: group.clips.length });
      budget -= group.clips.length;
    }
    return out;
  }, [groups, limit]);

  const selection = useClipSelection(orderedIds);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [postingId, setPostingId] = useState<string | null>(null);
  const [bulkPosting, setBulkPosting] = useState(false);
  const [sheetId, setSheetId] = useState<string | null>(null);
  // The clip open in the preview dialog (a tile press opens it, like other clippers' project grids).
  const [previewId, setPreviewId] = useState<string | null>(null);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [keysOpen, setKeysOpen] = useState(false);
  const railSearch = useRef<HTMLInputElement>(null);
  const barSearch = useRef<HTMLInputElement>(null);

  const setStatus = useCallback((status: StatusParam) => url.update({ status }), [url]);
  const canClear = url.status !== 'all' || url.qInput.trim() !== '' || url.sort !== 'score' || url.group !== 'score';

  const copyLink = useCallback(async (clip: ClipListItem) => {
    // The share panel on the clip's page makes the share token; this only points someone there.
    const link = `${window.location.origin}/clips/${clip.id}#share`;
    try {
      await navigator.clipboard.writeText(link);
      notify('Link to the share panel copied', 'success');
    } catch {
      notify('Could not copy the link. Try again.', 'error');
    }
  }, [notify]);

  // One stable object for every tile; its contents are refreshed each render, so tiles always call the latest actions.
  const api = useRef<TileApi>(null as unknown as TileApi);
  api.current = {
    activate: (id) => setActiveId(id),
    deactivate: (id) => setActiveId((current) => (current === id ? null : current)),
    play: (clip) => setPreviewId(clip.id),
    toggleSelect: (id, range) => (range ? selection.range(id) : selection.toggle(id)),
    openSheet: (clip) => setSheetId(clip.id),
    mediaUrl: (clip) => actions.mediaUrl(clip),
    download: (clip) => { void actions.download(clip); },
    // The post dialog takes over from the preview: one dialog at a time.
    post: (clip) => { setPreviewId(null); setPostingId(clip.id); },
    // With nowhere set to post, approving alone would send it nowhere: the post dialog picks accounts first.
    approve: (clip) => { if ((clip.publishPosts?.length ?? 0) === 0) { setPreviewId(null); setPostingId(clip.id); } else void actions.approve(clip); },
    archive: (clip) => { void actions.archive([clip.id], clip.archivedAt ? 'UNARCHIVE' : 'ARCHIVE'); },
    copyLink: (clip) => { void copyLink(clip); },
    rate: (clip, value) => { void actions.rate(clip, value); },
  };

  // Keys (section 4 of the plan). Ignored while typing, while a dialog or sheet is open, and with Alt, Ctrl or Meta.
  const keyState = useRef({ playing: actions.playing, selected: selection.selected.size, recordingMode });
  keyState.current = { playing: actions.playing, selected: selection.selected.size, recordingMode };
  useEffect(() => {
    function focusSearch() {
      const box = [railSearch.current, barSearch.current].find((el) => el && el.offsetParent !== null);
      box?.focus();
      box?.select();
    }
    function onKey(e: KeyboardEvent) {
      const target = e.target as HTMLElement | null;
      const typing = target?.closest('input, textarea, select, [contenteditable="true"]');
      const dialogOpen = document.querySelector('dialog[open]');
      const state = keyState.current;
      if (e.key.toLowerCase() === 'k' && (e.ctrlKey || e.metaKey) && !e.altKey) {
        // In recording mode the recording's own grid owns this shortcut and its search box.
        if (dialogOpen || state.recordingMode) return;
        e.preventDefault();
        focusSearch();
        return;
      }
      if (typing || dialogOpen || e.altKey || e.ctrlKey || e.metaKey) return;
      if (e.key === '/' && !state.recordingMode) {
        e.preventDefault();
        focusSearch();
      } else if (e.key === 'Escape') {
        if (state.playing) {
          const id = state.playing.id;
          actions.stop();
          window.requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-clip-id="${CSS.escape(id)}"] [data-tile]`)?.focus());
        } else if (state.selected) {
          selection.clear();
        }
      } else if (e.key === 'x' || e.key === 'X') {
        const tile = target?.closest<HTMLElement>('[data-clip-id]');
        if (!tile?.dataset.clipId) return;
        e.preventDefault();
        if (e.shiftKey) selection.range(tile.dataset.clipId); else selection.toggle(tile.dataset.clipId);
      } else if (e.key === '?') {
        e.preventDefault();
        setKeysOpen(true);
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [actions.stop, selection.clear, selection.range, selection.toggle]); // eslint-disable-line react-hooks/exhaustive-deps

  // On phones the header grows a row for the page actions, so the filter bar sticks under its real height.
  // On a hard load the shell shows "Loading workspace..." with no header until sign-in is known, so this waits for
  // the shell to be ready (the same test AppShell uses) and looks for the header again then.
  const [headerH, setHeaderH] = useState(56);
  const shellReady = !booting && Boolean(user && workspace);
  useEffect(() => {
    if (!shellReady) return;
    const header = document.querySelector('header');
    if (!header || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => setHeaderH(header.getBoundingClientRect().height));
    observer.observe(header);
    return () => observer.disconnect();
  }, [shellReady]);

  const clipById = useMemo(() => new Map(clips.map((clip) => [clip.id, clip])), [clips]);
  const postingClip = postingId ? clipById.get(postingId) ?? null : null;
  const sheetClip = sheetId ? clipById.get(sheetId) ?? null : null;
  // The preview walks the clips in the order the page shows them (loaded ones only).
  const shownIds = useMemo(() => visibleGroups.flatMap((g) => g.clips.map((c) => c.id)), [visibleGroups]);
  const previewClip = previewId ? clipById.get(previewId) ?? null : null;
  const previewIndex = previewId ? shownIds.indexOf(previewId) : -1;
  const movePreview = useCallback((step: -1 | 1) => {
    setPreviewId((current) => {
      const at = current ? shownIds.indexOf(current) : -1;
      const next = shownIds[at + step];
      return at >= 0 && next ? next : current;
    });
  }, [shownIds]);
  const closePreview = useCallback(() => {
    const id = previewId;
    setPreviewId(null);
    // Back to the clip the person ended on, so the grid keeps their place.
    if (id) window.requestAnimationFrame(() => {
      const tile = document.querySelector<HTMLElement>(`[data-clip-id="${CSS.escape(id)}"] [data-tile]`);
      tile?.scrollIntoView({ block: 'nearest' });
      tile?.focus({ preventScroll: true });
    });
  }, [previewId]);
  const selectedClips = useMemo(
    () => orderedIds.filter((id) => selection.selected.has(id)).map((id) => clipById.get(id)!).filter(Boolean),
    [orderedIds, selection.selected, clipById],
  );
  // Selected clips that leave the list (a Status change, a search, an archive from the More menu) are dropped, so
  // tiles never sit in selection mode while the selection bar, which counts only listed clips, is hidden.
  const { keepOnly } = selection;
  useEffect(() => { keepOnly(new Set(orderedIds)); }, [orderedIds, keepOnly]);
  // Read from the listed clips too, so even for the one render before the prune above, tiles and bar agree.
  const selectionMode = selectedClips.length > 0;
  const allSelectedAwait = selectedClips.length > 0 && selectedClips.every(awaitingApproval);
  const recordingQuery = recording ? `?recording=${encodeURIComponent(recording)}` : '';
  const source = scoped[0]?.sourceVideo ?? null;

  function archiveSelected() {
    const unarchive = url.status === 'archived';
    const ids = selectedClips.filter((clip) => Boolean(clip.archivedAt) === unarchive).map((clip) => clip.id);
    selection.clear();
    void bulk.archiveMany(ids, unarchive ? 'UNARCHIVE' : 'ARCHIVE');
  }

  const viewButton = (v: LibraryView, label: string, Icon: LucideIcon) => (
    <Button key={v} variant={view === v ? 'selected' : 'ghost'} aria-pressed={view === v} aria-label={label} title={label}
      onClick={() => url.update({ view: v })} className="h-11 w-11 rounded-md p-0 md:h-9 md:w-9">
      <Icon aria-hidden className="h-4 w-4" />
    </Button>
  );

  const seeReady = <Button variant="outline" onClick={() => setStatus('ready')}>See clips ready to post</Button>;
  const reviewLink = (
    <Button variant="outline" asChild>
      <Link href={`/approvals${recordingQuery}`}>{toReview > 0 ? `Review ${toReview}` : 'Review'}</Link>
    </Button>
  );
  const clearButton = <Button variant="outline" onClick={url.clear}>Clear filters</Button>;

  function emptyState(): React.ReactNode {
    if (scoped.length === 0) {
      return recordingMode ? (
        <LibraryEmpty title="No clips from this recording yet" actions={<Button variant="outline" asChild><Link href="/clips">Show all clips</Link></Button>} />
      ) : (
        <LibraryEmpty title="No clips yet" description="Paste a stream or upload a recording and your best moments show up here."
          actions={<>
            <Button variant="outline" asChild><Link href="/clips/new"><Plus aria-hidden className="h-4 w-4" /> New clip</Link></Button>
            <Button variant="ghost" asChild><Link href="/sources">See recordings</Link></Button>
          </>} />
      );
    }
    if (words.length) return <LibraryEmpty title={`No clips match "${deferredQ.trim()}".`} actions={clearButton} />;
    switch (url.status) {
      case 'review': return <LibraryEmpty title="Nothing waiting for review" actions={seeReady} />;
      case 'fix': return <LibraryEmpty title="Nothing needs a fix" actions={seeReady} />;
      case 'ready':
        return counts.posted > 0
          ? <LibraryEmpty title="Every approved clip is out" actions={toReview > 0 ? reviewLink : <Button variant="outline" asChild><Link href="/clips/new">New clip</Link></Button>} />
          : <LibraryEmpty title="Nothing ready to post. Approve clips in review." actions={reviewLink} />;
      case 'scheduled': return <LibraryEmpty title="Nothing scheduled" actions={seeReady} />;
      case 'posted': return <LibraryEmpty title="Nothing posted yet" actions={seeReady} />;
      case 'archived': return <LibraryEmpty title="Nothing archived" />;
      case 'all': return <LibraryEmpty title="Every clip is archived" actions={<Button variant="outline" onClick={() => setStatus('archived')}>Show archived clips</Button>} />;
      default: {
        const label = STATUS_PARAMS.find((s) => s.value === url.status)?.label.replace(' (all)', '').toLowerCase() ?? '';
        return <LibraryEmpty title={`No ${label} clips`} actions={clearButton} />;
      }
    }
  }

  const tile = (clip: ClipListItem) => (
    <ClipTile key={clip.id} clip={clip} api={api}
      active={activeId === clip.id}
      selected={selection.selected.has(clip.id)}
      selectionMode={selectionMode}
      playingUrl={actions.playing?.id === clip.id ? actions.playing.url : null}
      busyPlay={actions.busyIds.has(`play:${clip.id}`)}
      busyDownload={actions.busyIds.has(`dl:${clip.id}`)}
      busyApprove={actions.busyIds.has(`ok:${clip.id}`)}
      rating={actions.ratingOf(clip)}
      canReview={actions.canReview}
      showCreator={grouping !== 'source'}
      saidAt={saidAtFor(saidAt.get(clip.id))}
      hoverNone={hoverNone}
      reducedMotion={reducedMotion}
      recording={recording} />
  );

  const gridClass = 'grid grid-cols-2 gap-2 min-[480px]:grid-cols-3 md:grid-cols-[repeat(auto-fill,minmax(140px,1fr))] md:gap-3 xl:grid-cols-[repeat(auto-fill,minmax(152px,1fr))]';

  function body(): React.ReactNode {
    if (loadState === 'loading' && clips.length === 0) {
      return (
        <SkeletonRegion label="Loading clips">
          {view === 'list' ? <ClipRowSkeletons /> : (
            <div className={gridClass}>
              {Array.from({ length: 12 }, (_, i) => (
                <div key={i} className={cn('space-y-2', i >= 6 && 'hidden md:block')}>
                  <Skeleton className="aspect-[9/16] w-full rounded-md" />
                  <Skeleton className="h-4 w-3/4 rounded-md" />
                </div>
              ))}
            </div>
          )}
        </SkeletonRegion>
      );
    }
    if (loadState === 'error' && clips.length === 0) {
      return <LibraryEmpty alert title="Could not load your clips." actions={<Button variant="outline" onClick={() => void load()}>Try again</Button>} />;
    }
    if (filtered.length === 0) return emptyState();
    if (view === 'history') return <ClipHistoryTable clips={filtered} />;
    if (recordingMode) {
      return <RecordingClipGrid clips={filtered} actions={actions} summary={source?.title} />;
    }
    return (
      <>
        {visibleGroups.map((group) => {
          const items = view === 'list' ? (
            <ClipTable clips={group.clips} api={api} selected={selection.selected} label={group.label || 'Clips'}
              onToggleAll={(on) => selection.setGroup(groupIds.get(group.key) ?? group.clips.map((c) => c.id), on)} />
          ) : (
            <ul className={gridClass} aria-label={group.label || 'Clips'}>{group.clips.map(tile)}</ul>
          );
          if (!group.label) return <React.Fragment key={group.key}>{items}</React.Fragment>;
          const headingId = `clip-group-${group.key}`;
          return (
            <section key={group.key} aria-labelledby={headingId} className="mb-8">
              <div className="mb-3 flex items-center gap-3">
                {grouping === 'source' && group.sourceId && <Thumbnail src={group.thumbnailUrl} className="h-8 w-8 rounded-md border border-border" />}
                {grouping === 'creator' && <ProfilePhoto src={group.thumbnailUrl ?? null} name={group.label} size={28} />}
                <h3 id={headingId} className="min-w-0 truncate font-display text-[15px] font-semibold">{group.label}</h3>
                <span className="font-mono text-[12px] tabular-nums text-muted-foreground">{group.total}</span>
                {grouping === 'source' && group.detail && <span className="truncate text-sm text-muted-foreground">{group.detail}</span>}
                {(() => {
                  // Every clip of the section, also those not shown yet, so a creator's clips can be posted together.
                  const ids = groupIds.get(group.key) ?? [];
                  const all = ids.length > 0 && ids.every((id) => selection.selected.has(id));
                  return (
                    <button type="button" onClick={() => selection.setGroup(ids, !all)} aria-pressed={all}
                      className={cn('ml-auto shrink-0 rounded-md border border-border px-2.5 py-1 text-sm transition-colors hover:bg-secondary hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:min-h-11',
                        all ? 'bg-foreground text-background hover:bg-foreground/90 hover:text-background' : 'text-muted-foreground')}>
                      {all ? `All ${ids.length} selected` : `Select all ${ids.length}`}
                    </button>
                  );
                })()}
                {group.sourceId && (
                  <Link href={`/clips?recording=${encodeURIComponent(group.sourceId)}`} className="shrink-0 text-sm text-muted-foreground underline-offset-2 hover:text-foreground hover:underline">
                    Open recording
                  </Link>
                )}
              </div>
              {items}
            </section>
          );
        })}
        {left > 0 && (
          <div className="flex justify-center pt-2">
            <div ref={sentinel} aria-hidden className="h-px w-px" />
            <Button variant="outline" onClick={() => setLimit((n) => n + pageSize)}>Show {step} more ({left} left)</Button>
          </div>
        )}
        {left === 0 && notLoaded > 0 && (
          <div className="flex flex-col items-center gap-2 pt-4 text-center">
            <p className="text-sm text-muted-foreground">
              Showing your best {clips.length.toLocaleString('en-US')} of {total!.toLocaleString('en-US')} clips.
              {clips.length >= FETCH_MAX ? ' Search to find the others.' : ''}
            </p>
            {clips.length < FETCH_MAX && (
              <Button variant="outline" disabled={loadingMore} onClick={loadMore}>
                {loadingMore ? 'Loading' : `Load ${Math.min(FETCH_PAGE, notLoaded).toLocaleString('en-US')} more clips`}
              </Button>
            )}
          </div>
        )}
      </>
    );
  }

  const railProps = {
    qInput: url.qInput, setQInput: url.setQInput, status: url.status, setStatus,
    counts: loadState === 'ready' ? counts : null,
    group: url.group, setGroup: (group: ClipGrouping) => url.update({ group }),
    sort: url.sort, setSort: (sort: LibrarySort) => url.update({ sort }),
    canClear, onClear: url.clear,
  };

  return (
    <AppShell
      title="Clips"
      subtitle="Every clip you have made."
      actions={
        <>
          <Button size="sm" variant="outline" asChild>
            <Link href={`/approvals${recordingQuery}`}><Send aria-hidden className="mr-1.5 h-3.5 w-3.5" /> {loadState === 'ready' && toReview > 0 ? `Review ${toReview}` : 'Review'}</Link>
          </Button>
          <Button size="sm" asChild>
            <Link href="/clips/new"><Plus aria-hidden className="mr-1.5 h-3.5 w-3.5" /> New clip</Link>
          </Button>
        </>
      }
    >
      <PageStack>
        <Section
          title={recordingMode ? source?.title ?? 'Clips from one recording' : 'All clips'}
          count={loadState === 'ready' ? filtered.length : undefined}
          action={<div className="flex gap-1" role="group" aria-label="View">
            {viewButton('grid', 'Grid view', Grid2x2)}
            {viewButton('list', 'List view', List)}
            {viewButton('history', 'History view', History)}
          </div>}
        >
          <MobileFilterBar qInput={url.qInput} setQInput={url.setQInput} status={url.status} setStatus={setStatus}
            activeCount={activeFilterCount({ status: url.status, q: url.qInput, sort: url.sort, group: url.group })}
            onOpenFilters={() => setFiltersOpen(true)} showSearch={!recordingMode} searchRef={barSearch} top={headerH} />
          {recordingMode && (
            <p className="text-sm md:hidden"><Link href="/clips" className="underline underline-offset-2">Show all clips</Link></p>
          )}
          <div className="grid gap-6 md:grid-cols-[200px_minmax(0,1fr)] xl:grid-cols-[216px_minmax(0,1fr)]">
            {recordingMode ? (
              <RecordingRailCard title={source?.title ?? null} thumbnailUrl={source?.thumbnailUrl ?? null}
                creator={scoped[0]?.creator?.displayName ?? null} status={url.status} setStatus={setStatus} counts={railProps.counts} />
            ) : (
              <FilterRail {...railProps} searchRef={railSearch} />
            )}
            <div className="min-w-0 space-y-4">
              {!recordingMode && view === 'grid' && (
                <p aria-hidden className="hidden whitespace-pre font-mono text-[12px] text-muted-foreground xl:block">{'/ search  X select  Shift X range  ? keys'}</p>
              )}
              {refreshFailed && clips.length > 0 && (
                <p className="flex flex-wrap items-center gap-3 font-mono text-[12px] text-muted-foreground">
                  <span>Could not refresh. Showing clips from {loadedAt ? loadedAt.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', hour12: false }) : 'earlier'}.</span>
                  <Button variant="ghost" size="sm" onClick={() => void load()}>Try again</Button>
                </p>
              )}
              {loadState === 'ready' && counts.all > 0 && (
                <SplitBar label="Where your clips stand" className="rounded-md border border-border bg-card px-4 py-3" parts={[
                  { key: 'review', label: 'To review', value: counts.review, tone: 'warning' },
                  { key: 'fix', label: 'To fix', value: counts.fix, tone: 'danger' },
                  { key: 'ready', label: 'Ready to post', value: counts.ready, tone: 'strong' },
                  { key: 'scheduled', label: 'Scheduled', value: counts.scheduled, tone: 'soft' },
                  { key: 'posted', label: 'Posted', value: counts.posted, tone: 'success' },
                ]} />
              )}
              {url.status === 'review' && counts.review > 0 && loadState === 'ready' && (
                <div className="flex flex-wrap items-center gap-3 rounded-md border border-border px-4 py-3 text-sm">
                  <span className="mr-auto">{counts.review} {counts.review === 1 ? 'clip is' : 'clips are'} waiting. Review them one at a time.</span>
                  <Button variant="outline" size="sm" asChild><Link href={`/approvals${recordingQuery}`}>Open review</Link></Button>
                </div>
              )}
              {body()}
              <SelectionBar
                count={selectedClips.length}
                matching={filtered.length}
                everyMatching={selection.everyMatching}
                onSelectAll={selection.selectAllMatching}
                {...(canPost ? { onPost: () => setBulkPosting(true) } : {})}
                onDownload={() => void bulk.downloadMany(selectedClips)}
                reviewHref={allSelectedAwait ? reviewHref(selectedClips[0]!.id, recording) : null}
                canReview={actions.canReview}
                unarchive={url.status === 'archived'}
                onArchive={archiveSelected}
                onClear={selection.clear}
              />
            </div>
          </div>
        </Section>
      </PageStack>

      <FilterSheet open={filtersOpen} onClose={() => setFiltersOpen(false)} recordingMode={recordingMode} {...railProps} />
      <ClipPreviewDialog clip={previewClip} position={previewIndex + 1} total={shownIds.length} api={api}
        canReview={actions.canReview} onMove={movePreview} onClose={closePreview} />
      <ClipActionSheet clip={sheetClip} onClose={() => setSheetId(null)} api={api} canReview={actions.canReview}
        rating={sheetClip ? actions.ratingOf(sheetClip) : null} recording={recording} />
      {bulkPosting && selectedClips.length > 0 && (
        <BulkPostDialog clips={selectedClips} open onClose={() => setBulkPosting(false)}
          onDone={async () => { selection.clear(); await load(); }} />
      )}
      {postingClip && (
        <PostClipDialog clip={postingClip} open onClose={() => setPostingId(null)} onDone={() => actions.refreshOne(postingClip.id)} />
      )}
      <Dialog open={keysOpen} onClose={() => setKeysOpen(false)} title="Keys" className="rounded-md"
        footer={<Button variant="outline" size="sm" onClick={() => setKeysOpen(false)}>Close</Button>}>
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
          <dt className="font-mono">/</dt><dd>Search clips</dd>
          <dt className="font-mono">X</dt><dd>Select or unselect the clip in focus</dd>
          <dt className="font-mono">Shift X</dt><dd>Select every clip from the last one you picked</dd>
          <dt className="font-mono">Esc</dt><dd>Stop playing, then clear the selection</dd>
          <dt className="font-mono">?</dt><dd>Show these keys</dd>
        </dl>
      </Dialog>
    </AppShell>
  );
}
