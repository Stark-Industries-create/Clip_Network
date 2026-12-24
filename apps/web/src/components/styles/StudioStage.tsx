'use client';

import React, { useEffect, useRef, useState } from 'react';
import { GripHorizontal, Pause, Play } from 'lucide-react';
import { CAPTION_POSITION_LABELS, CAPTION_POSITIONS, type CaptionLook, type EditingStyleSpec } from '@/lib/editing-style';
import { usePrefersReducedMotion } from '@/components/home/HeroClip';
import { CaptionPreview } from './CaptionPreview';
import { PREVIEW_ASPECTS, STUDIO_CLIP, aspectRatio, colorFilter, fontStack, type PreviewAspect } from './studio-data';

type Position = CaptionLook['position'];
/** Where the middle of the caption block sits for each position, as a share of the frame height. */
const POSITION_AT: Record<Position, number> = { TOP: 0.17, MIDDLE: 0.6, BOTTOM: 0.8 };
const nearest = (at: number): Position => (at < 0.385 ? 'TOP' : at < 0.7 ? 'MIDDLE' : 'BOTTOM');

/** Tracks an element's size, for scaling the style's pixel sizes to the preview. */
function useSize<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setSize({ width: entry.contentRect.width, height: entry.contentRect.height });
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return [ref, size] as const;
}

/**
 * The studio's live preview: a sample clip in the chosen shape with the style's colour look, captions,
 * title card, name tag, progress bar and zoom punch-ins drawn over it as they change. The captions can be
 * dragged (or moved with the arrow keys) between the three positions the renderer supports.
 */
export function StudioStage({ spec, aspect, onAspect, onPosition, editable }: {
  spec: EditingStyleSpec;
  aspect: PreviewAspect;
  onAspect: (aspect: PreviewAspect) => void;
  onPosition: (position: Position) => void;
  editable: boolean;
}) {
  const reduced = usePrefersReducedMotion();
  const [playing, setPlaying] = useState(true);
  const live = playing && !reduced;
  const video = useRef<HTMLVideoElement>(null);
  const [frameRef, frame] = useSize<HTMLDivElement>();
  const [dragAt, setDragAt] = useState<number | null>(null);
  const [zoomed, setZoomed] = useState(false);
  const ratio = aspectRatio(aspect);
  const scale = Math.min(frame.width, frame.height) / 1080;
  const c = spec.captions;
  const templates = spec.templates;

  useEffect(() => {
    const el = video.current;
    if (!el) return;
    if (live) void el.play().catch(() => undefined);
    else el.pause();
  }, [live]);

  // A short punch-in every few seconds when the style zooms, so the strength can be judged.
  useEffect(() => {
    if (!live || spec.motion.punchIns === 0) { setZoomed(false); return; }
    let off: number | undefined;
    const timer = window.setInterval(() => {
      setZoomed(true);
      off = window.setTimeout(() => setZoomed(false), 1400);
    }, 4500);
    return () => { window.clearInterval(timer); window.clearTimeout(off); };
  }, [live, spec.motion.punchIns]);

  const at = dragAt ?? POSITION_AT[c.position];
  const pointerAt = (event: React.PointerEvent) => {
    const box = event.currentTarget.parentElement!.getBoundingClientRect();
    return Math.min(0.9, Math.max(0.1, (event.clientY - box.top) / box.height));
  };
  const step = (delta: number) => {
    const index = CAPTION_POSITIONS.indexOf(c.position) + delta;
    if (index >= 0 && index < CAPTION_POSITIONS.length) onPosition(CAPTION_POSITIONS[index]!);
  };

  const zoom = zoomed ? spec.motion.punchInZoomPct / 100 : 1;

  return (
    <div className="flex min-w-0 flex-col items-center gap-3">
      <div className="flex w-full flex-wrap items-center justify-between gap-2">
        <div role="radiogroup" aria-label="Clip shape" className="inline-flex rounded-lg border border-border bg-card p-0.5">
          {PREVIEW_ASPECTS.map((option) => (
            <button key={option.id} type="button" role="radio" aria-checked={aspect === option.id}
              title={`${option.label} clips: ${option.platforms.join(', ')}`}
              onClick={() => onAspect(option.id)}
              onKeyDown={(e) => {
                if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
                e.preventDefault();
                const i = PREVIEW_ASPECTS.findIndex((a) => a.id === aspect);
                const next = PREVIEW_ASPECTS[(i + (e.key === 'ArrowRight' ? 1 : PREVIEW_ASPECTS.length - 1)) % PREVIEW_ASPECTS.length]!;
                onAspect(next.id);
                (e.currentTarget.parentElement?.querySelector(`[data-aspect="${next.id}"]`) as HTMLElement | null)?.focus();
              }}
              tabIndex={aspect === option.id ? 0 : -1} data-aspect={option.id}
              className={`h-7 rounded-md px-2.5 text-xs font-medium tabular-nums transition-all duration-150 ease-out motion-reduce:transition-none focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring ${
                aspect === option.id ? 'bg-secondary text-foreground' : 'text-muted-foreground hover:text-foreground'}`}>
              {option.id}
            </button>
          ))}
        </div>
        <button type="button" onClick={() => setPlaying((p) => !p)} disabled={reduced}
          className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border bg-card px-3 text-xs font-medium transition-all duration-150 ease-out hover:bg-secondary disabled:opacity-50 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none"
          title={reduced ? 'Paused because your device asks for less motion' : undefined}>
          {live ? <Pause className="h-3.5 w-3.5" aria-hidden /> : <Play className="h-3.5 w-3.5" aria-hidden />}
          {live ? 'Pause' : 'Play'}
        </button>
      </div>

      <div
        ref={frameRef}
        className="relative overflow-hidden rounded-2xl border border-border bg-black shadow-lg transition-all duration-150 ease-out motion-reduce:transition-none"
        style={{ aspectRatio: `${ratio}`, width: `min(100%, calc(min(640px, 68vh) * ${ratio}))` }}
      >
        <p className="sr-only">
          Preview of the style in {aspect}. Captions {c.enabled ? `at the ${CAPTION_POSITION_LABELS[c.position].toLowerCase()}` : 'off'}.
        </p>
        <video
          ref={video}
          src={STUDIO_CLIP.video}
          poster={STUDIO_CLIP.poster}
          muted loop playsInline preload="metadata" aria-hidden
          className="absolute inset-0 h-full w-full object-cover transition-transform duration-500 ease-out motion-reduce:transition-none"
          style={{
            objectPosition: ratio < 1 ? '50% 50%' : '50% 34%', filter: colorFilter(spec.color),
            transform: `scale(${zoom})`, transformOrigin: '50% 40%',
          }}
        />
        {spec.color.profile === 'FILM' && <div aria-hidden className="absolute inset-0" style={{ boxShadow: 'inset 0 0 60px rgba(0,0,0,0.55)' }} />}

        {templates?.sequence && aspect === '9:16' && c.position === 'BOTTOM' && !templates.studio &&
          !templates.hookTitle && !templates.lowerThird && !templates.endCard && (
          <div aria-hidden className="pointer-events-none absolute inset-x-[7%] top-[13%] text-center font-bold leading-tight"
            style={{ color: c.highlightColor, fontSize: scale * 105, textShadow: '0 2px 6px #10131c' }}>
            {templates.sequence.trigger === 'QUESTION'
              ? <><span className="block text-white" style={{fontSize:scale*65}}>What</span><i className="font-serif">changed?</i></>
              : <span className="block rounded-lg bg-[#10131c] py-2">{templates.sequence.trigger === 'MEASURE' ? '42%' : 'STEP 01'}</span>}
          </div>
        )}
        {templates?.canvas && aspect === '9:16' && c.position === 'BOTTOM' && (
          <div aria-hidden className="pointer-events-none absolute inset-0 overflow-hidden">
            <div className="absolute left-[6.5%] top-[20.2%] h-[48%] w-[87%]" style={{ borderRadius: 46 * scale, boxShadow: `0 0 0 100vmax ${c.backgroundColor}` }} />
            <p className="absolute inset-x-[7%] bottom-[81%] text-center leading-none"
              style={{ color: c.textColor, fontFamily: fontStack(templates.canvas.font), fontSize: 84 * scale, textTransform: templates.canvas.uppercase ? 'uppercase' : 'none' }}>
              3 years of testing, <span style={{ color: c.highlightColor }}>one surprise</span>
            </p>
          </div>
        )}
        {templates?.progressBar && (
          <div aria-hidden className={`absolute inset-x-0 h-1 bg-white/20 ${templates.progressBar === 'TOP' ? 'top-0' : 'bottom-0'}`}>
            <div className="h-full" style={{
              background: c.highlightColor, width: live ? undefined : '40%',
              animation: live ? 'cn-stage-progress 12s linear infinite' : undefined,
            }} />
            <style>{'@keyframes cn-stage-progress { from { width: 0 } to { width: 100% } }'}</style>
          </div>
        )}

        {templates?.hookTitle && (
          <div aria-hidden className="absolute inset-x-[7%] top-[6%] flex justify-center">
            <p className="rounded-md bg-white px-[0.6em] py-[0.3em] text-center font-bold leading-tight text-black shadow-lg"
              style={{ fontFamily: fontStack(c.font), fontSize: Math.max(9, 46 * scale), borderBottom: `${Math.max(2, 6 * scale)}px solid ${c.highlightColor}` }}>
              3 years of testing, one surprise
            </p>
          </div>
        )}

        {templates?.lowerThird && (
          <div aria-hidden className="absolute left-[6%] top-[60%] flex items-stretch overflow-hidden rounded-sm shadow" style={{ fontSize: Math.max(8, 30 * scale) }}>
            <span className="w-[0.35em]" style={{ background: c.highlightColor }} />
            <span className="bg-black/80 px-[0.6em] py-[0.25em] font-semibold text-white" style={{ fontFamily: fontStack(c.font) }}>Your creator name</span>
          </div>
        )}

        {c.enabled && (
          <div
            role={editable ? 'slider' : undefined}
            tabIndex={editable ? 0 : undefined}
            aria-label={editable ? 'Caption position' : undefined}
            aria-orientation={editable ? 'vertical' : undefined}
            aria-valuemin={editable ? 0 : undefined}
            aria-valuemax={editable ? 2 : undefined}
            aria-valuenow={editable ? CAPTION_POSITIONS.indexOf(c.position) : undefined}
            aria-valuetext={editable ? CAPTION_POSITION_LABELS[c.position] : undefined}
            onKeyDown={editable ? (e) => {
              if (e.key === 'ArrowUp') { e.preventDefault(); step(-1); }
              if (e.key === 'ArrowDown') { e.preventDefault(); step(1); }
              if (e.key === 'Home') { e.preventDefault(); onPosition('TOP'); }
              if (e.key === 'End') { e.preventDefault(); onPosition('BOTTOM'); }
            } : undefined}
            onPointerDown={editable ? (e) => { e.currentTarget.setPointerCapture(e.pointerId); setDragAt(pointerAt(e)); } : undefined}
            onPointerMove={editable ? (e) => { if (dragAt !== null) setDragAt(pointerAt(e)); } : undefined}
            onPointerUp={editable ? (e) => { if (dragAt !== null) { onPosition(nearest(pointerAt(e))); setDragAt(null); } } : undefined}
            onPointerCancel={() => setDragAt(null)}
            className={`group absolute inset-x-[5%] -translate-y-1/2 rounded-md outline-offset-2 ${editable ? 'cursor-grab touch-none focus-visible:outline-2 focus-visible:outline-primary active:cursor-grabbing' : ''} ${
              dragAt === null ? 'transition-all duration-150 ease-out motion-reduce:transition-none' : ''}`}
            style={{ top: `${at * 100}%` }}
          >
            {editable && (
              <span aria-hidden className={`absolute -top-5 left-1/2 flex -translate-x-1/2 items-center gap-1 rounded-full bg-black/70 px-2 py-0.5 text-[11px] font-medium text-white transition-opacity duration-150 ease-out ${
                dragAt !== null ? 'opacity-100' : 'opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100'}`}>
                <GripHorizontal className="h-3 w-3" /> {CAPTION_POSITION_LABELS[dragAt !== null ? nearest(dragAt) : c.position]}
              </span>
            )}
            <CaptionPreview captions={c} scale={scale} playing={live} />
          </div>
        )}

        {/* Snap lines while dragging: the three places the renderer can put captions. */}
        {dragAt !== null && CAPTION_POSITIONS.map((position) => (
          <div key={position} aria-hidden className={`pointer-events-none absolute inset-x-0 border-t border-dashed ${nearest(dragAt) === position ? 'border-primary' : 'border-white/30'}`}
            style={{ top: `${POSITION_AT[position] * 100}%` }} />
        ))}
      </div>
      <p className="max-w-sm text-center text-xs text-muted-foreground">
        {editable && c.enabled ? 'Drag the captions to move them. ' : ''}New clips are made in this shape.
      </p>
    </div>
  );
}
