'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { ArrowLeft, ChevronDown, ExternalLink, Scissors } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { AppShell } from '@/components/layout/AppShell';
import { useAuth } from '@/components/providers/AuthProvider';
import { PlatformIcon, ProfilePhoto, Thumbnail } from '@/components/ui/profile-photo';
import { clock } from '@/components/ReplayStart';
import { humanize, friendlyError } from '@/lib/humanize';
import { dropMediaUrl, getMediaUrl } from '@/lib/media-url-cache';
import { usePolling } from '@/lib/use-polling';
import { upgradeHref } from '@/lib/upgrade';
import { apiRequest, type SocialAccount } from '@/lib/saas-types';
import { accountsWord, doneOf, flowState, nextMoment, openPosts, queueOf, unsettled, type Moment, type VideoClip } from '@/lib/video-flow';
import { ClipRecordingConfirm } from '@/components/clips/ClipRecordingConfirm';
import { sourceLinkAt } from '@/components/clips/MomentCard';
import { PostClipDialog } from '@/components/clips/PostClipDialog';
import { useClipActions } from '@/components/clips/useClipActions';
import { ClipAndPostDialog } from '@/components/clips/video/ClipAndPostDialog';
import { DoneList } from '@/components/clips/video/DoneList';
import { MomentRows } from '@/components/clips/video/MomentRows';
import { ClipActions, MomentActions } from '@/components/clips/video/NowPlaying';
import { QueueList, type Starting } from '@/components/clips/video/QueueList';
import { Section, StatStrip } from '@/components/ui/section';
import { Skeleton, SkeletonLines, SkeletonRegion } from '@/components/ui/skeleton';

type Details = {
  video: {
    id: string; title: string; videoUrl: string; thumbnailUrl: string | null; externalVideoId: string;
    detectionStatus: string; automationError: string | null; publishedAt: string; detectedAt: string; durationSec: number;
    kind: string; analysisProgress: number | null; draftMomentsJson: string | null;
  };
  moments: Moment[];
  creator: { id: string; displayName: string; handle: string; platform: string; avatarUrl: string | null; channelUrl: string };
  embed: { kind: 'YOUTUBE' | 'TWITCH'; id: string } | null;
  stats: {
    source: string; views: number | null; likes: number | null; comments: number | null; durationSec: number | null;
    publishedAt: string | null; channelTitle: string | null; description: string | null;
  } | null;
  analysis: { transcriptSource?: string; recordingSec?: number; wallSec?: number; candidatesRefined?: number; rankedBy?: string };
  clips: VideoClip[];
  clipPerformance: { views: number; likes: number; comments: number; shares: number; postsTracked: number };
};

const number = new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 });
const ACTIVE = ['DETECTED', 'PROCESSING', 'LIVE', 'FINALIZING'];
/** A post due this soon is watched closely, so the page shows it going out. */
const SOON_MS = 120_000;
const errorText = (error: unknown, fallback: string) => (typeof error === 'string' ? error : fallback);

/**
 * One recording, from its best moments to posted clips, on one screen: the player with one main action under it, the
 * moments beside it like a playlist, then the queue and the finished clips. Nothing here needs another page.
 */
export default function VideoDetailPage() {
  const { id } = useParams<{ id: string }>();
  const { token, notify, workspace, permissions } = useAuth();
  const [data, setData] = useState<Details | null>(null);
  const [error, setError] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [host, setHost] = useState('');
  // The moment or clip in the player. A clip made from a moment has the moment's id, so it stays selected.
  const [picked, setPicked] = useState<string | null>(null);
  const [playing, setPlaying] = useState(false);
  const [clipUrl, setClipUrl] = useState<{ id: string; url: string | null } | null>(null);
  const [accounts, setAccounts] = useState<SocialAccount[] | null>(null);
  // Moments picked a moment ago: they leave the list and join the queue before the server answers.
  const [starting, setStarting] = useState<Starting[]>([]);
  const [asking, setAsking] = useState<Moment | null>(null);
  const [posting, setPosting] = useState<VideoClip | null>(null);
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  const [accountsFailed, setAccountsFailed] = useState(false);
  // The clip whose link was already fetched again after it failed, so a broken video is not asked for forever.
  const retried = useRef<string | null>(null);
  const playerRef = useRef<HTMLDivElement>(null);
  // Only the newest answer counts: an older poll must not bring back what a later one already changed.
  const asked = useRef(0);

  const canReview = permissions.includes('clip.review');
  const canSchedule = permissions.includes('post.schedule');
  // Making and stopping clips is for members and up, the only roles that can both review and edit.
  const canMake = canReview && permissions.includes('clip.edit');

  const load = useCallback(async () => {
    if (!token) return;
    const turn = ++asked.current;
    const res = await apiRequest<Details>(`/api/v1/monitor/videos/${id}/details`, { token });
    if (turn !== asked.current) return;
    if (res.ok && res.json.data) {
      setData(res.json.data);
      setError('');
    } else setError(errorText(res.json.error, 'Could not load this video.'));
  }, [id, token]);

  const { approve, busyIds } = useClipActions(load);

  useEffect(() => { setHost(window.location.hostname); void load(); }, [load]);

  // Asked for with the page, so the posting window opens with the accounts already in it.
  const loadAccounts = useCallback(async () => {
    if (!token || !canReview) return;
    setAccountsFailed(false);
    const res = await apiRequest<SocialAccount[]>('/api/v1/social-accounts', { token }).catch(() => null);
    if (res?.ok && Array.isArray(res.json.data)) setAccounts(res.json.data);
    else setAccountsFailed(true);
  }, [token, canReview]);
  useEffect(() => { void loadAccounts(); }, [loadAccounts]);

  const clips = useMemo(() => data?.clips ?? [], [data]);
  const queue = useMemo(() => queueOf(clips), [clips]);
  const done = useMemo(() => doneOf(clips), [clips]);
  const startingNow = useMemo(() => starting.filter((moment) => !clips.some((clip) => clip.id === moment.id)), [starting, clips]);
  const moments = useMemo(() => (data?.moments ?? []).filter((moment) => !starting.some((s) => s.id === moment.id)), [data, starting]);

  // A finished clip is watched too, slowly: its campaign check or Autopilot may still block, approve or post it.
  const watching = queue.length > 0 || done.some(unsettled);
  const moving = queue.some((clip) => clip.executionStatus !== 'COMPLETED' || clip.finalCheck || clip.publishPosts.some((post) =>
    post.status === 'PUBLISHING' || (post.status === 'SCHEDULED' && (!post.scheduledFor || new Date(post.scheduledFor).getTime() < Date.now() + SOON_MS))));
  usePolling(load, moving ? 4_000 : 15_000, Boolean(data && (ACTIVE.includes(data.video.detectionStatus) || watching)));

  // What was picked, else the strongest moment, else the newest clip: the page never opens on nothing.
  const pickedClip = clips.find((clip) => clip.id === picked) ?? null;
  const moment = pickedClip ? null : moments.find((m) => m.id === picked) ?? moments[0] ?? null;
  // A moment just sent off is on its way back as a clip: nothing else takes its place in the player meanwhile.
  const sent = pickedClip || moment?.id === picked ? null : starting.find((s) => s.id === picked) ?? null;
  const clip = pickedClip ?? (moment || sent ? null : done[0] ?? queue[0] ?? null);
  const shownId = clip?.id ?? moment?.id ?? null;
  // Whatever is in the player stays there until someone picks something else: a poll or an approval must never put
  // another clip under the same button.
  useEffect(() => { if (shownId && shownId !== picked && !sent) setPicked(shownId); }, [shownId, picked, sent]);
  // Where to go after this clip: the strongest moment left, else the next clip that waits for someone.
  const nextClip = done.find((c) => c.id !== clip?.id && flowState(c) === 'review') ?? null;
  const nextUp = moments[0] ?? nextClip;

  const playableId = clip?.hasVideo ? clip.id : null;

  useEffect(() => {
    if (!playableId) return;
    let live = true;
    void getMediaUrl(token, playableId).then((url) => { if (live) setClipUrl({ id: playableId, url }); });
    return () => { live = false; };
  }, [playableId, token]);

  /** A link can expire while a clip sits paused in the player: fetch a new one, once. */
  function refreshClipUrl(clipId: string) {
    if (retried.current === clipId) return;
    retried.current = clipId;
    dropMediaUrl(clipId);
    void getMediaUrl(token, clipId).then((url) => setClipUrl({ id: clipId, url }));
  }

  function show(targetId: string, play: boolean) {
    retried.current = null;
    // Pressing a clip that would not load tries it again.
    if (clipUrl?.id === targetId && !clipUrl.url) refreshClipUrl(targetId);
    setPicked(targetId);
    setPlaying(play);
    // On a phone the lists are below the player, so bring it back into view; on a wide screen it rarely left.
    const box = playerRef.current?.getBoundingClientRect();
    if (box && (box.top < 0 || box.top > window.innerHeight / 2)) {
      const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      playerRef.current?.scrollIntoView({ block: 'start', behavior: still ? 'auto' : 'smooth' });
    }
  }

  const setWorking = (ids: string[], on: boolean) => setBusy((now) => {
    const next = new Set(now);
    for (const value of ids) { if (on) next.add(value); else next.delete(value); }
    return next;
  });

  /** Makes a clip of this moment, and posts it when accounts are given. The next best moment is up at once. */
  async function clipMoment(target: Moment, accountIds: string[] | null, scheduledFor: string | null) {
    if (!token) return;
    setAsking(null);
    setStarting((now) => [...now, { id: target.id, title: target.title ?? 'Untitled moment', durationSec: target.durationSec }]);
    const after = nextMoment(moments, target.id)?.id ?? target.id;
    setPicked(after);
    setPlaying(false);
    const res = await apiRequest<{ clipId: string; created: boolean; posts: number }>(`/api/v1/highlights/${target.id}/clip`, {
      method: 'POST', token, body: accountIds ? { post: true, accountIds, ...(scheduledFor ? { scheduledFor } : {}) } : {},
    }).catch(() => null);
    const made = res?.ok ? res.json.data : null;
    if (!made) {
      // Back to the moment that failed, unless something else was picked meanwhile.
      setPicked((now) => (now === after ? target.id : now));
      notify(errorText(res?.json.error, 'Could not make this clip. Try again.'), 'error',
        res?.status === 402 ? { label: 'Upgrade', href: upgradeHref(workspace?.planTier) } : undefined);
    } else if (!made.created) {
      notify('This moment is already a clip.', 'info');
    } else if (!accountIds) {
      notify('Making the clip. Watch it here when it is ready.', 'success');
    } else {
      const missed = accountIds.length - made.posts;
      notify(`Making the clip. It posts to ${accountsWord(made.posts)} ${scheduledFor ? `on ${new Date(scheduledFor).toLocaleString()}` : 'as soon as it is ready'}.${
        missed > 0 ? ` ${accountsWord(missed)} cannot take it, because of its length or your rules.` : ''}`, missed > 0 ? 'info' : 'success');
    }
    if (made) await load().catch(() => undefined);
    setStarting((now) => now.filter((m) => m.id !== target.id));
  }

  async function stopClip(target: VideoClip) {
    if (!token || busy.has(target.id)) return;
    setWorking([target.id], true);
    // It becomes a moment again, which must not start playing by itself.
    if (target.id === picked) setPlaying(false);
    const res = await apiRequest<{ backToMoments: boolean }>(`/api/v1/clips/${target.id}/cancel`, { method: 'POST', token, body: { onlyIfMaking: true } }).catch(() => null);
    if (res?.ok) {
      notify(res.json.data?.backToMoments ? 'Stopped. The moment is back on the list and does not count against your plan.' : 'Stopped. Nothing will be posted.', 'success');
    } else notify(errorText(res?.json.error, 'Could not stop this clip. Try again.'), 'error');
    await load().catch(() => undefined);
    setWorking([target.id], false);
  }

  async function cancelPosts(target: VideoClip, asked: string[]) {
    // One of them may be on its way out already: the rest are still cancelled.
    const postIds = asked.filter((postId) => !busy.has(postId));
    if (!token || busy.has(target.id) || !postIds.length) return;
    // The row's own button too, when nothing is left after this.
    const keys = openPosts(target).every((post) => postIds.includes(post.id) || busy.has(post.id)) ? [target.id, ...postIds] : postIds;
    setWorking(keys, true);
    const results = await Promise.all(postIds.map((postId) =>
      apiRequest(`/api/v1/publish-queue/${postId}/cancel`, { method: 'POST', token, body: {} }).catch(() => null)));
    const failed = results.filter((res) => !res?.ok);
    if (failed.length) {
      notify(`${failed.length < postIds.length ? `${postIds.length - failed.length} of ${postIds.length} posts cancelled. ` : ''}${errorText(failed[0]?.json.error, 'Could not cancel. Try again.')}`, 'error');
    } else notify(`${postIds.length === 1 ? 'Post' : `${postIds.length} posts`} cancelled. The clip is kept, so you can post it later.`, 'success');
    await load().catch(() => undefined);
    setWorking(keys, false);
  }

  const stats = data?.stats;
  const duration = stats?.durationSec ?? (data?.video.durationSec || null);
  const analysing = Boolean(data && data.video.detectionStatus === 'DETECTED');
  const scanned = Math.round((data?.video.analysisProgress ?? 0) * 100);
  let drafts: { startSec: number; endSec: number; transcript: string }[] = [];
  try { drafts = data?.video.draftMomentsJson ? JSON.parse(data.video.draftMomentsJson) as typeof drafts : []; } catch { drafts = []; }
  const canFind = Boolean(data && data.video.detectionStatus === 'SKIPPED' && data.clips.length === 0 && data.moments.length === 0);

  const start = moment ? Math.max(0, Math.floor(moment.startSec)) : 0;
  const auto = Boolean(moment && playing);
  const youtubeSrc = data?.embed?.kind === 'YOUTUBE'
    ? `https://www.youtube-nocookie.com/embed/${data.embed.id}?rel=0${moment ? `&start=${start}&end=${Math.ceil(moment.endSec)}` : ''}${auto ? '&autoplay=1' : ''}` : '';
  const twitchSrc = data?.embed?.kind === 'TWITCH' && host
    ? `https://player.twitch.tv/?video=${data.embed.id}&parent=${encodeURIComponent(host)}&autoplay=${auto}${moment ? `&time=${Math.floor(start / 3600)}h${Math.floor((start % 3600) / 60)}m${start % 60}s` : ''}` : '';
  const loaded = clip && clipUrl?.id === clip.id ? clipUrl : null;
  const queued = queue.length + startingNow.length;
  const total = clips.length + startingNow.length;
  const madeCount = clips.filter((c) => c.executionStatus === 'COMPLETED').length;

  return (
    <AppShell
      title={data?.video.title ?? 'Video'}
      subtitle={data ? `${data.creator.displayName} · ${humanize(data.creator.platform)}` : undefined}
      actions={data && (
        <div className="flex gap-2">
          <Button size="sm" variant="ghost" asChild>
            <Link href={`/clips/new/creator/${data.creator.id}`}><ArrowLeft className="mr-1.5 h-3.5 w-3.5" /> {data.creator.displayName}</Link>
          </Button>
          {canFind && !confirming && (
            <Button size="sm" onClick={() => setConfirming(true)}>
              <Scissors className="mr-1.5 h-3.5 w-3.5" /> Find moments in this video
            </Button>
          )}
        </div>
      )}
    >
      {error && <p role="alert" className="mb-4 text-sm text-destructive">{error}</p>}
      {data && confirming && (
        <ClipRecordingConfirm className="mb-4 max-w-xl" videoId={id} creatorId={data.creator.id} onCancel={() => setConfirming(false)}
          onDone={async () => { setConfirming(false); await load(); }} />
      )}
      {!data && !error && (
        <SkeletonRegion label="Loading video…" className="grid gap-6 lg:grid-cols-12">
          <div className="space-y-4 lg:col-span-8">
            <Skeleton className="aspect-video w-full rounded-lg" />
            <Skeleton className="h-24 w-full rounded-lg" />
          </div>
          <div className="space-y-4 lg:col-span-4">
            <Skeleton className="h-5 w-1/2" />
            <SkeletonLines lines={6} />
          </div>
        </SkeletonRegion>
      )}
      {data && (
        <div className="grid gap-x-6 gap-y-8 lg:grid-cols-12 lg:grid-rows-[auto_1fr]">
          <div className="min-w-0 space-y-3 lg:col-span-8">
            {/* As wide as its column, but never so tall that the main action falls off a laptop screen. */}
            <div ref={playerRef} className="mx-auto aspect-video w-full scroll-mt-32 overflow-hidden rounded-lg border border-border bg-black lg:max-w-[calc((100vh-18rem)*16/9)]">
              {clip ? (
                loaded?.url ? (
                  <video key={loaded.url} src={loaded.url} poster={clip.thumbnailUrl ?? undefined} controls playsInline autoPlay={playing} onError={() => refreshClipUrl(clip.id)} className="h-full w-full object-contain" />
                ) : (
                  <div className="relative h-full w-full">
                    <Thumbnail src={clip.thumbnailUrl ?? data.video.thumbnailUrl} className="h-full w-full rounded-none object-contain opacity-40" />
                    <p className="absolute inset-0 flex items-center justify-center p-4 text-center text-sm font-medium text-white">
                      {!clip.hasVideo ? 'The clip plays here when it is made.' : loaded ? 'This clip cannot be played right now.' : 'Loading the clip…'}
                    </p>
                  </div>
                )
              ) : sent ? (
                <div className="relative h-full w-full">
                  <Thumbnail src={data.video.thumbnailUrl} className="h-full w-full rounded-none opacity-40" />
                  <p className="absolute inset-0 flex items-center justify-center p-4 text-center text-sm font-medium text-white">The clip plays here when it is made.</p>
                </div>
              ) : data.embed?.kind === 'YOUTUBE' ? (
                <iframe key={youtubeSrc} className="h-full w-full" title={data.video.title} src={youtubeSrc}
                  allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; fullscreen"
                  referrerPolicy="strict-origin-when-cross-origin" allowFullScreen />
              ) : data.embed?.kind === 'TWITCH' && host ? (
                <iframe key={twitchSrc} className="h-full w-full" title={data.video.title} allowFullScreen allow="autoplay; fullscreen" src={twitchSrc} />
              ) : (
                <a href={moment ? sourceLinkAt(data.video.videoUrl, moment.startSec) : data.video.videoUrl} target="_blank" rel="noreferrer" className="relative block h-full w-full">
                  <Thumbnail src={data.video.thumbnailUrl} className="h-full w-full rounded-none" />
                  <span className="absolute inset-0 flex items-center justify-center bg-black/40 text-sm font-medium text-white">Watch on {humanize(data.creator.platform)}</span>
                </a>
              )}
            </div>
            {sent && <p role="status" className="rounded-lg border border-border p-4 text-sm text-muted-foreground surface">Starting “{sent.title}”…</p>}
            {moment && (
              <MomentActions moment={moment} canPost={canReview} canMake={canMake} onClip={() => void clipMoment(moment, null, null)} onClipAndPost={() => { setAsking(moment); if (!accounts?.length) void loadAccounts(); }} />
            )}
            {clip && (
              <ClipActions clip={clip} busy={busyIds.has(`ok:${clip.id}`)} canReview={canReview} canSchedule={canSchedule} nextLabel={moments.length ? 'Next best moment' : nextClip ? 'Next clip' : null}
                onApprove={() => void approve(clip)} onPost={() => setPosting(clip)} onNext={() => { if (nextUp) show(nextUp.id, false); }} />
            )}
          </div>

          {/* A playlist: it scrolls by itself, so the player and its buttons stay where they are. */}
          <div className="min-w-0 lg:col-span-4 lg:row-span-2">
            <div className="lg:sticky lg:top-20 lg:max-h-[calc(100vh-6rem)] lg:overflow-y-auto lg:pr-1">
              <Section title={analysing ? 'Finding the best moments' : 'Best moments'} count={analysing ? `${scanned}%` : moments.length || undefined}
                description={moments.length > 0 ? 'Highest rated first. Press one to watch it.' : undefined}>
                {analysing && (
                  <div className="space-y-2" aria-live="polite">
                    <div aria-hidden className="h-1 overflow-hidden rounded-full bg-muted">
                      <div className="h-full bg-foreground transition-[width] duration-700 motion-reduce:transition-none" style={{ width: `${Math.max(3, scanned)}%` }} />
                    </div>
                    {moments.length === 0 && (drafts.length > 0 ? (
                      <ul className="space-y-1 text-xs text-muted-foreground">
                        {drafts.slice(0, 5).map((draft) => (
                          <li key={draft.startSec} className="flex gap-3"><span className="font-mono tabular-nums">{clock(draft.startSec)}</span><span className="line-clamp-1">&ldquo;{draft.transcript}&rdquo;</span></li>
                        ))}
                        <li>First picks from the captions. Checking the rest of the video…</li>
                      </ul>
                    ) : <p className="text-xs text-muted-foreground">Moments appear here as soon as they are found. You can leave this page.</p>)}
                  </div>
                )}
                {moments.length > 0 ? (
                  <MomentRows moments={moments} selected={moment?.id ?? null} playing={playing} thumbnailUrl={data.video.thumbnailUrl}
                    onPick={(target) => show(target.id, true)} />
                ) : !analysing && (
                  <p className="text-sm text-muted-foreground">
                    {total > 0 ? 'No moments left to pick: they are clips now.'
                      : canFind ? 'Only the newest video is checked automatically. Use “Find moments in this video” to check this one.'
                        : ACTIVE.includes(data.video.detectionStatus) ? 'We are finding the best moments in this video.'
                          : 'No moments were found in this video.'}
                  </p>
                )}
              </Section>
            </div>
          </div>

          <div className="min-w-0 space-y-8 lg:col-span-8">
            {queued > 0 && (
              <Section id="queue" title="Queue" count={queued}
                description={`${madeCount} of ${total} ${total === 1 ? 'clip' : 'clips'} made. This goes on by itself, so you can leave the page.`}>
                <QueueList starting={startingNow} clips={queue} selected={clip?.id ?? null} busy={busy} canStop={canMake} canCancelPosts={canSchedule} thumbnailUrl={data.video.thumbnailUrl}
                  onPick={(target) => show(target.id, true)} onStop={(target) => void stopClip(target)}
                  onCancelPosts={(target, postIds) => void cancelPosts(target, postIds)} />
              </Section>
            )}
            {done.length > 0 && (
              <Section title="Clips from this video" count={done.length}>
                <DoneList clips={done} selected={clip?.id ?? null} playing={playing} thumbnailUrl={data.video.thumbnailUrl} onPick={(target) => show(target.id, true)} />
              </Section>
            )}

            {data.video.automationError && <p role="alert" className="text-sm text-destructive">{friendlyError(data.video.automationError, 'Could not clip this recording. Try again.')}</p>}

            <details className="group/about rounded-lg border border-border">
              <summary className="flex min-h-11 cursor-pointer list-none items-center gap-3 rounded-lg px-4 py-2.5 text-sm outline-none hover:bg-secondary/40 focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
                <ProfilePhoto src={data.creator.avatarUrl} name={data.creator.displayName} size={28} />
                <span className="min-w-0 flex-1 truncate font-medium">About this video</span>
                <ChevronDown aria-hidden className="h-4 w-4 text-muted-foreground transition-transform group-open/about:rotate-180 motion-reduce:transition-none" />
              </summary>
              <div className="space-y-5 border-t border-border p-4">
                <div className="flex flex-wrap items-center justify-between gap-3 text-sm">
                  <span className="inline-flex items-center gap-1.5 text-muted-foreground"><PlatformIcon platform={data.creator.platform} /> {data.creator.displayName} · @{data.creator.handle}</span>
                  <a href={data.video.videoUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 underline-offset-2 hover:underline">
                    Open on {humanize(data.creator.platform)} <ExternalLink className="h-3.5 w-3.5" />
                  </a>
                </div>
                {stats ? (
                  <StatStrip stats={[
                    { label: 'Views', value: stats.views === null ? '—' : number.format(stats.views) },
                    { label: 'Likes', value: stats.likes === null ? '—' : number.format(stats.likes) },
                    { label: 'Comments', value: stats.comments === null ? '—' : number.format(stats.comments) },
                    { label: 'Length', value: duration ? clock(duration) : '—' },
                  ]} />
                ) : (
                  <p className="text-xs text-muted-foreground">
                    {data.creator.platform === 'YOUTUBE' ? 'YouTube did not return stats right now. Try again later.' : `${humanize(data.creator.platform)} does not publish stats for recordings.`}
                  </p>
                )}
                {data.clipPerformance.postsTracked > 0 && (
                  <div className="space-y-2">
                    <h3 className="text-sm font-medium">How the posted clips do</h3>
                    <StatStrip stats={[
                      { label: 'Views', value: number.format(data.clipPerformance.views) },
                      { label: 'Likes', value: number.format(data.clipPerformance.likes) },
                      { label: 'Comments', value: number.format(data.clipPerformance.comments) },
                      { label: 'Shares', value: number.format(data.clipPerformance.shares) },
                    ]} />
                  </div>
                )}
                <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-xs sm:grid-cols-[auto_1fr_auto_1fr]">
                  <dt className="text-muted-foreground">Published</dt>
                  <dd>{new Date(stats?.publishedAt ?? data.video.publishedAt).toLocaleString()}</dd>
                  <dt className="text-muted-foreground">Found by Clip Network</dt>
                  <dd>{new Date(data.video.detectedAt).toLocaleString()}</dd>
                  {data.analysis.transcriptSource && <><dt className="text-muted-foreground">Transcript from</dt><dd>{humanize(data.analysis.transcriptSource)}</dd></>}
                  {data.analysis.rankedBy && <><dt className="text-muted-foreground">Moments ranked by</dt><dd>{data.analysis.rankedBy === 'RULES' ? 'Rules' : 'AI'}</dd></>}
                  {data.analysis.recordingSec !== undefined && <><dt className="text-muted-foreground">Recording checked</dt><dd>{clock(data.analysis.recordingSec)}</dd></>}
                  {data.analysis.wallSec !== undefined && <><dt className="text-muted-foreground">Time it took</dt><dd>{clock(data.analysis.wallSec)}</dd></>}
                </dl>
              </div>
            </details>
          </div>
        </div>
      )}
      <ClipAndPostDialog moment={asking} accounts={accounts} failed={accountsFailed} workspaceId={workspace?.id ?? ''} onClose={() => setAsking(null)} onRetry={() => void loadAccounts()}
        onSubmit={(target, accountIds, scheduledFor) => void clipMoment(target, accountIds, scheduledFor)} />
      {posting && <PostClipDialog clip={posting} open onClose={() => setPosting(null)} onDone={load} />}
    </AppShell>
  );
}
