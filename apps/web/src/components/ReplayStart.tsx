'use client';

import { PlanOffer, useAutomationPlan } from '@/components/PlanOffer';
import React, { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { Link2, Loader2, Play } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/components/providers/AuthProvider';
import { PlatformIcon } from '@/components/ui/profile-photo';
import { humanize } from '@/lib/humanize';
import { apiRequest } from '@/lib/saas-types';
import { linkEmbed, parseChannelLink } from '@/lib/channel-link';
import type { RunStyle } from '@/lib/run-style';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { upgradeHref } from '@/lib/upgrade';
import { clipsForRun, SPOKEN_LANGUAGE_CHOICES } from '@clip-network/shared';
import { importFromLink, isFileLink } from '@/lib/upload-recording';
import { Skeleton, SkeletonRegion } from '@/components/ui/skeleton';
import { pastedVideo } from '@/components/home/stream-links';
import { originalSrc } from '@/lib/replay-page';
import { cn } from '@/lib/utils';
import { PartTimeline } from './PartTimeline';
import { clock, length, type Part } from './replay-length';

export { clock };

type Segment = Part;

/** What the API says about a pasted replay (`POST /api/v1/replays/preview`). */
interface ReplayPreview {
  platform: 'TWITCH' | 'YOUTUBE' | 'KICK';
  title: string;
  durationSec: number;
  thumbnailUrl: string | null;
  channel: { handle: string; displayName: string; channelUrl: string };
  maxSegmentSec: number;
  suggestedSegment: Segment | null;
  verdict: 'OK' | 'UNKNOWN_LENGTH' | 'TOO_LONG' | 'NOT_ENOUGH_HOURS' | 'NO_CLIPS_LEFT';
  message: string;
  clipsLeft: number;
  /** Clips one run of a recording makes at most on this plan; null when only its length limits it. */
  clipsPerRun?: number | null;
}

/** Shortest part that can be clipped (MIN_SEGMENT_SEC on the server). */
const MIN_PART_SEC = 60;
/** Parts move in quarter minutes: fine enough to skip an intro, coarse enough to drag. */
const PART_STEP_SEC = 15;

/** True when the text looks like a single replay link rather than a channel. */
export function looksLikeReplay(raw: string) {
  return /twitch\.tv\/(?:[\w-]+\/)?videos\/\d+|youtu\.be\/[\w-]{11}|youtube\.com\/(?:watch\?.*v=|live\/)[\w-]{11}|kick\.com\/[\w-]+\/videos\/[0-9a-f-]{36}/i.test(raw);
}

/**
 * Paste one replay and clip it. The platform and channel come from the link. The timeline starts on the whole video, or
 * on the first stretch the plan allows, and either end can be dragged. "Also clip this channel's future streams"
 * watches the channel too (the same switch as "Auto-clip my next stream").
 *
 * With an `aside` (on /replays/new) it lays itself out in two columns: the video, its options and the `look` on the left;
 * what the run costs, the button and the smaller choices on the right, where they stay in view.
 */
export function ReplayStart({ initialUrl = '', style, onSubmitted, onImported, onChannel, submitLabel = 'Clip this replay', aside, look }: {
  aside?: React.ReactNode;
  /** The style choice, shown from the first moment: it can be made while the video is still being read. */
  look?: React.ReactNode;
  /** The look picked where the link was pasted; without one the channel's own is used. */
  style?: RunStyle | null;
  /** A link the person already gave somewhere else: it is checked at once, without pressing Continue again. */
  initialUrl?: string;
  /** Given: a pasted channel link is handed over here instead of being refused as "not a replay". */
  onChannel?: (link: string) => void;
  /** Given: a Google Drive, Dropbox or video file link is imported as an upload, and this gets the recording's id. */
  onImported?: (videoId: string) => void;
  onSubmitted: (result: { videoId: string; creatorId: string; platform: 'TWITCH' | 'YOUTUBE' | 'KICK' }) => void | Promise<void>;
  submitLabel?: string;
}) {
  const { token, workspace, notify } = useAuth();
  const [link, setLink] = useState(initialUrl);
  const automation = useAutomationPlan();
  const [watch, setWatch] = useState(false);
  // A plan limit refused the clip: the error gets an upgrade link.
  const [overLimit, setOverLimit] = useState(false);
  const upgrade = upgradeHref(workspace?.planTier);
  const [preview, setPreview] = useState<ReplayPreview | null>(null);
  const [segment, setSegment] = useState<Segment | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState<'checking' | 'clipping' | null>(null);
  // What to find, in the creator's words ("the ten funniest moments"); empty means the best moments.
  const [wanted, setWanted] = useState('');
  // The spoken language of this video; "auto" leaves the channel's setting (which detects it by default).
  const [language, setLanguage] = useState('auto');

  // The player's address, fixed when Play is pressed, so moving the handles does not reload it.
  const [playing, setPlaying] = useState<string | null>(null);
  const [host, setHost] = useState('');
  useEffect(() => { setHost(window.location.hostname); }, []);

  const checkedOnArrival = useRef('');
  useEffect(() => {
    if (!initialUrl) return;
    setLink(initialUrl);
    if (!token || checkedOnArrival.current === initialUrl) return;
    checkedOnArrival.current = initialUrl;
    void check(undefined, initialUrl);
    // Only a new link (or the session arriving) starts a check, not every render's new `check`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialUrl, token]);

  async function check(event?: React.FormEvent, url = link) {
    event?.preventDefault();
    if (!token || busy || !url.trim()) return;
    if (onChannel && parseChannelLink(url).kind === 'channel') { onChannel(url.trim()); return; }
    setBusy('checking');
    setError('');
    setOverLimit(false);
    if (onImported && isFileLink(url)) {
      try {
        onImported(await importFromLink(url, token, style));
      } catch (problem) {
        setError(problem instanceof Error ? problem.message : 'That link could not be imported. Try again.');
      }
      setBusy(null);
      return;
    }
    const res = await apiRequest<ReplayPreview>('/api/v1/replays/preview', { method: 'POST', token, body: { url: url.trim() } });
    setBusy(null);
    if (!res.ok || !res.json.data) {
      setPreview(null);
      setError(typeof res.json.error === 'string' ? res.json.error : 'Could not read that link. Check it and try again.');
      return;
    }
    setPreview(res.json.data);
    setSegment(res.json.data.suggestedSegment);
  }

  async function clip() {
    if (!token || busy || !preview) return;
    setBusy('clipping');
    setError('');
    setOverLimit(false);
    const res = await apiRequest<{ videoId: string; creatorId: string; platform: 'TWITCH' | 'YOUTUBE' | 'KICK' }>('/api/v1/replays', {
      method: 'POST', token, body: { url: link.trim(), rightsConfirmed: true, ...(segment ? { segment } : {}), ...(language !== 'auto' ? { spokenLanguage: language } : {}),
        ...(style || wanted.trim() ? { style: { ...style, ...(wanted.trim() ? { strategy: { mode: 'BEST', ask: wanted.trim() } } : {}) } } : {}) },
    });
    if (res.ok && res.json.data) {
      if (watch && automation) {
        const watched = await apiRequest(`/api/v1/creators/${encodeURIComponent(res.json.data.creatorId)}/watch`, {
          method: 'POST', token, body: { enabled: true },
        });
        if (!watched.ok) notify('Clipping started, but the channel could not be followed. Turn it on from the replay page.', 'error');
      }
      await onSubmitted(res.json.data);
      setBusy(null);
      return;
    }
    setBusy(null);
    const data = res.json.data as unknown as { suggestedSegment?: Segment } | undefined;
    if (res.json.errorCode === 'NEEDS_SEGMENT' && data?.suggestedSegment) setSegment(data.suggestedSegment);
    setOverLimit(res.status === 402);
    setError(typeof res.json.error === 'string' ? res.json.error : 'Could not start clipping. Try again.');
  }

  const blocked = preview && ['NO_CLIPS_LEFT', 'NOT_ENOUGH_HOURS'].includes(preview.verdict) && !segment;
  // The plan picked a part because the whole video does not fit; otherwise a part is the person's own choice.
  const planLimited = Boolean(preview?.suggestedSegment);
  const partLength = segment ? segment.endSec - segment.startSec : 0;
  // What this run makes and counts, before anything starts (the same rule the engine uses, clipSlots).
  const runLength = segment ? partLength : preview?.durationSec ?? 0;
  const cost = preview && runLength > 0 && preview.clipsLeft > 0 && !blocked ? clipsForRun(runLength, preview.clipsPerRun ?? null, preview.clipsLeft) : null;
  // The whole video is sent without a part, so the server clips it to its very end.
  const whole = preview ? { startSec: 0, endSec: preview.durationSec } : null;
  const maxPart = preview ? Math.min(preview.maxSegmentSec || preview.durationSec, preview.durationSec) : 0;
  function choosePart(part: Part) {
    setSegment(preview && !planLimited && part.startSec === 0 && part.endSec >= preview.durationSec ? null : part);
  }
  // Worth choosing a part only when the video is long enough to leave something out (two minimum parts).
  const showTimeline = Boolean(preview && preview.durationSec > 0 && (planLimited || (preview.verdict === 'OK' && preview.durationSec >= 2 * MIN_PART_SEC)));
  const uses = segment ? partLength : preview?.verdict === 'OK' ? preview.durationSec : 0;
  // A link that came from the paste box is being read: its video is on the way, so the box is not shown again.
  const arriving = Boolean(initialUrl) && link === initialUrl && !preview && !error && !isFileLink(initialUrl);

  const linkForm = (
    <div className="space-y-2">
      <form onSubmit={(e) => void check(e)} className="flex flex-col gap-2 sm:flex-row">
        <label htmlFor="replay-link" className="sr-only">Replay link</label>
        <div className="relative flex-1">
          <Link2 className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
          <input id="replay-link" value={link} autoFocus autoComplete="off" spellCheck={false}
            onChange={(e) => { setLink(e.target.value); setError(''); setPreview(null); setSegment(null); }}
            // A pasted video is read at once, without pressing Continue.
            onPaste={(e) => {
              const video = !busy && !link.trim() ? pastedVideo(e.clipboardData.getData('text')) : null;
              if (!video) return;
              e.preventDefault();
              setLink(video);
              void check(undefined, video);
            }}
            placeholder={onImported ? 'Paste a video link' : 'Paste a Twitch, YouTube or Kick replay link'}
            aria-describedby={error ? 'replay-error' : onImported ? 'replay-help' : undefined} aria-invalid={Boolean(error)}
            className="h-11 w-full rounded-md border border-border bg-background pl-9 pr-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-primary" />
        </div>
        <Button type="submit" className="h-11 px-5" disabled={!link.trim() || busy !== null}>
          {busy === 'checking' ? <><Loader2 className="mr-1.5 h-4 w-4 animate-spin motion-reduce:animate-none" /> Reading…</> : 'Continue'}
        </Button>
      </form>
      {!error && onImported && (
        <p id="replay-help" className="text-xs text-muted-foreground">
          Twitch, YouTube, Kick, Google Drive or Dropbox. Importing a file confirms you own it or may clip it.
        </p>
      )}
    </div>
  );

  const problem = error && (
    <p id="replay-error" role="alert" className="text-sm text-destructive">
      {error}
      {overLimit && <> <Link href={upgrade} className="whitespace-nowrap font-medium text-primary underline underline-offset-2">Upgrade</Link></>}
    </p>
  );

  // Known from the link alone, so the right picture is there before the platform has answered.
  const embed = linkEmbed(link);
  const still = preview?.thumbnailUrl ?? (embed?.kind === 'YOUTUBE' ? `https://i.ytimg.com/vi/${embed.id}/hqdefault.jpg` : null);
  // YouTube keeps three stills of every video, from about a quarter, half and three quarters of the way in.
  const frames = embed?.kind === 'YOUTUBE' ? [1, 2, 3].map((n) => `https://i.ytimg.com/vi/${embed.id}/mq${n}.jpg`) : [];
  const player = originalSrc(embed, { startSec: segment?.startSec ?? 0, endSec: segment?.endSec ?? preview?.durationSec ?? 0, host, autoplay: true });

  const loading = (
    <SkeletonRegion label="Reading the video" className="grid gap-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center">
        {still ? (
          // eslint-disable-next-line @next/next/no-img-element -- platform thumbnails come from several hosts
          <img src={still} alt="" className="aspect-video w-full shrink-0 rounded-lg bg-muted object-cover sm:w-64" />
        ) : <Skeleton className="aspect-video w-full rounded-lg sm:w-64" />}
        <div className="flex-1 space-y-2">
          <p className="flex items-center gap-2 text-sm"><Loader2 className="h-4 w-4 animate-spin text-muted-foreground motion-reduce:animate-none" aria-hidden /> Reading the video…</p>
          <Skeleton className="h-5 w-4/5" />
        </div>
      </div>
      <Skeleton className="h-16 w-full rounded-md" />
      <Skeleton className="h-10 w-full rounded-md" />
    </SkeletonRegion>
  );

  const details = preview && (
    <div className="space-y-6">
      <div className={cn('flex flex-col gap-4', !playing && 'sm:flex-row sm:items-center')}>
        {playing ? (
          <iframe title={preview.title} src={playing} className="aspect-video w-full rounded-lg bg-black"
            allow="autoplay; encrypted-media; picture-in-picture; fullscreen" allowFullScreen />
        ) : (
          <button type="button" disabled={!player} onClick={() => setPlaying(player)} aria-label={player ? `Play ${preview.title}` : preview.title}
            className={cn('group relative aspect-video w-full shrink-0 overflow-hidden rounded-lg bg-muted focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring', aside ? 'sm:w-64' : 'sm:w-40')}>
            {still ? (
              // eslint-disable-next-line @next/next/no-img-element -- platform thumbnails come from several hosts
              <img src={still} alt="" className="h-full w-full object-cover" />
            ) : <span className="flex h-full items-center justify-center"><PlatformIcon platform={preview.platform} className="h-6 w-6" /></span>}
            {player && (
              <span aria-hidden className="absolute bottom-2 left-2 flex h-10 w-10 items-center justify-center rounded-full bg-black/70 text-white transition-colors duration-150 group-hover:bg-black/90 motion-reduce:transition-none">
                <Play className="ml-0.5 h-4 w-4 fill-current" />
              </span>
            )}
          </button>
        )}
        <div className="min-w-0">
          <h2 className="line-clamp-2 font-display text-base font-semibold leading-snug">{preview.title}</h2>
          <p className="mt-1 flex items-center gap-1.5 text-xs text-muted-foreground">
            <PlatformIcon platform={preview.platform} className="h-3.5 w-3.5" /> {preview.channel.displayName}
            {preview.durationSec > 0 && <> · {length(preview.durationSec)}</>}
          </p>
          <Button variant="ghost" size="sm" className="-ml-3 mt-1 text-muted-foreground" disabled={busy !== null}
            onClick={() => { setPreview(null); setSegment(null); setLink(''); setError(''); setPlaying(null); }}>Change video</Button>
        </div>
      </div>

      {showTimeline && whole && (
        <div className="space-y-2">
          <PartTimeline part={segment ?? whole} duration={preview.durationSec} min={MIN_PART_SEC} max={maxPart} step={PART_STEP_SEC} onChange={choosePart} frames={frames} />
          {planLimited && (
            <p className="text-xs text-muted-foreground">
              Your plan clips up to {length(preview.maxSegmentSec)} at a time.{' '}
              <Link href={upgrade} className="whitespace-nowrap font-medium text-foreground underline underline-offset-2">Upgrade to clip all of it</Link>
            </p>
          )}
        </div>
      )}

      <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_12rem]">
        <label className="block space-y-1.5 text-sm">
          <span className="font-medium">What to find <span className="font-normal text-muted-foreground">(optional)</span></span>
          <Input value={wanted} maxLength={300} onChange={(event) => setWanted(event.target.value)} className="h-10 text-sm"
            placeholder="The funniest moments" />
        </label>
        <label className="block space-y-1.5 text-sm">
          <span className="font-medium">Spoken language</span>
          <Select value={language} onChange={(event) => setLanguage(event.target.value)} className="h-10">
            {SPOKEN_LANGUAGE_CHOICES.map((choice) => <option key={choice.code} value={choice.code}>{choice.label}</option>)}
          </Select>
        </label>
      </div>

      {automation ? (
        <label className="flex min-h-10 cursor-pointer items-center gap-2 text-sm">
          <input type="checkbox" className="accent-primary" checked={watch} onChange={(e) => setWatch(e.target.checked)} />
          Also clip {preview.channel.displayName}&apos;s future {preview.platform === 'YOUTUBE' ? 'videos' : 'streams'}
        </label>
      ) : Boolean(workspace?.clipsUsedThisPeriod) && (
        // Offered only to someone who has already seen a clip of theirs.
        <PlanOffer>Starter clips {preview.channel.displayName}&apos;s future {preview.platform === 'YOUTUBE' ? 'videos' : 'streams'} for you, with no pasting.</PlanOffer>
      )}
    </div>
  );

  const go = preview && (
    <div className="space-y-3">
      <div className="text-sm">
        {cost && <p className="font-medium">Up to {cost.most} {cost.most === 1 ? 'clip' : 'clips'}</p>}
        <p className={blocked ? 'text-warning' : 'text-muted-foreground'}>
          {uses > 0 ? `Uses ${length(uses)} of your monthly hours.` : preview.message}{' '}
          {preview.clipsLeft} {preview.clipsLeft === 1 ? 'clip' : 'clips'} left this month.
          {blocked && <> <Link href={upgrade} className="whitespace-nowrap font-medium text-primary underline underline-offset-2">Upgrade</Link></>}
        </p>
      </div>
      <Button size="lg" className="w-full" onClick={() => void clip()} disabled={busy !== null || Boolean(blocked)}>
        {busy === 'clipping' ? <><Loader2 className="mr-1.5 h-4 w-4 animate-spin motion-reduce:animate-none" /> Starting…</> : submitLabel}
      </Button>
      <p className="text-xs text-muted-foreground">By continuing, you confirm you own this video or may clip and repost it.</p>
    </div>
  );

  const waiting = arriving && !preview && (
    <Button size="lg" className="w-full" disabled>{submitLabel}</Button>
  );
  const main = preview ? details : arriving ? loading : linkForm;
  if (!aside) return <div className="space-y-6">{main}{problem}{go}</div>;
  return (
    <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_20rem] lg:items-start lg:gap-12">
      <div className="min-w-0 space-y-4">{main}{!preview && problem}{(preview || arriving) && look && <div className="pt-4">{look}</div>}</div>
      <aside aria-label="Start" className="space-y-4 lg:sticky lg:top-20">
        {preview && problem}
        {go}{waiting}
        {(preview || arriving) && aside}
      </aside>
    </div>
  );
}
