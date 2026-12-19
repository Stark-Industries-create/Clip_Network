'use client';

import React, { useMemo, useState } from 'react';
import Link from 'next/link';
import { CalendarClock, Check, Download, LayoutGrid, List, Loader2, Pencil, Send } from 'lucide-react';
import { type ClipJob } from '@/lib/saas-types';
import { ClipCard, ClipMedia } from './ClipCard';
import { awaitingApproval, useClipActions } from './useClipActions';
import { humanize } from '@/lib/humanize';
import { isLandscapeFormat } from '@/lib/formats';
import { clock, grade, headlines, scoreTone } from '@/lib/clip-scores';
import { Select } from '@/components/ui/select';
import { GroupSeriesButton, seriesLabel } from './ClipSeries';

type Sort = 'score' | 'time';

/**
 * Every clip made from one recording, best moments first: a grid of vertical cards, or a list with the
 * score broken down by quality (hover a grade for what it means and why the moment was picked), an inline
 * preview and the actions that matter: approve and post everywhere, schedule, edit, download.
 */
export function RecordingClipGrid({ clips, onChanged }: { clips: ClipJob[]; onChanged?: () => Promise<void> | void }) {
  const actions = useClipActions(onChanged);
  const { busy, canReview } = actions;
  const [view, setView] = useState<'grid' | 'list'>('list');
  const [sort, setSort] = useState<Sort>('score');

  const ranked = useMemo(() => [...clips].sort((a, b) => sort === 'score'
    ? (b.highlight?.totalScore ?? -1) - (a.highlight?.totalScore ?? -1)
    : (a.startSec ?? 0) - (b.startSec ?? 0)), [clips, sort]);

  const videoId = clips.find((clip) => clip.sourceVideo?.id)?.sourceVideo?.id;
  const iconButton = 'inline-flex h-9 items-center gap-2 rounded-lg bg-secondary px-3 text-xs font-medium text-secondary-foreground transition-colors hover:bg-secondary/70 disabled:opacity-40';

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex rounded-lg bg-secondary p-1" role="group" aria-label="Show clips as">
          {([['list', List, 'List'], ['grid', LayoutGrid, 'Grid']] as const).map(([value, Icon, label]) => (
            <button key={value} type="button" aria-pressed={view === value} onClick={() => setView(value)}
              className={`flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs ${view === value ? 'bg-background text-foreground shadow-xs' : 'text-muted-foreground hover:text-foreground'}`}>
              <Icon className="h-3.5 w-3.5" /> {label}
            </button>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-3">
        {videoId && <GroupSeriesButton videoId={videoId} onChanged={onChanged} />}
        <label className="flex items-center gap-2 text-xs text-muted-foreground">
          Order
          <Select value={sort} onChange={(e) => setSort(e.target.value as Sort)} className="h-8 rounded-lg border border-border bg-background px-2 text-xs text-foreground">
            <option value="score">Best first</option>
            <option value="time">As in the recording</option>
          </Select>
        </label>
        </div>
      </div>

      {view === 'grid' ? (
        <ul className="grid grid-cols-2 gap-x-4 gap-y-7 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
          {ranked.map((clip) => <ClipCard key={clip.id} clip={clip} actions={actions} />)}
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
                            className="pointer-events-none absolute left-0 top-full z-20 mt-1 hidden w-64 sm:left-full sm:top-0 sm:ml-2 sm:mt-0 rounded-xl border border-border bg-card p-3 text-xs leading-relaxed text-card-foreground shadow-xl group-hover:block group-focus:block">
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

                <ClipMedia clip={clip} actions={actions} className={`w-full self-start ${isLandscapeFormat(clip.outputFormat) ? '' : 'max-w-[13rem]'}`} />

                {/* Title, state and actions */}
                <div className="flex min-w-0 flex-col gap-3">
                  <div className="space-y-1">
                    <Link href={`/clips/${clip.id}`} className="font-display text-base font-semibold leading-snug hover:text-primary">{clip.title}</Link>
                    <p className="text-xs text-muted-foreground">
                      {seriesLabel(clip) && <span className="font-mono tabular-nums" title={clip.series!.title}>{seriesLabel(clip)} · </span>}
                      {clip.archivedAt ? 'Archived' : humanize(clip.approvalStatus)} · {clock(clip.durationSec)} · {clip.publishPosts?.length ?? 0} {(clip.publishPosts?.length ?? 0) === 1 ? 'destination' : 'destinations'}
                    </p>
                    {clip.highlight?.reason && <p className="line-clamp-3 text-sm text-muted-foreground">{clip.highlight.reason}</p>}
                  </div>
                  <div className="mt-auto flex flex-wrap gap-2">
                    {canReview && awaitingApproval(clip) && clip.compliancePassed && (
                      <button type="button" onClick={() => void actions.approve(clip)} disabled={busy !== null}
                        className="inline-flex h-9 items-center gap-2 rounded-lg bg-primary px-3.5 text-xs font-semibold text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-50">
                        {busy === `ok:${clip.id}` ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />} Approve and post
                      </button>
                    )}
                    {clip.approvalStatus === 'APPROVED' && (
                      <span className="inline-flex h-9 items-center gap-1.5 rounded-lg px-2 text-xs text-success"><Check className="h-3.5 w-3.5" /> Approved</span>
                    )}
                    <Link href={`/clips/${clip.id}#where-it-posts`} className={iconButton}><CalendarClock className="h-3.5 w-3.5" /> Schedule</Link>
                    <Link href={`/clips/${clip.id}`} className={iconButton}><Pencil className="h-3.5 w-3.5" /> Edit</Link>
                    <button type="button" onClick={() => void actions.download(clip)} disabled={clip.executionStatus !== 'COMPLETED' || busy !== null} className={iconButton}>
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
