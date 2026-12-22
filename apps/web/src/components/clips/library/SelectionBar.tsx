'use client';

import React from 'react';
import Link from 'next/link';
import { Archive, ArchiveRestore, CheckCircle2, Download, Send, Trash2, X } from 'lucide-react';
import { Button } from '@/components/ui/button';

/**
 * The bar that appears once clips are selected: how many, "Select all N that match", Post (when the person can post), Download, Review selected
 * (only when every pick is waiting for review), Archive or Unarchive (reviewers only) and Clear. Every button is
 * outline or ghost: lime stays on New clip. It sticks to the bottom of the grid on wide screens and spans the
 * bottom of the screen on phones, above the home bar.
 */
export function SelectionBar({ count, matching, everyMatching, onSelectAll, onPost, onDownload, reviewHref, canReview, unarchive, onArchive, onDelete, onClear }: {
  count: number;
  /** How many clips match the filters now. */
  matching: number;
  everyMatching: boolean;
  onSelectAll: () => void;
  /** Posts the selected clips (BulkPostDialog); absent for people who cannot post. */
  onPost?: () => void;
  onDownload: () => void;
  /** Set when every selected clip waits for review: the review stage at the first of them. */
  reviewHref: string | null;
  canReview: boolean;
  /** Under the Archived filter the bar unarchives instead. */
  unarchive: boolean;
  onArchive: () => void;
  /** Deletes the selected clips after a question; absent for people who cannot delete. */
  onDelete?: () => void;
  onClear: () => void;
}) {
  if (count === 0) return null;
  const button = 'h-11 rounded-md md:h-9';
  return (
    <div role="region" aria-label="Selected clips"
      className="fixed inset-x-0 bottom-0 z-20 flex flex-wrap items-center gap-2 border-t border-border bg-card px-4 py-2 pb-[calc(0.5rem+env(safe-area-inset-bottom))] shadow-xs md:sticky md:bottom-4 md:mx-auto md:h-14 md:flex-nowrap md:rounded-md md:border md:py-0 md:pb-0">
      <p className="mr-auto text-sm" aria-live="polite">
        {everyMatching && count > 1 ? <>All <span className="font-mono tabular-nums">{count}</span> selected</> : <><span className="font-mono tabular-nums">{count}</span> selected</>}
        {!everyMatching && matching > count && (
          <button type="button" onClick={onSelectAll} className="ml-3 text-muted-foreground underline underline-offset-2 hover:text-foreground">
            Select all {matching} that match
          </button>
        )}
      </p>
      {onPost && !unarchive && <Button variant="outline" className={button} onClick={onPost}><Send aria-hidden className="h-4 w-4" /> Post</Button>}
      <Button variant="outline" className={button} onClick={onDownload}><Download aria-hidden className="h-4 w-4" /> Download</Button>
      {reviewHref && (
        <Button variant="outline" className={button} asChild>
          <Link href={reviewHref}><CheckCircle2 aria-hidden className="h-4 w-4" /> Review selected</Link>
        </Button>
      )}
      {canReview && (
        <Button variant="outline" className={button} onClick={onArchive}>
          {unarchive ? <ArchiveRestore aria-hidden className="h-4 w-4" /> : <Archive aria-hidden className="h-4 w-4" />}
          {unarchive ? 'Unarchive' : 'Archive'}
        </Button>
      )}
      {onDelete && <Button variant="outline" className={button} onClick={onDelete}><Trash2 aria-hidden className="h-4 w-4" /> Delete</Button>}
      <Button variant="ghost" className={button} onClick={onClear}><X aria-hidden className="h-4 w-4" /> Clear</Button>
    </div>
  );
}
