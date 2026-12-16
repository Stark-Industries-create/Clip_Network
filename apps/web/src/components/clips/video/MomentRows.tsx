'use client';

import React, { useState } from 'react';
import { Play } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Thumbnail } from '@/components/ui/profile-photo';
import { clock } from '@/components/ReplayStart';
import { scoreTone } from '@/lib/clip-scores';
import type { Moment } from '@/lib/video-flow';
import { cn } from '@/lib/utils';

/** Shown before "Show all": few enough to take in at a glance, strongest first. */
const FIRST = 6;

/** The preview on the left of a row: the picture with a play mark and how long it lasts. */
export function PreviewTile({ src, seconds, playing, tall = false }: { src: string | null; seconds: number; playing: boolean; tall?: boolean }) {
  return (
    <span className={cn('relative block shrink-0 overflow-hidden rounded-md bg-muted', tall ? 'h-[54px] w-[96px]' : 'aspect-video w-[96px]')}>
      <Thumbnail src={src} className={cn('h-full w-full rounded-none', tall && 'object-contain')} />
      <span aria-hidden className="absolute inset-0 flex items-center justify-center bg-black/30 transition-colors duration-150 group-hover:bg-black/10 motion-reduce:transition-none">
        <Play className={cn('h-5 w-5 fill-white text-white', playing && 'fill-primary text-primary')} />
      </span>
      <span className="absolute bottom-1 right-1 rounded-[3px] bg-black/80 px-1 font-mono text-[11px] leading-4 tabular-nums text-white">{clock(seconds)}</span>
    </span>
  );
}

/**
 * The best moments as a playlist beside the player: rating, preview, title. The whole row is one button that plays
 * the moment; what to do with it is always in the same place, under the player.
 */
export function MomentRows({ moments, selected, playing, thumbnailUrl, onPick }: {
  moments: Moment[]; selected: string | null; playing: boolean; thumbnailUrl: string | null; onPick: (moment: Moment) => void;
}) {
  const [all, setAll] = useState(false);
  // A moment picked further down stays in sight when the list is short.
  const shown = all ? moments : moments.filter((moment, index) => index < FIRST || moment.id === selected);
  return (
    <>
      <ol className="space-y-1">
        {shown.map((moment) => {
          const on = moment.id === selected;
          const rating = Math.round(moment.totalScore);
          const title = moment.title ?? (moment.transcript.slice(0, 80) || 'Untitled moment');
          return (
            <li key={moment.id}>
              <button type="button" onClick={() => onPick(moment)} aria-current={on || undefined}
                aria-label={`Play ${title}, rated ${rating} out of 100, ${clock(moment.durationSec)} long, at ${clock(moment.startSec)}`}
                className={cn('group flex w-full items-center gap-3 rounded-lg p-2 text-left outline-none transition-colors duration-150 ease-out hover:bg-secondary/60 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring motion-reduce:transition-none',
                  on && 'bg-secondary')}>
                <span aria-hidden className={cn('w-8 shrink-0 text-center font-mono text-base font-semibold tabular-nums', scoreTone(rating))}>{rating}</span>
                <PreviewTile src={thumbnailUrl} seconds={moment.durationSec} playing={on && playing} />
                <span className="min-w-0 flex-1">
                  <span className="line-clamp-2 text-sm font-medium leading-snug">{title}</span>
                  <span className="mt-0.5 block font-mono text-xs tabular-nums text-muted-foreground">{clock(moment.startSec)}</span>
                </span>
              </button>
            </li>
          );
        })}
      </ol>
      {moments.length > FIRST && (
        <Button variant="ghost" className="mt-1 w-full" aria-expanded={all} onClick={() => setAll(!all)}>
          {all ? 'Show fewer' : `Show all ${moments.length}`}
        </Button>
      )}
    </>
  );
}
