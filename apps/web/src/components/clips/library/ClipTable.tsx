'use client';

import React from 'react';
import Link from 'next/link';
import { Download, Pencil, Play, Send } from 'lucide-react';
import { Checkbox } from '@/components/ui/checkbox';
import { PlatformIcon, Thumbnail } from '@/components/ui/profile-photo';
import { clipStage, postState, stageWord } from '@/lib/clip-stages';
import { humanize } from '@/lib/humanize';
import type { ClipListItem } from '@/lib/saas-types';
import { cn } from '@/lib/utils';
import type { TileApi } from './ClipTile';
import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell } from '@/components/ui/table';

const STAGE_TONE: Record<string, string> = {
  review: 'text-warning', fix: 'text-destructive', posted: 'text-success', scheduled: 'text-foreground', ready: 'text-foreground',
};

function made(iso: string | undefined) {
  if (!iso) return '';
  const at = new Date(iso);
  return Number.isNaN(at.getTime()) ? '' : at.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

function length(sec: number | null | undefined) {
  if (!sec || !Number.isFinite(sec)) return '';
  const s = Math.round(sec);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/**
 * The Clips library's list view as one compact table, the way YouTube Studio lists content: a checkbox column with
 * a select-all box in the header, a small picture with the title, then Status, Posted to, Score and Date columns.
 * Pointing at a row (or focusing into it) shows its actions in place: Preview, Edit, Post and Download; touch
 * screens always show them. Below md the Posted to and Score columns fold away, so the table never scrolls sideways.
 */
export function ClipTable({ clips, api, selected, onToggleAll, label }: {
  clips: ClipListItem[];
  api: React.MutableRefObject<TileApi>;
  selected: ReadonlySet<string>;
  /** Selects or clears every clip of this table (its section, including clips not shown yet). */
  onToggleAll: (on: boolean) => void;
  label: string;
}) {
  const all = clips.length > 0 && clips.every((clip) => selected.has(clip.id));
  const some = !all && clips.some((clip) => selected.has(clip.id));
  const head = 'px-3 py-2 text-left text-xs font-medium text-muted-foreground';
  const action = 'inline-flex h-8 w-8 items-center justify-center rounded-md text-muted-foreground hover:bg-secondary hover:text-foreground disabled:opacity-40 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:h-11 pointer-coarse:w-11';
  return (
    <div className="overflow-hidden rounded-md border border-border">
      <Table className="table-fixed border-collapse" aria-label={label}>
        <TableHeader className="bg-card">
          <TableRow>
            <TableHead scope="col" className="w-11 px-3 py-2">
              <Checkbox checked={all} ref={(el) => { if (el) el.indeterminate = some; }}
                onChange={() => onToggleAll(!all)} aria-label={all ? `Clear ${label}` : `Select all in ${label}`} />
            </TableHead>
            <TableHead scope="col" className={head}>Clip</TableHead>
            <TableHead scope="col" className={cn(head, 'w-32')}>Status</TableHead>
            <TableHead scope="col" className={cn(head, 'hidden w-32 md:table-cell')}>Posted to</TableHead>
            <TableHead scope="col" className={cn(head, 'hidden w-20 text-right md:table-cell')}>Score</TableHead>
            <TableHead scope="col" className={cn(head, 'hidden w-32 lg:table-cell')}>Date</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {clips.map((clip) => {
            const stage = clipStage(clip);
            const posts = postState(clip.publishPosts);
            const picked = selected.has(clip.id);
            const ready = clip.executionStatus === 'COMPLETED';
            return (
              <TableRow key={clip.id} data-clip-id={clip.id} className={cn('group border-b border-border last:border-b-0 hover:bg-secondary/40', picked && 'bg-secondary/60')}>
                <TableCell className="px-3 py-2 align-middle">
                  <Checkbox checked={picked} aria-label={`Select ${clip.title}`}
                    onChange={(e) => api.current.toggleSelect(clip.id, (e.nativeEvent as MouseEvent).shiftKey)} />
                </TableCell>
                <TableCell className="px-3 py-2">
                  <div className="flex min-w-0 items-center gap-3">
                    <button type="button" onClick={() => api.current.play(clip)} disabled={!ready} aria-label={`Preview ${clip.title}`}
                      className="relative h-16 w-9 shrink-0 overflow-hidden rounded-md border border-border bg-black focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring">
                      <Thumbnail src={clip.thumbnailUrl} className="h-full w-full object-cover" />
                      {length(clip.durationSec) && (
                        <span className="absolute inset-x-0 bottom-0 bg-black/75 text-center font-mono text-[10px] text-white">{length(clip.durationSec)}</span>
                      )}
                    </button>
                    <div className="min-w-0 flex-1">
                      <Link href={`/clips/${clip.id}`} className="line-clamp-2 font-medium hover:underline focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring">
                        {clip.title}
                      </Link>
                      <p className="truncate text-xs text-muted-foreground">
                        {clip.creator?.displayName ?? ''}
                        {clip.highlight && <span className="md:hidden"> · {Math.round(clip.highlight.totalScore)}/100</span>}
                      </p>
                      <div className="mt-0.5 flex items-center gap-0.5 md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100 pointer-coarse:opacity-100">
                        <button type="button" className={action} onClick={() => api.current.play(clip)} disabled={!ready} aria-label="Preview" title="Preview">
                          <Play aria-hidden className="h-4 w-4" />
                        </button>
                        <Link href={`/clips/${clip.id}/edit`} className={action} aria-label="Edit" title="Edit"><Pencil aria-hidden className="h-4 w-4" /></Link>
                        <button type="button" className={action} onClick={() => api.current.post(clip)} disabled={!ready} aria-label="Post" title="Post">
                          <Send aria-hidden className="h-4 w-4" />
                        </button>
                        <button type="button" className={action} onClick={() => api.current.download(clip)} disabled={!ready} aria-label="Download" title="Download">
                          <Download aria-hidden className="h-4 w-4" />
                        </button>
                      </div>
                    </div>
                  </div>
                </TableCell>
                <TableCell className={cn('px-3 py-2 align-middle text-sm', STAGE_TONE[stage] ?? 'text-muted-foreground')}>{stageWord(clip) || humanize(clip.executionStatus)}</TableCell>
                <TableCell className="hidden px-3 py-2 align-middle md:table-cell">
                  {posts.platforms.length ? (
                    <span className="flex flex-wrap items-center gap-1.5">
                      {posts.platforms.map((p) => (
                        <span key={p.platform} title={`${humanize(p.platform)}${p.scheduled ? ' (scheduled)' : ''}`} className={cn(p.scheduled && 'opacity-50')}>
                          <PlatformIcon platform={p.platform} className="h-4 w-4" />
                          <span className="sr-only">{humanize(p.platform)}{p.scheduled ? ', scheduled' : ''}</span>
                        </span>
                      ))}
                    </span>
                  ) : <span className="text-muted-foreground">None</span>}
                </TableCell>
                <TableCell className="hidden px-3 py-2 text-right align-middle font-mono tabular-nums md:table-cell">
                  {clip.highlight ? Math.round(clip.highlight.totalScore) : <span className="text-muted-foreground">-</span>}
                </TableCell>
                <TableCell className="hidden px-3 py-2 align-middle text-muted-foreground lg:table-cell">{made(clip.createdAt)}</TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </div>
  );
}
