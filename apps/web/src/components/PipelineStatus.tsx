'use client';

import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import Link from 'next/link';
import { AlertTriangle, Bell, Loader2, Lock } from 'lucide-react';
import { useAuth } from '@/components/providers/AuthProvider';
import { ProfilePhoto, Thumbnail } from '@/components/ui/profile-photo';
import { apiRequest } from '@/lib/saas-types';
import { cn } from '@/lib/utils';
import { friendlyError } from '@/lib/humanize';
import { Button } from '@/components/ui/button';
import { recordingHref } from '@/lib/recording-link';
import { PLANS_HREF } from '@/lib/upgrade';

type Stage = 'WAITING_FOR_STREAM' | 'CLIPPING_LIVE' | 'QUEUED' | 'FINDING_MOMENTS' | 'RETRYING' | 'RENDERING' | 'HELD_BY_PLAN' | 'PAUSED';
export type PipelineItem = {
  videoId: string; title: string; thumbnailUrl: string | null;
  /** How the recording came in, which decides the page it opens (recordingHref). */
  detectionSource?: string;
  creator: { id: string; displayName: string; avatarUrl: string | null };
  stage: Stage; detail: string | null; since: string; nextAttemptAt: string | null;
  clipsTotal: number; clipsFinished: number;
  /** Rendered and in review (or approved) while the rest are still being made. */
  clipsReady?: number;
  /** Why the plan holds it: RECORDING_LENGTH (longer than the plan allows), ANALYSIS_HOURS or CLIP_QUOTA. */
  hold?: string | null;
  /** CLIPPING_LIVE: how far into the stream live clipping has looked, in seconds. */
  liveCoveredSec?: number | null;
};
type PipelineStatus = {
  items: PipelineItem[]; working: number; held: number; workerOnline: boolean; workerSeenAt: string | null;
  /** Every channel's automatic clipping is off. */
  paused?: boolean;
};

/*
 * One poller shared by every component on the page: every 8 seconds while something is being worked
 * on, every minute otherwise, and never while the tab is hidden.
 */
let snapshot: PipelineStatus | null = null;
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setTimeout> | undefined;
let currentToken: string | null = null;

let polling = false;

async function poll() {
  clearTimeout(timer);
  // Every component on the page listens for the tab coming back into view; one request answers all of them.
  if (polling) return;
  polling = true;
  try {
    await pollOnce();
  } finally {
    polling = false;
  }
  if (currentToken && listeners.size) timer = setTimeout(() => void poll(), snapshot?.working ? 8_000 : 60_000);
}

async function pollOnce() {
  if (!currentToken || !listeners.size) return;
  if (document.visibilityState === 'visible') {
    const res = await apiRequest<PipelineStatus>('/api/v1/pipeline/status', { token: currentToken }).catch(() => null);
    if (res?.ok && res.json.data) {
      snapshot = res.json.data;
      listeners.forEach((notify) => notify());
    }
  }
}

function subscribe(token: string | null) {
  return (notify: () => void) => {
    listeners.add(notify);
    if (token !== currentToken) { currentToken = token; snapshot = null; }
    if (listeners.size === 1) void poll();
    const onVisible = () => { if (document.visibilityState === 'visible') void poll(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      listeners.delete(notify);
      document.removeEventListener('visibilitychange', onVisible);
      if (!listeners.size) clearTimeout(timer);
    };
  };
}

export function usePipelineStatus() {
  const { token } = useAuth();
  const subscribeWithToken = React.useMemo(() => subscribe(token), [token]);
  return useSyncExternalStore(subscribeWithToken, () => snapshot, () => null);
}

function minutesSince(iso: string) {
  const minutes = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60_000));
  return minutes < 1 ? 'just started' : minutes === 1 ? '1 min' : minutes < 60 ? `${minutes} min` : `${Math.round(minutes / 60)} h`;
}

/**
 * Reasons a recording waits on purpose, not after a failure: YouTube's captions are not out yet (or YouTube is
 * limiting caption downloads), or the platform is still processing the broadcast. Shown calmly, with the next check.
 */
const PLANNED_WAIT = /^(Waiting for YouTube captions|YouTube is limiting caption downloads|The broadcast is still live or processing|The recording is not available yet)/;
export function isPlannedWait(item: Pick<PipelineItem, 'stage' | 'detail'>) {
  return item.stage === 'RETRYING' && PLANNED_WAIT.test(item.detail ?? '');
}

function nextCheck(iso: string | null) {
  if (!iso) return '';
  const minutes = Math.round((new Date(iso).getTime() - Date.now()) / 60_000);
  return minutes <= 0 ? ' Checking again now.' : ` Next check in ${minutes === 1 ? '1 min' : `${minutes} min`}.`;
}

/** Stream time as 1:40:00 (or 25:00 under an hour). */
function streamTime(seconds: number) {
  const total = Math.max(0, Math.floor(seconds));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const pad = (n: number) => String(n).padStart(2, '0');
  return h ? `${h}:${pad(m)}:${pad(total % 60)}` : `${m}:${pad(total % 60)}`;
}

/** Plain-language description of where a recording is. */
export function describeStage(item: PipelineItem, workerOnline: boolean) {
  switch (item.stage) {
    case 'WAITING_FOR_STREAM': return 'Live now. Clipping starts when the stream ends.';
    case 'CLIPPING_LIVE': {
      const covered = item.liveCoveredSec ?? 0;
      if (!covered) return 'Clipping live. First clips arrive about 25 minutes in.';
      return `Clipping live: covered up to ${streamTime(covered)}, ${item.clipsTotal} ${item.clipsTotal === 1 ? 'clip' : 'clips'}`;
    }
    case 'QUEUED': return workerOnline ? 'Starting shortly.' : 'Clipping is briefly paused. It resumes on its own.';
    case 'FINDING_MOMENTS': return `Finding the best moments (${minutesSince(item.since)})`;
    case 'RETRYING': return isPlannedWait(item)
      ? `${item.detail}${nextCheck(item.nextAttemptAt)}`
      // While clip making is paused on our side, the banner above says so once; each row waits quietly.
      : !workerOnline ? 'Waiting. It continues on its own.'
      : friendlyError(item.detail, 'Clipping failed. Trying again automatically.');
    case 'RENDERING': {
      // The first clips can be reviewed while the rest are made: say so instead of a bare count.
      const ready = item.clipsReady ?? 0;
      const left = item.clipsTotal - item.clipsFinished;
      return ready > 0
        ? `${ready} ${ready === 1 ? 'clip' : 'clips'} ready · making ${left} more`
        : `Making clips: ${item.clipsFinished} of ${item.clipsTotal} done`;
    }
    case 'HELD_BY_PLAN': return friendlyError(item.detail, 'Over this plan’s limit. Upgrade to continue.');
    case 'PAUSED': return 'Auto clipping is off for this creator.';
  }
}

const STEPS = ['Found', 'Finding moments', 'Making clips', 'Ready for review'] as const;
function stepIndex(stage: Stage) {
  if (stage === 'RENDERING') return 2;
  if (stage === 'FINDING_MOMENTS' || stage === 'CLIPPING_LIVE') return 1;
  return 0;
}

/** Found, Finding moments, Making clips, Ready for review, with the current step highlighted. */
function Steps({ stage, moving = true }: { stage: Stage; moving?: boolean }) {
  const current = stepIndex(stage);
  return (
    <ol className="mt-2 flex items-center gap-1" aria-label="Progress">
      {STEPS.map((label, index) => (
        <li key={label} className="flex flex-1 flex-col gap-1" aria-current={index === current ? 'step' : undefined}>
          <span className={cn('h-1 rounded-full', index < current ? 'bg-foreground' : index === current ? cn('bg-foreground/60', moving && 'animate-pulse motion-reduce:animate-none') : 'bg-muted')} />
          <span className={cn('text-xs', index === current ? 'text-foreground' : 'text-muted-foreground')}>{label}</span>
        </li>
      ))}
    </ol>
  );
}

/** Stages a recording can be taken out of the queue at: not while it is being checked or its clips are made. */
const SKIPPABLE: readonly Stage[] = ['WAITING_FOR_STREAM', 'QUEUED', 'RETRYING', 'HELD_BY_PLAN', 'PAUSED'];

/** Clips the plan's longest stretch from the start of a recording that is longer than the plan allows. */
function ClipPartButton({ videoId }: { videoId: string }) {
  const { token, notify } = useAuth();
  const [busy, setBusy] = useState(false);
  const clipPart = async () => {
    setBusy(true);
    const res = await apiRequest<{ startSec: number; endSec: number }>(`/api/v1/monitor/videos/${encodeURIComponent(videoId)}/clip-part`, { method: 'POST', token }).catch(() => null);
    setBusy(false);
    if (!res?.ok) { notify(friendlyError(res?.json.error, 'Could not clip part of the recording. Try again.'), 'error'); return; }
    const hours = Math.round(((res.json.data?.endSec ?? 0) - (res.json.data?.startSec ?? 0)) / 360) / 10;
    notify(`Clipping the first ${hours} ${hours === 1 ? 'hour' : 'hours'}.`, 'success');
    void poll();
  };
  return (
    <button type="button" onClick={() => void clipPart()} disabled={busy}
      className="min-h-9 rounded-md border border-border px-3 text-xs font-medium text-foreground hover:bg-secondary disabled:opacity-50">
      {busy ? 'Starting…' : 'Clip first part'}
    </button>
  );
}

/** Takes one recording out of the queue ("Find moments" on its page puts it back). */
function SkipButton({ videoId }: { videoId: string }) {
  const { token } = useAuth();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const skip = async () => {
    setBusy(true);
    setError(null);
    const res = await apiRequest(`/api/v1/monitor/videos/${encodeURIComponent(videoId)}/skip`, { method: 'POST', token }).catch(() => null);
    setBusy(false);
    if (!res?.ok) setError(friendlyError(res?.json.error, 'Could not skip the recording. Try again.'));
    else void poll();
  };
  return (
    <div className="shrink-0 self-center text-right">
      <button type="button" onClick={() => void skip()} disabled={busy} aria-label="Skip this recording"
        className="min-h-9 rounded-md px-3 text-xs font-medium text-muted-foreground hover:bg-secondary hover:text-foreground disabled:opacity-50 pointer-coarse:min-h-11">
        {busy ? 'Skipping…' : 'Skip'}
      </button>
      {error && <p role="alert" className="mt-1 max-w-40 text-xs text-destructive">{error}</p>}
    </div>
  );
}

function ItemRow({ item, workerOnline, reviewLink, shared }: {
  item: PipelineItem; workerOnline: boolean; reviewLink?: boolean;
  /** The reason the list already gives above its rows. */
  shared?: string | null;
}) {
  const ready = item.clipsReady ?? 0;
  const href = recordingHref({ id: item.videoId, detectionSource: item.detectionSource });
  const says = describeStage(item, workerOnline);
  return (
    <li className="flex flex-wrap items-center gap-x-4 gap-y-3 px-4 py-3 sm:flex-nowrap">
      <Link href={href} className="shrink-0">
        <Thumbnail src={item.thumbnailUrl} className="aspect-video w-24 sm:w-32" />
      </Link>
      <div className="min-w-0 flex-1">
        <Link href={href} className="line-clamp-1 text-sm font-medium underline-offset-4 hover:underline">{item.title}</Link>
        <div className="mt-0.5 flex items-center gap-1.5 text-xs text-muted-foreground">
          <ProfilePhoto src={item.creator.avatarUrl} name={item.creator.displayName} size={16} />
          <span className="truncate">{item.creator.displayName}</span>
        </div>
        <p className={cn('mt-1 text-xs', item.stage === 'HELD_BY_PLAN' ? 'text-warning' : 'text-muted-foreground')}>
          {says === shared ? 'Waiting to try again.' : says}
          {item.stage === 'HELD_BY_PLAN' && <> <Link href={PLANS_HREF} className="underline">Upgrade</Link></>}
        </p>
        {/* The steps show only while something moves along them. */}
        {item.stage !== 'HELD_BY_PLAN' && item.stage !== 'PAUSED' && item.stage !== 'RETRYING' && <Steps stage={item.stage} moving={workerOnline} />}
      </div>
      {reviewLink && ready > 0 && (
        <Link href={`/approvals?recording=${encodeURIComponent(item.videoId)}`}
          className="inline-flex min-h-9 shrink-0 items-center self-center rounded-md border border-border px-3 text-xs font-medium text-foreground hover:bg-secondary">
          Review {ready}
        </Link>
      )}
      {item.stage === 'HELD_BY_PLAN' && item.hold === 'RECORDING_LENGTH' && (
        <div className="shrink-0 self-center"><ClipPartButton videoId={item.videoId} /></div>
      )}
      {SKIPPABLE.includes(item.stage) && !(reviewLink && ready > 0) && <SkipButton videoId={item.videoId} />}
    </li>
  );
}

/** Pause or resume automatic clipping for every channel, and take every waiting recording out of the queue. */
function QueueControls({ paused, canClear }: { paused: boolean; canClear: boolean }) {
  const { token, notify } = useAuth();
  const [busy, setBusy] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const act = async (path: string, body: unknown, done: (data: Record<string, number | boolean>) => string) => {
    setBusy(true);
    const res = await apiRequest<Record<string, number | boolean>>(path, { method: 'POST', token, body }).catch(() => null);
    setBusy(false);
    setConfirmClear(false);
    if (!res?.ok) { notify(friendlyError(res?.json.error, path.endsWith('/clear-queue') ? 'Could not clear the queue. Try again.'
      : paused ? 'Could not resume auto clipping. Try again.' : 'Could not pause auto clipping. Try again.'), 'error'); return; }
    notify(done(res.json.data ?? {}), 'success');
    void poll();
  };
  const button = 'min-h-8 rounded-md px-3 text-xs font-medium text-muted-foreground hover:bg-secondary hover:text-foreground disabled:opacity-50 pointer-coarse:min-h-11';
  const cleared = (data: Record<string, number | boolean>) => {
    const skipped = Number(data.skipped ?? 0);
    const running = Number(data.running ?? 0);
    return `${skipped} ${skipped === 1 ? 'recording' : 'recordings'} taken out of the queue.${running ? ` ${running} being checked right now will finish.` : ''}`;
  };
  return (
    <div className="flex items-center gap-1.5">
      <button type="button" disabled={busy} className={button}
        onClick={() => void act('/api/v1/monitor/pause', { paused: !paused },
          () => (paused ? 'Auto clipping is on again.' : 'Auto clipping is paused. Recordings being checked right now finish.'))}>
        {paused ? 'Resume' : 'Pause'}
      </button>
      {canClear && (confirmClear ? (
        <button type="button" disabled={busy} className={cn(button, 'text-destructive hover:text-destructive')}
          onClick={() => void act('/api/v1/monitor/clear-queue', undefined, cleared)}>
          Yes, clear queue
        </button>
      ) : (
        <button type="button" disabled={busy} className={button} onClick={() => setConfirmClear(true)}
          title="Take every waiting recording out of the queue. Find moments on a recording puts it back.">
          Clear queue
        </button>
      ))}
    </div>
  );
}

/** Offers a browser notification when clips are ready, so nobody has to keep the page open. */
function NotifyOptIn() {
  const [permission, setPermission] = useState<NotificationPermission | 'unsupported'>('unsupported');
  useEffect(() => { setPermission(typeof Notification === 'undefined' ? 'unsupported' : Notification.permission); }, []);
  if (permission !== 'default') return null;
  return (
    <Button type="button" size="sm" variant="ghost" className="text-muted-foreground pointer-coarse:min-h-11"
      onClick={() => void Notification.requestPermission().then(setPermission)}>
      <Bell className="h-3.5 w-3.5" aria-hidden="true" /> Notify me when ready
    </Button>
  );
}

/** Recordings that failed a step and are tried again by themselves, all for the same reason: said once, above them. */
function sharedRetry(items: PipelineItem[], workerOnline: boolean): string | null {
  const failed = items.filter((item) => item.stage === 'RETRYING' && !isPlannedWait(item)).map((item) => describeStage(item, workerOnline));
  return workerOnline && failed.length > 1 && new Set(failed).size === 1 ? failed[0]! : null;
}

/** Nothing is being worked on: every recording waits to be tried again. */
const onlyRetrying = (items: PipelineItem[]) => items.length > 0 && items.every((item) => item.stage === 'RETRYING');

/** Everything between "found on the channel" and "ready for review", for the Approval queue and Dashboard. */
export function PipelineList({ className, reviewLinks, hideHint }: {
  className?: string;
  /** "Review n" on recordings whose first clips are ready. */
  reviewLinks?: boolean;
  /** Leave out "Clips appear in the Approval queue…", for the Approval queue page itself. */
  hideHint?: boolean;
}) {
  const status = usePipelineStatus();
  if (!status) return null;
  const working = status.items.filter((item) => item.stage !== 'HELD_BY_PLAN' && item.stage !== 'PAUSED');
  const held = status.items.filter((item) => item.stage === 'HELD_BY_PLAN');
  const pausedItems = status.items.filter((item) => item.stage === 'PAUSED');
  if (!working.length && !held.length) {
    // Paused with nothing moving: still show how to resume.
    if (!status.paused) return null;
    return (
      <section className={cn('flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-card px-4 py-3', className)}>
        <p className="text-xs text-muted-foreground">
          Auto clipping is paused{pausedItems.length ? `: ${pausedItems.length} ${pausedItems.length === 1 ? 'recording waits' : 'recordings wait'}` : ''}. New recordings are not checked.
        </p>
        <QueueControls paused canClear={pausedItems.length > 0} />
      </section>
    );
  }
  const shared = sharedRetry(working, status.workerOnline);
  const retrying = onlyRetrying(working);
  const partable = held.some((item) => item.hold === 'RECORDING_LENGTH');
  return (
    <section className={cn('rounded-lg border border-border bg-card', className)} aria-live="polite">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-3">
        <h2 className="flex items-center gap-2 font-display text-sm font-semibold">
          {working.length > 0 && !retrying && status.workerOnline && <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" aria-hidden="true" />}
          {working.length ? `${retrying ? 'Waiting to try again:' : 'Working on'} ${working.length} ${working.length === 1 ? 'video' : 'videos'}` : status.paused ? 'Auto clipping is paused' : 'Waiting on your plan'}
        </h2>
        {/* Nothing runs while the plan holds everything: the way on is an upgrade, not a pause. Resume always shows. */}
        <div className="flex flex-wrap items-center gap-1">
          {!hideHint && working.length > 0 && <NotifyOptIn />}
          {(working.length > 0 || status.paused) && <QueueControls paused={Boolean(status.paused)} canClear={working.length > 0 || pausedItems.length > 0} />}
          {!working.length && <Button variant="outline" asChild><Link href={PLANS_HREF}>Upgrade</Link></Button>}
        </div>
      </div>
      {!status.workerOnline && working.length > 0 && (
        <p className="flex items-center gap-2 border-b border-border bg-warning/10 px-4 py-2 text-xs text-warning">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" /> Clip making is paused on our side. These continue on their own; you don't need to do anything.
        </p>
      )}
      {shared && (
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-border bg-muted/40 px-4 py-3">
          <p className="min-w-0 flex-1 basis-72 text-sm text-muted-foreground">{shared}</p>
          {/upload the video/i.test(shared) && <Button variant="outline" asChild><Link href="/sources?upload=1">Upload a video</Link></Button>}
        </div>
      )}
      {working.length > 0 && (
        <ul className="divide-y divide-border">
          {working.map((item) => <ItemRow key={item.videoId} item={item} workerOnline={status.workerOnline} reviewLink={reviewLinks} shared={shared} />)}
        </ul>
      )}
      {held.length > 0 && (
        <details className="border-t border-border first:border-t-0">
          <summary className="cursor-pointer px-4 py-3 text-xs text-muted-foreground hover:text-foreground">
            <Lock className="mr-1.5 inline h-3 w-3" aria-hidden="true" />
            {held.length} {held.length === 1 ? 'video is' : 'videos are'} over this plan’s limits.
            {partable ? ' Clip a part of a long one now, or upgrade to clip all of it.' : ' They continue automatically after an upgrade.'}
          </summary>
          <ul className="divide-y divide-border">
            {held.map((item) => <ItemRow key={item.videoId} item={item} workerOnline={status.workerOnline} />)}
          </ul>
        </details>
      )}
    </section>
  );
}

/**
 * While the tab is in the background, new clips show in its title ("(3) ...") and, when the person allowed it, as a
 * browser notification. The count clears when they come back to the tab.
 */
let unseenReady = 0;
let baseTitle: string | null = null;
function announceReady(count: number, title: string) {
  if (typeof document === 'undefined' || document.visibilityState === 'visible') return;
  unseenReady += count;
  baseTitle ??= document.title;
  document.title = `(${unseenReady}) ${baseTitle}`;
  const reset = () => {
    if (document.visibilityState !== 'visible') return;
    unseenReady = 0;
    if (baseTitle) document.title = baseTitle;
    baseTitle = null;
    document.removeEventListener('visibilitychange', reset);
  };
  document.addEventListener('visibilitychange', reset);
  if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
    const note = new Notification(`${count} ${count === 1 ? 'clip is' : 'clips are'} ready`, { body: `From "${title}". Open the Approval queue to review.`, tag: 'clips-ready' });
    note.onclick = () => { window.focus(); window.location.assign('/approvals'); note.close(); };
  }
}

/** Header pill: shows the engine is working, and tells the user when new clips are ready. */
export function PipelineIndicator() {
  const status = usePipelineStatus();
  const { notify, token } = useAuth();
  const [open, setOpen] = useState(false);
  const previous = useRef<Map<string, Stage> | null>(null);
  const panel = useRef<HTMLDivElement>(null);

  // A recording that left the list just finished. Ask what happened: clips may be ready for review, or
  // none were made (for example no moment matched the creator's rules), and the user should know which.
  useEffect(() => {
    if (!status) return;
    const now = new Map(status.items.map((item) => [item.videoId, item.stage]));
    const finished = previous.current
      ? [...previous.current].filter(([id, stage]) => !now.has(id) && (stage === 'RENDERING' || stage === 'FINDING_MOMENTS')).map(([id]) => id)
      : [];
    previous.current = now;
    if (!finished.length || !token) return;
    void apiRequest<{ videoId: string; title: string; clipsReady: number; outcome: string; reason: string | null }[]>(
      `/api/v1/pipeline/outcomes?ids=${finished.map(encodeURIComponent).join(',')}`, { token },
    ).then((res) => {
      for (const result of res.ok && res.json.data ? res.json.data : []) {
        const title = result.title.length > 60 ? `${result.title.slice(0, 57)}…` : result.title;
        if (result.outcome === 'CLIPS_READY') {
          announceReady(result.clipsReady, title);
          notify(`${result.clipsReady} new ${result.clipsReady === 1 ? 'clip' : 'clips'} from "${title}" ${result.clipsReady === 1 ? 'is' : 'are'} ready in the Approval queue.`, 'success');
        } else if (result.outcome === 'NO_CLIPS' || result.outcome === 'HELD_BY_PLAN') {
          notify(`No clips from "${title}". ${friendlyError(result.reason, 'Nothing in it passed the creator’s rules.')}`, 'info');
        }
      }
    }).catch(() => undefined);
  }, [notify, status, token]);

  useEffect(() => {
    if (!open) return;
    const close = (event: MouseEvent) => { if (!panel.current?.contains(event.target as Node)) setOpen(false); };
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', escape);
    return () => { document.removeEventListener('mousedown', close); document.removeEventListener('keydown', escape); };
  }, [open]);

  if (!status || (!status.working && !status.held)) return null;
  const working = status.working;
  const retrying = onlyRetrying(status.items.filter((item) => item.stage !== 'HELD_BY_PLAN' && item.stage !== 'PAUSED'));
  const label = working
    ? (status.workerOnline ? `${retrying ? 'Trying again' : 'Making clips'} · ${working}` : `Clipping paused · ${working}`)
    : `${status.held} paused by plan limit`;

  return (
    <div ref={panel} className="relative">
      <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} aria-haspopup="dialog" aria-label={label}
        className={cn('inline-flex h-8 items-center gap-1.5 rounded-full border px-2.5 text-xs font-medium sm:px-3',
          working && status.workerOnline ? 'border-border bg-background text-foreground' : 'border-warning/50 bg-warning/10 text-warning')}>
        {working && status.workerOnline
          ? <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground" aria-hidden="true" />
          : working ? <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" /> : <Lock className="h-3.5 w-3.5" aria-hidden="true" />}
        <span className="sm:hidden" aria-hidden="true">{working || status.held}</span>
        <span className="hidden sm:inline">{label}</span>
      </button>
      {open && (
        <div role="dialog" aria-label="Clipping progress"
          className="absolute right-0 z-40 mt-2 w-[min(24rem,calc(100vw-2rem))] max-h-[70vh] origin-top-right overflow-y-auto rounded-lg border border-border glass-panel animate-pop">
          <PipelineList className="rounded-none border-0" />
          <div className="border-t border-border px-4 py-2 text-right">
            <Link href="/approvals" className="text-xs text-primary hover:underline" onClick={() => setOpen(false)}>Open Approval queue</Link>
          </div>
        </div>
      )}
    </div>
  );
}
