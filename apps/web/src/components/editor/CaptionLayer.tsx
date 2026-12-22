'use client';

import { useEffect, useRef, useState } from 'react';
import { useClock, type PlayClock } from '@/lib/play-clock';
import { API_BASE } from '@/lib/saas-types';

interface Word { startSec: number; endSec: number; text: string }
interface Cue { startSec: number; endSec: number; text: string; words?: Word[] }
/** A colour emoji sticker on the export's frame, as the export draws it. */
export interface Sticker { code: string; atSec: number; durationSec: number; x: number; y: number; sizePx: number }
type JassubInstance = InstanceType<typeof import('jassub').default>;

/** The export's frame (9:16 unless the clip has another shape): the captions file is laid out for it, and libass scales it to the preview. */
export interface FrameSize { width: number; height: number }
const VERTICAL_FRAME: FrameSize = { width: 1080, height: 1920 };
const RENDERER = '/caption-renderer';
const FONTS = '/caption-fonts';
/** The renderer's fonts (Debian fonts-dejavu-core, fonts-noto-core and fonts-noto-cjk, and deploy/caption-fonts), served as files beside the app. */
const FONT_FILES: Record<string, string[]> = {
  'dejavu sans': ['DejaVuSans.ttf', 'DejaVuSans-Bold.ttf'],
  'dejavu serif': ['DejaVuSerif.ttf', 'DejaVuSerif-Bold.ttf'],
  'dejavu sans mono': ['DejaVuSansMono.ttf', 'DejaVuSansMono-Bold.ttf'],
  'noto sans': ['NotoSans-Regular.ttf', 'NotoSans-Bold.ttf'],
  'noto serif': ['NotoSerif-Regular.ttf', 'NotoSerif-Bold.ttf'],
  'noto sans devanagari': ['NotoSansDevanagari-Regular.ttf', 'NotoSansDevanagari-Bold.ttf'],
  ...Object.fromEntries(['Bengali', 'Gurmukhi', 'Gujarati', 'Tamil', 'Telugu', 'Kannada', 'Malayalam', 'Sinhala', 'Thai']
    .map((script) => [`noto sans ${script.toLowerCase()}`, [`NotoSans${script}-Regular.ttf`, `NotoSans${script}-Bold.ttf`]])),
  anton: ['Anton-Regular.ttf'],
  caveat: ['Caveat.ttf'],
  'permanent marker': ['PermanentMarker-Regular.ttf'],
  'instrument serif': ['InstrumentSerif-Regular.ttf', 'InstrumentSerif-Italic.ttf'],
};

/** Font files for the families the captions file names (styles and `\\fn` overrides), in the weights it uses. */
function fontUrls(ass: string) {
  const families = new Set<string>(['dejavu sans']);
  for (const [, name] of ass.matchAll(/^Style:\s*[^,]*,([^,]+),/gm)) families.add(name!.trim().toLowerCase());
  for (const [, name] of ass.matchAll(/\\fn([^\\}]+)/g)) families.add(name!.trim().toLowerCase());
  // Devanagari glyphs are only needed when the captions have them.
  if (!/[\u0900-\u097F]/.test(ass)) families.delete('noto sans devanagari');
  const files = [...families].flatMap((family) => FONT_FILES[family] ?? []);
  // One file (19 MB) holds Chinese, Japanese and Korean, so only the weight in use is fetched.
  if ([...families].some((family) => family.startsWith('noto sans cjk'))) {
    files.push(/^Style:(?:[^,]*,){7}-1,/m.test(ass) ? 'NotoSansCJK-Bold.ttc' : 'NotoSansCJK-Regular.ttc');
  }
  return files.map((file) => `${FONTS}/${file}`);
}

function canRunRenderer() {
  return typeof WebAssembly === 'object' && typeof Worker === 'function' && typeof OffscreenCanvas === 'function' &&
    'transferControlToOffscreen' in HTMLCanvasElement.prototype;
}

type TrackMode = 'loading' | 'libass' | 'plain';

/**
 * One ASS file drawn by libass (JASSUB, WebAssembly) on its own canvas inside `holder`, following the clock. A new
 * file goes to the running renderer, so the captions stay on screen while a look is being changed.
 * 'plain' means libass could not run here (no WebAssembly, workers or OffscreenCanvas, or it failed to start).
 */
function useLibassTrack(ass: string | null, clock: PlayClock, layerTime: (t: number) => number, frame: FrameSize) {
  const holder = useRef<HTMLDivElement>(null);
  const renderer = useRef<JassubInstance | null>(null);
  const fonts = useRef(new Set<string>());
  const [mode, setMode] = useState<TrackMode>('loading');
  const [fontsMissing, setFontsMissing] = useState(false);
  const wanted = useRef(ass);
  wanted.current = ass;
  const toLayer = useRef(layerTime);
  toLayer.current = layerTime;
  const size = useRef(frame);
  size.current = frame;
  const has = !!ass?.trim();

  const render = useRef((repaint = false) => {
    void renderer.current?.manualRender({ mediaTime: toLayer.current(clock.get()), width: size.current.width, height: size.current.height, expectedDisplayTime: 0 }, repaint)
      .catch(() => undefined);
  });

  useEffect(() => {
    const element = holder.current;
    const first = wanted.current;
    if (!element || !has || !first) return;
    if (!canRunRenderer()) { setMode('plain'); return; }
    let cancelled = false;
    // A canvas hands its drawing to the worker once, so each renderer gets a fresh one.
    const canvas = document.createElement('canvas');
    canvas.className = 'absolute inset-0 h-full w-full';
    element.appendChild(canvas);
    let instance: JassubInstance | null = null;
    void (async () => {
      try {
        const urls = fontUrls(first);
        const probe = await fetch(urls[0]!, { method: 'HEAD' }).catch(() => null);
        if (!cancelled) setFontsMissing(!probe?.ok);
        const { default: JASSUB } = await import('jassub');
        if (cancelled) return;
        fonts.current = new Set(probe?.ok ? urls : []);
        instance = new JASSUB({
          canvas, subContent: first,
          wasmUrl: `${RENDERER}/jassub-worker.wasm`, wasmWorkerUrl: `${location.origin}${RENDERER}/jassub-worker.js`,
          modernWasmUrl: `${RENDERER}/jassub-worker-modern.wasm`, modernWasmWorkerUrl: `${location.origin}${RENDERER}/jassub-worker-modern.js`,
          fonts: probe?.ok ? urls : [],
          // Without the server's fonts, libass falls back to the renderer's bundled font.
          ...(probe?.ok ? { availableFonts: { 'dejavu sans': `${FONTS}/DejaVuSans.ttf` }, defaultFont: 'dejavu sans' } : {}),
          // Never ask for the viewer's own fonts: the export only has the server's.
          queryFonts: false,
        });
        await Promise.race([
          instance.ready,
          new Promise((_, reject) => setTimeout(() => reject(new Error('Caption renderer timed out')), 30_000)),
        ]);
        if (cancelled) return;
        // The captions may have changed while it started.
        if (wanted.current && wanted.current !== first) await instance.renderer.setTrack(wanted.current);
        if (cancelled) return;
        renderer.current = instance;
        setMode('libass');
        render.current(true);
      } catch (error) {
        console.warn('Caption renderer unavailable; showing approximate captions', error);
        if (!cancelled) setMode('plain');
      }
    })();
    return () => {
      cancelled = true;
      renderer.current = null;
      setMode('loading');
      void instance?.destroy().catch(() => undefined);
      canvas.remove();
    };
  }, [has]);

  useEffect(() => {
    const instance = renderer.current;
    if (mode !== 'libass' || !instance || !ass) return;
    let cancelled = false;
    void (async () => {
      const missing = fontUrls(ass).filter((url) => !fonts.current.has(url));
      if (missing.length) {
        for (const url of missing) fonts.current.add(url);
        await instance.renderer.addFonts(missing);
      }
      if (cancelled) return;
      await instance.renderer.setTrack(ass);
      if (!cancelled) render.current(true);
    })().catch((error: unknown) => console.warn('Could not update the captions', error));
    return () => { cancelled = true; };
  }, [ass, mode]);

  useEffect(() => {
    if (mode !== 'libass') return;
    render.current(true);
    return clock.subscribe(() => render.current());
  }, [mode, clock, frame.width, frame.height]);

  return { holder, mode, fontsMissing };
}

export interface ProgressBar { position: 'TOP' | 'BOTTOM'; color: string; durationSec: number }

/** Bar height in pixels of the export's frame, as in the render (the same on every shape). */
const PROGRESS_BAR_PX = 12;

/** The parts drawn by the page itself: listens to every tick, so it is only there when there is something to move. */
function Moving({ clock, layerTime, stickers, progressBar, frame }: {
  clock: PlayClock; layerTime: (t: number) => number; stickers: readonly Sticker[]; progressBar: ProgressBar | null; frame: FrameSize;
}) {
  const time = useClock(clock, layerTime);
  return (
    <>
      {/* Stickers sit above both and slide up 40 px over their first 0.15 s, as in the export's overlay. */}
      {stickers.filter((s) => time >= s.atSec && time <= s.atSec + s.durationSec).map((s) => (
        // eslint-disable-next-line @next/next/no-img-element -- a small fixed image from our own API
        <img key={`${s.code}-${s.atSec}`} src={`${API_BASE}/api/v1/editor/stickers/${s.code}.png`} alt=""
          className="absolute"
          style={{
            left: `${(s.x / frame.width) * 100}%`,
            top: `${((s.y + 40 * Math.max(0, 1 - (time - s.atSec) / 0.15)) / frame.height) * 100}%`,
            width: `${(s.sizePx / frame.width) * 100}%`,
            height: `${(s.sizePx / frame.height) * 100}%`,
          }} />
      ))}
      {/* The progress bar slides in from the left over the whole clip, on top of everything, at 95 % opacity. */}
      {progressBar && (
        <div className="absolute inset-x-0 opacity-95"
          style={{
            [progressBar.position === 'TOP' ? 'top' : 'bottom']: 0,
            height: `${(PROGRESS_BAR_PX / frame.height) * 100}%`,
            backgroundColor: progressBar.color,
            transform: `translateX(${(Math.min(1, time / Math.max(0.1, progressBar.durationSec)) - 1) * 100}%)`,
          }} />
      )}
    </>
  );
}

/**
 * Everything the export draws over the picture, in the export's order, on the clock: the captions and
 * the template graphics (each an ASS file drawn by libass, as FFmpeg does), the emoji stickers and the progress
 * bar. Without WebAssembly or workers the captions become a plain line of the spoken words, labelled as an
 * approximation, and the template graphics are left out.
 */
export function CaptionLayer({ ass, overlayAss = null, clock, layerTime, cues, stickers = [], progressBar = null, frame = VERTICAL_FRAME }: {
  ass: string; overlayAss?: string | null; clock: PlayClock;
  /** Clip time to the export's (finished) timeline, which the captions and graphics are timed on. */
  layerTime: (t: number) => number;
  /** The clip's own words, for the plain captions. */
  cues: readonly Cue[];
  stickers?: readonly Sticker[]; progressBar?: ProgressBar | null;
  /** The export's frame in pixels; the layer fills a box of the same shape. */
  frame?: FrameSize;
}) {
  const captions = useLibassTrack(ass, clock, layerTime, frame);
  const overlay = useLibassTrack(overlayAss, clock, layerTime, frame);
  const { mode } = captions;
  return (
    <div className="pointer-events-none absolute inset-0" aria-hidden={mode === 'libass'}>
      <div ref={captions.holder} className="absolute inset-0">{mode === 'plain' && <PlainCaption cues={cues} clock={clock} />}</div>
      {/* Template graphics (hook title, lower third, end card) are drawn after the captions in the export. */}
      <div ref={overlay.holder} className="absolute inset-0" />
      {(stickers.length > 0 || progressBar) && <Moving clock={clock} layerTime={layerTime} stickers={stickers} progressBar={progressBar} frame={frame} />}
      {(mode === 'plain' || captions.fontsMissing) && (
        <span className="absolute left-2 top-2 rounded bg-black/60 px-1.5 py-0.5 text-[11px] font-medium text-white">Captions are close, not exact</span>
      )}
    </div>
  );
}

function PlainCaption({ cues, clock }: { cues: readonly Cue[]; clock: PlayClock }) {
  const cueIndex = useClock(clock, (t) => cues.findIndex((c) => t >= c.startSec && t < c.endSec));
  const cue = cues[cueIndex];
  const words = cue?.words?.length ? cue.words : cue ? [cue] : [];
  const active = useClock(clock, (t) => words.findIndex((w) => t >= w.startSec && t < w.endSec));
  if (!cue) return null;
  return (
    <p className="absolute inset-x-[6%] bottom-[22%] text-center text-lg font-extrabold leading-tight text-white [text-shadow:0_0_4px_#000,0_2px_2px_#000]">
      {words.map((w, i) => <span key={i} className={i === active ? 'text-yellow-300' : undefined}>{w.text} </span>)}
    </p>
  );
}
