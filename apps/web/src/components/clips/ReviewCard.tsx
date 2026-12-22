'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { AlertTriangle, CheckCircle2, Loader2, Pencil, Play, XCircle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Thumbnail } from '@/components/ui/profile-photo';
import { ComplianceBadge } from '@/components/campaigns/ComplianceBits';
import { warmEditor } from '@/components/clips/ClipPreviewActions';
import { getMediaUrl, peekMediaUrl } from '@/lib/media-url-cache';
import type { ClipListItem } from '@/lib/saas-types';
import { aspectOf, isLandscapeFormat, ratioLabel } from '@/lib/formats';
import { clock, grade, headlines, scoreTone } from '@/lib/clip-scores';
import { cn } from '@/lib/utils';
import { Checkbox } from '@/components/ui/checkbox';
import { VideoPlayer } from '@/components/ui/video-player';

/** Where a clip can post (`GET /api/v1/clips/destinations`), with its milestones. */
export interface ClipDestinations {
  clipId: string;
  destinations: {
    socialAccountId: string; platform: string; platformName: string; handle: string;
    state: 'CAN_POST' | 'BLOCKED' | 'SCHEDULED' | 'POSTED' | 'FAILED' | 'CANCELLED';
    reason: string | null; warning: string | null;
  }[];
  canPost: number;
  total: number;
  readyAt: string | null;
  approvedAt: string | null;
  firstPostedAt: string | null;
}

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : null);

/**
 * The clip itself, in its shape: a still frame that plays in place when pressed (the signed video link is
 * fetched only then, through the tab-wide media link cache, so a clip played before starts at once), so a reviewer
 * can watch without leaving the queue.
 */
export function ClipPreview({ clip, token, className }: { clip: ClipListItem; token: string | null; className?: string }) {
  const [url, setUrl] = useState<string | null>(null);
  const [state, setState] = useState<'idle' | 'loading' | 'missing'>('idle');
  const playable = clip.executionStatus === 'COMPLETED';
  // A link answered after the card left (or moved to another clip) is dropped instead of set on the wrong card.
  const current = React.useRef(clip.id);
  useEffect(() => { current.current = clip.id; setUrl(null); setState('idle'); }, [clip.id]);
  async function play() {
    if (!token || state === 'loading') return;
    const kept = peekMediaUrl(clip.id);
    if (kept) { setUrl(kept); return; }
    setState('loading');
    const id = clip.id;
    const signed = await getMediaUrl(token, id);
    if (current.current !== id) return;
    setUrl(signed);
    setState(signed ? 'idle' : 'missing');
  }
  return (
    <div className={cn('relative shrink-0 overflow-hidden rounded-lg bg-black', className)} style={{ aspectRatio: aspectOf(clip.outputFormat) }}>
      {url ? (
        <VideoPlayer src={url} autoPlay playsInline className="h-full w-full" />
      ) : (
        <button type="button" onClick={() => void play()} disabled={!playable} aria-label={`Play ${clip.title}`} className="group block h-full w-full">
          <Thumbnail src={clip.thumbnailUrl ?? clip.sourceVideo?.thumbnailUrl} className="h-full w-full rounded-none object-cover" />
          {playable && (
            <span className="absolute inset-0 flex items-center justify-center bg-black/10 opacity-80 transition-opacity group-hover:opacity-100">
              <span className="flex h-9 w-9 items-center justify-center rounded-md bg-white/90 text-black shadow-sm">
                {state === 'loading' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Play className="ml-0.5 h-4 w-4 fill-current" />}
              </span>
            </span>
          )}
          <span className="pointer-events-none absolute bottom-1 right-1 rounded bg-black/75 px-1 font-mono text-[11px] text-white">{clock(clip.durationSec)}</span>
        </button>
      )}
      {state === 'missing' && <p className="absolute inset-x-0 top-1 text-center text-[11px] text-white/80">
        {/* Media retention clears the video and says so in errorMessage. */}
        {clip.errorMessage?.startsWith('Media removed') ? 'Media removed' : 'No video yet'}
      </p>}
    </div>
  );
}

/** What stops a clip from going out: still being made, or accounts it cannot post to. Silent when all is well. */
export function States({ clip, where, noAccounts, noRuleBanner }: { clip: ClipListItem; where: ClipDestinations | undefined; noAccounts?: boolean; noRuleBanner?: boolean }) {
  const ready = clip.executionStatus === 'COMPLETED';
  const blocked = where?.destinations.filter((d) => d.state === 'BLOCKED' || d.state === 'FAILED') ?? [];
  const warnings = where?.destinations.filter((d) => d.warning) ?? [];
  const pill = (ok: boolean | null, text: string) => (
    <span className={cn('inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-xs',
      ok === null ? 'border-border text-muted-foreground' : ok ? 'border-success/40 text-success' : 'border-warning/50 text-warning')}>
      {ok ? <CheckCircle2 className="h-3 w-3" aria-hidden="true" /> : ok === false ? <AlertTriangle className="h-3 w-3" aria-hidden="true" /> : null}{text}
    </span>
  );
  return (
    <div className="space-y-1">
      <div className="flex flex-wrap gap-1.5" aria-label="Clip progress">
        {/* Only what is wrong gets a pill: a clip that plays and can post everywhere needs no label (Miller's law). */}
        {!ready && pill(false, 'Still being made')}
        {/* With no account connected at all, the queue says so once at the top instead. */}
        {noAccounts || !where ? null
          : where.total === 0 ? (noRuleBanner ? null : pill(false, 'No account to post to'))
            : where.canPost < where.total ? pill(false, `Can post to ${where.canPost} of ${where.total} ${where.total === 1 ? 'account' : 'accounts'}`)
              : null}
      </div>
      {where?.total === 0 && !noAccounts && !noRuleBanner && (
        <p className="text-xs text-muted-foreground">No posting rule is turned on for this creator. <Link href="/social-accounts" className="underline">Set posting rules</Link></p>
      )}
      {blocked.map((d) => (
        <p key={d.socialAccountId} className="text-xs text-warning">{d.platformName} {d.handle}: {d.reason}</p>
      ))}
      {warnings.filter((d) => !blocked.includes(d)).map((d) => (
        <p key={`w-${d.socialAccountId}`} className="text-xs text-muted-foreground">{d.platformName} {d.handle}: {d.warning}</p>
      ))}
    </div>
  );
}

/**
 * One clip in the Approval queue: the clip to watch first, then where it comes from, why it was picked and
 * how it scored, its brand checks and where it can post. The transcript, the score breakdown and when each
 * step happened open on demand.
 */
export function ReviewCard({ clip, token, where, noAccounts, noRuleBanner, primary = true, canReview, canEdit, selected, onSelect, busy, onDecide, onApproveOnly, editHref }: {
  /** Given when approving asks for accounts first: the way to approve without posting anywhere. */
  onApproveOnly?: (() => void) | undefined;
  clip: ClipListItem; token: string | null; where: ClipDestinations | undefined; noAccounts?: boolean;
  /** The queue says once at the top which clips have no posting rule, so the row stays quiet about it. */
  noRuleBanner?: boolean;
  /** Only the clip to decide next gets the lime button; the rest are outlined (one lime action per screen). */
  primary?: boolean;
  canReview: boolean; canEdit: boolean; selected: boolean; onSelect: () => void; busy: boolean;
  onDecide: (decision: 'APPROVED' | 'REJECTED') => void;
  /** Where Edit and Fix clip go, with the way back (the page adds `at` and `recording`); defaults to plain /approvals. */
  editHref?: string;
}) {
  const score = clip.highlight ? Math.round(clip.highlight.totalScore) : null;
  const grades = headlines(clip.highlight?.scores, clip.highlight?.reasons);
  const fromRecording = clip.sourceVideo && clip.startSec !== undefined && clip.endSec !== undefined;
  const landscape = isLandscapeFormat(clip.outputFormat);
  return (
    <article className="flex flex-wrap gap-4 p-4 sm:flex-nowrap">
      {canReview && (
        <Checkbox className="mt-1 shrink-0" aria-label={`Select ${clip.title}`} checked={selected}
 disabled={busy || !clip.compliancePassed} onChange={onSelect} />
      )}
      {/* self-start keeps the clip's shape instead of stretching to the row; wide clips take the full width on phones. */}
      <ClipPreview clip={clip} token={token} className={cn('self-start', landscape ? 'w-full sm:w-48' : 'w-24 sm:w-28')} />
      <div className="min-w-0 flex-1 space-y-2">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <Link href={`/clips/${clip.id}`} className="line-clamp-2 font-medium hover:text-primary">{clip.title}</Link>
          {score !== null
            ? <span className={cn('font-display text-xl font-bold tabular-nums', scoreTone(score))} title="How strong the moment is (0-100)">{score}</span>
            : <span className="text-xs text-muted-foreground">Made by hand</span>}
        </div>
        <p className="text-xs text-muted-foreground">
          {clip.creator?.displayName ?? 'Creator'}
          {fromRecording && <> · {clock(clip.startSec!)} to {clock(clip.endSec!)} in <span className="text-foreground">{clip.sourceVideo!.title}</span></>}
          {' · '}{Math.round(clip.durationSec)} s{clip.outputFormat && clip.outputFormat !== 'VERTICAL_9_16' ? ` · ${ratioLabel(clip.outputFormat)}` : ''}
        </p>
        {clip.highlight?.reason && <p className="line-clamp-2 text-sm"><span className="text-muted-foreground">Why: </span>{clip.highlight.reason}</p>}
        <div className="flex flex-wrap items-center gap-2 text-xs">
          {clip.campaignStatus && <ComplianceBadge status={clip.campaignStatus} className="px-2 py-0 text-xs" />}
          <span className="text-muted-foreground" title="How well the clip follows the creator's rules: topics it must mention and banned words">
            Brand check {clip.complianceScore}/100{clip.compliancePassed ? '' : ' · failed'}
          </span>
          {!clip.compliancePassed && <Link href={`/clips/${clip.id}`} className="text-primary hover:underline">See why</Link>}
          {clip.approvalStatus === 'NEEDS_REVIEW' && <span className="text-warning">Flagged</span>}
        </div>
        {clip.qualityIssue && <p className="text-xs text-warning">Check before approving: {clip.qualityIssue}</p>}
        <States clip={clip} where={where} noAccounts={noAccounts} noRuleBanner={noRuleBanner} />
        <details className="text-xs">
          <summary className="cursor-pointer text-muted-foreground hover:text-foreground">Transcript, scores and timeline</summary>
          <div className="mt-2 space-y-3">
            {grades.length > 0 && (
              <dl className="grid gap-1 sm:grid-cols-2">
                {grades.map((g) => (
                  <div key={g.key} className="rounded-md bg-secondary/50 px-2 py-1">
                    <dt className="flex justify-between"><span>{g.label}</span><span className={cn('font-semibold', scoreTone(g.score))}>{grade(g.score)}</span></dt>
                    <dd className="text-muted-foreground">{g.reason ?? g.help}</dd>
                  </div>
                ))}
              </dl>
            )}
            {clip.transcript && <p className="max-h-32 overflow-y-auto leading-relaxed text-muted-foreground">{clip.transcript}</p>}
            <p className="text-muted-foreground">
              Ready {when(where?.readyAt ?? null) ?? 'not yet'} · Approved {when(where?.approvedAt ?? null) ?? 'not yet'} · First posted {when(where?.firstPostedAt ?? null) ?? 'not yet'}
            </p>
          </div>
        </details>
      </div>
      <div className="flex w-full shrink-0 flex-wrap gap-2 sm:w-auto sm:flex-col sm:flex-nowrap">
        {canReview && (
          <>
            {/* The decision buttons are the page's main targets: full-width and 44 px tall on phones. */}
            {/* A clip that failed its checks cannot be approved: no disabled lime button beside "Fix clip". */}
            {clip.compliancePassed && (
              <Button className="h-11 basis-full sm:h-9 sm:basis-auto" variant={primary ? 'default' : 'outline'} disabled={busy} onClick={() => onDecide('APPROVED')}
                aria-keyshortcuts="A">
                <CheckCircle2 className="mr-1.5 h-4 w-4" aria-hidden="true" /> Approve &amp; post
              </Button>
            )}
            {clip.compliancePassed && onApproveOnly && (
              <button type="button" disabled={busy} onClick={onApproveOnly}
                className="min-h-10 basis-full rounded-sm text-[13px] text-muted-foreground underline underline-offset-2 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 sm:basis-auto">
                Approve without posting
              </button>
            )}
            <Button className="h-11 flex-1 sm:h-9 sm:flex-none" variant="outline" disabled={busy} onClick={() => onDecide('REJECTED')}
              aria-keyshortcuts="R">
              <XCircle className="mr-1.5 h-4 w-4" aria-hidden="true" /> Reject
            </Button>
          </>
        )}
        {canEdit && (
          // A clip that failed its checks cannot be approved, so fixing it becomes the step to take.
          // On phones Edit is the pencil alone next to the two decisions, so all three fit one row. "Fix clip" keeps
          // its words: on a clip that failed its checks it is the step to take.
          clip.compliancePassed ? (
            <Button className="h-11 w-11 shrink-0 px-0 sm:h-9 sm:w-auto sm:px-4" variant="ghost" asChild>
              <Link href={editHref ?? `/clips/${clip.id}/edit?return=/approvals`} aria-label="Edit" onMouseEnter={() => warmEditor(token, clip.id)} onFocus={() => warmEditor(token, clip.id)}>
                <Pencil className="h-4 w-4 sm:mr-1.5" aria-hidden="true" />
                <span className="hidden sm:inline">Edit</span>
              </Link>
            </Button>
          ) : (
            // Outline, not lime: the one lime button belongs to the current clip's approve (spec section 3).
            <Button className="h-11 flex-1 sm:h-9 sm:flex-none" variant="outline" asChild>
              <Link href={editHref ?? `/clips/${clip.id}/edit?return=/approvals`} onMouseEnter={() => warmEditor(token, clip.id)} onFocus={() => warmEditor(token, clip.id)}><Pencil className="mr-1.5 h-4 w-4" aria-hidden="true" /> Fix clip</Link>
            </Button>
          )
        )}
      </div>
    </article>
  );
}
