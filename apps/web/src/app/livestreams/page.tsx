'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { CheckCircle2, Plus, Radio } from 'lucide-react';
import { EmptyState } from '@/components/ui/empty-state';
import { AppShell } from '@/components/layout/AppShell';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ProfilePhoto, Thumbnail } from '@/components/ui/profile-photo';
import { useAuth } from '@/components/providers/AuthProvider';
import { apiRequest } from '@/lib/saas-types';
import { ClipRecordingConfirm } from '@/components/clips/ClipRecordingConfirm';
import { humanize, friendlyError } from '@/lib/humanize';
import { usePolling } from '@/lib/use-polling';
import { Select } from '@/components/ui/select';
import { Skeleton, SkeletonRegion } from '@/components/ui/skeleton';
import { PageStack, Section } from '@/components/ui/section';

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
  /** Clipped while the broadcast is still live, and how far into the stream that has reached (seconds). */
  liveClipping?: boolean;
  liveCoveredSec?: number;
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
  if (r.detectionStatus === 'LIVE' && r.liveClipping) {
    const covered = r.liveCoveredSec ?? 0;
    const made = r.clips.length;
    return {
      label: 'Clipping live', tone: 'default' as const,
      detail: covered
        ? `Covered up to ${length(covered) ?? 'the start'} of the stream, ${made} ${made === 1 ? 'clip' : 'clips'} so far.`
        : 'The first clips arrive about 25 minutes into the stream.',
    };
  }
  if (r.detectionStatus === 'LIVE') return { label: 'Live now', tone: 'default' as const, detail: 'Clips are made once the broadcast ends.' };
  if (r.detectionStatus === 'FINALIZING') return { label: 'Finishing up', tone: 'default' as const, detail: 'The platform is preparing the recording.' };
  if (r.detectionStatus === 'DETECTED') {
    return r.analysisStartedAt
      ? { label: 'Finding moments', tone: 'default' as const, detail: 'Listening to the recording and picking the best moments.' }
      : { label: 'Waiting', tone: 'outline' as const, detail: friendlyError(r.automationError, 'Waiting its turn to be checked for moments.') };
  }
  if (r.detectionStatus === 'PROCESSING') {
    const done = r.clips.filter((c) => c.executionStatus === 'COMPLETED').length;
    return { label: 'Making clips', tone: 'default' as const, detail: `${done} of ${r.clips.length} clips ready.` };
  }
  if (r.detectionStatus === 'MOMENTS_READY') {
    return { label: 'Moments ready', tone: 'default' as const, detail: 'Its best moments are found. Open it under New clip to pick which become clips.' };
  }
  if (r.detectionStatus === 'CLIPPED') return { label: 'Clipped', tone: 'secondary' as const, detail: `${r.clips.length} ${r.clips.length === 1 ? 'clip' : 'clips'}.` };
  if (r.detectionStatus === 'NEEDS_REVIEW') return { label: 'Needs a look', tone: 'destructive' as const, detail: 'Some clips could not be made.' };
  if (r.detectionStatus === 'SKIPPED') {
    return {
      label: 'Not clipped', tone: 'outline' as const,
      // No reason stored: it was already there when the channel was added, and only new broadcasts are clipped.
      detail: friendlyError(r.automationError, 'This was already on the channel when it was added. Only new broadcasts are clipped automatically.'),
    };
  }
  return { label: humanize(r.detectionStatus), tone: 'outline' as const, detail: friendlyError(r.automationError, '') };
}

/** Clips of a recording that are ready and waiting for someone to approve them. */
const waitingForApproval = (r: Recording) =>
  r.clips.filter((c) => c.executionStatus === 'COMPLETED' && ['AWAITING_APPROVAL', 'NEEDS_REVIEW'].includes(c.approvalStatus)).length;

/**
 * The tagged creators' broadcasts: who is live now, which recordings are being turned into clips (with
 * progress), and recent recordings with their length, transcript and clips.
 */
export default function LivestreamsPage() {
  const { token, permissions } = useAuth();
  const [recordings, setRecordings] = useState<Recording[]>([]);
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [creatorFilter, setCreatorFilter] = useState('ALL');
  // The recording whose "Clip this recording" panel is open (what it uses from the plan, then confirm).
  const [confirming, setConfirming] = useState<string | null>(null);
  // Queueing a recording is MEMBER work; members can also edit clips.
  const canQueue = permissions.includes('clip.edit');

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

  const section = (title: string, items: Recording[], description?: string) => (
    <Section as="h3" title={title} count={items.length} description={description}>
      <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
        {items.map((r) => {
          const status = progress(r);
          const ready = r.clips.filter((c) => c.executionStatus === 'COMPLETED').length;
          const waiting = waitingForApproval(r);
          return (
            <li key={r.id} className="flex flex-col overflow-hidden rounded-xl border border-border surface">
              <div className="relative aspect-video bg-muted">
                <Thumbnail src={r.thumbnailUrl} className="h-full w-full rounded-none" />
                <Badge variant={status.tone} className={`absolute left-2 top-2 ${status.tone === 'outline' ? 'border-transparent bg-black/75 text-white' : ''}`}>{status.label}</Badge>
                {length(r.durationSec) && (
                  <span className="absolute bottom-2 right-2 rounded-md bg-black/75 px-1.5 py-0.5 font-mono text-xs text-white">{length(r.durationSec)}</span>
                )}
                {r.clips.length > 0 && (
                  <span className="absolute bottom-2 left-2 rounded-md bg-black/75 px-1.5 py-0.5 text-xs text-white">
                    {ready} of {r.clips.length} clips ready
                  </span>
                )}
              </div>
              <div className="flex flex-1 flex-col gap-1.5 p-3">
                <a href={r.videoUrl} target="_blank" rel="noreferrer" className="line-clamp-2 rounded text-sm font-medium hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" title={r.title}>{r.title}</a>
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                  <ProfilePhoto src={r.creator.avatarUrl} name={r.creator.displayName} size={16} />
                  <span>{r.creator.displayName}</span>
                  <span>· {humanize(r.creator.platform)}</span>
                  <span>· {new Date(r.publishedAt).toLocaleDateString()}</span>
                  {r.transcript && <span>· {r.transcript.source === 'CAPTIONS' ? 'Platform captions' : 'Transcribed by us'}</span>}
                </div>
                {status.detail && <p className={`text-xs ${r.detectionStatus === 'NEEDS_REVIEW' ? 'text-destructive' : 'text-muted-foreground'}`}>{status.detail}</p>}
                <div className="mt-auto flex flex-wrap items-center gap-2 pt-1">
                  {waiting > 0 ? (
                    <Button size="sm" asChild>
                      <Link href="/approvals">Review {waiting} {waiting === 1 ? 'clip' : 'clips'}</Link>
                    </Button>
                  ) : null}
                  {r.clips.length > 0 && (
                    <Button size="sm" variant="outline" asChild>
                      <Link href={r.clips.length === 1 ? `/clips/${r.clips[0]!.id}` : `/clips?recording=${r.id}`}>
                        {r.clips.length === 1 ? 'Open clip' : `See ${r.clips.length} clips`}
                      </Link>
                    </Button>
                  )}
                  {canQueue && r.detectionStatus === 'SKIPPED' && r.clips.length === 0 && confirming !== r.id && (
                    <Button size="sm" variant="outline" onClick={() => setConfirming(r.id)}>Clip this recording</Button>
                  )}
                </div>
                {confirming === r.id && (
                  <ClipRecordingConfirm videoId={r.id} creatorId={r.creator.id}
                    // A ruled part of the card, not a second box inside it.
                    className="rounded-none border-x-0 border-b-0 bg-transparent px-0 pb-0"
                    onCancel={() => setConfirming(null)}
                    onDone={async () => { setConfirming(null); await load(); }} />
                )}
              </div>
            </li>
          );
        })}
      </ul>
    </Section>
  );

  const nothingShown = groups.live.length + groups.working.length + groups.recent.length === 0;

  return (
    <AppShell
      title="Livestreams"
      subtitle="Your creators' broadcasts and where each recording is on its way to clips."
      actions={toApprove > 0 ? (
        <Button asChild>
          <Link href="/approvals">
            <CheckCircle2 className="mr-1.5 h-4 w-4" aria-hidden="true" /> Review {toApprove} {toApprove === 1 ? 'clip' : 'clips'}
          </Link>
        </Button>
      ) : (
        <Button asChild>
          <Link href="/creators"><Plus className="mr-1.5 h-4 w-4" aria-hidden="true" /> Add creator</Link>
        </Button>
      )}
    >
      <PageStack>
        <Section
          title="Broadcasts"
          count={state === 'ready' && recordings.length > 0 ? groups.live.length + groups.working.length + groups.recent.length : undefined}
          description={state === 'ready' && recordings.length > 0 ? (
            <span role="status" className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <span className="inline-flex items-center gap-1.5">
                <span className={`h-1.5 w-1.5 rounded-full ${groups.live.length ? 'bg-destructive' : 'bg-muted-foreground/40'}`} aria-hidden="true" />
                {groups.live.length ? `${groups.live.length} live now` : 'No one is live right now'}
              </span>
              <span aria-hidden="true">·</span>
              <span>{groups.working.length ? `${groups.working.length} being turned into clips` : 'Nothing being clipped'}</span>
            </span>
          ) : undefined}
          action={state === 'ready' && creators.length > 1 ? (
            <Select aria-label="Show recordings from" className="h-9 rounded-md border border-border bg-background px-2 text-sm"
              value={creatorFilter} onChange={(e) => setCreatorFilter(e.target.value)}>
              <option value="ALL">All creators</option>
              {creators.map((c) => <option key={c.id} value={c.id}>{c.displayName}</option>)}
            </Select>
          ) : undefined}
        >
          {state === 'loading' && (
            <SkeletonRegion label="Loading broadcasts">
              <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
                {Array.from({ length: 4 }, (_, i) => (
                  <li key={i} className="overflow-hidden rounded-xl border border-border surface">
                    <Skeleton className="aspect-video w-full rounded-none" />
                    <div className="space-y-2 p-3"><Skeleton className="h-4 w-3/4" /><Skeleton className="h-3 w-1/2" /></div>
                  </li>
                ))}
              </ul>
            </SkeletonRegion>
          )}
          {state === 'error' && (
            <div role="alert" className="flex items-center gap-3 text-sm">
              <span>Could not load broadcasts.</span>
              <Button size="sm" variant="outline" onClick={() => void load()}>Retry</Button>
            </div>
          )}
          {state === 'ready' && recordings.length === 0 && (
            <EmptyState
              icon={Radio}
              title="No broadcasts yet"
              description="Add a creator and we watch their channel. New broadcasts show here and turn into clips when they end."
              action={{ label: 'Add creator', icon: Plus, href: '/creators' }}
              secondary={{ label: 'Clip a video link', href: '/clips/new' }}
            />
          )}
          {state === 'ready' && recordings.length > 0 && (
            <div className="space-y-8">
              {groups.live.length > 0 && section('Live now', groups.live)}
              {groups.working.length > 0 && section('Being turned into clips', groups.working)}
              {groups.recent.length > 0 && section('Recent recordings', groups.recent)}
              {nothingShown && (
                <EmptyState
                  compact
                  icon={Radio}
                  title="Nothing from this creator yet"
                  description="Their new broadcasts show here once we find them."
                  action={{ label: 'Show all creators', onClick: () => setCreatorFilter('ALL') }}
                />
              )}
            </div>
          )}
        </Section>
      </PageStack>
    </AppShell>
  );
}
