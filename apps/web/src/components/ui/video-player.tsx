'use client';

import * as React from 'react';
import { Captions, Loader2, Maximize, Minimize, Pause, Play, Volume1, Volume2, VolumeX } from 'lucide-react';
import { cn } from '@/lib/utils';

export const SPEEDS = [1, 1.25, 1.5, 2, 0.5, 0.75] as const;
export const nextSpeed = (speed: number) => SPEEDS[(SPEEDS.indexOf(speed as (typeof SPEEDS)[number]) + 1) % SPEEDS.length]!;

/** 0:07, 12:30, 1:02:03. */
export function playerTime(sec: number) {
  const total = Number.isFinite(sec) ? Math.max(0, Math.floor(sec)) : 0;
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  return `${hours ? `${hours}:${String(minutes).padStart(2, '0')}` : minutes}:${String(total % 60).padStart(2, '0')}`;
}

/** A round-the-corner control over a video: 36 px for a mouse, 44 px on touch screens. */
export const PlayerButton = React.forwardRef<HTMLButtonElement, React.ButtonHTMLAttributes<HTMLButtonElement> & { label: string }>(
  ({ label, className, ...props }, ref) => (
    <button ref={ref} type="button" aria-label={label} title={label}
      className={cn('inline-flex h-9 min-w-9 shrink-0 items-center justify-center rounded-md text-xs font-medium tabular-nums transition-colors hover:bg-current/15 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-current disabled:opacity-40 pointer-coarse:h-11 pointer-coarse:min-w-11', className)}
      {...props} />
  ),
);
PlayerButton.displayName = 'PlayerButton';

/** Mute, and a slider that opens beside it under the pointer or on focus. */
export function VolumeControl({ volume, muted, onVolume, onMuted, className }: {
  volume: number; muted: boolean; onVolume: (volume: number) => void; onMuted: (muted: boolean) => void; className?: string;
}) {
  const level = muted ? 0 : volume;
  const Icon = level === 0 ? VolumeX : level < 0.5 ? Volume1 : Volume2;
  return (
    <span className={cn('group/volume flex items-center', className)}>
      <PlayerButton label={level === 0 ? 'Sound on' : 'Sound off'} onClick={() => { if (level === 0 && volume === 0) onVolume(1); onMuted(level !== 0); }}><Icon className="h-[18px] w-[18px]" aria-hidden /></PlayerButton>
      <input type="range" aria-label="Volume" min={0} max={1} step={0.05} value={level}
        onChange={(e) => { const next = Number(e.target.value); onVolume(next); onMuted(next === 0); }}
        className="cn-scrub hidden w-0 opacity-0 transition-[width,opacity] duration-150 group-focus-within/volume:mr-1 group-focus-within/volume:w-16 group-focus-within/volume:opacity-100 group-hover/volume:mr-1 group-hover/volume:w-16 group-hover/volume:opacity-100 @min-[20rem]:block pointer-coarse:hidden"
        style={{ ['--fill' as string]: `${level * 100}%` }} />
    </span>
  );
}

type Props = Omit<React.VideoHTMLAttributes<HTMLVideoElement>, 'controls'>;

/**
 * The app's video player: a <video> with our own controls, the same on every page. `className` and `style` shape the
 * box around it; every other prop and the ref go to the <video>. The controls hide while the clip plays and the
 * pointer rests. Keys, when the player has focus: Space or K, arrows, M, F.
 */
export const VideoPlayer = React.forwardRef<HTMLVideoElement, Props>(function VideoPlayer(
  { className, style, children, 'aria-label': ariaLabel, ...props }, forwarded,
) {
  const box = React.useRef<HTMLDivElement>(null);
  const video = React.useRef<HTMLVideoElement>(null);
  React.useImperativeHandle(forwarded, () => video.current!, []);
  const [state, setState] = React.useState({ paused: true, started: false, waiting: false, time: 0, duration: 0, buffered: 0, volume: 1, muted: false, speed: 1 });
  const [awake, setAwake] = React.useState(true);
  const [full, setFull] = React.useState(false);
  const [tracks, setTracks] = React.useState<'none' | 'off' | 'on'>('none');
  const [hover, setHover] = React.useState<{ x: number; time: number } | null>(null);
  const idle = React.useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const wasAwake = React.useRef(true);

  const wake = React.useCallback(() => {
    setAwake(true);
    clearTimeout(idle.current);
    idle.current = setTimeout(() => setAwake(false), 2500);
  }, []);
  React.useEffect(() => () => clearTimeout(idle.current), []);

  React.useEffect(() => {
    const element = video.current;
    if (!element) return;
    const read = () => {
      let buffered = 0;
      for (let i = 0; i < element.buffered.length; i += 1) if (element.buffered.start(i) <= element.currentTime + 0.1) buffered = Math.max(buffered, element.buffered.end(i));
      setState((s) => ({
        paused: element.paused, started: s.started || !element.paused || element.currentTime > 0, waiting: !element.paused && element.readyState < 3,
        time: element.currentTime, duration: Number.isFinite(element.duration) ? element.duration : 0, buffered,
        volume: element.volume, muted: element.muted, speed: element.playbackRate,
      }));
      setTracks((t) => (element.textTracks.length ? (element.textTracks[0]!.mode === 'showing' ? 'on' : 'off') : t === 'none' ? t : 'none'));
    };
    const events = ['play', 'playing', 'pause', 'waiting', 'timeupdate', 'durationchange', 'progress', 'volumechange', 'ratechange', 'seeking', 'seeked', 'ended', 'emptied', 'loadeddata'];
    for (const name of events) element.addEventListener(name, read);
    read();
    return () => { for (const name of events) element.removeEventListener(name, read); };
  }, []);
  React.useEffect(() => {
    const change = () => setFull(document.fullscreenElement === box.current);
    document.addEventListener('fullscreenchange', change);
    return () => document.removeEventListener('fullscreenchange', change);
  }, []);

  const toggle = () => {
    const element = video.current;
    if (!element) return;
    if (element.paused) void element.play().catch(() => undefined); else element.pause();
    wake();
  };
  const seek = (time: number) => {
    const element = video.current;
    if (!element || !state.duration) return;
    element.currentTime = Math.min(state.duration, Math.max(0, time));
    setState((s) => ({ ...s, time: element.currentTime }));
    wake();
  };
  const fullScreen = () => {
    const element = video.current as (HTMLVideoElement & { webkitEnterFullscreen?: () => void }) | null;
    if (document.fullscreenElement) void document.exitFullscreen();
    // An iPhone only lets the <video> itself fill the screen.
    else if (box.current?.requestFullscreen) void box.current.requestFullscreen().catch(() => undefined);
    else element?.webkitEnterFullscreen?.();
  };
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const element = video.current;
    if (!element) return;
    const onButton = (e.target as HTMLElement).tagName === 'BUTTON';
    const key = e.key.toLowerCase();
    if (key === 'k' || (key === ' ' && !onButton)) toggle();
    else if (key === 'arrowleft') seek(element.currentTime - 5);
    else if (key === 'arrowright') seek(element.currentTime + 5);
    else if (key === 'm') element.muted = !element.muted;
    else if (key === 'f') fullScreen();
    else return;
    e.preventDefault();
    e.stopPropagation();
  };

  const shown = awake || state.paused;
  const length = Math.max(0.01, state.duration);
  return (
    <div ref={box} role="group" aria-label={ariaLabel ?? 'Video player'} tabIndex={-1} style={full ? undefined : style} onKeyDown={onKeyDown}
      onPointerMove={(e) => { if (e.pointerType === 'mouse') wake(); }} onFocus={wake}
      onPointerLeave={(e) => { if (e.pointerType === 'mouse') setAwake(false); }}
      className={cn('@container relative isolate overflow-hidden bg-black text-white outline-hidden', className, !shown && 'cursor-none')}>
      <video ref={video} className="cn-composited block h-full w-full object-contain" onPointerDown={() => { wasAwake.current = shown; }}
        onClick={(e) => {
          // On a touch screen the first tap brings the controls back; with them showing it plays or pauses.
          if ((e.nativeEvent as PointerEvent).pointerType === 'touch' && !wasAwake.current) wake(); else toggle();
        }} onDoubleClick={fullScreen} controlsList="nodownload" onContextMenu={(e) => e.preventDefault()} {...props}>{children}</video>

      {state.waiting && <Loader2 className="cn-appear pointer-events-none absolute left-1/2 top-1/2 -ml-5 -mt-5 h-10 w-10 animate-spin drop-shadow" aria-label="Loading" />}
      {!state.started && (
        // The button goes away once pressed: the player takes the focus, so the keys work from then on.
        <button type="button" onClick={() => { box.current?.focus({ preventScroll: true }); toggle(); }} aria-label="Play" className="absolute left-1/2 top-1/2 flex h-14 w-14 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full bg-black/60 transition-transform hover:scale-105 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-white">
          <Play className="ml-0.5 h-6 w-6 fill-current" aria-hidden />
        </button>
      )}

      <div className={cn('absolute inset-x-0 bottom-0 bg-linear-to-t from-black/80 to-transparent px-2 pb-1 pt-8 transition-opacity duration-200 motion-reduce:transition-none', shown ? 'opacity-100' : 'pointer-events-none opacity-0 focus-within:pointer-events-auto focus-within:opacity-100')}>
        <div className="relative px-1" onPointerMove={(e) => {
          const rect = e.currentTarget.getBoundingClientRect();
          const x = Math.min(1, Math.max(0, (e.clientX - rect.left - 4) / Math.max(1, rect.width - 8)));
          if (state.duration) setHover({ x, time: x * state.duration });
        }} onPointerLeave={() => setHover(null)}>
          {hover && <span className="pointer-events-none absolute bottom-full -translate-x-1/2 rounded bg-black/80 px-1.5 py-0.5 text-xs tabular-nums" style={{ left: `clamp(1.25rem, ${hover.x * 100}%, calc(100% - 1.25rem))` }}>{playerTime(hover.time)}</span>}
          <input type="range" aria-label="Seek" min={0} max={length} step="any" value={Math.min(length, state.time)} aria-valuetext={`${playerTime(state.time)} of ${playerTime(state.duration)}`}
            onChange={(e) => seek(Number(e.target.value))} className="cn-scrub block w-full"
            style={{ ['--fill' as string]: `${(state.time / length) * 100}%`, ['--buffer' as string]: `${(state.buffered / length) * 100}%` }} />
        </div>
        <div className="flex items-center">
          <PlayerButton label={state.paused ? 'Play' : 'Pause'} onClick={toggle}>
            {state.paused ? <Play className="h-[18px] w-[18px] fill-current" aria-hidden /> : <Pause className="h-[18px] w-[18px] fill-current" aria-hidden />}
          </PlayerButton>
          <VolumeControl volume={state.volume} muted={state.muted} onVolume={(v) => { if (video.current) video.current.volume = v; }} onMuted={(m) => { if (video.current) video.current.muted = m; }} />
          <span className="truncate px-1 text-xs tabular-nums">{playerTime(state.time)}<span className="hidden text-white/70 @min-[12rem]:inline"> / {playerTime(state.duration)}</span></span>
          <span className="ml-auto" />
          {tracks !== 'none' && (
            <PlayerButton label="Captions" aria-pressed={tracks === 'on'} className={cn('hidden @min-[16rem]:inline-flex', tracks === 'on' && 'bg-white/20')} onClick={() => {
              const track = video.current?.textTracks[0];
              if (track) { track.mode = tracks === 'on' ? 'disabled' : 'showing'; setTracks(tracks === 'on' ? 'off' : 'on'); }
            }}><Captions className="h-[18px] w-[18px]" aria-hidden /></PlayerButton>
          )}
          <PlayerButton label="Speed" className="hidden px-1.5 @min-[14rem]:inline-flex" onClick={() => { if (video.current) video.current.playbackRate = nextSpeed(state.speed); }}>{state.speed}×</PlayerButton>
          <PlayerButton label={full ? 'Leave full screen' : 'Full screen'} onClick={fullScreen}>
            {full ? <Minimize className="h-[18px] w-[18px]" aria-hidden /> : <Maximize className="h-[18px] w-[18px]" aria-hidden />}
          </PlayerButton>
        </div>
      </div>
    </div>
  );
});
