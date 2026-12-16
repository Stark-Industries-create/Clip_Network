'use client';

// A frozen copy of components/clips/ClipRow.tsx as it was before the Clips library redesign, used only by the classic
// page (?layout=classic) so that page does not change while the shared component is restyled. Delete it with
// ClassicClipLibrary after one release.

import React from 'react';
import Link from 'next/link';
import { CalendarClock, Check, Download, Loader2, Pencil, Send, Timer } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { Tooltip } from '@/components/ui/tooltip';
import { ProfilePhoto } from '@/components/ui/profile-photo';
import { type ClipListItem } from '@/lib/saas-types';
import { humanize } from '@/lib/humanize';
import { ratioLabel } from '@/lib/formats';
import { grade, headlines, scoreTone } from '@/lib/clip-scores';
import { cn } from '@/lib/utils';
import { ClipMedia } from './ClassicClipCard';
import { PostClipDialog } from '../PostClipDialog';
import { searchWords, stamp } from '../clip-search';
import { awaitingApproval, type ClipActions } from '../useClipActions';

/*
 * One layout for the row and its loading placeholder, so nothing jumps when the clips arrive. The row sizes
 * itself by the space it has (a container query), not the screen, so it also fits beside a sidebar:
 * narrow: score and preview side by side, then the words, then the actions;
 * wide (48rem and up): score 110px | preview 180px | words | actions 160px.
 */
const rowFrame = 'rounded-md border border-border bg-card p-4 @3xl:p-5';
const rowGrid = 'grid grid-cols-[minmax(0,1fr)_minmax(0,9.5rem)] gap-4 @3xl:grid-cols-[110px_180px_minmax(0,1fr)_160px] @3xl:gap-5';
const wideCell = 'col-span-2 @3xl:col-span-1';

/** The words of the search marked in a piece of text, so it is clear why a clip matched. */
function Marked({ text, words }: { text: string; words: string[] }) {
  if (!words.length) return <>{text}</>;
  const pattern = new RegExp(`(${words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`, 'gi');
  return (
    <>
      {text.split(pattern).map((part, i) => (i % 2 === 1
        ? <mark key={i} className="rounded-sm bg-primary/25 px-0.5 text-foreground">{part}</mark>
        : <React.Fragment key={i}>{part}</React.Fragment>))}
    </>
  );
}

/**
 * A clip as one ranked row: its score and the four grades behind it (hover or focus a grade for why), the
 * clip itself to preview and play, its place in the recording and what is said, and the actions that
 * matter: approve and post, open in the editor, schedule, download.
 */
export function ClipRow({ clip, actions, rank, query = '', showCreator = false }: {
  clip: ClipListItem;
  actions: ClipActions;
  /** Place among the recording's clips by score; left out where the list is not a ranking. */
  rank?: number | undefined;
  /** The current search, to mark its words in the title and transcript. */
  query?: string;
  showCreator?: boolean;
}) {
  const score = clip.highlight ? Math.round(clip.highlight.totalScore) : null;
  const grades = headlines(clip.highlight?.scores, clip.highlight?.reasons);
  const words = searchWords(query);
  const canApprove = actions.canReview && awaitingApproval(clip) && clip.compliancePassed;
  const ready = clip.executionStatus === 'COMPLETED';
  const hasRange = Number.isFinite(clip.startSec) && Number.isFinite(clip.endSec) && clip.endSec! > clip.startSec!;
  const destinations = clip.publishPosts?.length ?? 0;
  const said = clip.transcript?.trim();
  const titleId = `clip-row-${clip.id}`;
  const [posting, setPosting] = React.useState(false);
  // With nowhere set to post, approving alone would send it nowhere: pick the accounts first.
  const pickAccounts = destinations === 0;

  return (
    <li aria-labelledby={titleId}
      className={cn('@container', rowFrame,
        'transition-all duration-150 ease-out hover:border-foreground/30 focus-within:border-foreground/30 motion-reduce:transition-none',
        rank === 1 && 'border-primary/30')}>
      <div className={rowGrid}>
        {/* Score and the grades behind it */}
        <div className="min-w-0 space-y-3">
          <div>
            <p className="font-display leading-none">
              <span className={cn('font-mono text-2xl font-semibold tabular-nums', score === null ? 'text-muted-foreground' : scoreTone(score))}>{score ?? '–'}</span>
              {score !== null && <span className="text-sm font-medium text-muted-foreground">/100</span>}
            </p>
            <p className="mt-1.5 text-xs text-muted-foreground">{score === null ? 'Made by hand' : `${humanize(clip.highlight!.category)} moment`}</p>
          </div>
          {grades.length > 0 && (
            <ul className="space-y-0.5" aria-label="Grades">
              {grades.map(({ key, label, score: value, help, reason }) => (
                <li key={key}>
                  <Tooltip align="start" className="w-full" content={(
                    <span className="block w-56 space-y-1">
                      <span className="block font-semibold">{grade(value)} {label} · {Math.round(value)}/100</span>
                      <span className="block text-muted-foreground">{help}</span>
                      {reason && <span className="block">{reason}</span>}
                      {key === 'hook' && clip.highlight?.reason && <span className="block text-muted-foreground">Why it was picked: {clip.highlight.reason}</span>}
                    </span>
                  )}>
                    <span tabIndex={0}
                      className="flex w-full items-center gap-2 rounded-md px-1.5 py-1 text-xs outline-none hover:bg-secondary focus-visible:bg-secondary focus-visible:ring-2 focus-visible:ring-ring">
                      <span className={cn('w-6 font-display font-bold tabular-nums', scoreTone(value))}>{grade(value)}</span>
                      <span className="text-muted-foreground">{label}</span>
                    </span>
                  </Tooltip>
                </li>
              ))}
            </ul>
          )}
        </div>

        {/* The clip, previewed while pointed at and played when clicked */}
        <div className="min-w-0 space-y-2">
          <ClipMedia clip={clip} actions={actions} showPlay showDuration={false} className="w-full" />
          <p className="flex justify-center">
            <span className="inline-flex items-center gap-1.5 rounded-full bg-secondary px-2.5 py-0.5 font-mono text-xs tabular-nums text-secondary-foreground">
              <Timer className="h-3 w-3" aria-hidden="true" />
              <span className="sr-only">Shape and length: </span>{ratioLabel(clip.outputFormat)} · {stamp(clip.durationSec)}
            </span>
          </p>
        </div>

        {/* Rank, title, place in the recording and what is said */}
        <div className={cn(wideCell, 'flex min-w-0 flex-col gap-2.5')}>
          <div className="flex items-start gap-2.5">
            {rank !== undefined && (
              <span className={cn('shrink-0 font-display text-lg font-bold leading-snug tabular-nums', rank === 1 ? 'text-primary' : 'text-muted-foreground')}>
                <span className="sr-only">Rank </span>#{rank}
              </span>
            )}
            <h3 id={titleId} className="min-w-0 font-display text-base font-semibold leading-snug">
              <Link href={`/clips/${clip.id}`} className="rounded-sm break-words outline-none hover:text-primary focus-visible:ring-2 focus-visible:ring-ring">
                <Marked text={clip.title} words={words} />
              </Link>
            </h3>
          </div>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-muted-foreground">
            {hasRange && (
              <span className="inline-flex items-center rounded-md border border-border px-1.5 py-0.5 font-mono text-xs tabular-nums text-foreground"
                aria-label={`From ${stamp(clip.startSec!)} to ${stamp(clip.endSec!)} in the recording`}>
                {stamp(clip.startSec!)} – {stamp(clip.endSec!)}
              </span>
            )}
            {showCreator && (
              <span className="flex min-w-0 items-center gap-1.5">
                <ProfilePhoto src={clip.creator?.avatarUrl} name={clip.creator?.displayName ?? 'Creator'} size={16} />
                <span className="truncate">{clip.creator?.displayName ?? 'Creator'}</span>
              </span>
            )}
            <span className={cn(clip.approvalStatus === 'APPROVED' && 'text-success', !clip.compliancePassed && 'text-destructive')}>
              {!clip.compliancePassed ? 'Failed brand check' : clip.archivedAt ? 'Archived' : humanize(clip.approvalStatus)}
            </span>
            {!ready && <span>{humanize(clip.executionStatus)}</span>}
            <span>{destinations} {destinations === 1 ? 'destination' : 'destinations'}</span>
          </div>
          {said ? (
            // Scrolls inside itself; the fade says there is more below. Padding keeps the last line clear of it.
            <div tabIndex={0} role="region" aria-label={`What is said in ${clip.title}`}
              className="max-h-28 overflow-y-auto rounded-lg bg-secondary/40 px-3 pb-5 pt-2.5 text-sm leading-relaxed text-muted-foreground outline-none [mask-image:linear-gradient(to_bottom,black_75%,transparent)] focus-visible:ring-2 focus-visible:ring-ring">
              <Marked text={said} words={words} />
            </div>
          ) : clip.highlight?.reason ? (
            <p className="line-clamp-3 text-sm text-muted-foreground"><Marked text={clip.highlight.reason} words={words} /></p>
          ) : null}
        </div>

        {/* Actions: the main one first, full width; the rest two to a line on phones, stacked when wide */}
        <div className={cn(wideCell, 'flex min-w-0 flex-col gap-2')}>
          {canApprove && !pickAccounts ? (
            <Button size="sm" className="w-full" onClick={() => void actions.approve(clip)} disabled={actions.busy !== null}
              title={`Posts to the ${destinations === 1 ? 'account' : `${destinations} accounts`} set for this creator`}>
              {actions.busy === `ok:${clip.id}` ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />} Approve &amp; post
            </Button>
          ) : (canApprove || (clip.approvalStatus === 'APPROVED' && ready)) && pickAccounts ? (
            <Button size="sm" className="w-full" onClick={() => setPosting(true)} disabled={actions.busy !== null}>
              <Send className="h-3.5 w-3.5" /> {canApprove ? 'Approve & post…' : 'Post to accounts'}
            </Button>
          ) : awaitingApproval(clip) && !clip.compliancePassed && ready ? (
            // A clip that failed its checks cannot be approved, so fixing it is the one step forward.
            <Button size="sm" className="w-full" asChild>
              <Link href={`/clips/${clip.id}/edit`}><Pencil className="h-3.5 w-3.5" /> Fix clip</Link>
            </Button>
          ) : clip.approvalStatus === 'APPROVED' ? (
            <p className="inline-flex h-8 w-full items-center justify-center gap-1.5 rounded-md bg-success/10 text-xs font-medium text-success">
              <Check className="h-3.5 w-3.5" aria-hidden="true" /> Approved · {destinations} {destinations === 1 ? 'account' : 'accounts'}
            </p>
          ) : null}
          <div className="grid grid-cols-2 gap-2 @3xl:grid-cols-1">
            <Button size="sm" variant="outline" className="w-full" asChild>
              <Link href={`/clips/${clip.id}/edit`} aria-label={`Open ${clip.title} in the editor`}><Pencil className="h-3.5 w-3.5" /> Open in editor</Link>
            </Button>
            <Button size="sm" variant="outline" className="w-full" onClick={() => void actions.download(clip)} disabled={!ready || actions.busy !== null}
              aria-label={`Download ${clip.title}`}>
              {actions.busy === `dl:${clip.id}` ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />} Download
            </Button>
            <Button size="sm" variant="ghost" className="col-span-2 w-full text-muted-foreground @3xl:col-span-1" onClick={() => setPosting(true)}
              disabled={!ready} aria-label={`Post or schedule ${clip.title}`}>
              <CalendarClock className="h-3.5 w-3.5" /> Post or schedule
            </Button>
          </div>
          {posting && <PostClipDialog clip={clip} open={posting} onClose={() => setPosting(false)} onDone={actions.refresh} />}
        </div>
      </div>
    </li>
  );
}

/** Placeholder rows with the same columns and sizes as ClipRow, shown while the clips load. */
export function ClipRowSkeletons({ count = 3 }: { count?: number }) {
  return (
    <ul className="space-y-4" aria-hidden="true">
      {Array.from({ length: count }, (_, i) => (
        <li key={i} className={cn('@container', rowFrame)}>
          <div className={rowGrid}>
            <div className="space-y-3">
              <Skeleton className="h-9 w-20" />
              <Skeleton className="h-3 w-16" />
              <div className="space-y-2 pt-1">{[0, 1, 2, 3].map((g) => <Skeleton key={g} className="h-5 w-16" />)}</div>
            </div>
            <div className="space-y-2">
              <Skeleton className="aspect-[9/16] w-full rounded-xl" />
              <Skeleton className="mx-auto h-5 w-24 rounded-full" />
            </div>
            <div className={cn(wideCell, 'space-y-2.5')}>
              <Skeleton className="h-6 w-3/4" />
              <Skeleton className="h-5 w-40" />
              <Skeleton className="h-28 w-full" />
            </div>
            <div className={cn(wideCell, 'flex flex-col gap-2')}>
              <Skeleton className="h-8 w-full" />
              <div className="grid grid-cols-2 gap-2 @3xl:grid-cols-1">
                <Skeleton className="h-8 w-full" />
                <Skeleton className="h-8 w-full" />
                <Skeleton className="col-span-2 h-8 w-full @3xl:col-span-1" />
              </div>
            </div>
          </div>
        </li>
      ))}
    </ul>
  );
}
