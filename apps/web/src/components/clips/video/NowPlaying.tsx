'use client';

import React from 'react';
import Link from 'next/link';
import { Check, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { clock } from '@/components/ReplayStart';
import { scoreTone } from '@/lib/clip-scores';
import { fixReason, postState, type StageClip } from '@/lib/clip-stages';
import { friendlyError } from '@/lib/humanize';
import { accountsWord, flowState, flowSteps, openPosts, heldPost, postedCount, postWhen, waitingPosts, type Moment, type VideoClip } from '@/lib/video-flow';
import { cn } from '@/lib/utils';

const bar = 'flex flex-col gap-4 rounded-lg border border-border p-4 surface sm:flex-row sm:items-start sm:justify-between';
// The buttons keep one place and one size, whatever is selected; on a phone they fill the width, under the thumb.
// A moment leaves the player the instant it is picked, so the second half of a double click would clip the next one.
export const once = (act: () => void) => (event: React.MouseEvent) => { if (event.detail < 2) act(); };
const actions = 'grid shrink-0 grid-cols-1 gap-2 sm:w-44';

/** What can be done with the moment in the player: one main action, and a careful one beside it. */
export function MomentActions({ moment, canPost, canMake, onClip, onClipAndPost }: {
  moment: Moment; canPost: boolean; canMake: boolean; onClip: () => void; onClipAndPost: () => void;
}) {
  const rating = Math.round(moment.totalScore);
  return (
    <div className={bar}>
      <div className="min-w-0 flex-1 space-y-1.5">
        <h2 className="font-display text-lg font-semibold leading-snug">{moment.title ?? 'Untitled moment'}</h2>
        <p className="text-xs text-muted-foreground">
          <span className={cn('font-mono font-semibold tabular-nums', scoreTone(rating))}>{rating}</span>
          <span className="font-mono tabular-nums"> / 100 · {clock(moment.startSec)} · {clock(moment.durationSec)} long</span>
        </p>
        {(moment.reason || moment.transcript) && (
          <p className="line-clamp-2 max-w-prose text-sm text-muted-foreground">{moment.reason ?? <>&ldquo;{moment.transcript}&rdquo;</>}</p>
        )}
      </div>
      <div className={actions}>
        {canPost && <Button size="lg" onClick={once(onClipAndPost)}>Clip &amp; post</Button>}
        {canMake && <Button size="lg" variant={canPost ? 'outline' : 'default'} onClick={once(onClip)}>{canPost ? 'Clip only' : 'Clip'}</Button>}
        {!canPost && !canMake && <p className="text-xs text-muted-foreground">Your role can't clip moments.</p>}
      </div>
    </div>
  );
}

/** Where a clip is on its way, in the steps it really goes through. No percentage: nothing measures one. */
function Steps({ clip }: { clip: VideoClip }) {
  const steps = flowSteps(clip);
  const now = steps.find((step) => step.state === 'now')?.label ?? steps.filter((step) => step.state === 'done').at(-1)?.label;
  const done = steps.filter((step) => step.state === 'done').length;
  // Every step done is the end of the clip's road: the bar turns green, a calm finish.
  const finished = done === steps.length;
  return (
    <div className="flex max-w-md items-end gap-3 pt-1">
      <ol aria-label={`Progress: ${now}`} className="flex flex-1 gap-1.5">
        {steps.map((step) => (
          <li key={step.label} className={cn('flex-1 space-y-1 text-xs', step.state === 'next' ? 'text-muted-foreground' : 'text-foreground')}>
            <span aria-hidden className={cn('block h-1 rounded-full',
              step.state === 'done' ? (finished ? 'bg-success' : 'bg-foreground') : step.state === 'now' ? 'animate-pulse bg-foreground/60 motion-reduce:animate-none' : 'bg-muted')} />
            <span>{step.label}</span>
          </li>
        ))}
      </ol>
      {/* How far along, as a count: closer to the end, more reason to finish. */}
      <span aria-hidden className={cn('shrink-0 font-mono text-xs tabular-nums', finished ? 'text-success' : 'text-muted-foreground')}>{done}/{steps.length}</span>
    </div>
  );
}

/**
 * What the clip's own page puts in the bar. There the clip's title is the page's title, the buttons have the width of
 * their column, and nothing may link to the page it is on.
 */
export type ClipBarPage = {
  heading: string;
  /** Replaces the usual status line. */
  words?: string | undefined;
  /** Progress through the real steps; off when the clip is not on its way. */
  steps: boolean;
  main: React.ReactNode;
  /** Quieter buttons under the main one. */
  beside: React.ReactNode;
  more?: React.ReactNode;
};

/** What can be done with the clip in the player: the one next thing, or how it ended and where to go next. */
export function ClipActions({ clip, busy, canReview, canSchedule, nextLabel, page, onApprove, onPost, onNext }: {
  page?: ClipBarPage;
  clip: VideoClip; busy: boolean; canReview: boolean; canSchedule: boolean; nextLabel: string | null;
  onApprove: () => void; onPost: () => void; onNext: () => void;
}) {
  const state = flowState(clip);
  const posts = postState(clip.publishPosts);
  const waiting = waitingPosts(clip);
  const reached = postedCount(clip);
  const open = <Button size="lg" variant="outline" asChild><Link href={`/clips/${clip.id}`}>Open clip</Link></Button>;
  // It takes the place of "Approve & post" at once, so the second half of a double click must not skip to another clip.
  const next = nextLabel ? <Button size="lg" onClick={once(onNext)}>{nextLabel}</Button> : null;
  const held = heldPost(clip);
  const calendar = <Button size="lg" asChild><Link href="/calendar">Open Calendar</Link></Button>;
  const free = nextLabel ? 'You can leave this page or go on with the next one.' : 'You can leave this page.';
  let words: React.ReactNode;
  let main: React.ReactNode = null;
  switch (state) {
    case 'waiting': words = `Waiting for its turn. ${free}`; main = next; break;
    case 'making': words = `Being made now. ${free}`; main = next; break;
    case 'checking': words = 'Made. One last check, then it goes out by itself.'; main = next; break;
    case 'review':
      words = clip.qualityIssue ?? 'Watch it, then send it out.';
      if (!canReview) words = clip.qualityIssue ?? 'Made. It waits for someone who can approve clips.';
      else if (waiting) main = <Button size="lg" disabled={busy} onClick={once(onApprove)}>{busy ? 'Posting…' : `Approve & post to ${waiting}`}</Button>;
      else if (canSchedule) main = <Button size="lg" onClick={onPost}>Approve &amp; post</Button>;
      break;
    case 'ready':
      if (held) { words = held.errorMessage; main = canSchedule ? calendar : null; break; }
      words = 'Approved and ready to go out.';
      main = canSchedule ? <Button size="lg" onClick={onPost}>Post now</Button> : null; break;
    case 'posting': words = 'Going out now.'; main = next; break;
    case 'scheduled': {
      const first = openPosts(clip).find((post) => post.scheduledFor === posts.nextScheduledFor) ?? openPosts(clip)[0];
      words = `${reached ? `Posted to ${accountsWord(reached)}. ` : ''}Set for ${accountsWord(openPosts(clip).length)}${first ? ` · ${postWhen(first, true)}` : ''}.`;
      main = next;
      break;
    }
    case 'posted': words = posts.testOnly ? `Test post to ${accountsWord(reached)}. Nothing went public.` : `Posted to ${accountsWord(reached)}.`; main = next;
      if (held) { words = <>{words} {held.errorMessage}</>; main = canSchedule ? calendar : next; }
      break;
    case 'fix':
      words = fixReason(clip as StageClip) === 'post-failed'
        ? `${reached ? `Posted to ${accountsWord(reached)}, but one did not go out. ` : ''}${friendlyError(posts.failedMessage, 'The post did not go out.')}`
        : clip.qualityIssue ?? 'This clip needs a fix before it can go out.';
      break;
    default: words = clip.executionStatus === 'CANCELLED' ? 'Stopped, so it will not be posted.' : clip.approvalStatus === 'REJECTED' ? 'Rejected, so it will not be posted.' : 'Not posted.'; main = next;
  }
  if (page) {
    return (
      <section aria-label="What to do with this clip" className="space-y-4 rounded-lg border border-border p-4 surface">
        {/* Only the status is announced: the fields under "More options" are not news. */}
        <div aria-live="polite" className="space-y-1.5">
          <h2 className="flex items-center gap-2 font-display text-lg font-semibold leading-snug">
            {state === 'posted' && !clip.archivedAt && <Check aria-hidden className="h-5 w-5 shrink-0 text-success" />}
            {page.heading}
          </h2>
          <p className={cn('max-w-prose text-sm [overflow-wrap:anywhere]', state === 'fix' ? 'text-destructive' : 'text-muted-foreground')}>
            {busy && <Loader2 aria-hidden className="mr-1.5 inline h-3.5 w-3.5 animate-spin motion-reduce:animate-none" />}{page.words ?? words}
          </p>
          {page.steps && <Steps clip={clip} />}
        </div>
        <div className="space-y-2">
          {page.main}
          {page.beside}
        </div>
        {page.more}
      </section>
    );
  }
  return (
    <div className={bar} aria-live="polite">
      <div className="min-w-0 flex-1 space-y-1.5">
        <h2 className="flex items-start gap-2 font-display text-lg font-semibold leading-snug">
          {state === 'posted' && <Check aria-hidden className="mt-0.5 h-5 w-5 shrink-0 text-success" />}
          <span className="min-w-0">{clip.title}</span>
        </h2>
        <p className={cn('max-w-prose text-sm', state === 'fix' ? 'text-destructive' : 'text-muted-foreground')}>
          {busy && <Loader2 aria-hidden className="mr-1.5 inline h-3.5 w-3.5 animate-spin motion-reduce:animate-none" />}{words}
        </p>
        {!['fix', 'closed'].includes(state) && <Steps clip={clip} />}
      </div>
      <div className={actions}>
        {main}
        {state === 'fix' ? <Button size="lg" asChild><Link href={`/clips/${clip.id}`}>Fix it</Link></Button> : open}
      </div>
    </div>
  );
}
