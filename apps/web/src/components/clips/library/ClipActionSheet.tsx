'use client';

import React from 'react';
import Link from 'next/link';
import { ThumbsDown, ThumbsUp } from 'lucide-react';
import type { ClipListItem } from '@/lib/saas-types';
import { clock } from '@/lib/clip-scores';
import { primaryAction } from '@/lib/clip-stages';
import { cn } from '@/lib/utils';
import { Sheet } from './FilterSheet';
import type { TileApi } from './ClipTile';
import { PRIMARY_LABEL, canApproveFromMenu, reviewHref } from './ClipTileActions';

const row = 'flex h-12 w-full items-center rounded-md px-3 text-left text-base outline-none hover:bg-secondary focus-visible:bg-secondary disabled:opacity-50';

/**
 * A clip's actions on a phone, opened from the More button every tile shows on touch screens: the first action for
 * its stage, Play, Download, Edit, Approve and post (reviewers), Copy share link, Archive (reviewers), Select, then
 * the two thumbs. Each row is 48 px tall for thumbs.
 */
export function ClipActionSheet({ clip, onClose, api, canReview, rating, recording }: {
  clip: ClipListItem | null;
  onClose: () => void;
  api: React.MutableRefObject<TileApi>;
  canReview: boolean;
  rating: 'UP' | 'DOWN' | null;
  recording: string | null;
}) {
  const open = clip !== null;
  const ready = clip?.executionStatus === 'COMPLETED';
  const act = (fn: () => void) => () => { onClose(); fn(); };
  return (
    <Sheet open={open} onClose={onClose}
      title={clip ? <span className="flex items-baseline justify-between gap-3"><span className="min-w-0 truncate">{clip.title}</span><span className="shrink-0 font-mono text-[12px] font-normal text-muted-foreground">{clock(clip.durationSec)}</span></span> : ''}>
      {clip && (
        <div className="space-y-1">
          {(() => {
            const action = primaryAction(clip);
            const label = PRIMARY_LABEL[action];
            if (action === 'review') return <Link href={reviewHref(clip.id, recording)} className={row} onClick={onClose}>{label}</Link>;
            if (action === 'fix-clip') return <Link href={`/clips/${clip.id}/edit`} className={row} onClick={onClose}>{label}</Link>;
            if (action === 'open') return <Link href={`/clips/${clip.id}`} className={row} onClick={onClose}>{label}</Link>;
            return <button type="button" className={row} disabled={!ready} onClick={act(() => api.current.post(clip))}>{label}</button>;
          })()}
          <button type="button" className={row} disabled={!ready} onClick={act(() => api.current.play(clip))}>Play</button>
          <button type="button" className={row} disabled={!ready} onClick={act(() => api.current.download(clip))}>Download</button>
          <Link href={`/clips/${clip.id}/edit`} className={row} onClick={onClose}>Edit</Link>
          {canApproveFromMenu(clip, canReview) && (
            <button type="button" className={row} onClick={act(() => api.current.approve(clip))}>Approve &amp; post</button>
          )}
          <button type="button" className={row} onClick={act(() => api.current.copyLink(clip))}>Copy share link</button>
          {canReview && (
            <button type="button" className={row} onClick={act(() => api.current.archive(clip))}>{clip.archivedAt ? 'Unarchive' : 'Archive'}</button>
          )}
          <button type="button" className={row} onClick={act(() => api.current.toggleSelect(clip.id, false))}>Select</button>
          {api.current.remove && (
            <button type="button" className={cn(row, 'text-destructive')} onClick={act(() => api.current.remove?.(clip))}>Delete</button>
          )}
          {canReview && ready && (
            <div className="grid grid-cols-2 gap-2 pt-2">
              {(['UP', 'DOWN'] as const).map((value) => {
                const on = rating === value;
                const Icon = value === 'UP' ? ThumbsUp : ThumbsDown;
                return (
                  <button key={value} type="button" aria-pressed={on} onClick={() => api.current.rate(clip, value)}
                    className={cn('flex h-12 items-center justify-center gap-2 rounded-md border text-base outline-none focus-visible:ring-2 focus-visible:ring-ring',
                      on ? 'border-foreground bg-foreground text-background' : 'border-border')}>
                    <Icon aria-hidden className={cn('h-4 w-4', on && 'fill-current')} /> {value === 'UP' ? 'Good pick' : 'Bad pick'}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}
    </Sheet>
  );
}
