'use client';

import React, { useState } from 'react';
import { Button } from '@/components/ui/button';
import { clock } from '@/components/ReplayStart';
import { scoreTone } from '@/lib/clip-scores';
import type { ReplayClip } from '@/lib/replay-page';
import { flowState, FLOW_WORD, type FlowState } from '@/lib/video-flow';
import { cn } from '@/lib/utils';
import { PreviewTile } from './MomentRows';

/** Shown before "Show all": few enough to take in at a glance, strongest first. */
const FIRST = 6;
const TONE: Partial<Record<FlowState, string>> = { fix: 'text-destructive', posted: 'text-success' };

/**
 * Finished clips as a playlist beside the player, best first: rating, preview, title, where it stands. The row is one
 * button that plays the clip; what to do with it is always in the same place, under the player.
 */
export function ClipRows({ clips, selected, playing, thumbnailUrl, onPick }: {
  clips: ReplayClip[]; selected: string | null; playing: boolean; thumbnailUrl: string | null; onPick: (clip: ReplayClip) => void;
}) {
  const [all, setAll] = useState(false);
  // A clip picked further down stays in sight when the list is short.
  const shown = all ? clips : clips.filter((clip, index) => index < FIRST || clip.id === selected);
  return (
    <>
      <ol className="space-y-1">
        {shown.map((clip) => {
          const on = clip.id === selected;
          const state = flowState(clip);
          const rating = clip.score === null ? null : Math.round(clip.score);
          return (
            <li key={clip.id}>
              <button type="button" onClick={() => onPick(clip)} aria-current={on || undefined}
                aria-label={`Play ${clip.title}, ${rating === null ? '' : `rated ${rating} out of 100, `}${clock(clip.durationSec)} long. ${FLOW_WORD[state]}`}
                className={cn('group flex w-full items-center gap-3 rounded-lg p-2 text-left outline-none transition-colors duration-150 ease-out hover:bg-secondary/60 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring motion-reduce:transition-none',
                  on && 'bg-secondary')}>
                {rating !== null && <span aria-hidden className={cn('w-8 shrink-0 text-center font-mono text-base font-semibold tabular-nums', scoreTone(rating))}>{rating}</span>}
                <PreviewTile src={clip.thumbnailUrl ?? thumbnailUrl} seconds={clip.durationSec} playing={on && playing} tall={Boolean(clip.thumbnailUrl)} />
                <span className="min-w-0 flex-1">
                  <span className="line-clamp-2 text-sm font-medium leading-snug">{clip.title}</span>
                  <span className={cn('mt-0.5 block text-xs text-muted-foreground', TONE[state])}>{FLOW_WORD[state]}</span>
                </span>
              </button>
            </li>
          );
        })}
      </ol>
      {clips.length > FIRST && (
        <Button size="lg" variant="ghost" className="mt-1 w-full" aria-expanded={all} onClick={() => setAll(!all)}>
          {all ? 'Show fewer' : `Show all ${clips.length}`}
        </Button>
      )}
    </>
  );
}
