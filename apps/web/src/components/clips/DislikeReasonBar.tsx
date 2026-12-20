'use client';

import { CLIP_DISLIKE_REASONS, type ClipDislikeReason } from '@clip-network/shared';
import { X } from 'lucide-react';
import { useEffect } from 'react';
import type { ClipActions } from './useClipActions';

/**
 * Asks why, right after a thumbs down: one tap on a reason saves it with the clip, Skip or Esc keeps just the thumbs
 * down. The reasons are kept for people to read; nothing retrains the picker from them automatically.
 */
export function DislikeReasonBar({ actions }: { actions: Pick<ClipActions, 'askingWhy' | 'explain' | 'skipWhy'> }) {
  const asked = actions.askingWhy;
  const { skipWhy } = actions;
  // Esc puts the question away wherever focus is (it stays on the thumb that was pressed).
  useEffect(() => {
    if (!asked) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') skipWhy(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [asked, skipWhy]);
  if (!asked) return null;
  return (
    <div role="group" aria-label={`Why was ${asked.title || 'this clip'} a bad pick?`}
      className="fixed inset-x-0 bottom-0 z-30 border-t border-border bg-card px-4 py-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] md:inset-x-auto md:bottom-4 md:left-1/2 md:max-w-2xl md:-translate-x-1/2 md:rounded-md md:border">
      <div className="flex items-start justify-between gap-3">
        <p className="text-sm font-medium">What was wrong with it?</p>
        <button type="button" onClick={actions.skipWhy} aria-label="Skip"
          className="-mr-1 -mt-1 inline-flex h-8 w-8 items-center justify-center rounded-md text-muted-foreground hover:bg-secondary hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
          <X aria-hidden className="h-4 w-4" />
        </button>
      </div>
      <div className="mt-2 flex flex-wrap gap-2">
        {(Object.entries(CLIP_DISLIKE_REASONS) as [ClipDislikeReason, string][]).map(([reason, label]) => (
          <button key={reason} type="button" onClick={() => void actions.explain(reason)}
            className="h-9 rounded-md border border-border px-3 text-sm hover:bg-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
            {label}
          </button>
        ))}
      </div>
    </div>
  );
}
