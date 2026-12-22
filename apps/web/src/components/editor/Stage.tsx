'use client';

import { useCallback, useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { ChevronLeft, ChevronRight, Info, Loader2, Maximize, Minimize, Pause, Play } from 'lucide-react';
import type { TextBox } from '@clip-network/shared';
import { PlayerButton, VolumeControl, nextSpeed } from '@/components/ui/video-player';
import { Tooltip } from '@/components/ui/tooltip';
import { useClock, type PlayClock } from '@/lib/play-clock';
import type { Size } from '@/lib/stage-scene';
import { cn } from '@/lib/utils';

const stamp = (sec: number) => `${Math.floor(Math.max(0, sec) / 60)}:${(Math.max(0, sec) % 60).toFixed(1).padStart(4, '0')}`;

/** The current time of the clip, drawn on its own so nothing else is redrawn while it counts. */
export function ClockText({ clock, duration }: { clock: PlayClock; duration: number }) {
  const now = useClock(clock, (t) => stamp(t));
  return <span className="whitespace-nowrap text-[13px] tabular-nums"><span className="inline-block min-w-[3.2em] text-right font-medium">{now}</span><span className="text-muted-foreground"> / {stamp(duration)}</span></span>;
}

/** Draws `children` for the playhead, at most ten times a second: panels that name the current time. */
export function AtPlayhead({ clock, children }: { clock: PlayClock; children: (time: number) => ReactNode }) {
  return children(useClock(clock, (t) => Math.round(t * 10) / 10));
}

/** Text boxes showing now, as handles to drag into place (libass draws the words themselves). */
export function TextHandles({ clock, texts, selected, shape }: { clock: PlayClock; texts: readonly TextBox[]; selected: string | null; shape: Size }) {
  const ids = useClock(clock, (t) => texts.filter((box) => !box.hidden && t >= box.startSec && t <= box.endSec).map((box) => box.id).join(' ')).split(' ');
  return texts.filter((box) => ids.includes(box.id)).map((box) => (
    <div key={box.id} data-text-id={box.id} title="Drag to move"
      className={cn('absolute h-[7%] w-[40%] -translate-x-1/2 -translate-y-1/2 cursor-move rounded border-2', selected === box.id ? 'border-white' : 'border-dashed border-white/50')}
      style={{ left: `${(Math.min(box.x, shape.width) / shape.width) * 100}%`, top: `${(Math.min(box.y, shape.height) / shape.height) * 100}%` }} />
  ));
}

/**
 * The middle of the editor: the clip in the export's shape, as large as the space allows, and the transport bar under
 * it. `children` are the picture and its layers.
 */
export function Stage({ video, clock, duration, shape, playing, slow, muted, onMuted, onToggle, onSeek, notes, caption, box, className, children, ...handlers }: {
  video: RefObject<HTMLVideoElement | null>; clock: PlayClock; duration: number;
  /** The export's frame in pixels. */
  shape: Size;
  playing: boolean;
  /** The picture is behind (loading or seeking). */
  slow: boolean;
  muted: boolean; onMuted: (muted: boolean) => void;
  onToggle: () => void; onSeek: (t: number) => void;
  /** Why the preview may differ from the export, behind the (i). */
  notes: readonly string[];
  /** A line under the picture (the recording is still being fetched). */
  caption?: ReactNode;
  box: RefObject<HTMLDivElement | null>;
  className?: string;
  children: ReactNode;
} & Pick<React.HTMLAttributes<HTMLDivElement>, 'onPointerDown' | 'onPointerMove' | 'onPointerUp' | 'onPointerCancel'>) {
  const root = useRef<HTMLElement>(null);
  const room = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<Size | null>(null);
  const [full, setFull] = useState(false);
  const [volume, setVolume] = useState(1);
  const [speed, setSpeed] = useState(1);
  const ratio = shape.width / shape.height;
  useEffect(() => {
    const element = room.current;
    if (!element) return;
    const measure = () => {
      const width = Math.floor(Math.min(element.clientWidth, element.clientHeight * ratio));
      setSize({ width, height: Math.round(width / ratio) });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [ratio]);
  useEffect(() => {
    const change = () => setFull(document.fullscreenElement === root.current);
    document.addEventListener('fullscreenchange', change);
    return () => document.removeEventListener('fullscreenchange', change);
  }, []);
  const fullScreen = useCallback(() => {
    if (document.fullscreenElement) void document.exitFullscreen(); else void root.current?.requestFullscreen?.().catch(() => undefined);
  }, []);
  const step = (frames: number) => { video.current?.pause(); onSeek(clock.get() + frames / 30); };

  return (
    <main ref={root} className="@container flex min-h-0 min-w-0 flex-col bg-muted/40">
      <div ref={room} className="relative m-3 flex min-h-0 flex-1 items-center justify-center lg:m-5">
        <div ref={box} {...handlers} className={cn('absolute isolate touch-none select-none overflow-hidden bg-black', className)}
          style={size ? { width: size.width, height: size.height } : { visibility: 'hidden' }}>
          {children}
          {slow && <Loader2 className="cn-appear pointer-events-none absolute left-1/2 top-1/2 -ml-4 -mt-4 h-8 w-8 animate-spin text-white drop-shadow" aria-label="Loading the picture" />}
        </div>
      </div>
      {caption}
      <div className="grid shrink-0 grid-cols-[1fr_auto_1fr] items-center gap-2 px-3 pb-2">
        <div className="flex min-w-0 items-center gap-1">
          <ClockText clock={clock} duration={duration} />
          {notes.length > 0 && (
            <Tooltip align="start" content={<ul className="space-y-1">{notes.map((note) => <li key={note}>{note}</li>)}</ul>}>
              <button type="button" aria-label="How the preview can differ from the export" className="hidden h-9 w-9 items-center justify-center rounded-md text-muted-foreground hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring sm:inline-flex"><Info className="h-4 w-4" aria-hidden /></button>
            </Tooltip>
          )}
        </div>
        <div className="flex items-center gap-1">
          <PlayerButton label="One frame back" className="hidden sm:inline-flex" onClick={() => step(-1)}><ChevronLeft className="h-5 w-5" aria-hidden /></PlayerButton>
          <PlayerButton label={playing ? 'Pause (Space)' : 'Play (Space)'} onClick={onToggle} className="h-11 w-11 rounded-full bg-secondary hover:bg-secondary/70">
            {playing ? <Pause className="h-5 w-5 fill-current" aria-hidden /> : <Play className="ml-0.5 h-5 w-5 fill-current" aria-hidden />}
          </PlayerButton>
          <PlayerButton label="One frame forward" className="hidden sm:inline-flex" onClick={() => step(1)}><ChevronRight className="h-5 w-5" aria-hidden /></PlayerButton>
        </div>
        <div className="flex items-center justify-end">
          <VolumeControl volume={volume} muted={muted} onMuted={onMuted} onVolume={(v) => { setVolume(v); if (video.current) video.current.volume = v; }} className="flex-row-reverse" />
          <PlayerButton label="Speed" onClick={() => { const next = nextSpeed(speed); setSpeed(next); if (video.current) video.current.playbackRate = next; }}>{speed}×</PlayerButton>
          <PlayerButton label={full ? 'Leave full screen' : 'Full screen'} onClick={fullScreen}>{full ? <Minimize className="h-[18px] w-[18px]" aria-hidden /> : <Maximize className="h-[18px] w-[18px]" aria-hidden />}</PlayerButton>
        </div>
      </div>
    </main>
  );
}
