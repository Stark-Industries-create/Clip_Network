'use client';

import React, { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { AlertTriangle, CalendarClock, CheckCircle2, Download, ExternalLink, Loader2, MoreHorizontal, Pencil, ThumbsDown, ThumbsUp, Wrench } from 'lucide-react';
import { Tooltip } from '@/components/ui/tooltip';
import type { ClipListItem } from '@/lib/saas-types';
import { awaitingApproval, primaryAction, type PrimaryAction } from '@/lib/clip-stages';
import { cn } from '@/lib/utils';
import type { ClipTileProps } from './ClipTile';

/** Where the Review handoff goes: the review stage opened at this clip, narrowed to the recording when there is one. */
export const reviewHref = (clipId: string, recording: string | null) =>
  `/approvals?at=${encodeURIComponent(clipId)}${recording ? `&recording=${encodeURIComponent(recording)}` : ''}`;

/** The first action's word, by the clip's stage. */
export const PRIMARY_LABEL: Record<PrimaryAction, string> = {
  review: 'Review', 'fix-clip': 'Fix clip', 'fix-post': 'Fix post', open: 'Open clip', post: 'Post or schedule',
};

/** Approve and post shows only to reviewers, for a clip waiting for review whose brand check passed or has not run. */
export const canApproveFromMenu = (clip: ClipListItem, canReview: boolean) =>
  canReview && awaitingApproval(clip) && clip.compliancePassed !== false;

const iconButton = 'inline-flex h-9 w-9 items-center justify-center rounded-md text-white outline-none transition-colors hover:bg-white/15 focus-visible:ring-2 focus-visible:ring-white aria-disabled:opacity-40 disabled:opacity-40';
const menuItem = 'flex h-9 w-full items-center px-3 text-left text-sm outline-none hover:bg-secondary focus-visible:bg-secondary disabled:opacity-50';
const NOT_READY = 'Ready when it finishes';

/**
 * The actions of the one active tile: the first action for its stage, Download, Edit and More along the bottom,
 * thumbs top-right for reviewers, and the More menu. Mounted only on the tile under the pointer or focus.
 */
export function ClipTileActions({ clip, api, busyDownload, busyApprove, rating, canReview, playingUrl, recording }: ClipTileProps) {
  const [menu, setMenu] = useState(false);
  const moreRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const ready = clip.executionStatus === 'COMPLETED';
  const action = primaryAction(clip);
  const label = PRIMARY_LABEL[action];

  useEffect(() => {
    if (!menu) return;
    menuRef.current?.querySelector<HTMLElement>('[role="menuitem"]:not([disabled])')?.focus();
    function outside(e: PointerEvent) {
      if (!menuRef.current?.contains(e.target as Node) && !moreRef.current?.contains(e.target as Node)) setMenu(false);
    }
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [menu]);

  // While the clip plays, its own controls sit along the bottom, so the bar steps aside.
  if (playingUrl) return null;

  function close(refocus = true) {
    setMenu(false);
    if (refocus) moreRef.current?.focus();
  }
  function onMenuKey(e: React.KeyboardEvent) {
    const items = [...(menuRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]:not([disabled])') ?? [])];
    const at = items.indexOf(document.activeElement as HTMLElement);
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); items[(at + 1) % items.length]?.focus(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); items[(at - 1 + items.length) % items.length]?.focus(); }
    else if (e.key === 'Tab') setMenu(false);
  }
  const run = (fn: () => void) => () => { close(false); fn(); };

  const PrimaryIcon = action === 'review' ? CheckCircle2 : action === 'fix-clip' ? Wrench : action === 'fix-post' ? AlertTriangle : action === 'open' ? ExternalLink : CalendarClock;
  const primary = action === 'review' || action === 'fix-clip' || action === 'open' ? (
    <Link aria-label={label} className={iconButton}
      href={action === 'review' ? reviewHref(clip.id, recording) : action === 'fix-clip' ? `/clips/${clip.id}/edit` : `/clips/${clip.id}`}>
      <PrimaryIcon aria-hidden className="h-4 w-4" />
    </Link>
  ) : (
    <button type="button" aria-label={label} aria-disabled={!ready || undefined} className={iconButton}
      onClick={() => { if (ready) api.current.post(clip); }}>
      <PrimaryIcon aria-hidden className="h-4 w-4" />
    </button>
  );

  const thumb = (value: 'UP' | 'DOWN') => {
    const on = rating === value;
    const Icon = value === 'UP' ? ThumbsUp : ThumbsDown;
    const name = value === 'UP' ? 'Good pick' : 'Bad pick';
    return (
      <button type="button" aria-pressed={on} aria-label={name} title={on ? `${name}, press again to clear` : name}
        onClick={() => api.current.rate(clip, value)}
        className={cn('inline-flex h-9 w-9 items-center justify-center rounded-md outline-none focus-visible:ring-2 focus-visible:ring-white',
          on ? 'bg-white text-black' : 'bg-black/75 text-white hover:bg-black/90')}>
        <Icon aria-hidden className={cn('h-4 w-4', on && 'fill-current')} />
      </button>
    );
  };

  return (
    <>
      {canReview && ready && <div className="absolute right-1.5 top-1.5 flex gap-1">{thumb('UP')}{thumb('DOWN')}</div>}
      <div className="absolute inset-x-1.5 bottom-1.5 flex justify-between gap-1 rounded-md bg-black/80 p-1">
        <Tooltip content={!ready && action === 'post' ? NOT_READY : label} align="start">{primary}</Tooltip>
        <Tooltip content={ready ? 'Download' : NOT_READY}>
          <button type="button" aria-label="Download" aria-disabled={!ready || undefined} aria-busy={busyDownload || undefined}
            onClick={() => { if (ready) api.current.download(clip); }} className={iconButton}>
            {busyDownload ? <Loader2 aria-hidden className="h-4 w-4 animate-spin motion-reduce:animate-none" /> : <Download aria-hidden className="h-4 w-4" />}
          </button>
        </Tooltip>
        <Tooltip content="Edit">
          <Link href={`/clips/${clip.id}/edit`} aria-label="Edit" className={iconButton}><Pencil aria-hidden className="h-4 w-4" /></Link>
        </Tooltip>
        <Tooltip content="More" align="end">
          <button ref={moreRef} type="button" aria-label="More" aria-haspopup="menu" aria-expanded={menu}
            onClick={() => setMenu((m) => !m)} className={iconButton}>
            {busyApprove ? <Loader2 aria-hidden className="h-4 w-4 animate-spin motion-reduce:animate-none" /> : <MoreHorizontal aria-hidden className="h-4 w-4" />}
          </button>
        </Tooltip>
      </div>
      {menu && (
        <div ref={menuRef} role="menu" aria-label={`Actions for ${clip.title}`} onKeyDown={onMenuKey}
          className="absolute bottom-12 right-1.5 z-30 w-48 origin-bottom-right overflow-hidden rounded-md border border-border py-1 text-card-foreground glass-panel animate-pop">
          <Link role="menuitem" href={`/clips/${clip.id}`} className={menuItem} onClick={() => setMenu(false)}>Open clip</Link>
          {canApproveFromMenu(clip, canReview) && (
            <button type="button" role="menuitem" className={menuItem} disabled={busyApprove} onClick={run(() => api.current.approve(clip))}>Approve &amp; post</button>
          )}
          <button type="button" role="menuitem" className={menuItem} disabled={!ready} title={ready ? undefined : NOT_READY}
            onClick={run(() => api.current.post(clip))}>Post or schedule</button>
          <button type="button" role="menuitem" className={menuItem} onClick={run(() => api.current.copyLink(clip))}>Copy share link</button>
          {canReview && (
            <button type="button" role="menuitem" className={menuItem} onClick={run(() => api.current.archive(clip))}>
              {clip.archivedAt ? 'Unarchive' : 'Archive'}
            </button>
          )}
          <button type="button" role="menuitem" className={menuItem} onClick={run(() => api.current.toggleSelect(clip.id, false))}>Select</button>
          {api.current.remove && (
            <button type="button" role="menuitem" className={cn(menuItem, 'border-t border-border text-destructive')} onClick={run(() => api.current.remove?.(clip))}>Delete</button>
          )}
        </div>
      )}
    </>
  );
}
