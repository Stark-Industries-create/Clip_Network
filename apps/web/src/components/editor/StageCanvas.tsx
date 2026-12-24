'use client';

import { useEffect, useRef, type RefObject } from 'react';
import { createGrader, type Grader } from '@/lib/grader';
import type { PlayClock } from '@/lib/play-clock';
import { stagePlan, type PreviewScene, type Rect, type Size } from '@/lib/stage-scene';

/** What to draw at a moment of the clip. Read on every frame, so changing it never restarts the drawing. */
export interface StageView {
  scene: PreviewScene;
  /** The speaker close-up's centre (0-1) at clip time `t`, or null. */
  closeUp: (t: number) => number | null;
  /** The two people stacked at clip time `t` instead of the wide shot, or null. */
  pair?: (t: number) => [number, number] | null;
  /** The style's zoom at clip time `t`, and the height (0-1) it is anchored at. */
  zoom: (t: number) => { scale: number; originY: number };
  vignetteAngle: number | null;
  /** On a canvas: how much smaller the whole picture is drawn, and its top left corner as shares of the frame. */
  place?: { scale: number; x: number; y: number } | null;
}

const BLUR_SHIFTS = [[0, 0], [-5, 0], [5, 0], [0, -5], [0, 5], [-4, -4], [4, 4], [-4, 4], [4, -4]] as const;
const BACKDROP_DIM = 'rgba(0,0,0,0.13)';

/**
 * The playing picture, drawn like the export onto one canvas: the recording placed in the frame (crop, close-ups,
 * split, blurred bands), the style's colour, its zooms and its vignette. The <video> only decodes and plays the
 * sound; it stays invisible. Drawing it all in one place keeps the crop on the same frame as the picture (a crop
 * moved with CSS could land a frame early or late), and does not depend on the browser stacking a video and a
 * canvas on the graphics card, which could leave the picture black with only the captions showing.
 */
export function StageCanvas({ video, clock, offset, frame, view, colour, onSlow }: {
  video: RefObject<HTMLVideoElement | null>; clock: PlayClock;
  /** The clip's start in the video's own time. */
  offset: number;
  /** The export's frame in pixels. */
  frame: Size;
  /** Null until the server has said how the export frames the clip; nothing is drawn before. */
  view: StageView | null;
  /** Where to get the style's colour table; null draws the recording's own colours. */
  colour: { clipId: string; token: string | null; color: unknown } | null;
  /** True while the picture is behind (loading or seeking), to show that something is happening. */
  onSlow?: (slow: boolean) => void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const grader = useRef<Grader | null>(null);
  /** The colour layer gave black frames here: the recording's own colours are used for the rest of the visit. */
  const plain = useRef(false);
  const now = useRef({ view, offset, onSlow });
  now.current = { view, offset, onSlow };

  const colorJson = colour ? JSON.stringify(colour.color ?? null) : null;
  const clipId = colour?.clipId;
  const token = colour?.token;
  useEffect(() => {
    if (colorJson === null || !clipId || !token) { grader.current?.clear(); return; }
    const controller = new AbortController();
    grader.current ??= createGrader();
    // The old colours stay on until the new table is in, so trying looks never flashes.
    void grader.current?.load(clipId, JSON.parse(colorJson) as unknown, controller.signal);
    return () => controller.abort();
  }, [clipId, token, colorJson]);
  useEffect(() => () => { grader.current?.destroy(); grader.current = null; }, []);

  useEffect(() => {
    const element = canvas.current;
    const context = element?.getContext('2d');
    if (!element || !context) return;
    const small = document.createElement('canvas');
    const smallContext = small.getContext('2d')!;
    small.width = 27;
    small.height = Math.max(8, Math.round((27 * frame.height) / frame.width));
    const soft = document.createElement('canvas');
    const softContext = soft.getContext('2d')!;
    soft.width = small.width * 5;
    soft.height = small.height * 5;
    let id = 0;
    let drawn = '';
    let drawnView: StageView | null = null;
    let slowSince: number | null = null;
    let slow = false;

    const middle = document.createElement('canvas');
    const middleContext = middle.getContext('2d')!;
    middle.width = small.width * 2;
    middle.height = small.height * 2;
    const backdrop = (picture: CanvasImageSource, source: Size, area: Rect) => {
      // Tiny, then enlarged step by step with smoothing: a soft blur that costs almost nothing.
      const scale = Math.max(small.width / source.width, small.height / source.height);
      smallContext.drawImage(picture, (small.width - source.width * scale) / 2, (small.height - source.height * scale) / 2, source.width * scale, source.height * scale);
      middleContext.imageSmoothingQuality = 'high';
      middleContext.drawImage(small, 0, 0, middle.width, middle.height);
      // Averaging copies shifted by a pixel or so rounds off the squares that enlarging leaves.
      softContext.imageSmoothingQuality = 'high';
      BLUR_SHIFTS.forEach(([x, y], i) => {
        softContext.globalAlpha = 1 / (i + 1);
        softContext.drawImage(middle, x, y, soft.width, soft.height);
      });
      softContext.globalAlpha = 1;
      const shown = Math.min(soft.height, (soft.width * area.height) / area.width);
      context.drawImage(soft, 0, (soft.height - shown) / 2, soft.width, shown, area.x, area.y, area.width, area.height);
      context.fillStyle = BACKDROP_DIM;
      context.fillRect(area.x, area.y, area.width, area.height);
    };

    // Some graphics drivers hand over black frames while the sound plays on. Looked at once a second: if the picture
    // is fully black for three looks although the clip plays, the colour layer goes first, then the video is loaded again.
    const probe = document.createElement('canvas');
    probe.width = 16;
    probe.height = 9;
    const probeContext = probe.getContext('2d', { willReadFrequently: true })!;
    let looked = 0;
    let black = 0;
    let reloads = 0;
    const isBlack = (picture: CanvasImageSource, source: Size) => {
      try {
        probeContext.drawImage(picture, 0, 0, source.width, source.height, 0, 0, 16, 9);
        return probeContext.getImageData(0, 0, 16, 9).data.every((value, i) => i % 4 === 3 || value < 4);
      } catch { return false; /* Storage without CORS: the picture cannot be looked at. */ }
    };
    const watch = (player: HTMLVideoElement, picture: CanvasImageSource, source: Size, graded: boolean) => {
      if (player.paused || player.seeking || performance.now() - looked < 1000) return;
      looked = performance.now();
      black = isBlack(picture, source) ? black + 1 : 0;
      if (black < 3) return;
      black = 0;
      if (graded && !isBlack(player, source)) { plain.current = true; return; }
      if (reloads >= 1) return;
      reloads += 1;
      const at = player.currentTime;
      player.addEventListener('loadedmetadata', () => { player.currentTime = at; void player.play().catch(() => undefined); }, { once: true });
      player.load();
    };

    const draw = () => {
      id = requestAnimationFrame(draw);
      const player = video.current;
      const { view: current, offset: start, onSlow: tellSlow } = now.current;
      const late = !player || player.readyState < 2 || player.seeking || !current;
      if (late) slowSince ??= performance.now(); else slowSince = null;
      const isSlow = slowSince !== null && performance.now() - slowSince > 400;
      if (isSlow !== slow) { slow = isSlow; tellSlow?.(slow); }
      // Mid-seek there may be no frame to draw: the last one stays on screen.
      if (!player || !current || player.readyState < 2 || !player.videoWidth) return;
      const ratio = Math.min(2, window.devicePixelRatio || 1);
      const width = Math.min(frame.width, Math.round(element.clientWidth * ratio));
      if (width < 2) return;
      const height = Math.round((width * frame.height) / frame.width);
      const t = player.currentTime - start;
      const key = `${player.currentTime}|${player.seeking}|${width}|${grader.current?.version ?? 0}`;
      if (key === drawn && drawnView === current) return;
      if (element.width !== width || element.height !== height) { element.width = width; element.height = height; }
      drawn = key;
      drawnView = current;

      const source = { width: player.videoWidth, height: player.videoHeight };
      const graded = plain.current ? null : grader.current?.draw(player) ?? null;
      const picture = graded ?? player;
      watch(player, picture, source, !!graded);
      const plan = stagePlan(current.scene, current.closeUp(t), source, frame, current.pair?.(t));
      const zoom = current.zoom(t);
      const unit = width / frame.width;
      context.setTransform(1, 0, 0, 1, 0, 0);
      context.fillStyle = '#000';
      context.fillRect(0, 0, width, height);
      const place = current.place ?? { scale: 1, x: 0, y: 0 };
      const size = unit * zoom.scale * place.scale;
      context.setTransform(size, 0, 0, size, place.x * width + place.scale * (width / 2) * (1 - zoom.scale),
        place.y * height + place.scale * height * zoom.originY * (1 - zoom.scale));
      context.imageSmoothingQuality = 'high';
      if (plan.backdrop) backdrop(picture, source, plan.backdrop);
      plan.pieces.forEach((piece, index) => {
        if (index === 1 && plan.border) { context.fillStyle = '#fff'; context.fillRect(plan.border.x, plan.border.y, plan.border.width, plan.border.height); }
        const { src, dst } = piece;
        context.drawImage(picture, src.x, src.y, src.width, src.height, dst.x, dst.y, dst.width, dst.height);
      });
      if (plan.seam) { context.fillStyle = 'rgba(0,0,0,0.85)'; context.fillRect(plan.seam.x, plan.seam.y, plan.seam.width, plan.seam.height); }
      if (current.vignetteAngle) {
        // FFmpeg's vignette: each pixel times cos(angle * d)^4, d from the centre (0) to a corner (1).
        const gradient = context.createRadialGradient(frame.width / 2, frame.height / 2, 0, frame.width / 2, frame.height / 2, Math.hypot(frame.width, frame.height) / 2);
        for (let i = 0; i <= 10; i += 1) gradient.addColorStop(i / 10, `rgba(0,0,0,${(1 - Math.cos((current.vignetteAngle * i) / 10) ** 4).toFixed(4)})`);
        context.fillStyle = gradient;
        context.fillRect(0, 0, frame.width, frame.height);
      }
    };
    draw();
    return () => cancelAnimationFrame(id);
  }, [video, clock, frame.width, frame.height]);

  return <canvas ref={canvas} data-stage className="cn-composited pointer-events-none absolute inset-0 h-full w-full" aria-hidden />;
}
