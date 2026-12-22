'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { ChevronDown, ChevronUp, Download, Pencil, Send } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { VideoPlayer } from '@/components/ui/video-player';
import { headlines, scoreTone } from '@/lib/clip-scores';
import { awaitingApproval } from '@/lib/clip-stages';
import type { ClipListItem } from '@/lib/saas-types';
import { cn } from '@/lib/utils';
import type { TileApi } from './ClipTile';

/**
 * A clip opened from the library grid: the video plays large with its score and the four grades beside it
 * (Hook, Flow, Value, Trend), and the next or previous clip is one key away (arrow keys, J and K) without going
 * back to the grid. The main actions sit next to the video. It is a modal dialog (focus stays inside, Escape closes).
 */
export function ClipPreviewDialog({ clip, position, total, api, canReview, onMove, onClose }: {
  clip: ClipListItem | null;
  /** 1-based place of this clip in the library's current order. */
  position: number;
  total: number;
  api: React.MutableRefObject<TileApi>;
  canReview: boolean;
  /** -1 for the previous clip, 1 for the next; ignored at either end. */
  onMove: (step: -1 | 1) => void;
  onClose: () => void;
}) {
  const [src, setSrc] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const id = clip?.id ?? null;
  const ready = clip?.executionStatus === 'COMPLETED';

  // A new signed link per clip; a late answer for a clip already moved past is dropped.
  useEffect(() => {
    setSrc(null);
    setFailed(false);
    if (!clip || !ready) return;
    let live = true;
    void api.current.mediaUrl(clip).then((url) => {
      if (!live) return;
      if (url) setSrc(url); else setFailed(true);
    }).catch(() => { if (live) setFailed(true); });
    return () => { live = false; };
    // Only a different clip needs a new link.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, ready]);

  useEffect(() => {
    if (!clip) return;
    function onKey(e: KeyboardEvent) {
      if (e.altKey || e.ctrlKey || e.metaKey) return;
      const target = e.target as HTMLElement | null;
      // The video's own controls use the arrow keys for seeking and volume.
      if (target?.closest('input, textarea, select, video, [contenteditable="true"]')) return;
      if (e.key === 'ArrowDown' || e.key === 'ArrowRight' || e.key === 'j' || e.key === 'J') { e.preventDefault(); onMove(1); }
      else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft' || e.key === 'k' || e.key === 'K') { e.preventDefault(); onMove(-1); }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [clip, onMove]);

  const score = clip?.highlight ? Math.round(clip.highlight.totalScore) : null;
  const grades = clip ? headlines(clip.highlight?.scores, clip.highlight?.reasons) : [];
  const canApprove = Boolean(clip && canReview && awaitingApproval(clip) && clip.compliancePassed);

  return (
    <Dialog
      open={Boolean(clip)}
      onClose={onClose}
      title={clip?.title ?? 'Clip'}
      description={total > 1 ? `Clip ${position} of ${total}. Arrow keys or J and K move between clips.` : undefined}
      className="max-w-4xl"
    >
      {clip && (
        <div className="grid gap-5 md:grid-cols-[minmax(0,18rem)_minmax(0,1fr)]">
          <div className="relative mx-auto aspect-[9/16] w-full max-w-[18rem] overflow-hidden rounded-md border border-border bg-black">
            {src ? (
              <VideoPlayer key={src} src={src} autoPlay playsInline aria-label={`Playing ${clip.title}`} className="h-full w-full" />
            ) : (
              <p role="status" className="flex h-full items-center justify-center px-4 text-center font-mono text-xs text-white/80">
                {!ready ? 'This clip is still being made.' : failed ? 'Could not load the video. Open the clip to try again.' : 'Loading the video…'}
              </p>
            )}
          </div>

          <div className="min-w-0 space-y-5">
            {score !== null && (
              <div>
                <p className="flex items-baseline gap-2">
                  <span className={cn('font-display text-4xl font-semibold tabular-nums', scoreTone(score))}>{score}</span>
                  <span className="text-xs text-muted-foreground">score out of 100</span>
                </p>
                {grades.length > 0 && (
                  <dl className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
                    {grades.map((g) => (
                      <div key={g.key} className="rounded-md border border-border px-2.5 py-2" title={g.reason ?? g.help}>
                        <dt className="text-xs text-muted-foreground">{g.label}</dt>
                        <dd className={cn('font-mono text-lg tabular-nums', scoreTone(g.score))}>{Math.round(g.score)}</dd>
                      </div>
                    ))}
                  </dl>
                )}
                {clip.highlight?.reason && <p className="mt-3 text-sm text-muted-foreground">{clip.highlight.reason}</p>}
              </div>
            )}

            <div className="flex flex-wrap gap-2">
              {canApprove && (
                <Button onClick={() => api.current.approve(clip)}><Send aria-hidden className="mr-1.5 h-4 w-4" /> Approve &amp; post</Button>
              )}
              <Button variant={canApprove ? 'outline' : 'default'} asChild>
                <Link href={`/clips/${clip.id}/edit`}><Pencil aria-hidden className="mr-1.5 h-4 w-4" /> Edit</Link>
              </Button>
              {!canApprove && ready && (
                <Button variant="outline" onClick={() => api.current.post(clip)}><Send aria-hidden className="mr-1.5 h-4 w-4" /> Post</Button>
              )}
              {ready && (
                <Button variant="outline" onClick={() => api.current.download(clip)}><Download aria-hidden className="mr-1.5 h-4 w-4" /> Download</Button>
              )}
              <Button variant="ghost" asChild><Link href={`/clips/${clip.id}`}>All details</Link></Button>
            </div>

            {total > 1 && (
              <div className="flex gap-2 border-t border-border pt-4">
                <Button variant="outline" size="sm" disabled={position <= 1} onClick={() => onMove(-1)} aria-keyshortcuts="ArrowUp K">
                  <ChevronUp aria-hidden className="mr-1 h-4 w-4" /> Previous
                </Button>
                <Button variant="outline" size="sm" disabled={position >= total} onClick={() => onMove(1)} aria-keyshortcuts="ArrowDown J">
                  <ChevronDown aria-hidden className="mr-1 h-4 w-4" /> Next
                </Button>
              </div>
            )}
          </div>
        </div>
      )}
    </Dialog>
  );
}
