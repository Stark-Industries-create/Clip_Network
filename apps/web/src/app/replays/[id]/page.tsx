'use client';

import React, { Suspense, useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useParams, useSearchParams } from 'next/navigation';
import { Bell, CheckCircle2, Loader2, Radio, Users } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { AppShell } from '@/components/layout/AppShell';
import { useAuth } from '@/components/providers/AuthProvider';
import { PlatformIcon } from '@/components/ui/profile-photo';
import { ClipPreviewActions, recordClipEvent } from '@/components/clips/ClipPreviewActions';
import { MomentCard, type Embed } from '@/components/clips/MomentCard';
import { clock } from '@/components/ReplayStart';
import { upgradeHref } from '@/lib/upgrade';
import { apiRequest, type ClipJob } from '@/lib/saas-types';
import { RecordingClipGrid } from '@/components/clips/RecordingClipGrid';
import { usePolling } from '@/lib/use-polling';
import { humanize, friendlyError } from '@/lib/humanize';
import { Skeleton, SkeletonLines, SkeletonRegion } from '@/components/ui/skeleton';

/** `GET /api/v1/replays/:id`: one recording, its clips strongest first, and whether its channel is watched. */
interface ReplayStatus {
  video: {
    id: string; title: string; thumbnailUrl: string | null; videoUrl: string; durationSec: number;
    detectionStatus: string; analysisProgress: number | null; automationError: string | null; planHold: string | null;
    detectedAt: string; firstClipReadyAt: string | null; segment: { startSec: number; endSec: number } | null;
    /** Clipped while the broadcast is live, and how far into the stream that has looked (seconds). */
    liveClipping?: boolean; liveCoveredSec?: number;
  };
  creator: { id: string; displayName: string; platform: string; channelUrl: string; watchNewRecordings: boolean };
  clips: {
    id: string; title: string; durationSec: number; executionStatus: string; approvalStatus: string; score: number | null; errorMessage: string | null;
    startSec: number; endSec: number; excerpt: string;
  }[];
  firstReadyClipId: string | null;
  /** Where the original plays in the page (YouTube, Twitch), for "Play the original moment". */
  embed: Embed;
  /** Moments picked from captions before the full analysis, until the clips exist. */
  draftMoments: { startSec: number; endSec: number; transcript: string }[];
}

/**
 * A plan limit holding the recording back until an upgrade or the monthly reset. MORE_MOMENTS (Free's per-recording
 * cap, more moments ready on request) and MORE_REQUESTED (those being made) are not: the person can act on them.
 */
function limitHold(planHold: string | null) {
  return Boolean(planHold && !planHold.startsWith('MORE_'));
}

/** Stream time as 1:40:00 (or 25:00 under an hour). */
function streamTime(seconds: number) {
  const total = Math.max(0, Math.floor(seconds));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return h ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

/** Where the recording is, in one line, while there is no clip to show yet. */
function stage(status: ReplayStatus): { label: string; progress: number; stuck: boolean } {
  const { video, clips } = status;
  // A link import still downloading (POST /api/v1/uploads/from-link): keep checking.
  if (video.detectionStatus === 'SKIPPED' && video.automationError === 'Importing from the link…') {
    return { label: 'Downloading the video from the link', progress: 0.01, stuck: false };
  }
  if (limitHold(video.planHold) || (video.detectionStatus === 'SKIPPED' && video.automationError)) {
    return { label: friendlyError(video.automationError, 'This recording is on hold.'), progress: 0, stuck: true };
  }
  // A broadcast still going out has no replay to clip yet: say so, instead of looking queued and stuck.
  // Clipped while live: clips arrive every 20 minutes or so of stream, and the rest once the stream ends.
  if (video.detectionStatus === 'LIVE' && video.liveClipping) {
    const covered = video.liveCoveredSec ?? 0;
    if (!covered) return { label: 'Clipping live. The first clips arrive about 25 minutes into the stream', progress: 0.02, stuck: false };
    return {
      label: `Clipping live: covered up to ${streamTime(covered)}, ${clips.length} ${clips.length === 1 ? 'clip' : 'clips'}`,
      progress: 0.5, stuck: false,
    };
  }
  if (video.detectionStatus === 'LIVE') {
    return { label: 'Live now. Clipping starts on its own once the broadcast ends', progress: 0.02, stuck: false };
  }
  if (video.detectionStatus === 'FINALIZING') {
    return { label: 'The broadcast ended. Waiting for the platform to finish the replay', progress: 0.02, stuck: false };
  }
  if (video.detectionStatus === 'MOMENTS_READY' && !clips.length) {
    return { label: 'Its best moments are found. Open it under New clip to pick which become clips.', progress: 1, stuck: true };
  }
  if (clips.length) return { label: `Making your strongest clip first (${clips.length} ${clips.length === 1 ? 'moment' : 'moments'} found)`, progress: 0.95, stuck: false };
  if (status.draftMoments.length) return { label: `${status.draftMoments.length} ${status.draftMoments.length === 1 ? 'moment' : 'moments'} found. Checking their exact edges, then making the clips`, progress: Math.max(0.2, (video.analysisProgress ?? 0) * 0.9), stuck: false };
  if (video.analysisProgress != null) return { label: 'Finding the best moments', progress: Math.max(0.03, video.analysisProgress * 0.9), stuck: false };
  if (video.automationError) return { label: friendlyError(video.automationError, 'Hit a problem. Trying again automatically.'), progress: 0.02, stuck: false };
  return { label: 'Starting: the replay is in line', progress: 0.02, stuck: false };
}

function Replay() {
  const { id } = useParams<{ id: string }>();
  const first = useSearchParams().get('first') === '1';
  const { token, notify, workspace } = useAuth();
  const [status, setStatus] = useState<ReplayStatus | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [mediaUrl, setMediaUrl] = useState<string | null>(null);
  const [watching, setWatching] = useState(false);
  const [alerts, setAlerts] = useState<NotificationPermission | 'unsupported'>('unsupported');
  // The ready clip seen on the previous load: undefined before the first load, null while none is ready.
  const seenReady = useRef<string | null | undefined>(undefined);

  useEffect(() => {
    if (typeof Notification !== 'undefined') setAlerts(Notification.permission);
  }, []);

  const load = useCallback(async () => {
    if (!token || !id) return;
    const res = await apiRequest<ReplayStatus>(`/api/v1/replays/${encodeURIComponent(id)}`, { token });
    if (res.ok && res.json.data) {
      setStatus(res.json.data);
      setLoadError(null);
    } else {
      setLoadError(res.status === 404 ? 'This recording no longer exists.' : 'Could not load this recording. Check your connection and try again.');
    }
  }, [token, id]);

  useEffect(() => { void load(); }, [load]);

  // Every clip from this recording with its scores, grades and transcript, for the ranked rows below. The
  // status poll above is light; this list is only fetched again when a clip appears or changes state.
  const [clipJobs, setClipJobs] = useState<ClipJob[] | null>(null);
  const videoId = status?.video.id;
  const clipStates = status?.clips.map((c) => `${c.id}:${c.executionStatus}:${c.approvalStatus}`).join(',') ?? '';
  const loadClipJobs = useCallback(async () => {
    if (!token || !videoId) return;
    const res = await apiRequest<ClipJob[]>('/api/v1/clips', { token });
    if (res.ok && res.json.data) setClipJobs(res.json.data.filter((clip) => clip.sourceVideo?.id === videoId));
  }, [token, videoId]);
  useEffect(() => {
    if (clipStates) void loadClipJobs();
  }, [clipStates, loadClipJobs]);
  const refreshAll = useCallback(async () => { await Promise.all([load(), loadClipJobs()]); }, [load, loadClipJobs]);

  const readyId = status?.firstReadyClipId ?? null;
  const now = status ? stage(status) : null;
  const allDone = Boolean(status && status.clips.length > 0 && status.clips.every((c) => !['QUEUED', 'RUNNING', 'PENDING'].includes(c.executionStatus)));
  // Asked for more clips: the clips already made are done, but new ones are on their way.
  const makingMore = status?.video.planHold === 'MORE_REQUESTED';
  usePolling(load, 4000, Boolean(status) && (!allDone || makingMore) && !now?.stuck);
  const [askingMore, setAskingMore] = useState(false);

  async function makeMore() {
    if (!token || !status || askingMore) return;
    setAskingMore(true);
    const res = await apiRequest(`/api/v1/replays/${encodeURIComponent(status.video.id)}/more`, { method: 'POST', token });
    setAskingMore(false);
    if (res.ok) {
      notify('Making more clips from this recording. They appear here as they are made.', 'success');
      await load();
    } else {
      notify(typeof res.json.error === 'string' ? res.json.error : 'Could not start more clips. Try again.', 'error');
    }
  }

  // The strongest finished clip plays here. When it appears while the page is open in a background tab,
  // the browser says so too (if the person allowed it).
  useEffect(() => {
    if (!status) return;
    if (seenReady.current === null && readyId && typeof Notification !== 'undefined' &&
      Notification.permission === 'granted' && document.visibilityState === 'hidden') {
      new Notification('Your clip is ready', { body: status.clips.find((c) => c.id === readyId)?.title ?? 'Open Clip Network to watch it.' });
    }
    seenReady.current = readyId;
  }, [status, readyId]);

  useEffect(() => {
    if (!token || !readyId) return;
    let cancelled = false;
    void apiRequest<{ signedUrl: string | null }>(`/api/v1/clips/${encodeURIComponent(readyId)}/media-url`, { token }).then((res) => {
      if (!cancelled) setMediaUrl(res.ok ? res.json.data?.signedUrl ?? null : null);
    });
    return () => { cancelled = true; };
  }, [token, readyId]);

  async function askForAlerts() {
    if (typeof Notification === 'undefined') return;
    setAlerts(await Notification.requestPermission());
  }

  async function watchChannel() {
    if (!token || !status || watching) return;
    setWatching(true);
    const res = await apiRequest(`/api/v1/creators/${encodeURIComponent(status.creator.id)}/watch`, { method: 'POST', token, body: { enabled: true } });
    setWatching(false);
    if (res.ok) {
      notify(`Watching ${status.creator.displayName}. You get one alert when the next stream's clips are ready.`, 'success');
      await load();
    } else {
      notify(typeof res.json.error === 'string' ? res.json.error : 'Could not turn this on. Try again.', 'error');
    }
  }

  const ready = status?.clips.find((c) => c.id === readyId) ?? null;
  return (
    <AppShell
      title={status?.video.title ?? 'Recording'}
      subtitle={status ? `${status.creator.platform === 'UPLOAD' ? 'Uploaded video' : `${status.creator.displayName} · ${humanize(status.creator.platform)}`}${status.video.segment ? ` · ${clock(status.video.segment.startSec)} to ${clock(status.video.segment.endSec)}` : ''}` : undefined}
      breadcrumb={[{ label: 'Projects', href: '/sources' }]}
    >
      {loadError && (
        <div role="alert" className="mb-4 flex items-center gap-3 text-sm">
          <span>{loadError}</span>
          <Button size="sm" variant="outline" onClick={() => void load()}>Retry</Button>
        </div>
      )}
      {!status ? !loadError && (
        <SkeletonRegion label="Loading the replay" className="grid gap-6 lg:grid-cols-12">
          <div className="space-y-4 lg:col-span-7">
            <Skeleton className="h-36 w-full rounded-xl" />
            <Skeleton className="mx-auto aspect-[9/16] w-full max-w-xs rounded-xl" />
          </div>
          <div className="space-y-4 lg:col-span-5"><Skeleton className="h-28 w-full rounded-xl" /><SkeletonLines lines={5} /></div>
        </SkeletonRegion>
      ) : (
        <div className="grid gap-6 lg:grid-cols-12">
          <div className="space-y-4 lg:col-span-7">
            {!ready ? (
              <section aria-live="polite" className="space-y-4 rounded-lg border border-border bg-card p-6">
                <div className="flex items-center gap-3">
                  {!now?.stuck && <Loader2 className="h-4 w-4 animate-spin text-primary" aria-hidden="true" />}
                  <h2 className="font-display text-base font-semibold">{now?.stuck ? 'This recording is waiting' : 'Making your first clip'}</h2>
                </div>
                {!now?.stuck && (
                  <div className="h-2 w-full overflow-hidden rounded bg-muted" role="progressbar" aria-label="Progress"
                    aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round((now?.progress ?? 0) * 100)}>
                    <div className="h-full bg-primary transition-[width] duration-700" style={{ width: `${Math.round((now?.progress ?? 0) * 100)}%` }} />
                  </div>
                )}
                <p className={now?.stuck ? 'text-sm text-warning' : 'text-sm text-muted-foreground'}>{now?.label}</p>
                {limitHold(status.video.planHold) && <Button size="sm" asChild><Link href={upgradeHref(workspace?.planTier)}>Upgrade</Link></Button>}
                {!now?.stuck && (
                  <div className="flex flex-wrap items-center gap-3 border-t border-border pt-4 text-xs text-muted-foreground">
                    <span>You can leave this page. Your alert links straight to the clip.</span>
                    {alerts === 'default' && (
                      <Button size="sm" variant="outline" onClick={() => void askForAlerts()}><Bell className="mr-1.5 h-3.5 w-3.5" /> Also tell me in this browser</Button>
                    )}
                  </div>
                )}
              </section>
            ) : (
              <section className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="font-display text-base font-semibold">{first ? 'Your first clip is ready' : 'The strongest clip'}</h2>
                  <Link href={`/clips/${ready.id}`} className="text-xs text-primary hover:underline">Open the clip page</Link>
                </div>
                {mediaUrl ? (
                  <video key={ready.id} className="mx-auto block w-full rounded-lg bg-black" style={{ aspectRatio: '9 / 16', maxHeight: '70vh', maxWidth: 'min(100%, 39vh)' }}
                    controls playsInline src={mediaUrl} onPlay={() => recordClipEvent(token, ready.id, 'PLAYED')} />
                ) : (
                  <p className="rounded-lg border border-dashed border-border p-8 text-center text-xs text-muted-foreground">
                    The video file is being stored. It plays here in a moment.
                  </p>
                )}
                <p className="text-center text-sm font-medium">{ready.title}</p>
                <ClipPreviewActions clipId={ready.id} className="justify-center" />
                {limitHold(status.video.planHold) && (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-warning/40 bg-warning/5 p-3 text-xs">
                    <span className="text-warning">{friendlyError(status.video.automationError, 'More moments from this recording wait for room in your plan.')}</span>
                    <Button size="sm" asChild><Link href={upgradeHref(workspace?.planTier)}>Upgrade</Link></Button>
                  </div>
                )}
              </section>
            )}
            {/* Free clips the best few moments on its own; the rest are one click away (and count as clips when made). */}
            {status.video.planHold === 'MORE_MOMENTS' && (
              <section aria-label="More moments" className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-card p-4">
                <div className="min-w-0 space-y-0.5">
                  <p className="text-sm font-medium">{status.video.automationError ?? 'More moments found in this recording.'}</p>
                  <p className="text-xs text-muted-foreground">
                    We made the strongest {status.clips.length === 1 ? 'one' : status.clips.length} first. Each extra clip counts toward your monthly clips{workspace ? ` (${Math.max(0, workspace.monthlyClipLimit - workspace.clipsUsedThisPeriod)} left)` : ''}.
                  </p>
                </div>
                <Button size="sm" onClick={() => void makeMore()} disabled={askingMore}>
                  {askingMore && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin motion-reduce:animate-none" aria-hidden="true" />}
                  Make more clips
                </Button>
              </section>
            )}
            {makingMore && (
              <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
                <Loader2 className="h-4 w-4 animate-spin text-primary motion-reduce:animate-none" aria-hidden="true" /> Making more clips from this recording…
              </p>
            )}
            {/* The moments found so far, playable from the original right away, while their clips are made. */}
            {(() => {
              const waiting = status.clips.filter((clip) => clip.executionStatus !== 'COMPLETED' && clip.executionStatus !== 'FAILED');
              const moments = status.clips.length
                ? waiting.map((clip) => ({ key: clip.id, startSec: clip.startSec, endSec: clip.endSec, words: clip.excerpt || clip.title,
                  status: clip.executionStatus === 'RUNNING' ? 'Making the clip…' : 'Clip next' }))
                : status.draftMoments.map((moment, index) => ({ key: `draft-${index}`, startSec: moment.startSec, endSec: moment.endSec,
                  words: moment.transcript, status: 'Found in the captions' }));
              if (!moments.length) return null;
              return (
                <section aria-labelledby="moments-title" className="space-y-2">
                  <h2 id="moments-title" className="font-display text-sm font-semibold">
                    {ready ? 'Still being made' : 'Moments found so far'}
                  </h2>
                  {!status.clips.length && (
                    <p className="text-xs text-muted-foreground">Picked from what is said. Exact edges and the vertical clips come next.</p>
                  )}
                  <div className="grid gap-2 sm:grid-cols-2">
                    {moments.map((moment, index) => (
                      <MomentCard key={moment.key} startSec={moment.startSec} endSec={moment.endSec} words={moment.words} status={moment.status}
                        embed={status.embed} videoUrl={status.video.videoUrl} strongest={!ready && index === 0} />
                    ))}
                  </div>
                </section>
              );
            })()}
          </div>

          <aside className="space-y-4 lg:col-span-5">
            {ready && !status.creator.watchNewRecordings && status.creator.platform !== 'UPLOAD' && (
              <section className="space-y-3 rounded-lg border border-primary/40 bg-primary/5 p-5">
                <h2 className="flex items-center gap-2 font-display text-sm font-semibold"><Radio className="h-4 w-4 text-primary" aria-hidden="true" /> Clip the next stream too?</h2>
                <p className="text-xs text-muted-foreground">
                  When {status.creator.displayName} finishes the next broadcast, it is clipped the same way and you get one alert with its clips.
                </p>
                <p className="flex items-center gap-1.5 text-xs">
                  <PlatformIcon platform={status.creator.platform} className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">{status.creator.channelUrl.replace(/^https:\/\/(www\.)?/, '')}</span>
                </p>
                <Button size="sm" onClick={() => void watchChannel()} disabled={watching}>
                  {watching ? 'Turning on…' : 'Auto-clip my next stream'}
                </Button>
              </section>
            )}
            {status.creator.watchNewRecordings && (
              <p className="flex items-start gap-2 rounded-lg border border-border bg-card p-4 text-xs text-muted-foreground">
                <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-success" aria-hidden="true" />
                <span>{status.creator.displayName}&apos;s new broadcasts are clipped automatically, with one alert per recording.</span>
              </p>
            )}

            {status.clips.length > 0 && (
              <section className="rounded-lg border border-border bg-card">
                <h2 className="border-b border-border px-4 py-3 font-display text-sm font-semibold">Clips from this recording ({status.clips.length})</h2>
                <ul className="divide-y divide-border">
                  {status.clips.map((clip, index) => (
                    <li key={clip.id} className="flex items-center justify-between gap-3 px-4 py-2.5 text-xs">
                      <Link href={`/clips/${clip.id}`} className="min-w-0 truncate hover:underline">
                        {index === 0 && <span className="mr-1.5 text-primary">Strongest</span>}{clip.title}
                      </Link>
                      <Badge variant={clip.executionStatus === 'COMPLETED' ? 'success' : 'outline'}>
                        {clip.executionStatus === 'COMPLETED' ? `${Math.round(clip.durationSec)}s` : clip.executionStatus === 'FAILED' ? 'Failed' : 'Making…'}
                      </Badge>
                    </li>
                  ))}
                </ul>
              </section>
            )}

            {ready && (
              <p className="flex items-center gap-2 text-xs text-muted-foreground">
                <Users className="h-3.5 w-3.5" aria-hidden="true" /> Someone else posts for you?
                <Link href="/settings/team" className="text-primary hover:underline">Invite a teammate</Link>
              </p>
            )}
          </aside>

          {status.clips.length > 0 && (
            <section aria-labelledby="ranked-title" className="space-y-4 lg:col-span-12">
              <div className="space-y-1">
                <h2 id="ranked-title" className="font-display text-lg font-semibold">Every clip, ranked</h2>
                <p className="text-xs text-muted-foreground">Scored on the hook, how well it stands alone, what viewers get from it and how well it fits what is trending.</p>
              </div>
              <RecordingClipGrid clips={clipJobs ?? []} onChanged={refreshAll} loading={clipJobs === null} expected={Math.min(status.clips.length, 3)}
                summary={status.video.title} />
            </section>
          )}
        </div>
      )}
    </AppShell>
  );
}

/** useSearchParams needs a Suspense boundary so the page can be built ahead of time. */
export default function ReplayPage() {
  return <Suspense><Replay /></Suspense>;
}
