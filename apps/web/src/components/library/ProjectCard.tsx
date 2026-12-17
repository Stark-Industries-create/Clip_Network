'use client';

import React, { useEffect, useRef } from 'react';
import Link from 'next/link';
import { Film } from 'lucide-react';
import { ClipRecordingConfirm } from '@/components/clips/ClipRecordingConfirm';
import { clock } from '@/components/ReplayStart';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { Thumbnail } from '@/components/ui/profile-photo';
import { recordingHref } from '@/lib/recording-link';
import {
  canFindMoments, canSkip, heldByPlan, isLive, recordingLine, waitingForReview, type Listed, type ProgressRecording, type RecordingLine,
} from '@/lib/recording-progress';
import { cn } from '@/lib/utils';

/** One recording as `GET /api/v1/monitor/videos` returns it; only the fields the Recordings page shows. */
export interface LibraryRecording extends ProgressRecording {
  title: string;
  thumbnailUrl?: string | null;
  durationSec?: number;
  clips?: { id: string; executionStatus?: string; approvalStatus?: string }[];
  creator?: { id: string; displayName: string };
}

const CARD = 'relative flex h-full min-w-0 flex-col overflow-hidden rounded-lg border border-border surface';

const TONE: Record<RecordingLine['tone'], string> = {
  quiet: 'text-muted-foreground',
  ready: 'font-medium text-foreground',
  held: 'text-warning',
  problem: 'text-destructive',
};

/**
 * One recording: its picture, its name, where it stands in one line, and at most one main thing to do about it. The
 * title's link covers the whole card, so a press anywhere opens the recording; the buttons sit above that link.
 */
export function ProjectCard({ recording, lead, creatorPaused, canClip, canReview, confirming, saving, upgradeTo, onFind, onSkip, onCancel, onStarted }: {
  recording: Listed<LibraryRecording>;
  /** The first recording with moments to pick carries the page's one lime button. */
  lead: boolean;
  creatorPaused: boolean;
  canClip: boolean;
  canReview: boolean;
  /** What finding moments uses from the plan is being shown, with the button that starts it. */
  confirming: boolean;
  saving: boolean;
  upgradeTo: string;
  onFind: () => void;
  onSkip: () => void;
  onCancel: () => void;
  onStarted: () => void;
}) {
  const line = recordingLine(recording, { creatorPaused });
  const review = canReview ? waitingForReview(recording) : 0;
  const pick = canClip && Boolean(recording.momentsCount);
  const find = canClip && canFindMoments(recording, { creatorPaused });
  const skip = canClip && canSkip(recording);
  const held = canClip && !pick && heldByPlan(recording);
  // A length of 0 means the platform has not told us yet; a live broadcast has no length at all.
  const duration = !isLive(recording) && recording.durationSec && recording.durationSec > 0 ? clock(recording.durationSec) : null;

  const link = useRef<HTMLAnchorElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const findButton = useRef<HTMLButtonElement>(null);
  const wasConfirming = useRef(false);
  // The panel takes the place of the button that opened it, and back: keyboard focus goes along, unless it is
  // already somewhere else (the panel of another card).
  useEffect(() => {
    if (confirming) panel.current?.focus();
    else if (wasConfirming.current && (!document.activeElement || document.activeElement === document.body)) {
      (findButton.current ?? link.current)?.focus();
    }
    wasConfirming.current = confirming;
  }, [confirming]);
  const skipped = useRef(false);
  // Skip leaves the card with the press on it: the keyboard stays here instead of starting again at the top.
  useEffect(() => {
    if (!skipped.current || skip) return;
    skipped.current = false;
    if (!document.activeElement || document.activeElement === document.body) link.current?.focus();
  }, [skip]);

  return (
    <li className="min-w-0">
      <article className={cn(CARD, 'transition-colors hover:border-foreground/30 motion-reduce:transition-none has-[[data-open]:focus-visible]:ring-2 has-[[data-open]:focus-visible]:ring-ring')}>
        <div className="relative aspect-video w-full overflow-hidden bg-muted">
          <Thumbnail src={recording.thumbnailUrl} className="h-full w-full rounded-none"
            fallback={<span aria-hidden className="flex h-full w-full items-center justify-center text-muted-foreground"><Film className="h-7 w-7" /></span>} />
          {isLive(recording) && (
            <span className="absolute left-2 top-2 inline-flex items-center gap-1.5 rounded-md bg-black/75 px-1.5 py-0.5 text-xs font-medium text-white">
              <span aria-hidden className="h-1.5 w-1.5 rounded-full bg-destructive" /> Live
            </span>
          )}
          {duration && (
            <span className="absolute bottom-2 right-2 rounded-md bg-black/75 px-1.5 py-0.5 font-mono text-xs tabular-nums text-white">
              <span className="sr-only">Length </span>{duration}
            </span>
          )}
        </div>
        <div className="flex flex-1 flex-col gap-1 p-3">
          <Link ref={link} href={recordingHref(recording)} data-open="" title={recording.title}
            className="truncate text-sm font-medium outline-none after:absolute after:inset-0 after:content-['']">
            {recording.title}
          </Link>
          {recording.creator && <p className="truncate text-xs text-muted-foreground">{recording.creator.displayName}</p>}
          <p className={cn('line-clamp-3 text-xs leading-relaxed', recording.moved ? TONE.quiet : TONE[line.tone])}>{recording.moved ?? line.text}</p>
          {line.share !== null && (
            <div aria-hidden className="mt-1 h-1 overflow-hidden rounded-full bg-secondary">
              <div className="h-full bg-foreground/70 transition-[width] duration-300 motion-reduce:transition-none" style={{ width: `${Math.round(line.share * 100)}%` }} />
            </div>
          )}
          {confirming && recording.creator ? (
            <div ref={panel} tabIndex={-1} className="relative z-10 mt-2 outline-none">
              {/* A ruled part of the card, not a second box inside it. */}
              <ClipRecordingConfirm videoId={recording.id} creatorId={recording.creator.id}
                className="rounded-none border-x-0 border-b-0 bg-transparent px-0 pb-0" onCancel={onCancel} onDone={onStarted} />
            </div>
          ) : (pick || find || skip || held || review > 0) && (
            <div className="mt-auto flex flex-wrap items-center gap-2 pt-2">
              {/* It looks like a button and the card's own link takes the press: one stop for the keyboard, not two. */}
              {pick && (
                <Button asChild variant={lead ? 'default' : 'outline'} className="pointer-events-none h-10 flex-1">
                  <span aria-hidden>Pick moments</span>
                </Button>
              )}
              {find && (
                <Button ref={findButton} variant="outline" className="relative z-10 h-10 flex-1" disabled={saving} onClick={onFind}
                  aria-label={`Find moments in ${recording.title}`}>Find moments</Button>
              )}
              {held && (
                <Button asChild variant="outline" className="relative z-10 h-10 flex-1"><Link href={upgradeTo}>Upgrade</Link></Button>
              )}
              {skip && (
                <Button variant={held || find ? 'ghost' : 'outline'} className={cn('relative z-10 h-10', !held && !find && 'flex-1')} disabled={saving} onClick={() => { skipped.current = true; onSkip(); }}
                  aria-label={`Skip ${recording.title}`}>Skip</Button>
              )}
              {review > 0 && (
                <Link href={`/approvals?recording=${encodeURIComponent(recording.id)}`} aria-label={`Review ${review} ${review === 1 ? 'clip' : 'clips'} from ${recording.title}`}
                  className="relative z-10 inline-flex h-10 items-center rounded-md px-2 text-sm text-muted-foreground underline underline-offset-4 outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">
                  Review {review}
                </Link>
              )}
            </div>
          )}
        </div>
      </article>
    </li>
  );
}

/** A loading placeholder in the shape of a card. */
export function ProjectCardSkeleton() {
  return (
    <li className="min-w-0">
      <div className={CARD}>
        <Skeleton className="aspect-video w-full rounded-none" />
        <div className="space-y-2 p-3">
          <Skeleton className="h-4 w-3/4" />
          <Skeleton className="h-3 w-1/3" />
          <Skeleton className="h-3 w-1/2" />
        </div>
      </div>
    </li>
  );
}
