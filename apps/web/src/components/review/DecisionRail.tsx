'use client';

import * as React from 'react';
import Link from 'next/link';
import { AlertTriangle, Loader2, ThumbsDown, ThumbsUp } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Tooltip } from '@/components/ui/tooltip';
import { ComplianceBadge } from '@/components/campaigns/ComplianceBits';
import { warmEditor } from '@/components/clips/ClipPreviewActions';
import type { ClipDestinations } from '@/components/clips/ReviewCard';
import { useAuth } from '@/components/providers/AuthProvider';
import { Kbd } from '@/components/review/Kbd';
import { PostsTo } from '@/components/review/PostsTo';
import { categoryLabel } from '@/lib/review-queue';
import { apiRequest, type ClipListItem } from '@/lib/saas-types';
import { clock, grade, headlines, scoreTone } from '@/lib/clip-scores';
import { ratioLabel } from '@/lib/formats';
import { cn } from '@/lib/utils';
import { approveLabel, primaryAction, problemLines } from './review-ui';

export { primaryAction, problemLines } from './review-ui';

export interface DecisionRailProps {
  clip: ClipListItem; dest: ClipDestinations | undefined; destState: 'loading' | 'ready' | 'error';
  canReview: boolean; canEdit: boolean; primaryLime: boolean; busy: boolean; fixing: boolean;
  variant: 'rail' | 'stacked'; showReasons: boolean; onToggleReasons(): void;
  editHref: string; onApprove(): void; onReject(): void;
  /** Set when the clip has nowhere to post: approves it without picking accounts, the quiet way past the picker. */
  onApproveOnly?: (() => void) | undefined;
  onFix(): void; onBeforeNavigate(): void;
  /**
   * Called once a thumbs rating is saved (null when cleared). The rail sends PUT /clips/{id}/rating itself, with an
   * optimistic change and a rollback plus toast on failure, so the page only needs to update its copy of the clip.
   */
  onRate(r: 'UP' | 'DOWN' | null): void; flashProblems: number; // increment to flash
  pending: null | { decision: 'APPROVED' | 'REJECTED'; title: string; sendAt: number };
  statusLine: string | null; onUndo(): void;
  /** No social account is connected in the workspace, so "no rule" is not the reason a clip has nowhere to go. */
  noAccounts?: boolean;
}

/** Ids the page focuses: "Fix in editor" after a 409 from Fix automatically, and the problems block it flashes. */
export const RAIL_EDIT_ID = 'rail-edit';
export const RAIL_PROBLEMS_ID = 'rail-problems';

const when = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : 'not yet');

const reducedMotion = () => typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

/** Seconds left before a pending decision is sent, ticking down while the strip shows. */
function useSecondsLeft(sendAt: number | null) {
  const [now, setNow] = React.useState(() => Date.now());
  React.useEffect(() => {
    if (sendAt === null) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(timer);
  }, [sendAt]);
  return sendAt === null ? 0 : Math.max(0, Math.ceil((sendAt - now) / 1000));
}

/**
 * The line under the decision buttons: the pending decision with Undo and a draining bar while it can still be
 * taken back, and the page's last short message (sent, nothing to undo, wait for the group decision). The message
 * shows under the pending row rather than being hidden by it, so a key pressed inside the undo window still gets a
 * visible answer.
 *
 * Screen readers: the strip's polite live region holds only the steady words of the pending decision, so it is
 * read once per decision and not again each second as the countdown ticks (the countdown itself is hidden from
 * them). The short messages are not announced here, because the page's own live line already reads each one; the
 * strip would make them heard twice.
 */
export function UndoStrip({ pending, statusLine, onUndo, floating = false }: {
  pending: DecisionRailProps['pending']; statusLine: string | null; onUndo(): void; floating?: boolean;
}) {
  const seconds = useSecondsLeft(pending?.sendAt ?? null);
  // The bar drains over what was left when this decision first showed, fixed per decision: the strip re-renders
  // as the seconds tick, and a changing duration would make the bar jump.
  const sendAt = pending?.sendAt ?? null;
  const drainMs = React.useMemo(() => (sendAt === null ? 0 : Math.max(0, sendAt - Date.now())), [sendAt]);
  const spoken = pending ? `${pending.decision === 'APPROVED' ? 'Approved' : 'Rejected'}: ${pending.title}.` : '';
  return (
    <div
      className={cn('flex flex-col gap-1', floating
        ? 'fixed inset-x-2 bottom-[calc(4.5rem+env(safe-area-inset-bottom))] z-40 md:hidden'
        : 'min-h-10')}>
      {/* Always mounted, so the text that appears in it is announced. */}
      <p className="sr-only" aria-live="polite">{spoken}</p>
      {pending && (
        <div className="flex h-10 flex-col justify-center overflow-hidden rounded-md border border-border bg-background pointer-coarse:h-auto pointer-coarse:min-h-12">
          <div className="flex min-w-0 flex-1 items-center gap-3 px-3 font-mono text-xs">
            <span className="min-w-0 flex-1 truncate" aria-hidden="true">
              {pending.decision === 'APPROVED'
                ? <>Approved: <span className="text-foreground">{pending.title}</span>. Posting in {seconds} s</>
                : <>Rejected: <span className="text-foreground">{pending.title}</span></>}
            </span>
            <Button variant="ghost" size="sm" className="h-7 shrink-0 pointer-coarse:h-11 pointer-coarse:px-4" aria-keyshortcuts="Z" onClick={onUndo}>Undo (Z)</Button>
          </div>
          <span key={pending.sendAt} aria-hidden="true" className="animate-toast-drain block h-0.5 bg-muted-foreground/50"
            style={{ animationDuration: `${drainMs}ms` }} />
        </div>
      )}
      {statusLine && (
        <p aria-hidden="true"
          className={cn('flex items-center px-1 font-mono text-xs text-muted-foreground', pending ? 'min-h-6' : 'h-10',
            floating && 'rounded-md border border-border bg-background px-3')}>
          {statusLine}
        </p>
      )}
    </div>
  );
}

/**
 * Everything needed to decide the current clip, top to bottom: the score and kind of moment, the grades, the title
 * and why it was picked, where it comes from, where it posts, what needs a look, and the decision buttons. On a
 * phone (`stacked`) the buttons live in the fixed bar instead, and the undo strip floats above that bar.
 */
export function DecisionRail({
  clip, dest, destState, canReview, canEdit, primaryLime, busy, fixing, variant, showReasons, onToggleReasons,
  editHref, onApprove, onApproveOnly, onReject, onFix, onBeforeNavigate, onRate, flashProblems, pending, statusLine, onUndo, noAccounts,
}: DecisionRailProps) {
  const { token, notify } = useAuth();
  const stacked = variant === 'stacked';
  const score = clip.highlight ? Math.round(clip.highlight.totalScore) : null;
  const category = clip.highlight?.category ? categoryLabel(clip.highlight.category) : null;
  const grades = headlines(clip.highlight?.scores, clip.highlight?.reasons);
  const problems = problemLines(clip);
  const primary = primaryAction(clip, canEdit);
  const fromRecording = clip.startSec !== undefined && clip.endSec !== undefined;
  const sourceVideoId = clip.sourceVideoId ?? clip.sourceVideo?.id ?? null;

  // Thumbs: shown at once, saved in the background, put back if the save fails.
  const [rating, setRating] = React.useState(clip.rating ?? null);
  React.useEffect(() => { setRating(clip.rating ?? null); }, [clip.id, clip.rating]);
  const rate = async (choice: 'UP' | 'DOWN') => {
    if (!token) return;
    const before = rating;
    const next = rating === choice ? null : choice;
    setRating(next);
    const res = await apiRequest(`/api/v1/clips/${encodeURIComponent(clip.id)}/rating`, { method: 'PUT', token, body: { rating: next } });
    if (res.ok) onRate(next);
    else {
      setRating(before);
      notify('Could not save your rating. Try again.', 'error');
    }
  };

  // A or R that could not act lights the problems for a moment, so the reason is seen where it is written.
  const [flash, setFlash] = React.useState(false);
  React.useEffect(() => {
    if (!flashProblems || reducedMotion()) return;
    setFlash(true);
    const timer = setTimeout(() => setFlash(false), 300);
    return () => clearTimeout(timer);
  }, [flashProblems]);

  const warm = () => warmEditor(token, clip.id);
  const editLabel = clip.compliancePassed ? 'Edit' : 'Fix in editor';

  return (
    <div className="flex min-w-0 flex-col gap-4">
      {/* The facts keep a minimum height, so the buttons under them stay in one place from clip to clip (nobody
          approves by clicking where Reject used to be) without a wide empty gap above them. */}
      <div className={cn('flex min-w-0 flex-col gap-4', !stacked && 'xl:min-h-[17rem]')}>
      {/* 1. Score, kind of moment and the thumbs that teach the picks. */}
      <div className="flex items-baseline gap-2">
        {score !== null ? (
          <>
            <span className={cn('font-display text-4xl font-semibold tabular-nums', scoreTone(score))}>{score}</span>
            <span className="sr-only">out of 100</span>
            {category && <span className="text-sm text-muted-foreground">{category}</span>}
          </>
        ) : <span className="text-sm text-muted-foreground">Made by hand</span>}
        {canReview && (
          <div className="ml-auto flex items-center gap-1 self-center" role="group" title="Teach the picks">
            <Button type="button" variant="ghost" size="icon" className={cn('h-8 w-8', rating === 'UP' ? 'text-foreground' : 'text-muted-foreground')}
              aria-label="Good pick" aria-pressed={rating === 'UP'} onClick={() => void rate('UP')}>
              <ThumbsUp className={cn('h-4 w-4', rating === 'UP' && 'fill-current')} aria-hidden="true" />
            </Button>
            <Button type="button" variant="ghost" size="icon" className={cn('h-8 w-8', rating === 'DOWN' ? 'text-foreground' : 'text-muted-foreground')}
              aria-label="Bad pick" aria-pressed={rating === 'DOWN'} onClick={() => void rate('DOWN')}>
              <ThumbsDown className={cn('h-4 w-4', rating === 'DOWN' && 'fill-current')} aria-hidden="true" />
            </Button>
          </div>
        )}
      </div>

      {/* 2. The grades stay folded: the score above already says how good it is. They open on T or a click. */}
      {grades.length > 0 && (
        <div className="space-y-2">
          <button type="button" aria-expanded={showReasons} aria-keyshortcuts="T" onClick={onToggleReasons}
            className="inline-flex min-h-6 items-center text-[13px] text-muted-foreground underline-offset-2 hover:text-foreground hover:underline">
            {showReasons ? 'Hide score details' : 'Score details'}
          </button>
          {showReasons && (<>
          <div className={cn(stacked && 'overflow-x-auto')}>
            <div className="grid min-w-max divide-x divide-border rounded-md border border-border font-mono text-xs sm:min-w-0"
              style={{ gridTemplateColumns: `repeat(${grades.length}, minmax(0, 1fr))` }}>
              {grades.map((g) => (
                <Tooltip key={g.key} content={g.reason ?? g.help} className="flex">
                  <span tabIndex={0} className="flex w-full items-center gap-1.5 px-2 py-1.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
                    <span className="text-muted-foreground">{g.label}</span>
                    <span className={cn('font-semibold', scoreTone(g.score))}>{grade(g.score)}</span>
                  </span>
                </Tooltip>
              ))}
            </div>
          </div>
            <dl className="space-y-1.5 text-[13px]">
              {grades.map((g) => (
                <div key={g.key} className="grid grid-cols-[3.5rem_1fr] gap-2">
                  <dt className="font-mono text-xs leading-5 text-muted-foreground">{g.label} {grade(g.score)}</dt>
                  <dd className="text-foreground/90">{g.reason ?? g.help}</dd>
                </div>
              ))}
            </dl>
          </>)}
        </div>
      )}

      {/* 3 and 4. Title (opens the clip page) and why it was picked. */}
      <div className="space-y-1.5">
        <Link href={`/clips/${clip.id}`} onClick={onBeforeNavigate}
          className={cn('line-clamp-2 font-display font-semibold text-balance hover:underline', stacked ? 'text-lg' : 'text-xl')}>
          {clip.title}
        </Link>
        {clip.highlight?.reason && (
          <p className={cn('text-sm text-foreground/90', stacked ? 'line-clamp-2' : 'line-clamp-3')}>{clip.highlight.reason}</p>
        )}
      </div>

      {/* 5. Where it comes from. */}
      <p className="flex flex-wrap items-center gap-x-1 font-mono text-xs text-muted-foreground">
        <span>{clip.creator?.displayName ?? 'Creator'}</span>
        {fromRecording && <span>· {clock(clip.startSec!)} to {clock(clip.endSec!)}</span>}
        <span>· {Math.round(clip.durationSec)} s</span>
        {clip.sourceVideo?.title && <span className="inline-block max-w-[16rem] truncate align-bottom">· {clip.sourceVideo.title}</span>}
        {clip.outputFormat && clip.outputFormat !== 'VERTICAL_9_16' && <span>· {ratioLabel(clip.outputFormat)}</span>}
        {sourceVideoId && (
          // The recording's own page lives at /replays/{id} (there is no /sources/{id} route).
          <span>· <Link href={`/replays/${sourceVideoId}`} onClick={onBeforeNavigate} className="text-foreground underline-offset-2 hover:underline">Open recording</Link></span>
        )}
        {/* A pass is the normal case, and "Passed" beside a warning reads as a contradiction. */}
        {clip.campaignStatus && clip.campaignStatus !== 'PASSED' && <ComplianceBadge status={clip.campaignStatus} className="ml-1 rounded-md px-1.5 py-0 font-mono text-xs" />}
      </p>

      {/* 6. Where it posts. */}
      <div>
        <PostsTo dest={dest} destState={destState} creatorName={clip.creator?.displayName} noAccounts={noAccounts} />
        {canReview && onApproveOnly && primary === 'approve' && (
          <button type="button" disabled={busy} onClick={onApproveOnly}
            className="min-h-10 rounded-sm text-[13px] text-muted-foreground underline underline-offset-2 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50">
            Approve without posting
          </button>
        )}
      </div>

      {/* 7. What needs a look before deciding. */}
      {problems.length > 0 && (
        <ul id={RAIL_PROBLEMS_ID} className={cn('space-y-1 rounded-md text-[13px] transition-shadow', flash && 'ring-1 ring-warning')}>
          {problems.map((p) => (
            <li key={p.key} className="flex items-start gap-1.5">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warning" aria-hidden="true" />
              <span>
                {p.text}
                {p.seeWhy && <> <Link href={`/clips/${clip.id}`} onClick={onBeforeNavigate} className="text-foreground underline underline-offset-2">See why</Link></>}
              </span>
            </li>
          ))}
        </ul>
      )}

      </div>

      {/* 8 and 9. The decision buttons and the undo strip (in the phone bar instead when stacked). */}
      {!stacked && (canReview ? (
        <div className="flex flex-col gap-2">
          {primary === 'approve' && (
            <Button className="h-14 w-full justify-between text-base" variant={primaryLime ? 'default' : 'outline'} disabled={busy}
              aria-keyshortcuts="A" onClick={onApprove}>
              {approveLabel(dest)} <Kbd>A</Kbd>
            </Button>
          )}
          {primary === 'fix' && (
            <Button className="h-14 w-full justify-between text-base" variant={primaryLime ? 'default' : 'outline'} disabled={busy || fixing}
              aria-keyshortcuts="F" onClick={onFix}>
              <span className="flex items-center gap-2">{fixing && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}Fix automatically</span>
              <Kbd>F</Kbd>
            </Button>
          )}
          <div className={cn('grid gap-2', canEdit ? 'grid-cols-2' : 'grid-cols-1')}>
            <Button variant="outline" className="h-12 justify-between" disabled={busy} aria-keyshortcuts="R" onClick={onReject}>
              Reject <Kbd>R</Kbd>
            </Button>
            {canEdit && (
              <Button variant="outline" className="h-12 justify-between" asChild>
                <Link id={RAIL_EDIT_ID} href={editHref} aria-keyshortcuts="E" onClick={onBeforeNavigate} onPointerEnter={warm} onFocus={warm}>
                  {editLabel} <Kbd>E</Kbd>
                </Link>
              </Button>
            )}
          </div>
          <UndoStrip pending={pending} statusLine={statusLine} onUndo={onUndo} />
        </div>
      ) : (
        <div className="space-y-2">
          <p className="font-mono text-xs text-muted-foreground">You need reviewer access to approve.</p>
          {canEdit && (
            <Button variant="outline" className="h-12 w-full justify-between" asChild>
              <Link id={RAIL_EDIT_ID} href={editHref} aria-keyshortcuts="E" onClick={onBeforeNavigate} onPointerEnter={warm} onFocus={warm}>
                {editLabel} <Kbd>E</Kbd>
              </Link>
            </Button>
          )}
        </div>
      ))}
      {/* On a phone the decision bar is for reviewers only, so an editor without reviewer access gets Edit (or Fix
          in editor) here instead; without it a failed clip would have no way to the editor on a phone. */}
      {stacked && !canReview && (
        <div className="space-y-2">
          <p className="font-mono text-xs text-muted-foreground">You need reviewer access to approve.</p>
          {canEdit && (
            <Button variant="outline" className="h-12 w-full justify-between" asChild>
              <Link id={RAIL_EDIT_ID} href={editHref} onClick={onBeforeNavigate} onPointerEnter={warm} onFocus={warm}>
                {editLabel}
              </Link>
            </Button>
          )}
        </div>
      )}
      {stacked && canReview && <UndoStrip pending={pending} statusLine={statusLine} onUndo={onUndo} floating />}

      {/* 10. The long detail, on demand. */}
      <details className="text-[13px]">
        <summary className="cursor-pointer text-muted-foreground hover:text-foreground">Transcript and times</summary>
        <div className="mt-2 space-y-2">
          {clip.transcript && <p className="max-h-40 overflow-y-auto font-mono text-xs leading-relaxed text-muted-foreground">{clip.transcript}</p>}
          <p className="font-mono text-xs text-muted-foreground">
            Ready {when(dest?.readyAt)} · Approved {when(dest?.approvedAt)} · First posted {when(dest?.firstPostedAt)}
          </p>
        </div>
      </details>
    </div>
  );
}
