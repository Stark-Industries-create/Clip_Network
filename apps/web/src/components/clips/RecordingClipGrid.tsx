'use client';

import React, { useMemo, useState } from 'react';
import Link from 'next/link';
import { CalendarClock, Check, Download, LayoutGrid, List, Loader2, Pencil, Play, Send } from 'lucide-react';
import { Thumbnail } from '@/components/ui/profile-photo';
import { useAuth } from '@/components/providers/AuthProvider';
import { approvalToast } from '@/lib/approval-toast';
import { apiRequest, type ClipJob } from '@/lib/saas-types';
import { humanize } from '@/lib/humanize';
import { aspectOf, isLandscapeFormat } from '@/lib/formats';
import { clock, grade, headlines, scoreTone } from '@/lib/clip-scores';
import { Select } from '@/components/ui/select';

type Sort = 'score' | 'time';

/**
 * Every clip made from one recording, best moments first: a grid of vertical cards, or a list with the
 * score broken down by quality (hover a grade for what it means and why the moment was picked), an inline
 * preview and the actions that matter: approve and post everywhere, schedule, edit, download.
 */
export function RecordingClipGrid({ clips, onChanged }: { clips: ClipJob[]; onChanged?: () => Promise<void> | void }) {
  const { token, notify, permissions } = useAuth();
  const [view, setView] = useState<'grid' | 'list'>('list');
  const [sort, setSort] = useState<Sort>('score');
  const [busy, setBusy] = useState<string | null>(null);
  const [playing, setPlaying] = useState<{ id: string; url: string } | null>(null);
  const canReview = permissions.includes('clip.review');

  const ranked = useMemo(() => [...clips].sort((a, b) => sort === 'score'
    ? (b.highlight?.totalScore ?? -1) - (a.highlight?.totalScore ?? -1)
    : (a.startSec ?? 0) - (b.startSec ?? 0)), [clips, sort]);

  async function mediaUrl(clip: ClipJob) {
    const res = await apiRequest<{ signedUrl: string | null }>(`/api/v1/clips/${clip.id}/media-url`, { token });
    return res.ok ? res.json.data?.signedUrl ?? null : null;
  }

  async function download(clip: ClipJob) {
    if (!token || busy) return;
    setBusy(`dl:${clip.id}`);
    const url = await mediaUrl(clip);
    setBusy(null);
    if (url) window.open(url, '_blank', 'noopener');
    else notify('This clip has no video to download yet.', 'error');
  }

  async function play(clip: ClipJob) {
    if (!token || busy) return;
    setBusy(`play:${clip.id}`);
    const url = await mediaUrl(clip);
    setBusy(null);
    if (url) setPlaying({ id: clip.id, url });
    else notify('This clip has no video to play yet.', 'error');
  }

  async function approve(clip: ClipJob) {
    if (!token || busy) return;
    setBusy(`ok:${clip.id}`);
    const res = await apiRequest<{ publishedPosts: unknown[]; tiktokInboxPosts?: unknown[] }>(`/api/v1/clips/${clip.id}/decision`, {
      method: 'POST', token, body: { decision: 'APPROVED' },
    });
    setBusy(null);
    if (res.ok) {
      notify(approvalToast(res.json.data?.publishedPosts?.length ?? 0, res.json.data?.tiktokInboxPosts?.length ?? 0), 'success');
      await onChanged?.();
    } else {
      notify(typeof res.json.error === 'string' ? res.json.error : 'Could not approve this clip. Try again.', 'error');
    }
  }

  const awaiting = (clip: ClipJob) => clip.executionStatus === 'COMPLETED' && ['AWAITING_APPROVAL', 'NEEDS_REVIEW'].includes(clip.approvalStatus) && !clip.archivedAt;
  const iconButton = 'inline-flex h-9 items-center gap-2 rounded-lg bg-secondary px-3 text-xs font-medium text-secondary-foreground transition-colors hover:bg-secondary/70 disabled:opacity-40';

  // Each clip in its current version's shape (9:16 unless it was exported in another).
  const media = (clip: ClipJob, className: string) => (
    <div className={`relative overflow-hidden rounded-xl border border-border bg-muted ${className}`} style={{ aspectRatio: aspectOf(clip.outputFormat) }}>
      {playing?.id === clip.id ? (
        <video src={playing.url} controls autoPlay playsInline className="h-full w-full bg-black object-contain" />
      ) : (
        <button type="button" onClick={() => void play(clip)} disabled={clip.executionStatus !== 'COMPLETED'}
          aria-label={`Play ${clip.title}`} className="group block h-full w-full">
          <Thumbnail src={clip.thumbnailUrl ?? clip.sourceVideo?.thumbnailUrl} className="h-full w-full rounded-none object-cover transition-transform duration-300 group-hover:scale-[1.03]" />
          {clip.executionStatus === 'COMPLETED' && (
            <span className="absolute inset-0 flex items-center justify-center opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100">
              <span className="flex h-12 w-12 items-center justify-center rounded-full bg-white/90 text-black shadow-lg">
                {busy === `play:${clip.id}` ? <Loader2 className="h-5 w-5 animate-spin" /> : <Play className="ml-0.5 h-5 w-5 fill-current" />}
              </span>
            </span>
          )}
        </button>
      )}
      {playing?.id !== clip.id && (
        <>
          <span className="pointer-events-none absolute bottom-2 right-2 rounded-md bg-black/75 px-1.5 py-0.5 font-mono text-[10px] text-white">{clock(clip.durationSec)}</span>
          {clip.executionStatus !== 'COMPLETED' && (
            <span className="pointer-events-none absolute left-2 top-2 rounded-md bg-black/75 px-1.5 py-0.5 text-[10px] text-white">{humanize(clip.executionStatus)}</span>
          )}
        </>
      )}
    </div>
  );

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex rounded-lg bg-secondary p-1" role="group" aria-label="Show clips as">
          {([['list', List, 'List'], ['grid', LayoutGrid, 'Grid']] as const).map(([value, Icon, label]) => (
            <button key={value} type="button" aria-pressed={view === value} onClick={() => setView(value)}
              className={`flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs ${view === value ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'}`}>
              <Icon className="h-3.5 w-3.5" /> {label}
            </button>
          ))}
        </div>
        <label className="flex items-center gap-2 text-xs text-muted-foreground">
          Order
          <Select value={sort} onChange={(e) => setSort(e.target.value as Sort)} className="h-8 rounded-lg border border-border bg-background px-2 text-xs text-foreground">
            <option value="score">Best first</option>
            <option value="time">As in the recording</option>
          </Select>
        </label>
      </div>

      {view === 'grid' ? (
        <ul className="grid grid-cols-2 gap-x-4 gap-y-7 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
          {ranked.map((clip) => {
            const score = clip.highlight ? Math.round(clip.highlight.totalScore) : null;
            return (
              <li key={clip.id} className="flex flex-col gap-2">
                {/* Clips of every shape share the row's top edge; shorter ones leave space below. */}
                {media(clip, 'w-full')}
                <div className="flex items-center justify-between gap-2">
                  <span className={`font-display text-2xl font-bold tabular-nums ${score === null ? 'text-muted-foreground' : scoreTone(score)}`}>{score ?? '–'}</span>
                  <div className="flex items-center gap-1">
                    <Link href={`/clips/${clip.id}#where-it-posts`} aria-label={`Schedule ${clip.title}`} className="rounded-md p-1.5 text-muted-foreground hover:bg-secondary hover:text-foreground">
                      <CalendarClock className="h-4 w-4" />
                    </Link>
                    <button type="button" aria-label={`Download ${clip.title}`} disabled={clip.executionStatus !== 'COMPLETED' || busy !== null}
                      onClick={() => void download(clip)} className="rounded-md p-1.5 text-muted-foreground hover:bg-secondary hover:text-foreground disabled:opacity-40">
                      {busy === `dl:${clip.id}` ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
                    </button>
                  </div>
                </div>
                <Link href={`/clips/${clip.id}`} className="line-clamp-2 text-sm font-medium leading-snug hover:text-primary">{clip.title}</Link>
              </li>
            );
          })}
        </ul>
      ) : (
        <ul className="space-y-4">
          {ranked.map((clip) => {
            const score = clip.highlight ? Math.round(clip.highlight.totalScore) : null;
            const qualities = headlines(clip.highlight?.scores, clip.highlight?.reasons);
            return (
              <li key={clip.id} className="grid gap-5 rounded-2xl border border-border bg-card p-4 sm:grid-cols-[9.5rem_13rem_minmax(0,1fr)] sm:p-5">
                {/* Score and its breakdown */}
                <div className="space-y-3">
                  <div>
                    <span className={`font-display text-4xl font-bold tabular-nums ${score === null ? 'text-muted-foreground' : scoreTone(score)}`}>{score ?? '–'}</span>
                    {score !== null && <span className="text-sm text-muted-foreground">/100</span>}
                    <p className="text-[11px] text-muted-foreground">{score === null ? 'Made by hand' : `${humanize(clip.highlight!.category)} moment`}</p>
                  </div>
                  {qualities.length > 0 && (
                    <dl className="space-y-1">
                      {qualities.map(({ key, label, score: value, help, reason }) => (
                        <div key={key} className="group relative flex items-center justify-between gap-3 rounded-md px-2 py-1 hover:bg-secondary focus-within:bg-secondary"
                          tabIndex={0} aria-describedby={`why-${clip.id}-${key}`}>
                          <dt className="text-xs text-muted-foreground">{label}</dt>
                          <dd className={`text-xs font-semibold tabular-nums ${scoreTone(value)}`}>{grade(value)}</dd>
                          <span id={`why-${clip.id}-${key}`} role="tooltip"
                            className="pointer-events-none absolute left-full top-0 z-20 ml-2 hidden w-64 rounded-xl border border-border bg-card p-3 text-xs leading-relaxed text-card-foreground shadow-xl group-hover:block group-focus:block">
                            <span className="font-semibold">{grade(value)} {label}</span>{' '}
                            ({Math.round(value)}/100). {help}
                            {reason && <span className="mt-1.5 block">{reason}</span>}
                            {key === 'hook' && clip.highlight?.reason && <span className="mt-1.5 block text-muted-foreground">Why it was picked: {clip.highlight.reason}</span>}
                          </span>
                        </div>
                      ))}
                    </dl>
                  )}
                </div>

                {media(clip, `w-full self-start ${isLandscapeFormat(clip.outputFormat) ? '' : 'max-w-[13rem]'}`)}

                {/* Title, state and actions */}
                <div className="flex min-w-0 flex-col gap-3">
                  <div className="space-y-1">
                    <Link href={`/clips/${clip.id}`} className="font-display text-base font-semibold leading-snug hover:text-primary">{clip.title}</Link>
                    <p className="text-xs text-muted-foreground">
                      {clip.archivedAt ? 'Archived' : humanize(clip.approvalStatus)} · {clock(clip.durationSec)} · {clip.publishPosts?.length ?? 0} {(clip.publishPosts?.length ?? 0) === 1 ? 'destination' : 'destinations'}
                    </p>
                    {clip.highlight?.reason && <p className="line-clamp-3 text-sm text-muted-foreground">{clip.highlight.reason}</p>}
                  </div>
                  <div className="mt-auto flex flex-wrap gap-2">
                    {canReview && awaiting(clip) && clip.compliancePassed && (
                      <button type="button" onClick={() => void approve(clip)} disabled={busy !== null}
                        className="inline-flex h-9 items-center gap-2 rounded-lg bg-primary px-3.5 text-xs font-semibold text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-50">
                        {busy === `ok:${clip.id}` ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />} Approve and post
                      </button>
                    )}
                    {clip.approvalStatus === 'APPROVED' && (
                      <span className="inline-flex h-9 items-center gap-1.5 rounded-lg px-2 text-xs text-success"><Check className="h-3.5 w-3.5" /> Approved</span>
                    )}
                    <Link href={`/clips/${clip.id}#where-it-posts`} className={iconButton}><CalendarClock className="h-3.5 w-3.5" /> Schedule</Link>
                    <Link href={`/clips/${clip.id}`} className={iconButton}><Pencil className="h-3.5 w-3.5" /> Edit</Link>
                    <button type="button" onClick={() => void download(clip)} disabled={clip.executionStatus !== 'COMPLETED' || busy !== null} className={iconButton}>
                      {busy === `dl:${clip.id}` ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />} Download
                    </button>
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
