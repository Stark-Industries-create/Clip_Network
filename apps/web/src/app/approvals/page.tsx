'use client';

import React, { Suspense, useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { CalendarDays, CheckCircle2, Inbox, PartyPopper, PlayCircle, Plus, Radio, XCircle } from 'lucide-react';
import { EmptyState } from '@/components/ui/empty-state';
import { Button } from '@/components/ui/button';
import { AutopilotButton } from '@/components/AutopilotButton';
import { AppShell } from '@/components/layout/AppShell';
import { useAuth } from '@/components/providers/AuthProvider';
import { approvalToast } from '@/lib/approval-toast';
import { apiRequest, type ClipJob } from '@/lib/saas-types';
import { PipelineList } from '@/components/PipelineStatus';
import { ReviewCard, type ClipDestinations } from '@/components/clips/ReviewCard';
import { Skeleton, SkeletonRegion } from '@/components/ui/skeleton';

interface Speed {
  firstClipMinutes: number | null; firstClipCount: number;
  approveMinutes: number | null; approveCount: number;
  postMinutes: number | null; postCount: number;
}

/** Minutes as the largest unit that reads well: 40 min, 3.5 h, 2 days. */
function duration(minutes: number) {
  if (minutes < 1) return 'under a minute';
  if (minutes < 90) return `${Math.round(minutes)} min`;
  if (minutes < 48 * 60) return `${Math.round(minutes / 6) / 10} h`;
  return `${Math.round(minutes / 144) / 10} days`;
}

// useSearchParams needs a Suspense boundary for the static build.
export default function ApprovalsQueuePage() {
  return <Suspense fallback={null}><ApprovalsQueue /></Suspense>;
}

function ApprovalsQueue() {
  const { token, notify, permissions } = useAuth();
  const canReview = permissions.includes('clip.review');
  const canEdit = permissions.includes('clip.edit');
  // `?recording=<id>` (from "Review" on a recording still being clipped) shows only that recording's clips.
  const recording = useSearchParams().get('recording');
  const [destinations, setDestinations] = useState<Record<string, ClipDestinations>>({});
  const [speed, setSpeed] = useState<Speed | null>(null);
  const [clips, setClips] = useState<ClipJob[]>([]);
  // Whether the workspace has made any clip yet: "All caught up" only means something once it has.
  const [anyClips, setAnyClips] = useState(true);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [bulkBusy, setBulkBusy] = useState(false);
  const [confirmBulkReject, setConfirmBulkReject] = useState(false);
  const [loadState, setLoadState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [deciding, setDeciding] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!token) return;
    const res = await apiRequest<ClipJob[]>('/api/v1/clips', { token });
    if (res.ok && res.json.data) {
      // Flagged clips (a quality issue such as a cut-off sentence) also wait for a person.
      const waiting = res.json.data.filter((c) => c.executionStatus === 'COMPLETED' && ['AWAITING_APPROVAL', 'NEEDS_REVIEW'].includes(c.approvalStatus)
        && (!recording || c.sourceVideo?.id === recording));
      setClips(waiting);
      setAnyClips(res.json.data.length > 0);
      // Where each clip can post, checked the way the publishing step will (50 at a time).
      const found: Record<string, ClipDestinations> = {};
      for (let i = 0; i < waiting.length; i += 50) {
        const ids = waiting.slice(i, i + 50).map((c) => c.id).join(',');
        const where = await apiRequest<ClipDestinations[]>(`/api/v1/clips/destinations?ids=${ids}`, { token });
        for (const row of where.ok && where.json.data ? where.json.data : []) found[row.clipId] = row;
      }
      setDestinations(found);
      // Keep only selections that are still waiting.
      setSelected((prev) => new Set([...prev].filter((id) => waiting.some((c) => c.id === id))));
    }
    setLoadState(res.ok && res.json.data ? 'ready' : 'error');
  }, [token, recording]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!token) return;
    void apiRequest<Speed>('/api/v1/pipeline/speed', { token }).then((res) => setSpeed(res.ok ? res.json.data ?? null : null));
  }, [token]);

  async function decide(id: string, decision: 'APPROVED' | 'REJECTED') {
    if (!token || deciding) return;
    setDeciding(id);
    const res = await apiRequest<{ publishedPosts?: unknown[]; tiktokInboxPosts?: unknown[] }>(`/api/v1/clips/${id}/decision`, {
      method: 'POST',
      token,
      body: { decision },
    });
    if (res.ok) {
      notify(decision === 'REJECTED' ? 'Clip rejected.'
        : approvalToast(res.json.data?.publishedPosts?.length ?? 0, res.json.data?.tiktokInboxPosts?.length ?? 0), 'success');
    } else {
      // e.g. someone else already decided on this clip; reload so the list matches reality.
      notify(typeof res.json.error === 'string' ? res.json.error : 'Could not save your decision. Try again.', 'error');
    }
    await load();
    setDeciding(null);
  }

  async function decideSelected(action: 'APPROVE' | 'REJECT') {
    if (!token || bulkBusy || selected.size === 0) return;
    setBulkBusy(true);
    const res = await apiRequest<{ succeeded: number; failed: number; results: { clipId: string; ok: boolean; error?: string }[] }>(
      '/api/v1/clips/bulk', { method: 'POST', token, body: { action, clipIds: [...selected] } },
    );
    setBulkBusy(false);
    setConfirmBulkReject(false);
    if (!res.ok || !res.json.data) {
      notify(typeof res.json.error === 'string' ? res.json.error : 'Could not save your decisions. Try again.', 'error');
      return;
    }
    const { succeeded, failed, results } = res.json.data;
    const verb = action === 'APPROVE' ? 'Approved' : 'Rejected';
    if (failed === 0) {
      notify(`${verb} ${succeeded} ${succeeded === 1 ? 'clip' : 'clips'}.`, 'success');
    } else {
      const firstError = results.find((r) => !r.ok)?.error ?? 'Some clips could not be decided.';
      notify(`${verb} ${succeeded}. ${failed} not changed: ${firstError}`, 'error');
    }
    setSelected(new Set());
    await load();
  }

  const selectable = clips.filter((c) => c.compliancePassed);
  const allSelected = selectable.length > 0 && selectable.every((c) => selected.has(c.id));
  const toggle = (id: string) => setSelected((prev) => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });

  /** Bring the first waiting clip into view and move focus to it, so the reviewer can start straight away. */
  const reviewNext = () => {
    const first = clips[0];
    if (!first) return;
    const el = document.getElementById(`review-${first.id}`);
    if (!el) return;
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    el.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'center' });
    el.focus({ preventScroll: true });
  };
  const waiting = loadState === 'ready' ? clips.length : null;

  return (
    <AppShell
      title="Approval queue"
      subtitle={waiting ? `${waiting} ${waiting === 1 ? 'clip is' : 'clips are'} waiting for you.` : 'Check each clip before it posts.'}
      breadcrumb="OPERATIONS / APPROVAL QUEUE"
      actions={
        <>
          <AutopilotButton />
          {canReview && clips.length > 0 && (
            <Button size="sm" onClick={reviewNext}>
              <PlayCircle className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" /> Review next
            </Button>
          )}
        </>
      }
    >
      {recording && (
        <p className="mb-4 flex flex-wrap items-center gap-2 text-sm">
          <span>Showing clips from one recording{clips[0]?.sourceVideo ? `: ${clips[0].sourceVideo.title}` : ''}.</span>
          <Link href="/approvals" className="text-primary hover:underline">Show all</Link>
        </p>
      )}
      {loadState === 'error' && (
        <div role="alert" className="mb-4 flex items-center gap-3 text-sm">
          <span>Could not load clips waiting for approval.</span>
          <Button size="sm" variant="outline" onClick={() => void load()}>Retry</Button>
        </div>
      )}
      {clips.length === 0 ? loadState === 'loading' ? (
        <SkeletonRegion label="Loading clips waiting for approval" className="space-y-3">
          {Array.from({ length: 3 }, (_, i) => (
            <div key={i} className="flex items-center gap-4 rounded-xl border border-border bg-card p-4">
              <Skeleton className="h-20 w-12 shrink-0 rounded-md" />
              <div className="flex-1 space-y-2"><Skeleton className="h-4 w-1/2" /><Skeleton className="h-3 w-1/3" /></div>
              <Skeleton className="hidden h-8 w-24 sm:block" />
            </div>
          ))}
        </SkeletonRegion>
      ) : loadState === 'ready' && (anyClips ? (
        <EmptyState
          icon={PartyPopper}
          title="All caught up"
          description="No clips are waiting for you. Approved clips post on their schedule."
          action={{ label: 'Open calendar', href: '/calendar', icon: CalendarDays }}
          secondary={{ label: 'New clip', href: '/clips/new', icon: Plus }}
        />
      ) : (
        <EmptyState
          icon={Inbox}
          title="No clips yet"
          description="Clips land here as soon as the first ones from your creators' broadcasts are made."
          action={{ label: 'See broadcasts', href: '/livestreams', icon: Radio }}
          secondary={{ label: 'New clip', href: '/clips/new', icon: Plus }}
        />
      )) : (
        <div className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-card/60">
          {canReview && (
            <div className="flex flex-wrap items-center gap-3 p-3 text-xs">
              <label className="flex items-center gap-2">
                <input type="checkbox" checked={allSelected} disabled={bulkBusy || selectable.length === 0}
                  onChange={() => setSelected(allSelected ? new Set() : new Set(selectable.map((c) => c.id)))} />
                Select all that pass their checks ({selectable.length})
              </label>
              {selected.size > 0 && (
                <div className="ml-auto flex items-center gap-2">
                  <span className="text-muted-foreground">{selected.size} selected</span>
                  <Button size="sm" disabled={bulkBusy} onClick={() => void decideSelected('APPROVE')}>
                    <CheckCircle2 className="mr-1 h-3.5 w-3.5" /> Approve selected
                  </Button>
                  {!confirmBulkReject ? (
                    <Button size="sm" variant="outline" disabled={bulkBusy} onClick={() => setConfirmBulkReject(true)}>
                      <XCircle className="mr-1 h-3.5 w-3.5" /> Reject selected
                    </Button>
                  ) : (
                    <Button size="sm" variant="destructive" disabled={bulkBusy} onClick={() => void decideSelected('REJECT')}>
                      Confirm reject {selected.size}
                    </Button>
                  )}
                </div>
              )}
            </div>
          )}
          {clips.map((c) => (
            // Focus target for "Review next".
            <div key={c.id} id={`review-${c.id}`} tabIndex={-1} className="scroll-mt-24 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
              <ReviewCard clip={c} token={token} where={destinations[c.id]} canReview={canReview} canEdit={canEdit}
                selected={selected.has(c.id)} onSelect={() => toggle(c.id)} busy={deciding !== null || bulkBusy}
                onDecide={(decision) => void decide(c.id, decision)} />
            </div>
          ))}
        </div>
      )}
      {/* Clips still being made: below the queue so the work to review comes first. */}
      <PipelineList className="mt-6" reviewLinks hideHint />
      {speed && (speed.firstClipCount > 0 || speed.approveCount > 0) && (
        <p className="mt-4 text-xs text-muted-foreground">
          Last 30 days, typical times:
          {speed.firstClipMinutes !== null && <> first clip {duration(speed.firstClipMinutes)} after a recording is found ({speed.firstClipCount})</>}
          {speed.approveMinutes !== null && <> · approved {duration(speed.approveMinutes)} after it is ready ({speed.approveCount})</>}
          {speed.postMinutes !== null && <> · first post live {duration(speed.postMinutes)} after approval ({speed.postCount})</>}
          .
        </p>
      )}
    </AppShell>
  );
}
