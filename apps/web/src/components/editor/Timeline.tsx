'use client';

import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { Minus, Plus, RotateCcw, Scissors, Trash2 } from 'lucide-react';
import type { TextBox } from '@clip-network/shared';
import { Button } from '@/components/ui/button';
import { isCut, type FlatWord, type TimeRange } from '@/lib/transcript-edits';
import { useClock, wordAt, type PlayClock } from '@/lib/play-clock';
import { clampTrim, rulerMarks, timelineView, type TimelineView, type TrimLimits } from '@/lib/timeline-view';
import { segmentsOf, type Segment } from '@/lib/timeline';
import { cn } from '@/lib/utils';

interface Media { spriteUrl: string; spriteCount: number; durationSec: number; peaks: number[]; peakStepSec: number }

type Drag =
  | { kind: 'scrub'; x0: number; moved: boolean; strip: boolean }
  | { kind: 'trim'; edge: 'start' | 'end'; x0: number }
  | { kind: 'text'; id: string; mode: 'move' | 'start' | 'end'; x0: number; from: [number, number] };

const MAX_ZOOM = 16;
const STRIP_PX = 52;
const mark = (sec: number) => (sec < 60 && sec % 1 ? `${sec.toFixed(1)}s` : `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, '0')}`);

/** The recording as thumbnails in their own shape: a wider timeline shows more of them instead of stretching them. */
const Filmstrip = memo(function Filmstrip({ media, offset, view, widthPx }: { media: Media; offset: number; view: TimelineView; widthPx: number }) {
  const count = Math.max(1, Math.ceil(widthPx / ((STRIP_PX * 16) / 9)));
  const step = (view.toSec - view.fromSec) / count;
  return (
    <div className="absolute inset-0 flex" aria-hidden>
      {Array.from({ length: count }, (_, i) => {
        const at = (offset + view.fromSec + (i + 0.5) * step) / media.durationSec;
        const index = Math.min(media.spriteCount - 1, Math.max(0, Math.floor(at * media.spriteCount)));
        return <span key={i} className="h-full min-w-0 flex-1" style={{
          backgroundImage: `url("${media.spriteUrl}")`, backgroundSize: `${media.spriteCount * 100}% 100%`,
          backgroundPosition: `${media.spriteCount > 1 ? (index / (media.spriteCount - 1)) * 100 : 0}% 0`,
        }} />;
      })}
    </div>
  );
});

/** The recording's loudness, as one drawing instead of an element for each bar. */
const Waveform = memo(function Waveform({ media, offset, view }: { media: Media; offset: number; view: TimelineView }) {
  const from = Math.round((offset + view.fromSec) / media.peakStepSec);
  const to = Math.max(from + 1, Math.round((offset + view.toSec) / media.peakStepSec));
  const path = useMemo(() => {
    let d = '';
    for (let i = Math.max(0, from); i < Math.min(to, media.peaks.length); i += 1) {
      const half = Math.max(0.03, media.peaks[i]! / 2);
      d += `M${i - from} ${(0.5 - half).toFixed(3)}h.6v${(half * 2).toFixed(3)}h-.6z`;
    }
    return d;
  }, [media.peaks, from, to]);
  return (
    <svg className="absolute inset-0 h-full w-full text-foreground/40" viewBox={`0 0 ${to - from} 1`} preserveAspectRatio="none" aria-hidden>
      <path d={path} fill="currentColor" />
    </svg>
  );
});

const WordMarks = memo(function WordMarks({ words, cuts, clock, pct, wide }: {
  words: readonly FlatWord[]; cuts: readonly TimeRange[]; clock: PlayClock; pct: (sec: number) => string;
  /** Zoomed in enough for the words to be read in their marks. */
  wide: boolean;
}) {
  const active = useClock(clock, (t) => wordAt(words, t));
  return words.map((w, i) => (
    <span key={i} className={cn('absolute inset-y-0.5 overflow-hidden whitespace-nowrap rounded-sm px-0.5 text-[11px] leading-4',
      isCut(cuts, w) ? 'bg-foreground/5 text-muted-foreground line-through' : i === active ? 'bg-foreground text-background' : w.hidden ? 'bg-foreground/10 text-muted-foreground' : 'bg-foreground/20')}
      style={{ left: pct(w.startSec), width: `max(2px, calc(${pct(w.endSec)} - ${pct(w.startSec)} - 1px))` }}>{wide ? w.text : null}</span>
  ));
});

/**
 * The clip's timeline: a ruler, the filmstrip with its parts, the caption words, overlays (text boxes as bars; stickers
 * and zooms as markers) and sound. Press or drag anywhere to move the playhead; click a part of the filmstrip to select
 * it and Delete to cut it (again to restore); S splits at the playhead. The recording around the clip shows dimmed, and
 * the handles at both ends drag into it: the timeline holds still during the drag and fits the new length on release.
 */
export function Timeline(props: {
  duration: number; clock: PlayClock; playing: boolean;
  /** Moves the playhead; while a trim handle is dragged it is asked for moments outside the clip too. */
  onSeek: (t: number) => void; onPeek: (t: number) => void;
  onScrub: (active: boolean) => void;
  media: Media | null; offset: number; limits: TrimLimits | null;
  words: FlatWord[];
  cuts: TimeRange[]; splits: number[];
  onSplit: () => void; onSegment: (segment: Segment) => void;
  texts: TextBox[]; selectedText: string | null; onSelectText: (id: string | null) => void; onDeleteText: (id: string) => void;
  onTextTime: (id: string, startSec: number, endSec: number, key: string) => void;
  stickers: number[]; zooms: TimeRange[]; music: boolean;
  onTrim: (edge: 'start' | 'end', deltaSec: number, key: string) => void;
  editable: boolean;
}) {
  const { duration, clock, playing, media, offset, words, cuts, editable } = props;
  const limits = editable && media ? props.limits : null;
  const [zoom, setZoom] = useState(1);
  const [selected, setSelected] = useState<Segment | null>(null);
  const [trimming, setTrimming] = useState<{ edge: 'start' | 'end'; at: number } | null>(null);
  const [width, setWidth] = useState(1000);
  const scroller = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  const head = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag | null>(null);
  const earliest = limits?.earliestSec;
  const latest = limits?.latestSec;
  const view = useMemo(() => timelineView(duration, earliest === undefined || latest === undefined ? null : { earliestSec: earliest, latestSec: latest }), [duration, earliest, latest]);
  const span = Math.max(0.01, view.toSec - view.fromSec);
  const pct = useCallback((sec: number) => `${((sec - view.fromSec) / span) * 100}%`, [view, span]);
  const segments = useMemo(() => segmentsOf(duration, cuts, props.splits), [duration, cuts, props.splits]);
  const current = selected && segments.find((s) => s.startSec === selected.startSec && s.endSec === selected.endSec);
  const marks = useMemo(() => rulerMarks(view, duration, width), [view, duration, width]);
  const start = trimming?.edge === 'start' ? trimming.at : 0;
  const end = trimming?.edge === 'end' ? trimming.at : duration;

  useEffect(() => {
    const element = inner.current;
    if (!element) return;
    const observer = new ResizeObserver(() => setWidth(element.clientWidth));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  // The playhead is moved by hand on every tick, so playing does not draw the timeline again.
  useLayoutEffect(() => {
    let second = -1;
    const place = () => {
      const t = clock.get();
      const x = ((t - view.fromSec) / span) * width;
      if (head.current) head.current.style.transform = `translateX(${x}px)`;
      if (Math.round(t) !== second) { second = Math.round(t); inner.current?.setAttribute('aria-valuenow', String(second)); }
      // Zoomed in and playing, the view turns the page when the playhead reaches its end.
      const box = scroller.current;
      if (playing && !drag.current && box && box.scrollWidth > box.clientWidth && (x < box.scrollLeft || x > box.scrollLeft + box.clientWidth - 24)) box.scrollLeft = x - box.clientWidth * 0.1;
    };
    place();
    return clock.subscribe(place);
  }, [clock, view, span, width, playing]);

  const zoomTo = useCallback((next: number) => setZoom(Math.min(MAX_ZOOM, Math.max(1, next))), []);
  // Zooming keeps the playhead where it can be seen.
  useLayoutEffect(() => {
    const box = scroller.current;
    if (box) box.scrollLeft = ((clock.get() - view.fromSec) / span) * box.clientWidth * zoom - box.clientWidth / 2;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when the zoom changes
  }, [zoom]);
  useEffect(() => {
    const box = scroller.current;
    if (!box) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      setZoom((z) => Math.min(MAX_ZOOM, Math.max(1, z * Math.exp(-e.deltaY / 300))));
    };
    box.addEventListener('wheel', onWheel, { passive: false });
    return () => box.removeEventListener('wheel', onWheel);
  }, []);

  const cutSelected = () => {
    if (props.selectedText) props.onDeleteText(props.selectedText);
    else if (current) { props.onSegment(current); setSelected(null); }
  };
  // S and Delete work wherever the focus is, except in a text field or where something else already used the key.
  const keys = useRef({ split: props.onSplit, remove: cutSelected, editable });
  keys.current = { split: props.onSplit, remove: cutSelected, editable };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (e.defaultPrevented || !keys.current.editable || e.ctrlKey || e.metaKey || e.altKey || target?.closest?.('dialog, [role="dialog"], input:not([type="range"]), textarea, select, [contenteditable="true"]')) return;
      if (e.key.toLowerCase() === 's') { e.preventDefault(); keys.current.split(); }
      if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); keys.current.remove(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const timeAt = (clientX: number) => {
    const box = inner.current!.getBoundingClientRect();
    return view.fromSec + ((clientX - box.left) / box.width) * span;
  };
  const grab = (e: ReactPointerEvent, next: Drag) => { drag.current = next; inner.current?.setPointerCapture(e.pointerId); };

  const onDown = (e: ReactPointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    inner.current?.focus({ preventScroll: true });
    const target = e.target as HTMLElement;
    const edge = target.closest<HTMLElement>('[data-edge]')?.dataset.edge as 'start' | 'end' | undefined;
    if (edge && limits) {
      props.onScrub(true);
      grab(e, { kind: 'trim', edge, x0: e.clientX });
      setTrimming({ edge, at: edge === 'start' ? 0 : duration });
      return;
    }
    const bar = target.closest<HTMLElement>('[data-text]');
    const box = bar && editable ? props.texts.find((t) => t.id === bar.dataset.text) : undefined;
    if (bar && box) {
      props.onSelectText(box.id);
      setSelected(null);
      const rect = bar.getBoundingClientRect();
      const mode = e.clientX - rect.left < 8 ? 'start' : rect.right - e.clientX < 8 ? 'end' : 'move';
      grab(e, { kind: 'text', id: box.id, mode, x0: e.clientX, from: [box.startSec, box.endSec] });
      return;
    }
    props.onSelectText(null);
    props.onScrub(true);
    grab(e, { kind: 'scrub', x0: e.clientX, moved: false, strip: !!target.closest('[data-strip]') });
    props.onSeek(timeAt(e.clientX));
  };

  const onMove = (e: ReactPointerEvent) => {
    const d = drag.current;
    if (!d) return;
    if (d.kind === 'scrub') {
      if (Math.abs(e.clientX - d.x0) > 3) d.moved = true;
      if (d.moved) props.onSeek(timeAt(e.clientX));
      return;
    }
    const dt = ((e.clientX - d.x0) / Math.max(1, width)) * span;
    if (d.kind === 'trim') {
      if (!limits) return;
      const at = clampTrim(d.edge, (d.edge === 'start' ? 0 : duration) + dt, duration, limits);
      setTrimming({ edge: d.edge, at });
      // The preview shows the frame the clip would start or end on.
      props.onPeek(at);
      return;
    }
    const [from, to] = d.from;
    const round = (v: number) => Math.round(v * 100) / 100;
    if (d.mode === 'move') {
      const length = to - from;
      const s = Math.min(duration - length, Math.max(0, from + dt));
      props.onTextTime(d.id, round(s), round(s + length), `text.${d.id}.time`);
    } else if (d.mode === 'start') {
      props.onTextTime(d.id, round(Math.min(to - 0.2, Math.max(0, from + dt))), to, `text.${d.id}.time`);
    } else {
      props.onTextTime(d.id, from, round(Math.max(from + 0.2, Math.min(duration, to + dt))), `text.${d.id}.time`);
    }
  };

  const onUp = (e: ReactPointerEvent) => {
    const d = drag.current;
    drag.current = null;
    if (!d) return;
    if (d.kind === 'trim') {
      const done = trimming;
      setTrimming(null);
      if (done && e.type === 'pointerup') {
        const delta = done.edge === 'start' ? done.at : done.at - duration;
        if (Math.abs(delta) >= 0.01) props.onTrim(done.edge, delta, `trim.${done.edge}.${Date.now()}`);
        else props.onSeek(done.edge === 'start' ? 0 : duration);
      }
    }
    if (d.kind === 'scrub' && !d.moved) {
      const t = timeAt(e.clientX);
      setSelected(d.strip ? segments.find((s) => t >= s.startSec && t < s.endSec) ?? null : null);
    }
    if (d.kind !== 'text') props.onScrub(false);
  };

  const canRemove = editable && (!!props.selectedText || (!!current && segments.length > 1));
  return (
    <div className="space-y-2">
      <div className="flex h-9 items-center gap-1">
        {editable && (
          <>
            <Button size="sm" variant="ghost" onClick={props.onSplit} title="Split at the playhead (S)"><Scissors className="mr-1.5 h-3.5 w-3.5" aria-hidden />Split</Button>
            <Button size="sm" variant="ghost" disabled={!canRemove} onClick={cutSelected} title="Delete">
              {current?.cut && !props.selectedText ? <RotateCcw className="mr-1.5 h-3.5 w-3.5" aria-hidden /> : <Trash2 className="mr-1.5 h-3.5 w-3.5" aria-hidden />}
              {current?.cut && !props.selectedText ? 'Restore' : 'Delete'}
            </Button>
          </>
        )}
        <div className="ml-auto flex items-center gap-1">
          <Button size="icon" variant="ghost" className="h-9 w-9" aria-label="Zoom out" disabled={zoom <= 1} onClick={() => zoomTo(zoom / 1.6)}><Minus className="h-3.5 w-3.5" /></Button>
          <input type="range" aria-label="Timeline zoom" min={0} max={1} step={0.01} value={Math.log(zoom) / Math.log(MAX_ZOOM)}
            onChange={(e) => zoomTo(MAX_ZOOM ** Number(e.target.value))} className="cn-scrub hidden w-24 sm:block" style={{ ['--fill' as string]: `${(Math.log(zoom) / Math.log(MAX_ZOOM)) * 100}%` }} />
          <Button size="icon" variant="ghost" className="h-9 w-9" aria-label="Zoom in" disabled={zoom >= MAX_ZOOM} onClick={() => zoomTo(zoom * 1.6)}><Plus className="h-3.5 w-3.5" /></Button>
        </div>
      </div>
      <div ref={scroller} className="overflow-x-auto overflow-y-hidden pb-1">
        <div ref={inner} className="relative touch-none select-none space-y-1 outline-hidden" style={{ width: `${zoom * 100}%` }}
          role="slider" tabIndex={0} aria-label="Playhead" aria-valuemin={0} aria-valuemax={Math.round(duration)} aria-valuenow={0}
          onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp}>
          <div className="relative h-5 cursor-pointer overflow-hidden" aria-hidden>
            {marks.map((sec) => (
              <span key={sec} className="absolute bottom-0 h-1.5 border-l border-foreground/30" style={{ left: pct(sec) }}>
                <span className={cn('absolute bottom-1 text-[11px] tabular-nums text-muted-foreground', sec > duration - (span / width) * 30 ? 'right-1' : 'left-1')}>{mark(sec)}</span>
              </span>
            ))}
          </div>
          {/* Filmstrip, with its parts (cut ones struck out), the recording around the clip dimmed, and the handles. */}
          <div data-strip className="relative cursor-pointer overflow-hidden rounded-md bg-muted" style={{ height: STRIP_PX }}>
            {media && <Filmstrip media={media} offset={offset} view={view} widthPx={width} />}
            {segments.map((segment) => (
              <span key={segment.startSec} className={cn('absolute inset-y-0', segment.startSec > 0 && 'border-l-2 border-background',
                segment.cut && 'bg-background/80 [background-image:repeating-linear-gradient(135deg,transparent_0_4px,hsl(var(--muted-foreground)/0.4)_4px_6px)]',
                current === segment && 'bg-foreground/15 ring-2 ring-inset ring-foreground')}
                style={{ left: pct(segment.startSec), width: `${((segment.endSec - segment.startSec) / span) * 100}%` }} />
            ))}
            <span className="absolute inset-y-0 left-0 bg-background/75" style={{ width: pct(start) }} aria-hidden />
            <span className="absolute inset-y-0 right-0 bg-background/75" style={{ left: pct(end) }} aria-hidden />
            <span className="pointer-events-none absolute inset-y-0 rounded-md border-y-2 border-foreground" style={{ left: pct(start), width: `${((end - start) / span) * 100}%` }} aria-hidden />
            {limits && (['start', 'end'] as const).map((edge) => (
              <span key={edge} data-edge={edge} title={edge === 'start' ? 'Drag to change where the clip starts' : 'Drag to change where the clip ends'}
                className={cn("absolute inset-y-0 flex w-3 cursor-ew-resize items-center justify-center bg-foreground before:absolute before:inset-y-0 before:w-7 before:content-['']",
                  edge === 'start' ? 'rounded-l-md before:right-0' : '-translate-x-full rounded-r-md before:left-0')}
                style={{ left: pct(edge === 'start' ? start : end) }}>
                <span className="h-4 w-0.5 rounded-full bg-background" />
              </span>
            ))}
            {trimming && (
              <span className={cn('pointer-events-none absolute top-1/2 z-10 -translate-y-1/2 rounded bg-background px-1.5 py-0.5 text-xs font-medium tabular-nums', trimming.edge === 'end' && '-translate-x-full')}
                style={{ left: `calc(${pct(trimming.at)} + ${trimming.edge === 'start' ? 20 : -20}px)` }}>{(end - start).toFixed(1)} s</span>
            )}
          </div>
          <div className="relative h-5 cursor-pointer overflow-hidden rounded" aria-hidden>
            <WordMarks words={words} cuts={cuts} clock={clock} pct={pct} wide={(width / span) * 0.3 > 24} />
          </div>
          {/* Overlays: text boxes as bars to move or resize, sticker and zoom markers. The row appears with the first one. */}
          {(props.texts.length > 0 || props.zooms.length > 0 || props.stickers.length > 0) && (
            <div className="relative h-6 cursor-pointer overflow-hidden rounded bg-foreground/5">
              {props.zooms.map((z) => <span key={`z${z.startSec}`} title="Zoom" className="absolute inset-y-2 rounded-sm bg-foreground/25" style={{ left: pct(z.startSec), width: `${((z.endSec - z.startSec) / span) * 100}%` }} />)}
              {props.stickers.map((at) => <span key={`s${at}`} title="Emoji sticker" className="absolute inset-y-1 w-1 rounded bg-warning" style={{ left: pct(at) }} />)}
              {props.texts.map((box) => (
                <span key={box.id} data-text={box.id} title={box.text}
                  className={cn('absolute inset-y-0.5 cursor-grab overflow-hidden whitespace-nowrap rounded px-2 text-[11px] leading-5 active:cursor-grabbing',
                    props.selectedText === box.id ? 'bg-foreground text-background' : 'bg-secondary text-foreground ring-1 ring-inset ring-border', box.hidden && 'opacity-40')}
                  style={{ left: pct(box.startSec), width: `${((box.endSec - box.startSec) / span) * 100}%` }}>{box.text}</span>
              ))}
            </div>
          )}
          <div className="relative h-8 cursor-pointer overflow-hidden" aria-hidden>
            {media && <Waveform media={media} offset={offset} view={view} />}
            <span className="absolute inset-y-0 left-0 bg-background/70" style={{ width: pct(start) }} />
            <span className="absolute inset-y-0 right-0 bg-background/70" style={{ left: pct(end) }} />
            {props.music && <span className="absolute top-0 h-1 rounded bg-success/70" style={{ left: pct(0), width: `${(duration / span) * 100}%` }} title="Music" />}
          </div>
          <div ref={head} className={cn('pointer-events-none absolute -bottom-0.5 left-0 top-0 z-10 w-0', trimming && 'opacity-0')} aria-hidden>
            <span className="absolute inset-y-0 -left-px w-0.5 bg-foreground shadow-[0_0_0_1px_hsl(var(--background)/0.7)]" />
            <span className="absolute -left-[5px] top-2.5 h-2.5 w-2.5 rounded-full bg-foreground shadow-[0_0_0_2px_hsl(var(--background))]" />
          </div>
        </div>
      </div>
    </div>
  );
}
