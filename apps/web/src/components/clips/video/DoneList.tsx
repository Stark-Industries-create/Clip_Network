'use client';

import React from 'react';
import { flowState, FLOW_WORD, type FlowState, type VideoClip } from '@/lib/video-flow';
import { cn } from '@/lib/utils';
import { PreviewTile } from './MomentRows';

const TONE: Partial<Record<FlowState, string>> = { fix: 'text-destructive', review: 'text-warning', posted: 'text-success' };

/** Finished clips, the ones that need someone first. A row plays the clip in the player above. */
export function DoneList({ clips, selected, playing, thumbnailUrl, onPick }: {
  clips: VideoClip[]; selected: string | null; playing: boolean; thumbnailUrl: string | null; onPick: (clip: VideoClip) => void;
}) {
  return (
    <ul className="grid gap-1 sm:grid-cols-2">
      {clips.map((clip) => {
        const state = flowState(clip);
        const on = selected === clip.id;
        return (
          <li key={clip.id} className="min-w-0">
            <button type="button" onClick={() => onPick(clip)} aria-current={on || undefined}
              className={cn('group flex w-full items-center gap-3 rounded-lg p-2 text-left outline-none transition-colors duration-150 ease-out hover:bg-secondary/60 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring motion-reduce:transition-none',
                on && 'bg-secondary')}>
              <PreviewTile src={clip.thumbnailUrl ?? thumbnailUrl} seconds={clip.durationSec} playing={on && playing} tall={Boolean(clip.thumbnailUrl)} />
              <span className="min-w-0 flex-1">
                <span className="line-clamp-2 text-sm font-medium leading-snug">{clip.title}</span>
                <span className={cn('mt-0.5 block text-xs text-muted-foreground', TONE[state])}>{FLOW_WORD[state]}</span>
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}
