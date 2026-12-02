'use client';

import React, { Suspense, useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { Grid2x2, History, List, Plus, Search } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { ProfilePhoto, Thumbnail } from '@/components/ui/profile-photo';
import { AppShell } from '@/components/layout/AppShell';
import { useAuth } from '@/components/providers/AuthProvider';
import { apiRequest, type ClipJob } from '@/lib/saas-types';
import { humanize } from '@/lib/humanize';
import { aspectOf } from '@/lib/formats';
import { RecordingClipGrid } from '@/components/clips/RecordingClipGrid';
import { ClipHistoryTable } from '@/components/clips/ClipHistoryTable';
import { SkeletonClipGrid, SkeletonRegion } from '@/components/ui/skeleton';

type ClipView = 'grid' | 'list' | 'history';
const viewFromParam = (v: string | null): ClipView => (v === 'list' || v === 'history' ? v : 'grid');

// useSearchParams needs a Suspense boundary for the static build.
export default function ClipLibraryPage() {
  return <Suspense fallback={null}><ClipLibrary /></Suspense>;
}

function ClipLibrary() {
  const { token } = useAuth();
  const [clips, setClips] = useState<ClipJob[]>([]);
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
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [loadState, setLoadState] = useState<'loading' | 'ready' | 'error'>('loading');
  // `?recording=<id>` (from the Livestreams page) shows only the clips made from that recording.
  const recording = searchParams.get('recording');
  const history = view === 'history';

  const load = useCallback(async () => {
    if (!token) return;
    try {
      const res = await apiRequest<ClipJob[]>('/api/v1/clips', { token });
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

  const filtered = clips.filter((c) => {
    const q = search.trim().toLowerCase();
    const matchSearch =
      !q ||
      c.title.toLowerCase().includes(q) ||
      (c.creator?.displayName ?? '').toLowerCase().includes(q);
    if (recording && c.sourceVideo?.id !== recording) return false;
    // Archived clips only show under their own filter.
    if (statusFilter === 'ARCHIVED') return matchSearch && Boolean(c.archivedAt);
    if (c.archivedAt) return false;
    const matchStatus = statusFilter === 'ALL' || c.approvalStatus === statusFilter;
    return matchSearch && matchStatus;
  });

  return (
    <AppShell
      title="Clips"
      subtitle="Browse your clips and open one to review it."
      breadcrumb="OPERATIONS / CLIP LIBRARY"
      actions={
        <Button size="sm" asChild>
          <Link href="/clips/new"><Plus className="mr-1.5 h-3.5 w-3.5" /> New clip</Link>
        </Button>
      }
    >
      <div className="space-y-5">
        {recording && !history && (
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <span>Showing clips from one recording{filtered[0]?.sourceVideo ? `: ${filtered[0].sourceVideo.title}` : ''}.</span>
            <Link href="/clips" className="underline">Show all clips</Link>
          </div>
        )}
        <div className={`flex flex-wrap items-center gap-3 ${history ? 'justify-end' : 'justify-between'}`}>
          {!history && (
            <div className="relative w-full sm:w-72">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground" />
              <Input
                placeholder="Search clips or creators..."
                aria-label="Search clips or creators"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="pl-9 h-9 text-xs"
              />
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2">
            {!history && ['ALL', 'AWAITING_APPROVAL', 'DRAFT', 'APPROVED', 'REJECTED', 'DISQUALIFIED', 'ARCHIVED'].map((st) => (
              <Button
                key={st}
                size="sm"
                variant={statusFilter === st ? 'default' : 'outline'}
                onClick={() => setStatusFilter(st)}
                className="h-8 text-[11px]"
              >
                {st === 'ALL' ? 'All' : humanize(st)}
              </Button>
            ))}
            <div className="flex rounded-md border border-border overflow-hidden">
              <button
                type="button"
                onClick={() => setView('grid')}
                className={`p-2 ${view === 'grid' ? 'bg-secondary text-foreground' : 'text-muted-foreground'}`}
                aria-label="Grid view"
              >
                <Grid2x2 className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setView('list')}
                className={`p-2 ${view === 'list' ? 'bg-secondary text-foreground' : 'text-muted-foreground'}`}
                aria-label="List view"
              >
                <List className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setView('history')}
                className={`p-2 ${view === 'history' ? 'bg-secondary text-foreground' : 'text-muted-foreground'}`}
                aria-label="History view"
                title="History: every clip with its status and brand-check score"
              >
                <History className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        </div>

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
          <SkeletonRegion label="Loading clips"><SkeletonClipGrid /></SkeletonRegion>
        ) : loadState === 'ready' && (clips.length > 0 ? (
          <div className="rounded-lg border border-dashed border-border p-12 text-center">
            <p className="text-sm font-medium">No clips match this filter</p>
          </div>
        ) : (
          <div className="rounded-lg border border-dashed border-border p-12 text-center space-y-3">
            <p className="text-sm font-medium">No clips yet</p>
            <p className="text-xs text-muted-foreground">Make your first clip from a stream.</p>
            <Button size="sm" asChild><Link href="/clips/new">Make a clip</Link></Button>
          </div>
        )) : recording ? (
          <RecordingClipGrid clips={filtered} onChanged={load} />
        ) : view === 'grid' ? (
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {filtered.map((c) => (
              <Link
                key={c.id}
                href={`/clips/${c.id}`}
                className="group rounded-lg border border-border bg-card overflow-hidden hover:border-primary/60 transition-colors flex flex-col justify-between"
              >
                <div className="relative aspect-video border-b border-border bg-muted">
                  {c.thumbnailUrl ? (
                    // The clip's own frame, whole and in its shape (9:16, 4:5, 1:1 or 16:9), centred on black.
                    <div className="flex h-full items-center justify-center bg-black">
                      <div className="h-full max-w-full" style={{ aspectRatio: aspectOf(c.outputFormat) }}>
                        <Thumbnail src={c.thumbnailUrl} className="h-full w-full rounded-none" />
                      </div>
                    </div>
                  ) : (
                    <Thumbnail src={c.sourceVideo?.thumbnailUrl} className="h-full w-full rounded-none" />
                  )}
                  <span className="absolute bottom-2 right-2 rounded bg-black/75 px-1.5 py-0.5 font-mono text-[10px] text-white">
                    {Math.round(c.durationSec)}s
                  </span>
                </div>
                <div className="px-4 pt-3 font-display text-sm font-semibold line-clamp-2 group-hover:text-primary transition-colors">
                  {c.title}
                </div>
                <div className="p-4 pt-2 flex items-center justify-between gap-2 text-xs">
                  <span className="flex min-w-0 items-center gap-2 text-muted-foreground">
                    <ProfilePhoto src={c.creator?.avatarUrl} name={c.creator?.displayName ?? 'Creator'} size={20} />
                    <span className="truncate">{c.creator?.displayName ?? 'Creator'}</span>
                  </span>
                  <div className="flex items-center gap-1.5">
                    <Badge variant={c.compliancePassed ? 'secondary' : 'destructive'} className="font-mono text-[11px]">
                      {c.complianceScore}/100
                    </Badge>
                    <Badge variant="outline" className="text-[11px]">
                      {c.archivedAt ? 'Archived' : humanize(c.approvalStatus)}
                    </Badge>
                  </div>
                </div>
              </Link>
            ))}
          </div>
        ) : (
          <div className="overflow-x-auto rounded-lg border border-border bg-card">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-border text-muted-foreground">
                <tr>
                  <th className="p-3.5">Clip title</th>
                  <th className="p-3.5">Creator</th>
                  <th className="p-3.5">Duration</th>
                  <th className="p-3.5">Brand check</th>
                  <th className="p-3.5">Approval</th>
                  <th className="p-3.5">Progress</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {filtered.map((c) => (
                  <tr key={c.id} className="hover:bg-secondary/30">
                    <td className="p-3.5 font-medium">
                      <Link href={`/clips/${c.id}`} className="flex items-center gap-3 hover:text-primary hover:underline">
                        <Thumbnail src={c.thumbnailUrl ?? c.sourceVideo?.thumbnailUrl} className="h-9 w-16" />
                        <span className="line-clamp-2">{c.title}</span>
                      </Link>
                    </td>
                    <td className="p-3.5 text-muted-foreground">{c.creator?.displayName ?? '—'}</td>
                    <td className="p-3.5 font-mono">{c.durationSec.toFixed(1)}s</td>
                    <td className="p-3.5 font-mono">{c.complianceScore}/100</td>
                    <td className="p-3.5"><Badge variant="outline">{c.archivedAt ? 'Archived' : humanize(c.approvalStatus)}</Badge></td>
                    <td className="p-3.5 text-muted-foreground">{humanize(c.executionStatus)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        </>
        )}
      </div>
    </AppShell>
  );
}
