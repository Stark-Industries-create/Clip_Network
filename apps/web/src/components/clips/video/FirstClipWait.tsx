'use client';

import React, { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { Bell, Check } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { PageStack, Panel, Section } from '@/components/ui/section';
import { VerifyEmailNudge } from '@/components/VerifyEmailNudge';
import { ClipRecordingConfirm } from '@/components/clips/ClipRecordingConfirm';
import { MomentCard } from '@/components/clips/MomentCard';
import { clock } from '@/components/ReplayStart';
import { timeLeftLabel, WAIT_STEPS, waitState } from '@/lib/wait-estimate';
import { upgradeHref } from '@/lib/upgrade';
import { cn } from '@/lib/utils';
import { nextLabel, type ReplayStatus, type Wait } from '@/lib/replay-page';
import { beingMade } from '@/lib/video-flow';
import { Progress } from '@/components/ui/progress';
import { Skeleton } from '@/components/ui/skeleton';
import { Thumbnail } from '@/components/ui/profile-photo';

/**
 * The wait for the first clip of a recording: the three steps it really goes through, an honest estimate of the time
 * left, and the moments found so far, playable from the original. A recording that waits for a person says what for,
 * with the one button that moves it on.
 */
export function FirstClipWait({ status, wait: now, loadedAt, canMake, planTier, alerts, onAskForAlerts, onStarted, onMore, onNext, moreBusy }: {
  /** Makes the clips a plan's per-recording cap held back. */
  onMore: () => void;
  /** Checks the next stretch of a long video. */
  onNext: () => void;
  moreBusy: boolean;
  status: ReplayStatus;
  wait: Wait;
  /** When `status` arrived, so the estimate keeps counting between polls. */
  loadedAt: number;
  canMake: boolean;
  planTier: string | null | undefined;
  alerts: NotificationPermission | 'unsupported';
  onAskForAlerts: () => void;
  onStarted: () => Promise<void>;
}) {
  const { video } = status;
  const [confirming, setConfirming] = useState(false);
  const [, setTick] = useState(0);
  const shownLeft = useRef<number | null>(null);
  // Once a second, so the time left and the bar move between polls instead of jumping every few seconds.
  useEffect(() => {
    if (!now.steps) return;
    const timer = setInterval(() => setTick((n) => n + 1), 1000);
    return () => clearInterval(timer);
  }, [now.steps]);

  const wait = waitState({
    detectionStatus: video.detectionStatus,
    analysisProgress: video.analysisProgress,
    analysisElapsedSec: video.analysisElapsedSec == null ? null : video.analysisElapsedSec + Math.max(0, (Date.now() - loadedAt) / 1000),
    durationSec: (video.segment ? video.segment.endSec - video.segment.startSec : video.durationSec) / (video.parts?.total ?? 1),
    clips: status.clips,
  });
  // The estimate eases towards each new reading instead of jumping, and counts down a second at a time.
  if (wait.remainingSec == null) shownLeft.current = null;
  else shownLeft.current = shownLeft.current == null ? wait.remainingSec
    : Math.max(0, shownLeft.current + (wait.remainingSec - shownLeft.current) * 0.2);
  const leftLabel = wait.slow ? 'Taking longer than usual' : shownLeft.current != null ? timeLeftLabel(shownLeft.current) : null;
  // The line under the step under way: what it is doing now, when that says more than the step's own name.
  const found = status.draftMoments.length;
  const note = wait.step !== 1 ? now.label : found ? `${found} ${found === 1 ? 'moment' : 'moments'} found so far. Checking their exact edges` : null;

  // The moments found so far, playable from the original right away, while their clips are made.
  const moments = status.clips.length
    ? status.clips.filter(beingMade).map((clip) => ({ key: clip.id, startSec: clip.startSec, endSec: clip.endSec, words: clip.excerpt || clip.title,
      status: clip.executionStatus === 'RUNNING' ? 'Making the clip…' : 'Clip next' }))
    : status.draftMoments.map((moment, index) => ({ key: `draft-${index}`, startSec: moment.startSec, endSec: moment.endSec,
      words: moment.transcript, status: 'Found in the captions' }));

  return (
    <PageStack className="max-w-5xl">
      <Panel
        live
        title={now.stuck ? 'This recording is waiting' : 'Making your first clip'}
        action={now.steps && leftLabel ? <span aria-live="off" className="font-mono text-xs tabular-nums text-muted-foreground">{leftLabel}</span> : undefined}
        bodyClassName="grid gap-6 p-6 md:grid-cols-[minmax(0,20rem)_minmax(0,1fr)] md:gap-8"
      >
        {/* The video itself, so it is plain which one this is about. The light passes over it only while it is worked on. */}
        <div className={cn('self-start overflow-hidden rounded-lg', now.steps && 'cn-shimmer')}>
          <Thumbnail src={video.thumbnailUrl} className="aspect-video h-auto w-full object-cover" />
        </div>
        <div className="min-w-0 space-y-4">
        {now.steps ? (
          <>
            {/* Eases over the poll interval, so it creeps forward instead of jumping every few seconds. */}
            <Progress className="rounded bg-muted" label="Progress towards the first clip" value={wait.share * 100}
              barClassName="rounded-none bg-foreground duration-[4000ms] ease-linear" />
            <ol className="space-y-2.5" aria-label="Steps">
              {WAIT_STEPS.map((label, index) => {
                const done = index < wait.step;
                const current = index === wait.step;
                return (
                  <li key={label} className="flex items-start gap-3 text-sm" aria-current={current ? 'step' : undefined}>
                    <span className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border ${
                      done ? 'border-success bg-success text-background' : current ? 'border-foreground' : 'border-border'}`} aria-hidden="true">
                      {done ? <Check className="h-3 w-3" strokeWidth={3} />
                        : current ? <span className="h-1.5 w-1.5 rounded-full bg-foreground motion-safe:animate-pulse" /> : null}
                    </span>
                    <span className="min-w-0">
                      <span className={current ? 'font-medium text-foreground' : 'text-muted-foreground'}>
                        {label}{done && <span className="sr-only"> (done)</span>}
                      </span>
                      {current && note && <span className="block text-xs text-muted-foreground">{note}</span>}
                    </span>
                  </li>
                );
              })}
            </ol>
          </>
        ) : <p className="max-w-prose text-sm text-muted-foreground">{now.label}</p>}

        {now.way === 'upgrade' && <Button size="lg" asChild><Link href={upgradeHref(planTier)}>Upgrade</Link></Button>}
        {now.way === 'more' && canMake && <Button size="lg" disabled={moreBusy} onClick={onMore}>{moreBusy ? 'Starting…' : 'Make more clips'}</Button>}
        {now.way === 'find' && canMake && (confirming
          ? <ClipRecordingConfirm videoId={video.id} creatorId={status.creator.id} onCancel={() => setConfirming(false)}
              onDone={async () => { await onStarted(); setConfirming(false); }} />
          : <Button size="lg" onClick={() => setConfirming(true)}>Find moments</Button>)}
        {now.way === 'next' && canMake && video.nextStretch && (
          <Button size="lg" pending={moreBusy} onClick={onNext}>{nextLabel(video.nextStretch)}</Button>
        )}
        {now.way === 'new-video' && canMake && (
          <Button size="lg" asChild>
            {status.creator.platform === 'UPLOAD' ? <Link href="/sources?upload=1">Upload a video</Link> : <Link href="/clips/new">Clip another video</Link>}
          </Button>
        )}
        {!now.stuck && <VerifyEmailNudge when="waiting" />}
        {!now.stuck && (
          <div className="flex flex-wrap items-center gap-3 border-t border-border pt-4 text-xs text-muted-foreground">
            <span>{alerts === 'granted' ? 'You can close this page. This browser tells you when the clip is ready.' : 'You can close this page. We send you an alert when the clip is ready.'}</span>
            <span className="flex flex-wrap gap-2">
              {alerts === 'default' && <Button variant="outline" onClick={onAskForAlerts}><Bell aria-hidden className="h-4 w-4" /> Also tell me in this browser</Button>}
              {canMake && <Button variant="ghost" asChild><Link href="/dashboard">Clip another video</Link></Button>}
            </span>
          </div>
        )}
        </div>
      </Panel>
      {/* The places the moments will take, so the page already has its shape while the first ones are looked for. */}
      {now.steps && moments.length === 0 && (
        <Section title="Moments" description="They appear here as they are found.">
          <div aria-hidden className="grid gap-2 sm:grid-cols-3">
            {[0, 1, 2].map((n) => <Skeleton key={n} className="h-32 rounded-lg" />)}
          </div>
        </Section>
      )}
      {moments.length > 0 && (
        <Section id="moments" title="Moments found so far" count={moments.length}
          description={!status.clips.length ? 'Picked from what is said. Exact edges and the vertical clips come next.' : undefined}>
          <div className="grid gap-2 sm:grid-cols-2">
            {moments.map((moment, index) => (status.creator.platform === 'UPLOAD' ? (
              // An uploaded file plays nowhere else, so there is no original to open.
              <article key={moment.key} className="space-y-2 rounded-lg border border-border p-3 text-xs surface">
                <p className="flex justify-between gap-2 text-muted-foreground"><span className="font-mono tabular-nums">{clock(moment.startSec)}</span><span>{moment.status}</span></p>
                <p className="line-clamp-3 text-sm leading-snug">&ldquo;{moment.words}&rdquo;</p>
              </article>
            ) : (
              <MomentCard key={moment.key} startSec={moment.startSec} endSec={moment.endSec} words={moment.words} status={moment.status}
                embed={status.embed} videoUrl={video.videoUrl} strongest={index === 0} />
            )))}
          </div>
        </Section>
      )}
    </PageStack>
  );
}
