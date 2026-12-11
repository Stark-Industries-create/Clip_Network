'use client';

import { useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { Minus, Plus, Scissors } from 'lucide-react';
import type { TextBox } from '@clip-network/shared';
import { isCut, type FlatWord, type TimeRange } from '@/lib/transcript-edits';
import { segmentsOf, type Segment } from '@/lib/timeline';

interface Media { spriteUrl: string; spriteCount: number; durationSec: number; peaks: number[]; peakStepSec: number }

type Drag =
  | { kind: 'trim'; edge: 'start' | 'end'; x0: number }
  | { kind: 'text'; id: string; mode: 'move' | 'start' | 'end'; x0: number; from: [number, number] };

/**
 * The clip's timeline: filmstrip with its segments, caption words, overlays (text boxes as bars; stickers and
 * zooms as markers) and sound (waveform and the music bar), with a playhead. Click to play from a moment; click a
 * segment and press Delete to cut it (again to restore); S splits at the playhead; drag the ends to trim; drag
 * text boxes to move or resize them; zoom in to work finely.
 */
export function Timeline(props: {
  duration: number; time: number; onSeek: (t: number) => void;
  media: Media | null; offset: number;
  words: FlatWord[]; activeWord: number;
  cuts: TimeRange[]; splits: number[];
  onSplit: () => void; onSegment: (segment: Segment) => void;
  texts: TextBox[]; selectedText: string | null; onSelectText: (id: string | null) => void;
  onTextTime: (id: string, startSec: number, endSec: number, key: string) => void;
  stickers: number[]; zooms: TimeRange[]; music: boolean;
  onTrim: (edge: 'start' | 'end', deltaSec: number, key: string) => void;
  editable: boolean;
}) {
  const { duration, time, media, offset, words, cuts } = props;
  const [zoom, setZoom] = useState(1);
  const [selected, setSelected] = useState<Segment | null>(null);
  const inner = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag | null>(null);
  const pct = (sec: number) => `${(sec / Math.max(0.01, duration)) * 100}%`;
  const secPerPx = () => duration / Math.max(1, inner.current?.clientWidth ?? 1);
  const segments = segmentsOf(duration, cuts, props.splits);
  const thumbs = media ? Math.max(1, Math.round(media.spriteCount * (duration / media.durationSec))) : 0;
  const peaks = media ? media.peaks.slice(Math.max(0, Math.floor(offset / media.peakStepSec)), Math.ceil((offset + duration) / media.peakStepSec)) : [];
  const timeAt = (clientX: number) => {
    const box = inner.current!.getBoundingClientRect();
    return Math.min(duration, Math.max(0, ((clientX - box.left) / box.width) * duration));
  };

  const onMove = (e: ReactPointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const dt = (e.clientX - d.x0) * secPerPx();
    if (d.kind === 'trim') {
      // Applied as it goes, so the timeline follows the new length.
      props.onTrim(d.edge, dt, `trim.${d.edge}`);
      d.x0 = e.clientX;
      return;
    }
    const [start, end] = d.from;
    const round = (v: number) => Math.round(v * 100) / 100;
    if (d.mode === 'move') {
      const length = end - start;
      const s = Math.min(duration - length, Math.max(0, start + dt));
      props.onTextTime(d.id, round(s), round(s + length), `text.${d.id}.time`);
    } else if (d.mode === 'start') {
      props.onTextTime(d.id, round(Math.min(end - 0.2, Math.max(0, start + dt))), end, `text.${d.id}.time`);
    } else {
      props.onTextTime(d.id, start, round(Math.max(start + 0.2, Math.min(duration, end + dt))), `text.${d.id}.time`);
    }
  };

  return (
    <div className="space-y-1">
      <div className="flex items-center gap-2 text-xs text-muted-foreground">
        <button type="button" aria-label="Zoom out" disabled={zoom <= 1} onClick={() => setZoom((z) => Math.max(1, z / 2))} className="rounded p-1 hover:bg-secondary disabled:opacity-30"><Minus className="h-3.5 w-3.5" /></button>
        <span className="tabular-nums">{zoom}×</span>
        <button type="button" aria-label="Zoom in" disabled={zoom >= 16} onClick={() => setZoom((z) => Math.min(16, z * 2))} className="rounded p-1 hover:bg-secondary disabled:opacity-30"><Plus className="h-3.5 w-3.5" /></button>
        {props.editable && (
          <>
            <button type="button" onClick={props.onSplit} className="ml-2 flex items-center gap-1 rounded px-1.5 py-0.5 hover:bg-secondary"><Scissors className="h-3.5 w-3.5" />Split (S)</button>
            <span>{selected ? (selected.cut ? 'Delete restores this part' : 'Delete cuts this part') : 'Click a part of the filmstrip to select it'}</span>
          </>
        )}
      </div>
      <div className="overflow-x-auto overflow-y-hidden pb-1">
        <div ref={inner} className="relative cursor-pointer select-none space-y-1 outline-hidden" style={{ width: `${zoom * 100}%` }}
          role="slider" tabIndex={0} aria-label="Timeline" aria-valuemin={0} aria-valuemax={Math.round(duration)} aria-valuenow={Math.round(time)}
          onPointerMove={onMove} onPointerUp={() => { drag.current = null; }} onPointerCancel={() => { drag.current = null; }}
          onClick={(e) => { if (!(e.target as HTMLElement).closest('[data-stop]')) props.onSeek(timeAt(e.clientX)); }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowRight') props.onSeek(time + (e.shiftKey ? 0.1 : 1));
            if (e.key === 'ArrowLeft') props.onSeek(time - (e.shiftKey ? 0.1 : 1));
            if (!props.editable) return;
            if (e.key.toLowerCase() === 's') { e.preventDefault(); props.onSplit(); }
            if ((e.key === 'Delete' || e.key === 'Backspace') && selected) { e.preventDefault(); props.onSegment(selected); setSelected(null); }
          }}>
          {/* Filmstrip, with its segments (cut ones struck out) and trim handles at both ends. */}
          <div className="relative h-12 overflow-hidden rounded-md bg-muted">
            {media && (
              <div className="absolute inset-0" aria-hidden style={{
                backgroundImage: `url(${media.spriteUrl})`,
                backgroundSize: `${(media.spriteCount / thumbs) * 100}% 100%`,
                backgroundPosition: `${media.spriteCount > thumbs ? ((Math.max(0, offset) / media.durationSec) * media.spriteCount / (media.spriteCount - thumbs)) * 100 : 0}% 0`,
              }} />
            )}
            {segments.map((segment) => {
              const isSelected = selected?.startSec === segment.startSec && selected.endSec === segment.endSec;
              return (
                <button key={`${segment.startSec}`} type="button" data-stop title={segment.cut ? 'Cut from the clip' : 'Part of the clip'}
                  onClick={() => { setSelected(segment); props.onSeek(segment.startSec); inner.current?.focus(); }}
                  className={`absolute inset-y-0 border-x border-background/60 ${segment.cut ? 'bg-background/75 [background-image:repeating-linear-gradient(135deg,transparent_0_4px,hsl(var(--muted-foreground)/0.4)_4px_6px)]' : ''} ${isSelected ? 'ring-2 ring-inset ring-primary' : ''}`}
                  style={{ left: pct(segment.startSec), width: pct(segment.endSec - segment.startSec) }} />
              );
            })}
            {props.editable && (['start', 'end'] as const).map((edge) => (
              <span key={edge} data-stop role="separator" aria-label={edge === 'start' ? 'Drag to change where the clip starts' : 'Drag to change where the clip ends'}
                onPointerDown={(e) => { e.stopPropagation(); drag.current = { kind: 'trim', edge, x0: e.clientX }; inner.current?.setPointerCapture(e.pointerId); }}
                className={`absolute inset-y-0 w-3 cursor-ew-resize touch-none bg-primary before:absolute before:-inset-x-3 before:inset-y-0 before:content-[''] sm:w-2 ${edge === 'start' ? 'left-0 rounded-l-md' : 'right-0 rounded-r-md'}`} />
            ))}
          </div>
          {/* Caption words. */}
          <div className="relative h-4 overflow-hidden rounded bg-secondary/60" aria-hidden>
            {words.map((w, i) => (
              <span key={i} className={`absolute bottom-0.5 top-0.5 rounded-sm ${isCut(cuts, w) ? 'bg-foreground/10' : i === props.activeWord ? 'bg-primary' : w.hidden ? 'bg-foreground/15' : 'bg-foreground/35'}`}
                style={{ left: pct(w.startSec), width: `max(2px, ${pct(w.endSec - w.startSec)})` }} />
            ))}
          </div>
          {/* Overlays: text boxes as bars to move or resize, sticker and zoom markers. */}
          <div className="relative h-5 rounded bg-secondary/40">
            {props.zooms.map((z) => (
              <span key={`z${z.startSec}`} title="Zoom punch-in" className="absolute inset-y-1 rounded-sm bg-foreground/25" style={{ left: pct(z.startSec), width: pct(z.endSec - z.startSec) }} />
            ))}
            {props.stickers.map((at) => <span key={`s${at}`} title="Emoji sticker" className="absolute top-0 h-5 w-1 rounded bg-warning" style={{ left: pct(at) }} />)}
            {props.texts.map((box) => (
              <span key={box.id} data-stop title={box.text}
                onPointerDown={(e) => {
                  if (!props.editable) return;
                  e.stopPropagation();
                  props.onSelectText(box.id);
                  const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
                  const mode = e.clientX - rect.left < 6 ? 'start' : rect.right - e.clientX < 6 ? 'end' : 'move';
                  drag.current = { kind: 'text', id: box.id, mode, x0: e.clientX, from: [box.startSec, box.endSec] };
                  inner.current?.setPointerCapture(e.pointerId);
                }}
                className={`absolute inset-y-0.5 cursor-grab overflow-hidden whitespace-nowrap rounded px-1 text-[11px] leading-4 ${props.selectedText === box.id ? 'bg-primary text-primary-foreground' : 'bg-foreground/60 text-background'} ${box.hidden ? 'opacity-40' : ''}`}
                style={{ left: pct(box.startSec), width: pct(box.endSec - box.startSec) }}>{box.text}</span>
            ))}
          </div>
          {/* Sound: the recording's waveform and the music bar. */}
          <div className="relative flex h-6 items-end gap-px" aria-hidden>
            {peaks.map((p, i) => <span key={i} className="flex-1 rounded-sm bg-foreground/35" style={{ height: `${Math.max(4, p * 100)}%` }} />)}
            {props.music && <span className="absolute inset-x-0 top-0 h-1 rounded bg-success/70" title="Music" />}
          </div>
          <span className="pointer-events-none absolute -top-1 bottom-0 w-0.5 bg-primary" style={{ left: pct(time) }} aria-hidden />
        </div>
      </div>
    </div>
  );
}
