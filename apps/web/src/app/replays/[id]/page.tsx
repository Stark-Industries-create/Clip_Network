'use client';

import React, { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import { ChevronDown, Download, ExternalLink, Loader2, Search } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { VerifyEmailNudge } from '@/components/VerifyEmailNudge';
import { AppShell } from '@/components/layout/AppShell';
import { useAuth } from '@/components/providers/AuthProvider';
import { Thumbnail } from '@/components/ui/profile-photo';
import { recordClipEvent } from '@/components/clips/ClipPreviewActions';
import { findMoments, searchWords } from '@/components/clips/clip-search';
import { PostClipDialog } from '@/components/clips/PostClipDialog';
import { useClipActions } from '@/components/clips/useClipActions';
import { ClipRows } from '@/components/clips/video/ClipRows';
import { DoneList } from '@/components/clips/video/DoneList';
import { FirstClipWait } from '@/components/clips/video/FirstClipWait';
import { ClipActions } from '@/components/clips/video/NowPlaying';
import { QueueList } from '@/components/clips/video/QueueList';
import { ReplayOffers } from '@/components/clips/video/ReplayOffers';
import { AskForClips, type ClipKind } from '@/components/clips/video/AskForClips';
import { ChapterList } from '@/components/clips/video/ChapterList';
import { bringIntoView, useClipUrl, useQueueActions } from '@/components/clips/video/useVideoPlayer';
import { clock } from '@/components/ReplayStart';
import { approvalToast } from '@/lib/approval-toast';
import { clipWatched } from '@/lib/first-clip-offer';
import { justStarted } from '@/lib/just-started';
import { recordingHref } from '@/lib/recording-link';
import { apiRequest, type ClipListItem } from '@/lib/saas-types';
import { usePolling } from '@/lib/use-polling';
import { upgradeHref } from '@/lib/upgrade';
import { humanize } from '@/lib/humanize';
import {
  approvedAhead, barHasMain, belongsOnVideoPage, clipArrived, forYou, moreComing, offersOf, originalSrc, over, stillUploading, waitFor, type Offer, type ReplayStatus,
} from '@/lib/replay-page';
import { beingMade, flowState, queueOf, unsettled, type VideoClip } from '@/lib/video-flow';
import { Skeleton, SkeletonLines, SkeletonRegion } from '@/components/ui/skeleton';
import { Section } from '@/components/ui/section';
import { LoadError } from '@/components/ui/alert';
import { VideoPlayer } from '@/components/ui/video-player';

/** A post due this soon is watched closely, so the page shows it going out. */
const SOON_MS = 120_000;
/** More clips than this and the list gets a search. */
const SEARCH_FROM = 8;
const errorText = (error: unknown, fallback: string) => (typeof error === 'string' ? error : fallback);

/**
 * One pasted or uploaded recording. First the wait for its first clip; then the same page as a channel's recording:
 * the player with one main action under it, the clips beside it best first, then the queue and what is done.
 */
function Replay() {
  const { id } = useParams<{ id: string }>();
  const first = useSearchParams().get('first') === '1';
  const router = useRouter();
  const { token, notify, workspace, permissions } = useAuth();
  const [status, setStatus] = useState<ReplayStatus | null>(() => justStarted(id));
  const [loadedAt, setLoadedAt] = useState(() => Date.now());
  const [loadError, setLoadError] = useState<string | null>(null);
  const [host, setHost] = useState('');
  // The clip in the player.
  const [picked, setPicked] = useState<string | null>(null);
  const [playing, setPlaying] = useState(false);
  const [posting, setPosting] = useState<VideoClip | null>(null);
  // Clips approved a moment ago: shown as going out before the server answers.
  const [approving, setApproving] = useState<ReadonlySet<string>>(new Set());
  const approvingNow = useRef(new Set<string>());
  const [offerBusy, setOfferBusy] = useState<Offer | null>(null);
  const [hadClip, setHadClip] = useState(false);
  const [alerts, setAlerts] = useState<NotificationPermission | 'unsupported'>('unsupported');
  // Whether the first clip arrived while this page was open, for the moment it lands (peak-end). The ref holds the
  // ready clip seen on the previous load: undefined before the first load, null while none is ready.
  const [justReady, setJustReady] = useState(false);
  const seenReady = useRef<string | null | undefined>(undefined);
  const [query, setQuery] = useState('');
  // Every clip with its whole transcript, only asked for when someone searches: the poll carries just an excerpt.
  const [spoken, setSpoken] = useState<ClipListItem[]>([]);
  const playerRef = useRef<HTMLDivElement>(null);
  // Only the newest answer counts: an older poll must not bring back what a later one already changed. Whoever waits
  // for an overtaken answer waits for the newer one instead.
  const newest = useRef<{ turn: number; run: Promise<void> }>({ turn: 0, run: Promise.resolve() });

  const canReview = permissions.includes('clip.review');
  const canSchedule = permissions.includes('post.schedule');
  // Making and stopping clips is for members and up, the only roles that can both review and edit.
  const canMake = canReview && permissions.includes('clip.edit');

  useEffect(() => {
    setHost(window.location.hostname);
    if (typeof Notification !== 'undefined') setAlerts(Notification.permission);
  }, []);

  const load = useCallback((): Promise<void> => {
    if (!token || !id) return Promise.resolve();
    const turn = newest.current.turn + 1;
    const run = (async () => {
      const res = await apiRequest<ReplayStatus>(`/api/v1/replays/${encodeURIComponent(id)}`, { token }).catch(() => null);
      if (turn !== newest.current.turn) return newest.current.run;
      if (res?.ok && res.json.data) {
        // An uploaded file has no picture on the server yet: the one read from it here stays.
        const { data } = res.json;
        setStatus({ ...data, video: { ...data.video, thumbnailUrl: data.video.thumbnailUrl ?? justStarted(id)?.video.thumbnailUrl ?? null } });
        setLoadedAt(Date.now());
        setLoadError(null);
      } else {
        setLoadError(res?.status === 404 ? 'This recording no longer exists.' : 'Could not load this recording. Try again.');
      }
    })();
    newest.current = { turn, run };
    return run;
  }, [token, id]);
  useEffect(() => { void load(); }, [load]);

  // Moments to pick are picked on the video page, and stopped clips are listed there: this page has nothing to show.
  const elsewhere = Boolean(status && belongsOnVideoPage(status));
  useEffect(() => { if (elsewhere) router.replace(recordingHref({ id })); }, [elsewhere, router, id]);

  const clips = useMemo(() => (status?.clips ?? []).map((clip) => (approving.has(clip.id) ? approvedAhead(clip) : clip)), [status, approving]);
  // Once a clip has been here the page stays the player, also while that clip is made again.
  const clipHere = clipArrived(clips);
  useEffect(() => { if (clipHere) setHadClip(true); }, [clipHere]);
  const arrived = clipHere || (hadClip && clips.length > 0);
  const queue = useMemo(() => queueOf(clips), [clips]);
  const best = useMemo(() => forYou(clips), [clips]);
  const done = useMemo(() => over(clips), [clips]);

  const readyId = status?.firstReadyClipId ?? null;
  const wait = status ? waitFor(status) : null;
  const waiting = Boolean(status && !arrived && !elsewhere);
  const coming = status && arrived ? moreComing(status) : null;
  const moving = Boolean(coming && status?.video.detectionStatus === 'DETECTED') || queue.some((clip) => clip.executionStatus !== 'COMPLETED' || clip.finalCheck
    || clip.publishPosts.some((post) => post.status === 'PUBLISHING' || (post.status === 'SCHEDULED' && (!post.scheduledFor || new Date(post.scheduledFor).getTime() < Date.now() + SOON_MS))));
  // A finished clip is watched too, slowly: its campaign check or Autopilot may still block, approve or post it.
  const watched = waiting ? Boolean(status && (!wait?.stuck || stillUploading(status))) : arrived && (Boolean(coming) || queue.length > 0 || clips.some(unsettled));
  usePolling(load, waiting || moving ? 4_000 : 15_000, watched);
  // usePolling rests while the tab is hidden; with browser alerts allowed, check slowly in the background too, so the
  // alert arrives when the clip does instead of when the person comes back.
  const inBackground = waiting && !wait?.stuck && alerts === 'granted';
  useEffect(() => {
    if (!inBackground) return;
    const timer = setInterval(() => { if (document.visibilityState === 'hidden') void load(); }, 15_000);
    return () => clearInterval(timer);
  }, [inBackground, load]);

  // When the first clip appears while the page is open in a background tab, the browser says so too (if allowed).
  useEffect(() => {
    if (!status) return;
    if (seenReady.current === null && readyId) {
      setJustReady(true);
      if (typeof Notification !== 'undefined' && Notification.permission === 'granted' && document.visibilityState === 'hidden') {
        new Notification('Your clip is ready', { body: status.clips.find((c) => c.id === readyId)?.title ?? 'Open Clip Network to watch it.' });
      }
    }
    seenReady.current = readyId;
  }, [status, readyId]);
  // A clip that lands while the tab is in the background shows in its title until the person looks.
  useEffect(() => {
    if (!justReady || document.visibilityState === 'visible') return;
    const before = document.title;
    document.title = `Clip ready · ${before}`;
    const back = () => { if (document.visibilityState === 'visible') document.title = before; };
    document.addEventListener('visibilitychange', back);
    return () => { document.removeEventListener('visibilitychange', back); document.title = before; };
  }, [justReady]);

  // What was picked, else the first finished clip, else the best one: the player never opens on nothing.
  const clip = arrived ? clips.find((c) => c.id === picked) ?? best.find((c) => c.id === readyId) ?? best[0] ?? done[0] ?? queue[0] ?? null : null;
  const shownId = clip?.id ?? null;
  const shown = useRef(shownId);
  shown.current = shownId;
  // Whatever is in the player stays there until someone picks something else: a poll or an approval must never put
  // another clip under the same button.
  useEffect(() => { if (shownId && shownId !== picked) { setPicked(shownId); setPlaying(false); } }, [shownId, picked]);
  const left = best.filter((c) => c.id !== shownId && flowState(c) === 'review');
  const nextClip = left[0] ?? null;

  const { clipUrl, refresh, picked: pickedUrl } = useClipUrl(token, clip?.hasVideo ? clip.id : null);
  const loaded = clip && clipUrl?.id === clip.id ? clipUrl : null;
  // While a clip is made, its moment plays from the original recording.
  const original = clip && beingMade(clip) ? originalSrc(status?.embed ?? null, { startSec: clip.startSec, endSec: clip.endSec, host, autoplay: playing }) : null;

  function show(targetId: string) {
    pickedUrl(targetId);
    setPicked(targetId);
    setPlaying(true);
    // Already in the player, so nothing loads again: start it, as the row says it does.
    if (targetId === shown.current) void playerRef.current?.querySelector('video')?.play().catch(() => undefined);
    bringIntoView(playerRef.current);
  }

  const { download, busyIds } = useClipActions(load);
  const { busy, stopClip, cancelPosts } = useQueueActions({ token, load, onStopping: (target) => { if (target.id === shown.current) setPlaying(false); } });

  /** Approves the clip and sends its posts. It counts as sent at once, so the next clip is offered right away. */
  async function approve(target: VideoClip) {
    if (!token || approvingNow.current.has(target.id)) return;
    approvingNow.current.add(target.id);
    setApproving(new Set(approvingNow.current));
    const res = await apiRequest<{ publishedPosts?: unknown[]; tiktokInboxPosts?: unknown[]; heldPosts?: unknown[] }>(`/api/v1/clips/${target.id}/decision`, {
      method: 'POST', token, body: { decision: 'APPROVED' },
    }).catch(() => null);
    if (res?.ok) {
      const made = res.json.data;
      notify(approvalToast(made?.publishedPosts?.length ?? 0, made?.tiktokInboxPosts?.length ?? 0, made?.heldPosts?.length ?? 0), 'success');
    } else {
      const why = errorText(res?.json.error, 'Could not approve this clip. Try again.');
      // On another clip by now: say which one this is about, with the way back to it.
      if (shown.current === target.id) notify(why, 'error');
      else notify(`“${target.title}”: ${why}`, 'error', { label: 'Open that clip', href: `/clips/${target.id}` });
    }
    await load();
    approvingNow.current.delete(target.id);
    setApproving(new Set(approvingNow.current));
  }

  async function take(offer: 'more' | 'next' | 'watch') {
    if (!token || !status || offerBusy) return;
    setOfferBusy(offer);
    const res = await (offer !== 'watch'
      ? apiRequest(`/api/v1/replays/${encodeURIComponent(status.video.id)}/${offer}`, { method: 'POST', token })
      : apiRequest(`/api/v1/creators/${encodeURIComponent(status.creator.id)}/watch`, { method: 'POST', token, body: { enabled: true } })).catch(() => null);
    if (res?.ok) {
      notify(offer === 'more' ? 'Making more clips.' : offer === 'next' ? 'Checking the next part.'
        : `Auto-clip is on for ${status.creator.displayName}. You get one alert when the next stream's clips are ready.`, 'success');
    } else {
      notify(errorText(res?.json.error, offer !== 'watch' ? 'Could not start more clips. Try again.' : 'Could not turn on auto-clip. Try again.'), 'error',
        res?.status === 402 ? { label: 'Upgrade', href: upgradeHref(workspace?.planTier) } : undefined);
    }
    await load();
    setOfferBusy(null);
  }

  const [asking, setAsking] = useState(false);
  /** New clips from this recording for what the creator asks (POST /replays/:id/ask). */
  async function askFor(wanted: { ask: string; mode: ClipKind | undefined }) {
    if (!token || !status || asking) return;
    setAsking(true);
    const res = await apiRequest(`/api/v1/replays/${encodeURIComponent(status.video.id)}/ask`, {
      method: 'POST', token, body: { ...(wanted.ask ? { ask: wanted.ask } : {}), ...(wanted.mode ? { mode: wanted.mode } : {}) },
    }).catch(() => null);
    if (res?.ok) notify('Finding these clips. They appear here as they are made.', 'success');
    else notify(errorText(res?.json.error, 'Could not start. Try again.'), 'error',
      res?.status === 402 ? { label: 'Upgrade', href: upgradeHref(workspace?.planTier) } : undefined);
    await load();
    setAsking(false);
  }

  async function loadSpoken() {
    if (!token || spoken.length >= clips.length) return;
    const res = await apiRequest<ClipListItem[]>(`/api/v1/clips?view=list&sourceVideoId=${encodeURIComponent(id)}`, { token }).catch(() => null);
    if (res?.ok && res.json.data) setSpoken(res.json.data);
  }
  const words = searchWords(query);
  const searching = clips.length > SEARCH_FROM && words.length > 0;
  const hits = searching ? new Set(findMoments(spoken, query).map((c) => c.id)) : null;
  const matches = hits ? clips.filter((c) => hits.has(c.id) || words.every((word) => `${c.title} ${c.excerpt}`.toLowerCase().includes(word))) : [];

  // One main action at a time: the bar's, and an offer's only when the bar has none.
  const lead = Boolean(clip && !barHasMain(clip, { canReview, canSchedule, hasNext: Boolean(nextClip) }));
  const uploaded = status?.creator.platform === 'UPLOAD';
  const segment = status?.video.segment;
  const landed = Boolean((first || justReady) && clip && clip.id === readyId && ['review', 'ready'].includes(flowState(clip)));
  const saving = Boolean(clip && busyIds.has(`dl:${clip.id}`));

  return (
    <AppShell wide
      title={status?.video.title ?? 'Recording'}
      subtitle={status ? `${uploaded ? 'Uploaded video' : `${status.creator.displayName} · ${humanize(status.creator.platform)}`}${segment ? ` · ${clock(segment.startSec)} to ${clock(segment.endSec)}` : ''}` : undefined}
      breadcrumb={[{ label: 'Create' }, { label: 'Recordings', href: '/sources' }]}
      actions={clip?.hasVideo && (
        <Button variant="ghost" disabled={saving} onClick={() => void download(clip)} aria-label={`Download ${clip.title}`}>
          {saving ? <Loader2 aria-hidden className="h-4 w-4 animate-spin motion-reduce:animate-none" /> : <Download aria-hidden className="h-4 w-4" />} Download
        </Button>
      )}
    >
      {loadError && (
        <LoadError className="mb-4" message={loadError} onRetry={() => void load()} />
      )}
      {(!status && !loadError) || elsewhere ? (
        <SkeletonRegion label="Loading the recording" className="grid gap-6 lg:grid-cols-12">
          <div className="space-y-4 lg:col-span-8"><Skeleton className="aspect-video w-full rounded-lg" /><Skeleton className="h-24 w-full rounded-lg" /></div>
          <div className="space-y-4 lg:col-span-4"><Skeleton className="h-5 w-1/2" /><SkeletonLines lines={6} /></div>
        </SkeletonRegion>
      ) : status && wait && !clip ? (
        <FirstClipWait status={status} wait={wait} loadedAt={loadedAt} canMake={canMake} planTier={workspace?.planTier} alerts={alerts}
          onAskForAlerts={() => { void Notification.requestPermission().then(setAlerts); }} onStarted={load}
          onMore={() => void take('more')} onNext={() => void take('next')} moreBusy={offerBusy !== null} />
      ) : status && clip && (
        <div className="grid grid-cols-1 gap-x-6 gap-y-8 lg:grid-cols-12 lg:grid-rows-[auto_1fr]">
          <div className="min-w-0 space-y-3 lg:col-span-8">
            {/* As wide as its column, but never so tall that the main action falls off a laptop screen. */}
            <div ref={playerRef} className="mx-auto aspect-video w-full scroll-mt-32 overflow-hidden rounded-lg border border-border bg-black lg:max-w-[calc((100vh-18rem)*16/9)]">
              {loaded?.url ? (
                <VideoPlayer key={loaded.url} src={loaded.url} poster={clip.thumbnailUrl ?? undefined} aria-label={clip.title} playsInline autoPlay={playing}
                  onPlay={() => recordClipEvent(token, clip.id, 'PLAYED')} onEnded={() => clipWatched(workspace)} onError={() => refresh(clip.id)} className="h-full w-full" />
              ) : original ? (
                <iframe key={original} title={`The original moment: ${clip.title}`} src={original} className="h-full w-full"
                  allow="autoplay; encrypted-media; picture-in-picture; fullscreen" referrerPolicy="strict-origin-when-cross-origin" allowFullScreen />
              ) : (
                <div className="relative h-full w-full">
                  <Thumbnail src={clip.thumbnailUrl ?? status.video.thumbnailUrl} className="h-full w-full rounded-none object-contain opacity-40" />
                  <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 p-4 text-center text-sm font-medium text-white">
                    <p>{beingMade(clip) ? 'The clip plays here when it is made.' : !clip.hasVideo ? 'This clip has no video to play.' : loaded ? 'This clip cannot be played right now.' : 'Loading the clip…'}</p>
                    {clip.hasVideo && loaded && <Button variant="outline" className="text-foreground" onClick={() => show(clip.id)}>Try again</Button>}
                  </div>
                </div>
              )}
            </div>
            {original && <p className="text-xs text-muted-foreground">Original footage. The clip is vertical, with captions.</p>}
            {landed && <p role="status" className="text-sm font-medium">Your first clip is ready.</p>}
            <ClipActions clip={clip} busy={false} canReview={canReview} canSchedule={canSchedule} nextLabel={nextClip ? `Next clip (${left.length} left)` : null}
              onApprove={() => void approve(clip)} onPost={() => setPosting(clip)} onNext={() => { if (nextClip) show(nextClip.id); }} />
            {first && <VerifyEmailNudge when="ready" />}
          </div>

          {/* A playlist: it scrolls by itself, so the player and its buttons stay where they are. */}
          <div className="min-w-0 lg:col-span-4 lg:row-span-2">
            <div className="space-y-6 lg:sticky lg:top-20 lg:max-h-[calc(100vh-6rem)] lg:overflow-y-auto lg:pr-1">
              <Section title={searching ? 'Found' : 'Clips'} count={(searching ? matches : best).length || undefined}
                description={!searching && best.length > 1 ? 'Best first. Press one to watch it.' : undefined}>
                {clips.length > SEARCH_FROM && (
                  <div className="relative">
                    <Search aria-hidden className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                    <Input type="search" value={query} onFocus={() => void loadSpoken()} onChange={(event) => setQuery(event.target.value)} className="h-10 pl-9"
                      placeholder="Find a clip" aria-label="Find a clip by its title or what is said" />
                  </div>
                )}
                {searching && matches.length === 0 ? (
                  <p role="status" className="text-sm text-muted-foreground [overflow-wrap:anywhere]">No clip mentions “{query.trim()}”.</p>
                ) : searching || best.length > 0 ? (
                  <ClipRows clips={searching ? matches : best} selected={shownId} playing={playing} thumbnailUrl={status.video.thumbnailUrl} onPick={(target) => show(target.id)} />
                ) : (
                  <p className="text-sm text-muted-foreground">{queue.some(beingMade) ? 'The next clips appear here when they are made.' : 'No clips are waiting for you.'}</p>
                )}
                {coming && (
                  <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
                    <Loader2 aria-hidden className="h-4 w-4 shrink-0 animate-spin motion-reduce:animate-none" /> {coming}
                  </p>
                )}
              </Section>
              <ReplayOffers status={status} offers={offersOf(status, canMake)} lead={lead} busy={offerBusy} planTier={workspace?.planTier}
                clipsLeft={workspace ? Math.max(0, workspace.monthlyClipLimit - workspace.clipsUsedThisPeriod) : null}
                onMore={() => void take('more')} onNext={() => void take('next')} onWatch={() => void take('watch')} />
              {canMake && (
                <AskForClips busy={asking} onAsk={(wanted) => void askFor(wanted)}
                  ready={['CLIPPED', 'MOMENTS_READY'].includes(status.video.detectionStatus) || (status.video.detectionStatus === 'SKIPPED' && ['MORE_MOMENTS', 'CLIP_QUOTA'].includes(status.video.planHold ?? ''))} />
              )}
            </div>
          </div>

          <div className="min-w-0 space-y-8 lg:col-span-8">
            {!searching && queue.length > 0 && (
              <Section id="queue" title="Queue" count={queue.length} description="This runs in the background.">
                <QueueList starting={[]} clips={queue} selected={shownId} busy={busy} canStop={canMake} canCancelPosts={canSchedule} thumbnailUrl={status.video.thumbnailUrl}
                  onPick={(target) => show(target.id)} onStop={(target) => void stopClip(target)} onCancelPosts={(target, postIds) => void cancelPosts(target, postIds)} />
              </Section>
            )}
            {!searching && done.length > 0 && (
              <Section title="Done" count={done.length}>
                <DoneList clips={done} selected={shownId} playing={playing} thumbnailUrl={status.video.thumbnailUrl} onPick={(target) => show(target.id)} />
              </Section>
            )}
            {['CLIPPED', 'MOMENTS_READY', 'PROCESSING'].includes(status.video.detectionStatus) && (
              <ChapterList videoId={status.video.id} videoUrl={uploaded ? null : status.video.videoUrl} />
            )}
            <details className="group/about rounded-lg border border-border">
              <summary className="flex min-h-11 cursor-pointer list-none items-center gap-3 rounded-lg px-4 py-2.5 text-sm outline-none hover:bg-secondary/40 focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
                <span className="min-w-0 flex-1 truncate font-medium">About this recording</span>
                <ChevronDown aria-hidden className="h-4 w-4 text-muted-foreground transition-transform group-open/about:rotate-180 motion-reduce:transition-none" />
              </summary>
              <div className="space-y-3 border-t border-border p-4 text-sm text-muted-foreground">
                {status.video.durationSec > 0 && <p>Length <span className="font-mono tabular-nums text-foreground">{clock(status.video.durationSec)}</span></p>}
                {status.creator.watchNewRecordings && !uploaded && <p>New broadcasts of {status.creator.displayName} are clipped automatically, with one alert per recording.</p>}
                <div className="flex flex-wrap gap-2">
                  {!uploaded && (
                    <Button variant="outline" asChild>
                      <a href={status.video.videoUrl} target="_blank" rel="noreferrer">Open on {humanize(status.creator.platform)} <ExternalLink aria-hidden className="h-3.5 w-3.5" /></a>
                    </Button>
                  )}
                  <Button variant="outline" asChild><Link href={`/clips?recording=${encodeURIComponent(status.video.id)}`}>Open in Clips</Link></Button>
                  <Button variant="outline" asChild><Link href="/settings/team">Invite a teammate</Link></Button>
                </div>
              </div>
            </details>
          </div>
        </div>
      )}
      {posting && <PostClipDialog clip={posting} open onClose={() => setPosting(null)} onDone={load} />}
    </AppShell>
  );
}

/** useSearchParams needs a Suspense boundary so the page can be built ahead of time. */
export default function ReplayPage() {
  return <Suspense><Replay /></Suspense>;
}
