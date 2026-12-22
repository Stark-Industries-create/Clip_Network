'use client';

import React, { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { CalendarClock, Download, Loader2, Pencil, Play, Send, ThumbsDown, ThumbsUp } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ProfilePhoto, Thumbnail } from '@/components/ui/profile-photo';
import { Tooltip } from '@/components/ui/tooltip';
import { VideoPlayer } from '@/components/ui/video-player';
import { type ClipListItem } from '@/lib/saas-types';
import { humanize } from '@/lib/humanize';
import { aspectOf } from '@/lib/formats';
import { clock, scoreTone } from '@/lib/clip-scores';
import { usePrefersReducedMotion } from '@/components/home/HeroClip';
import { cn } from '@/lib/utils';
import { awaitingApproval, type ClipActions } from './useClipActions';
import { PostClipDialog } from './PostClipDialog';
import { seriesLabel } from './ClipSeries';

/**
 * A clip in its own shape: its frame, a silent preview while pointed at (after a short pause, so moving the
 * mouse across a grid does not start them all), and full playback with sound when clicked.
 */
export function ClipMedia({ clip, actions, className, showPlay = false, showDuration = true }: {
  clip: ClipListItem; actions: ClipActions; className?: string;
  /** Keep the play button on screen instead of only while pointed at (for lists, where it is the main way in). */
  showPlay?: boolean;
  /** The length in the corner; off when the caller shows it elsewhere. */
  showDuration?: boolean;
}) {
  const reduced = usePrefersReducedMotion();
  const [preview, setPreview] = useState<string | null>(null);
  const timer = useRef<number | null>(null);
  const ready = clip.executionStatus === 'COMPLETED';
  const playing = actions.playing?.id === clip.id;

  useEffect(() => () => { if (timer.current) window.clearTimeout(timer.current); }, []);

  function startPreview() {
    if (!ready || reduced || playing || timer.current) return;
    timer.current = window.setTimeout(() => {
      void actions.mediaUrl(clip).then((url) => { if (timer.current) setPreview(url); });
    }, 350);
  }
  function stopPreview() {
    if (timer.current) window.clearTimeout(timer.current);
    timer.current = null;
    setPreview(null);
  }

  return (
    <div
      className={cn('relative overflow-hidden rounded-md border border-border bg-muted', className)}
      style={{ aspectRatio: aspectOf(clip.outputFormat) }}
      onMouseEnter={startPreview}
      onMouseLeave={stopPreview}
    >
      {playing ? (
        <VideoPlayer src={actions.playing!.url} autoPlay playsInline className="h-full w-full bg-black" />
      ) : (
        <button
          type="button"
          onClick={() => { stopPreview(); void actions.play(clip); }}
          disabled={!ready}
          aria-label={`Play ${clip.title}`}
          className="group block h-full w-full"
        >
          <Thumbnail src={clip.thumbnailUrl ?? clip.sourceVideo?.thumbnailUrl} className="h-full w-full rounded-none object-cover" />
          {preview && (
            <video src={preview} muted autoPlay loop playsInline aria-hidden="true" className="absolute inset-0 h-full w-full object-cover" />
          )}
          {ready && (
            <span className={cn('absolute inset-0 flex items-center justify-center transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100',
              showPlay && !preview ? 'opacity-100' : 'opacity-0')}>
              <span className="flex h-11 w-11 items-center justify-center rounded-md bg-white/90 text-black">
                {actions.busy === `play:${clip.id}` ? <Loader2 className="h-5 w-5 animate-spin" /> : <Play className="ml-0.5 h-5 w-5 fill-current" />}
              </span>
            </span>
          )}
        </button>
      )}
      {!playing && (
        <>
          {showDuration && <span className="pointer-events-none absolute bottom-2 right-2 rounded-md bg-black/75 px-1.5 py-0.5 font-mono text-xs text-white">{clock(clip.durationSec)}</span>}
          {seriesLabel(clip) && (
            <span title={clip.series!.title} className="pointer-events-none absolute bottom-2 left-2 rounded-md bg-black/75 px-1.5 py-0.5 font-mono text-xs tabular-nums text-white">{seriesLabel(clip)}</span>
          )}
          {!ready && (
            <span className="pointer-events-none absolute left-2 top-2 rounded-md bg-black/75 px-1.5 py-0.5 text-[12px] text-white">{humanize(clip.executionStatus)}</span>
          )}
        </>
      )}
    </div>
  );
}

/**
 * Thumbs up or down on a pick, over the top corner of the clip. Shown while the card is pointed at or focused, and
 * kept on screen once rated so the choice stays visible. Ratings are saved to tune what gets picked next.
 */
function ClipRating({ clip, actions }: { clip: ClipListItem; actions: ClipActions }) {
  const rating = actions.ratingOf(clip);
  const thumb = (value: 'UP' | 'DOWN') => {
    const on = rating === value;
    const Icon = value === 'UP' ? ThumbsUp : ThumbsDown;
    const label = value === 'UP' ? 'Good pick' : 'Bad pick';
    return (
      <button type="button" aria-pressed={on} aria-label={`${label}: ${clip.title}`} title={on ? `${label} (press again to clear)` : label}
        onClick={() => void actions.rate(clip, value)}
        className={cn('inline-flex h-8 w-8 items-center justify-center rounded-md bg-black/75 text-white transition-colors hover:bg-black/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
          on && 'bg-white text-black hover:bg-white')}>
        <Icon className={cn('h-4 w-4', on && 'fill-current')} aria-hidden="true" />
      </button>
    );
  };
  return (
    <div className={cn('absolute right-2 top-2 flex gap-1 transition-opacity motion-reduce:transition-none group-hover/card:opacity-100 group-focus-within/card:opacity-100 [@media(hover:none)]:opacity-100',
      rating ? 'opacity-100' : 'opacity-0')}>
      {thumb('UP')}
      {thumb('DOWN')}
    </div>
  );
}

const iconAction = 'inline-flex h-8 w-8 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground disabled:opacity-40';

/**
 * The clip card used in every clip grid: the clip, its highlight score, quick actions (approve and post,
 * schedule, download), its title and, in the library, who it is from and where it stands.
 */
export function ClipCard({ clip, actions, showCreator = false }: { clip: ClipListItem; actions: ClipActions; showCreator?: boolean }) {
  const score = clip.highlight ? Math.round(clip.highlight.totalScore) : null;
  const canApprove = actions.canReview && awaitingApproval(clip) && clip.compliancePassed;
  const status = clip.archivedAt ? 'Archived' : humanize(clip.approvalStatus);
  const [posting, setPosting] = useState(false);
  // With nowhere set to post, approving alone would send it nowhere: the send icon picks accounts first.
  const pickAccounts = (clip.publishPosts?.length ?? 0) === 0;
  const ready = clip.executionStatus === 'COMPLETED';
  // The one step that moves this clip forward, named on a button: approve it, fix it, or send it somewhere.
  const needsFix = awaitingApproval(clip) && !clip.compliancePassed && ready;
  const unsent = clip.approvalStatus === 'APPROVED' && ready && pickAccounts;
  return (
    <li className="flex flex-col gap-2">
      {/* Clips of every shape share the row's top edge; shorter ones leave space below. */}
      <div className="group/card relative">
        <ClipMedia clip={clip} actions={actions} className="w-full" />
        {actions.canReview && ready && actions.playing?.id !== clip.id && <ClipRating clip={clip} actions={actions} />}
      </div>
      <div className="flex items-center justify-between gap-2">
        {/* A clip made by hand has no score; an empty slot reads quieter than a dash on every such card. */}
        {score === null ? <span /> : (
          <Tooltip content={`Highlight score: how strong this moment is (${humanize(clip.highlight!.category)}).`} align="start">
            <span tabIndex={0} className={cn('font-display text-2xl font-bold tabular-nums', scoreTone(score))}>{score}</span>
          </Tooltip>
        )}
        <div className="flex items-center">
          <button type="button" aria-label={`Post or schedule ${clip.title}`} title="Post or schedule" disabled={clip.executionStatus !== 'COMPLETED'}
            onClick={() => setPosting(true)} className={iconAction}>
            <CalendarClock className="h-4 w-4" />
          </button>
          <button type="button" aria-label={`Download ${clip.title}`} title="Download" disabled={clip.executionStatus !== 'COMPLETED' || actions.busy !== null}
            onClick={() => void actions.download(clip)} className={iconAction}>
            {actions.busy === `dl:${clip.id}` ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
          </button>
        </div>
      </div>
      <Link href={`/clips/${clip.id}`} className="line-clamp-2 text-sm font-medium leading-snug hover:underline">{clip.title}</Link>
      {canApprove ? (
        // Outline in the grid: one lime button per card made twenty compete; the header's Review stays the main action.
        <Button size="sm" variant="outline" className="w-full" disabled={actions.busy !== null}
          onClick={() => (pickAccounts ? setPosting(true) : void actions.approve(clip))}>
          {actions.busy === `ok:${clip.id}` ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
          Approve &amp; post
        </Button>
      ) : needsFix ? (
        <Button size="sm" variant="outline" className="w-full" asChild>
          <Link href={`/clips/${clip.id}/edit`}><Pencil className="h-3.5 w-3.5" /> Fix clip</Link>
        </Button>
      ) : unsent ? (
        <Button size="sm" variant="outline" className="w-full" onClick={() => setPosting(true)}>
          <Send className="h-3.5 w-3.5" /> Post to accounts
        </Button>
      ) : null}
      {showCreator && (
        <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
          <span className="flex min-w-0 items-center gap-1.5">
            <ProfilePhoto src={clip.creator?.avatarUrl} name={clip.creator?.displayName ?? 'Creator'} size={18} />
            <span className="truncate">{clip.creator?.displayName ?? 'Creator'}</span>
          </span>
          {/* Settled clips read quietly (a small green mark); only what needs a person gets colour in the text. A clip
              with its own Approve button needs no "Waiting for approval" line as well (Miller's law). */}
          {!canApprove && <span className={cn('flex shrink-0 items-center gap-1.5',
            !clip.compliancePassed ? 'text-destructive' : ['AWAITING_APPROVAL', 'NEEDS_REVIEW'].includes(clip.approvalStatus) ? 'text-warning' : 'text-muted-foreground')}>
            {clip.compliancePassed && clip.approvalStatus === 'APPROVED' && <span aria-hidden className="h-1.5 w-1.5 rounded-sm bg-success" />}
            {clip.compliancePassed ? status : 'Failed brand check'}
          </span>}
        </div>
      )}
      {posting && <PostClipDialog clip={clip} open={posting} onClose={() => setPosting(false)} onDone={() => actions.afterChange(clip.id)} />}
    </li>
  );
}
