'use client';

import React, { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { Check, MoreHorizontal } from 'lucide-react';
import { PlatformIcon, Thumbnail } from '@/components/ui/profile-photo';
import { Tooltip } from '@/components/ui/tooltip';
import type { ClipListItem } from '@/lib/saas-types';
import { clock, scoreTone } from '@/lib/clip-scores';
import { friendlyError, humanize } from '@/lib/humanize';
import { clipStage, fixReason, postState, stageWord } from '@/lib/clip-stages';
import { cn } from '@/lib/utils';
import { stamp } from '../clip-search';
import { ClipTileActions } from './ClipTileActions';

/**
 * What a tile can ask the library to do. The library hands one stable object (a ref) to every tile, so a tile only
 * re-renders when its own clip or state changes, not when any other tile does.
 */
export interface TileApi {
  activate: (id: string) => void;
  deactivate: (id: string) => void;
  play: (clip: ClipListItem) => void;
  /** `range` selects from the last toggled clip to this one (Shift). */
  toggleSelect: (id: string, range: boolean) => void;
  openSheet: (clip: ClipListItem) => void;
  mediaUrl: (clip: ClipListItem) => Promise<string | null>;
  download: (clip: ClipListItem) => void;
  post: (clip: ClipListItem) => void;
  approve: (clip: ClipListItem) => void;
  archive: (clip: ClipListItem) => void;
  copyLink: (clip: ClipListItem) => void;
  rate: (clip: ClipListItem, value: 'UP' | 'DOWN') => void;
}

export interface ClipTileProps {
  clip: ClipListItem;
  api: React.MutableRefObject<TileApi>;
  /** This tile has the pointer or focus: only it mounts the actions (one overlay on the page). */
  active: boolean;
  selected: boolean;
  /** At least one clip is selected, so every tile shows its checkbox. */
  selectionMode: boolean;
  /** The signed link while this clip plays inline with sound. */
  playingUrl: string | null;
  busyPlay: boolean;
  busyDownload: boolean;
  busyApprove: boolean;
  rating: 'UP' | 'DOWN' | null;
  canReview: boolean;
  /** The creator's first name when the clip has no posts; off when grouped by source video (the header names them). */
  showCreator: boolean;
  /** "Said at 01:12" when the search matched what is said but not the title. */
  saidAt: string | null;
  /** A touch screen: a More button sits on every tile, since nothing can be hovered. */
  hoverNone: boolean;
  reducedMotion: boolean;
  /** The recording the library is narrowed to, carried into the Review link. */
  recording: string | null;
}

/** "Thu 18:00": the day and time a scheduled post goes out, short enough for the mark. */
export function shortWhen(iso: string): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return '';
  const day = at.toLocaleDateString(undefined, { weekday: 'short' });
  const time = at.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', hour12: false });
  return `${day} ${time}`;
}

// Mark glyphs are plain CSS shapes (no icons), 10 px, so a mark costs one or two elements per tile.
const square = 'block h-2.5 w-2.5 shrink-0';
const triangle = 'block h-0 w-0 shrink-0 border-x-[5px] border-b-[9px] border-x-transparent border-b-destructive';
// A clock: a square face with two hands drawn by ::before and ::after.
const clockGlyph = cn(square, 'relative border border-white',
  "before:absolute before:left-[3px] before:top-px before:h-[4px] before:w-px before:bg-white before:content-['']",
  "after:absolute after:left-[3px] after:top-[4px] after:h-px after:w-[3px] after:bg-white after:content-['']");

/** One quiet mark in the tile's top-left corner: where the clip stands, as a glyph with its word for screen readers. */
function StatusMark({ clip }: { clip: ClipListItem }) {
  const stage = clipStage(clip);
  const word = stageWord(clip);
  if (!word) return null;
  const posts = postState(clip.publishPosts);
  let glyph: React.ReactNode = null;
  let visible: string | null = null;
  let title = word;
  switch (stage) {
    case 'review': glyph = <span aria-hidden className={cn(square, 'border border-warning')} />; break;
    case 'ready': glyph = <span aria-hidden className={cn(square, 'border border-white')} />; break;
    case 'scheduled':
      glyph = <span aria-hidden className={clockGlyph} />;
      visible = posts.nextScheduledFor ? shortWhen(posts.nextScheduledFor) || null : null;
      if (visible) title = `Scheduled ${visible}`;
      break;
    case 'posted': glyph = <span aria-hidden className={cn(square, posts.testOnly ? 'bg-white/50' : 'bg-success')} />; break;
    case 'fix':
      glyph = <span aria-hidden className={triangle} />;
      if (fixReason(clip) === 'post-failed') title = friendlyError(posts.failedMessage, 'Post failed');
      break;
    case 'making': visible = 'Making'; break;
    case 'archived': visible = 'Archived'; break;
    default: break;
  }
  return (
    <span title={title} className="pointer-events-none absolute left-1.5 top-1.5 inline-flex h-5 items-center gap-1 rounded-md bg-black/75 px-1.5 font-mono text-[12px] text-white">
      {glyph}
      {visible ? <span>{visible}</span> : <span className="sr-only">{word}</span>}
    </span>
  );
}

/**
 * One clip in the library grid. At rest it is the frame (a button that plays the clip), one status mark, the
 * length, the title link and a meta line (score, then where it is posted or who made it): nothing else is mounted
 * until the tile is pointed at or focused, which keeps a 143-clip page light.
 */
export const ClipTile = React.memo(function ClipTile(props: ClipTileProps) {
  const { clip, api, active, selected, selectionMode, playingUrl, busyPlay, showCreator, saidAt, hoverNone, reducedMotion } = props;
  const ready = clip.executionStatus === 'COMPLETED';
  const stage = clipStage(clip);
  const score = clip.highlight ? Math.round(clip.highlight.totalScore) : null;
  const posts = postState(clip.publishPosts);
  const liRef = useRef<HTMLLIElement>(null);
  const hoverTimer = useRef<number | null>(null);
  const pressTimer = useRef<number | null>(null);
  const pressed = useRef(false);
  const [preview, setPreview] = useState<string | null>(null);

  // The silent preview starts 350 ms after the tile becomes active (pointer or focus), never with reduced motion.
  useEffect(() => {
    if (!active || !ready || reducedMotion || playingUrl) { setPreview(null); return; }
    let live = true;
    const timer = window.setTimeout(() => {
      void api.current.mediaUrl(clip).then((url) => { if (live) setPreview(url); });
    }, 350);
    return () => { live = false; window.clearTimeout(timer); };
  }, [active, ready, reducedMotion, playingUrl, api, clip]);

  useEffect(() => () => {
    if (hoverTimer.current) window.clearTimeout(hoverTimer.current);
    if (pressTimer.current) window.clearTimeout(pressTimer.current);
  }, []);

  function onPointerEnter(e: React.PointerEvent) {
    if (e.pointerType !== 'mouse') return;
    // A short wait, so sweeping the mouse across the grid does not flash every tile's actions.
    hoverTimer.current = window.setTimeout(() => { hoverTimer.current = null; api.current.activate(clip.id); }, 120);
  }
  function onPointerLeave(e: React.PointerEvent) {
    if (hoverTimer.current) { window.clearTimeout(hoverTimer.current); hoverTimer.current = null; }
    if (e.pointerType !== 'mouse') return;
    // Keep the actions while focus is inside (an open More menu, a focused button).
    if (!liRef.current?.contains(document.activeElement)) api.current.deactivate(clip.id);
  }
  function onBlur(e: React.FocusEvent) {
    if (!liRef.current?.contains(e.relatedTarget as Node | null) && !liRef.current?.matches(':hover')) api.current.deactivate(clip.id);
  }

  // Touch: a long press (500 ms) selects the clip instead of playing it.
  function onPointerDown(e: React.PointerEvent) {
    if (e.pointerType === 'mouse') return;
    api.current.activate(clip.id);
    pressed.current = false;
    pressTimer.current = window.setTimeout(() => {
      pressTimer.current = null;
      pressed.current = true;
      api.current.toggleSelect(clip.id, false);
    }, 500);
  }
  function endPress() {
    if (pressTimer.current) { window.clearTimeout(pressTimer.current); pressTimer.current = null; }
  }

  function onTileClick(e: React.MouseEvent) {
    if (pressed.current) { pressed.current = false; return; }
    if (e.shiftKey) { api.current.toggleSelect(clip.id, true); return; }
    if (selectionMode) { api.current.toggleSelect(clip.id, false); return; }
    if (ready) api.current.play(clip);
  }

  const showCheckbox = active || selectionMode;
  const range = Number.isFinite(clip.startSec) && Number.isFinite(clip.endSec) && clip.endSec! > clip.startSec!
    ? `${stamp(clip.startSec!)} to ${stamp(clip.endSec!)}` : null;
  const frame = (
    <span className="flex h-full w-full items-center justify-center font-mono text-[12px] text-muted-foreground">{range ?? clock(clip.durationSec)}</span>
  );
  const firstName = (clip.creator?.displayName ?? '').split(/\s+/)[0] ?? '';
  // The aria-label replaces the button's content as its name, so the mark's hidden word would never be read out.
  // The stage word goes into the label itself, so a screen reader hears "Play My clip, Post failed".
  const word = stageWord(clip);
  const tileLabel = word ? `Play ${clip.title}, ${word}` : `Play ${clip.title}`;

  return (
    <li ref={liRef} data-clip-id={clip.id} className="min-w-0"
      onPointerEnter={onPointerEnter} onPointerLeave={onPointerLeave} onFocus={() => api.current.activate(clip.id)} onBlur={onBlur}>
      <div className="group relative">
        {playingUrl ? (
          <video src={playingUrl} controls autoPlay playsInline aria-label={`Playing ${clip.title}`}
            className="block aspect-[9/16] w-full rounded-md border border-border bg-black object-contain" />
        ) : (
          <button type="button" data-tile aria-label={tileLabel} aria-disabled={!ready || undefined} aria-busy={busyPlay || undefined}
            onClick={onTileClick} onPointerDown={onPointerDown} onPointerUp={endPress} onPointerCancel={endPress} onPointerMove={(e) => { if (e.pointerType !== 'mouse' && Math.abs(e.movementY) > 4) endPress(); }}
            onContextMenu={(e) => { if (hoverNone) e.preventDefault(); }}
            className={cn('relative block aspect-[9/16] w-full overflow-hidden rounded-md border border-border bg-muted outline-none focus-visible:ring-2 focus-visible:ring-ring',
              stage === 'archived' && 'opacity-50', selected && 'ring-2 ring-foreground')}>
            {/* The clip's own frame, then the recording's if that is missing or fails to load, then a plain frame with
                where the clip sits in the recording, so a tile is never an empty box. */}
            <Thumbnail src={clip.thumbnailUrl} className="h-full w-full rounded-none object-cover"
              fallback={<Thumbnail src={clip.sourceVideo?.thumbnailUrl} className="h-full w-full rounded-none object-cover" fallback={frame} />} />
            {preview && <video src={preview} muted autoPlay loop playsInline aria-hidden className="absolute inset-0 h-full w-full object-cover" />}
            {!showCheckbox && <StatusMark clip={clip} />}
            <span className="pointer-events-none absolute bottom-1.5 right-1.5 rounded-md bg-black/75 px-1 font-mono text-[12px] text-white">{clock(clip.durationSec)}</span>
          </button>
        )}
        {showCheckbox && !playingUrl && (
          <button type="button" role="checkbox" aria-checked={selected} aria-label={`Select ${clip.title}`}
            onClick={(e) => api.current.toggleSelect(clip.id, e.shiftKey)}
            className="absolute left-0 top-0 flex h-9 w-9 items-center justify-center outline-none focus-visible:ring-2 focus-visible:ring-ring [@media(hover:none)]:h-11 [@media(hover:none)]:w-11">
            <span className={cn('flex h-6 w-6 items-center justify-center rounded-md border', selected ? 'border-white bg-white text-black' : 'border-white/80 bg-black/60 text-transparent')}>
              <Check aria-hidden className="h-4 w-4" />
            </span>
          </button>
        )}
        {active && <ClipTileActions {...props} />}
        {hoverNone && !playingUrl && (
          <button type="button" aria-label="More" aria-haspopup="dialog" onClick={() => api.current.openSheet(clip)}
            className="absolute bottom-1.5 left-1.5 flex h-11 w-11 items-center justify-center rounded-md bg-black/60 text-white">
            <MoreHorizontal aria-hidden className="h-5 w-5" />
          </button>
        )}
      </div>
      <Link href={`/clips/${clip.id}`} title={clip.title} className="mt-2 block truncate text-[13px] leading-5 hover:underline">{clip.title}</Link>
      {saidAt && <p className="font-mono text-[12px] text-muted-foreground">{saidAt}</p>}
      <div className="mt-0.5 flex items-center justify-between gap-2">
        {score === null ? <span className="text-[12px] text-muted-foreground">Made by hand</span> : active ? (
          <Tooltip content={`Highlight score: how strong this moment is (${humanize(clip.highlight!.category)}).`} align="start">
            <span tabIndex={0} className={cn('font-display text-[15px] font-bold tabular-nums', scoreTone(score))}>{score}</span>
          </Tooltip>
        ) : (
          <span className={cn('font-display text-[15px] font-bold tabular-nums', scoreTone(score))}>{score}</span>
        )}
        {posts.platforms.length > 0 ? (
          <span className="flex items-center gap-1" aria-label={`Posted to ${posts.platforms.map((p) => humanize(p.platform)).join(', ')}`}>
            {posts.platforms.slice(0, 4).map((p) => (
              <PlatformIcon key={p.platform} platform={p.platform} className={cn('h-3 w-3', p.scheduled && 'opacity-50')} />
            ))}
          </span>
        ) : showCreator && firstName ? (
          <span className="truncate text-[12px] text-muted-foreground">{firstName}</span>
        ) : null}
      </div>
    </li>
  );
});
