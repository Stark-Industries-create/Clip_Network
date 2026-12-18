'use client';

import React from 'react';
import Link from 'next/link';
import { CalendarClock, Check, Download, Loader2, Pencil, Send, Timer } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { Tooltip } from '@/components/ui/tooltip';
import { ProfilePhoto } from '@/components/ui/profile-photo';
import { apiRequest, type ClipListItem } from '@/lib/saas-types';
import { useAuth } from '@/components/providers/AuthProvider';
import { humanize } from '@/lib/humanize';
import { ratioLabel } from '@/lib/formats';
import { headlines, scoreTone } from '@/lib/clip-scores';
import { cn } from '@/lib/utils';
import { ClipMedia } from './ClipCard';
import { PostClipDialog } from './PostClipDialog';
import { searchWords, stamp } from './clip-search';
import { awaitingApproval, type ClipActions } from './useClipActions';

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
 * A clip as one ranked row: its score and the grades behind it (hover or focus them for why), the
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
  const { token } = useAuth();
  // The Clips library list leaves transcripts out (it searches on the server); one is read when asked for.
  const [fetchedSaid, setFetchedSaid] = React.useState<string | null>(null);
  const [fetchingSaid, setFetchingSaid] = React.useState(false);
  const said = (clip.transcript ?? fetchedSaid ?? undefined)?.trim();
  const canFetchSaid = clip.transcript === undefined && fetchedSaid === null;
  const titleId = `clip-row-${clip.id}`;
  const [posting, setPosting] = React.useState(false);
  const [openSaid, setOpenSaid] = React.useState(false);
  async function fetchSaid() {
    if (!token || fetchingSaid) return;
    setFetchingSaid(true);
    const res = await apiRequest<{ transcript?: string }>(`/api/v1/clips/${encodeURIComponent(clip.id)}`, { token }).catch(() => null);
    setFetchingSaid(false);
    if (res?.ok && typeof res.json.data?.transcript === 'string') { setFetchedSaid(res.json.data.transcript); setOpenSaid(true); }
  }
  const hitInSaid = Boolean(said) && words.length > 0 && words.some((w) => said!.toLowerCase().includes(w));
  const showSaid = openSaid || hitInSaid;
  // With nowhere set to post, approving alone would send it nowhere: pick the accounts first.
  const pickAccounts = destinations === 0;

  return (
    <li aria-labelledby={titleId}
      className={cn('@container', rowFrame,
        'transition-all duration-150 ease-out hover:border-foreground/30 focus-within:border-foreground/30 motion-reduce:transition-none')}>
      <div className={rowGrid}>
        {/* Score and the grades behind it */}
        <div className="min-w-0 space-y-3">
          <div>
            <p className="font-display leading-none">
              <span className={cn('font-mono text-2xl font-semibold tabular-nums', score === null ? 'text-muted-foreground' : scoreTone(score))}>{score ?? 'None'}</span>
              {score !== null && <span className="text-sm font-medium text-muted-foreground">/100</span>}
            </p>
            <p className="mt-1.5 text-xs text-muted-foreground">{score === null ? 'Made by hand' : `${humanize(clip.highlight!.category)} moment`}</p>
          </div>
          {grades.length > 0 && (
            // One mono line instead of four chips; the reasons behind each grade sit in one hint on hover or focus.
            <Tooltip align="start" className="w-full" content={(
              <span className="block w-64 space-y-1.5">
                {grades.map(({ key, label, score: value, help, reason }) => (
                  <span key={key} className="block">
                    <span className="block font-semibold">{label} {Math.round(value)}</span>
                    <span className="block text-muted-foreground">{reason || help}</span>
                  </span>
                ))}
                {clip.highlight?.reason && <span className="block text-muted-foreground">Why it was picked: {clip.highlight.reason}</span>}
              </span>
            )}>
              <span tabIndex={0} aria-label={`Grades: ${grades.map((g) => `${g.label} ${Math.round(g.score)}`).join(', ')}`}
                className="block whitespace-pre-wrap rounded-md font-mono text-[12px] leading-5 text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring">
                {grades.map((g) => `${g.label} ${Math.round(g.score)}`).join('  ')}
              </span>
            </Tooltip>
          )}
        </div>

        {/* The clip, previewed while pointed at and played when clicked */}
        <div className="min-w-0 space-y-2">
          <ClipMedia clip={clip} actions={actions} showPlay showDuration={false} className="w-full" />
          <p className="flex justify-center">
            <span className="inline-flex items-center gap-1.5 rounded-md bg-secondary px-2.5 py-0.5 font-mono text-xs tabular-nums text-secondary-foreground">
              <Timer className="h-3 w-3" aria-hidden="true" />
              <span className="sr-only">Shape and length: </span>{ratioLabel(clip.outputFormat)} · {stamp(clip.durationSec)}
            </span>
          </p>
        </div>

        {/* Rank, title, place in the recording and what is said */}
        <div className={cn(wideCell, 'flex min-w-0 flex-col gap-2.5')}>
          <div className="flex items-start gap-2.5">
            {rank !== undefined && (
              <span className={cn('shrink-0 font-display text-lg font-bold leading-snug tabular-nums', rank === 1 ? 'font-semibold text-foreground' : 'text-muted-foreground')}>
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
                {stamp(clip.startSec!)} to {stamp(clip.endSec!)}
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
            <span>{destinations} {destinations === 1 ? 'account' : 'accounts'}</span>
          </div>
          {said ? (
            // The words load closed unless the search found something in them, so a long list stays light.
            showSaid ? (
              <div className="space-y-1">
                <div tabIndex={0} role="region" aria-label={`What is said in ${clip.title}`}
                  className="max-h-24 overflow-y-auto border-t border-border pt-2 text-sm leading-relaxed text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring">
                  <Marked text={said} words={words} />
                </div>
                {!hitInSaid && (
                  <button type="button" onClick={() => setOpenSaid(false)} className="text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground">Hide transcript</button>
                )}
              </div>
            ) : (
              <button type="button" onClick={() => setOpenSaid(true)} aria-expanded={false}
                className="self-start text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground">Show transcript</button>
            )
          ) : canFetchSaid && ready ? (
            <>
            {clip.highlight?.reason && <p className="line-clamp-3 text-sm text-muted-foreground"><Marked text={clip.highlight.reason} words={words} /></p>}
            <button type="button" onClick={() => void fetchSaid()} aria-expanded={false} disabled={fetchingSaid}
              className="self-start text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground">
              {fetchingSaid ? 'Loading transcript' : 'Show transcript'}
            </button>
            </>
          ) : clip.highlight?.reason ? (
            <p className="line-clamp-3 text-sm text-muted-foreground"><Marked text={clip.highlight.reason} words={words} /></p>
          ) : null}
        </div>

        {/* Actions: the main one first, full width; the rest two to a line on phones, stacked when wide */}
        <div className={cn(wideCell, 'flex min-w-0 flex-col gap-2')}>
          {canApprove && !pickAccounts ? (
            <Button size="sm" variant="outline" className="w-full" onClick={() => void actions.approve(clip)} disabled={actions.busy !== null}
              title={`Posts to the ${destinations === 1 ? 'account' : `${destinations} accounts`} set for this creator`}>
              {actions.busy === `ok:${clip.id}` ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />} Approve &amp; post
            </Button>
          ) : (canApprove || (clip.approvalStatus === 'APPROVED' && ready)) && pickAccounts ? (
            <Button size="sm" variant="outline" className="w-full" onClick={() => setPosting(true)} disabled={actions.busy !== null}>
              <Send className="h-3.5 w-3.5" /> {canApprove ? 'Approve & post' :'Post to accounts'}
            </Button>
          ) : awaitingApproval(clip) && !clip.compliancePassed && ready ? (
            // A clip that failed its checks cannot be approved, so fixing it is the one step forward.
            <Button size="sm" variant="outline" className="w-full" asChild>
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
          {posting && <PostClipDialog clip={clip} open={posting} onClose={() => setPosting(false)} onDone={() => actions.afterChange(clip.id)} />}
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
              <Skeleton className="aspect-[9/16] w-full rounded-md" />
              <Skeleton className="mx-auto h-5 w-24 rounded-md" />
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
