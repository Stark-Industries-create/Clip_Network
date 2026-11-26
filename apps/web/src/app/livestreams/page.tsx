'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { AppShell } from '@/components/layout/AppShell';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ProfilePhoto, Thumbnail } from '@/components/ui/profile-photo';
import { useAuth } from '@/components/providers/AuthProvider';
import { apiRequest } from '@/lib/saas-types';
import { humanize } from '@/lib/humanize';
import { usePolling } from '@/lib/use-polling';

interface Recording {
  id: string;
  title: string;
  videoUrl: string;
  thumbnailUrl: string | null;
  durationSec: number;
  detectionStatus: string;
  automationError: string | null;
  analysisStartedAt: string | null;
  publishedAt: string;
  creator: { id: string; displayName: string; platform: string; avatarUrl: string | null };
  transcript: { source: string; cueCount: number } | null;
  clips: { id: string; executionStatus: string; approvalStatus: string }[];
}

function length(sec: number) {
  if (!sec || sec <= 0) return null;
  const h = Math.floor(sec / 3600);
  const m = Math.round((sec % 3600) / 60);
  return h ? `${h} h ${m} min` : `${Math.max(1, m)} min`;
}

/** Where one recording is: live, being analyzed, clips rendering, done, or why it was skipped. */
function progress(r: Recording) {
  if (r.detectionStatus === 'LIVE') return { label: 'Live now', tone: 'default' as const, detail: 'Clips are made once the broadcast ends.' };
  if (r.detectionStatus === 'FINALIZING') return { label: 'Finishing up', tone: 'default' as const, detail: 'The platform is preparing the recording.' };
  if (r.detectionStatus === 'DETECTED') {
    return r.analysisStartedAt
      ? { label: 'Finding moments', tone: 'default' as const, detail: 'Listening to the recording and picking the best moments.' }
      : { label: 'Waiting', tone: 'outline' as const, detail: r.automationError ?? 'Queued for analysis.' };
  }
  if (r.detectionStatus === 'PROCESSING') {
    const done = r.clips.filter((c) => c.executionStatus === 'COMPLETED').length;
    return { label: 'Making clips', tone: 'default' as const, detail: `${done} of ${r.clips.length} clips ready.` };
  }
  if (r.detectionStatus === 'CLIPPED') return { label: 'Clipped', tone: 'secondary' as const, detail: `${r.clips.length} ${r.clips.length === 1 ? 'clip' : 'clips'}.` };
  if (r.detectionStatus === 'NEEDS_REVIEW') return { label: 'Needs a look', tone: 'destructive' as const, detail: 'Some clips could not be made.' };
  if (r.detectionStatus === 'SKIPPED') {
    return {
      label: 'Not clipped', tone: 'outline' as const,
      // No reason stored: it was already there when the channel was added, and only new broadcasts are clipped.
      detail: r.automationError ?? 'This was already on the channel when it was added. Only new broadcasts are clipped automatically.',
    };
  }
  return { label: humanize(r.detectionStatus), tone: 'outline' as const, detail: r.automationError ?? '' };
}

/** Clips of a recording that are ready and waiting for someone to approve them. */
const waitingForApproval = (r: Recording) =>
  r.clips.filter((c) => c.executionStatus === 'COMPLETED' && ['AWAITING_APPROVAL', 'NEEDS_REVIEW'].includes(c.approvalStatus)).length;

/**
 * The tagged creators' broadcasts: who is live now, which recordings are being turned into clips (with
 * progress), and recent recordings with their length, transcript and clips.
 */
export default function LivestreamsPage() {
  const { token, notify, permissions } = useAuth();
  const [recordings, setRecordings] = useState<Recording[]>([]);
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [creatorFilter, setCreatorFilter] = useState('ALL');
  const [queueing, setQueueing] = useState<string | null>(null);
  // Queueing a recording is MEMBER work; members can also edit clips.
  const canQueue = permissions.includes('clip.edit');

  async function clipRecording(r: Recording) {
    if (!token || queueing) return;
    setQueueing(r.id);
    const res = await apiRequest(`/api/v1/monitor/videos/${r.id}/clip`, { method: 'POST', token });
    setQueueing(null);
    if (res.ok) {
      notify('Queued. The recording is checked for moments next; clips appear here and in the approval queue.', 'success');
      await load();
    } else {
      notify(typeof res.json.error === 'string' ? res.json.error : 'Could not queue this recording. Try again.', 'error');
    }
  }

  const load = useCallback(async () => {
    if (!token) return;
    const res = await apiRequest<Recording[]>('/api/v1/monitor/videos', { token });
    if (res.ok && res.json.data) {
      setRecordings(res.json.data);
      setState('ready');
    } else {
      setState('error');
    }
  }, [token]);
  useEffect(() => { void load(); }, [load]);

  const creators = useMemo(() => [...new Map(recordings.map((r) => [r.creator.id, r.creator])).values()], [recordings]);
  const groups = useMemo(() => {
    const shown = creatorFilter === 'ALL' ? recordings : recordings.filter((r) => r.creator.id === creatorFilter);
    return {
      live: shown.filter((r) => ['LIVE', 'FINALIZING'].includes(r.detectionStatus)),
      working: shown.filter((r) => r.detectionStatus === 'PROCESSING' || r.detectionStatus === 'DETECTED'),
      recent: shown.filter((r) => !['LIVE', 'FINALIZING', 'PROCESSING', 'DETECTED'].includes(r.detectionStatus)),
    };
  }, [recordings, creatorFilter]);
  const toApprove = useMemo(() => recordings.reduce((sum, r) => sum + waitingForApproval(r), 0), [recordings]);
  usePolling(load, 10_000, groups.live.length + groups.working.length > 0);

  const section = (title: string, items: Recording[], empty: string) => (
    <section className="space-y-2">
      <h2 className="font-display text-sm font-semibold">{title} ({items.length})</h2>
      {items.length === 0 ? <p className="text-xs text-muted-foreground">{empty}</p> : (
        <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {items.map((r) => {
            const status = progress(r);
            const ready = r.clips.filter((c) => c.executionStatus === 'COMPLETED').length;
            return (
              <li key={r.id} className="flex flex-col overflow-hidden rounded-lg border border-border bg-card">
                <div className="relative aspect-video bg-muted">
                  <Thumbnail src={r.thumbnailUrl} className="h-full w-full rounded-none" />
                  <Badge variant={status.tone} className={`absolute left-2 top-2 ${status.tone === 'outline' ? 'border-transparent bg-black/75 text-white' : ''}`}>{status.label}</Badge>
                  {length(r.durationSec) && (
                    <span className="absolute bottom-2 right-2 rounded bg-black/75 px-1.5 py-0.5 font-mono text-[10px] text-white">{length(r.durationSec)}</span>
                  )}
                  {r.clips.length > 0 && (
                    <span className="absolute bottom-2 left-2 rounded bg-black/75 px-1.5 py-0.5 text-[10px] text-white">
                      {ready} of {r.clips.length} clips ready
                    </span>
                  )}
                </div>
                <div className="flex flex-1 flex-col gap-1.5 p-3">
                  <a href={r.videoUrl} target="_blank" rel="noreferrer" className="line-clamp-2 text-sm font-medium hover:text-primary" title={r.title}>{r.title}</a>
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                    <ProfilePhoto src={r.creator.avatarUrl} name={r.creator.displayName} size={16} />
                    <span>{r.creator.displayName}</span>
                    <span>· {humanize(r.creator.platform)}</span>
                    <span>· {new Date(r.publishedAt).toLocaleDateString()}</span>
                    {r.transcript && <span>· {r.transcript.source === 'CAPTIONS' ? 'Platform captions' : 'Our transcript'}</span>}
                  </div>
                  {status.detail && <p className="text-xs text-muted-foreground">{status.detail}</p>}
                  <div className="mt-auto flex flex-wrap items-center gap-2 pt-1">
                    {r.clips.length > 0 && (
                      <Button size="sm" variant="outline" asChild>
                        <Link href={r.clips.length === 1 ? `/clips/${r.clips[0]!.id}` : `/clips?recording=${r.id}`}>
                          {r.clips.length === 1 ? 'Open clip' : `See ${r.clips.length} clips`}
                        </Link>
                      </Button>
                    )}
                    {canQueue && r.detectionStatus === 'SKIPPED' && r.clips.length === 0 && (
                      <Button size="sm" disabled={queueing !== null} onClick={() => void clipRecording(r)}>
                        {queueing === r.id ? 'Queueing…' : 'Clip this recording'}
                      </Button>
                    )}
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );

  return (
    <AppShell title="Livestreams" subtitle="Broadcasts from your creators, and where each recording is on its way to clips." breadcrumb="OPERATIONS / LIVESTREAMS">
      {state === 'loading' && <p role="status" className="text-sm text-muted-foreground">Loading broadcasts…</p>}
      {state === 'error' && (
        <div role="alert" className="mb-4 flex items-center gap-3 text-sm">
          <span>Could not load broadcasts.</span>
          <Button size="sm" variant="outline" onClick={() => void load()}>Retry</Button>
        </div>
      )}
      {state === 'ready' && (
        <div className="space-y-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            {creators.length > 1 ? (
              <select aria-label="Show recordings from" className="h-9 rounded-md border border-border bg-background px-2 text-sm"
                value={creatorFilter} onChange={(e) => setCreatorFilter(e.target.value)}>
                <option value="ALL">All creators</option>
                {creators.map((c) => <option key={c.id} value={c.id}>{c.displayName}</option>)}
              </select>
            ) : <span />}
            {toApprove > 0 && (
              <Button size="sm" asChild><Link href="/approvals">Review {toApprove} {toApprove === 1 ? 'clip' : 'clips'} waiting for approval</Link></Button>
            )}
          </div>
          {section('Live now', groups.live, 'None of your creators is live right now.')}
          {section('Being turned into clips', groups.working, 'Nothing is being processed.')}
          {section('Recent recordings', groups.recent, 'No recordings yet. Add a creator to start watching their channel.')}
        </div>
      )}
    </AppShell>
  );
}
