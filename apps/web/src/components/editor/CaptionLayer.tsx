'use client';

import { useEffect, useRef, useState } from 'react';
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
/** The renderer's fonts (Debian fonts-dejavu-core and fonts-noto-core, and deploy/caption-fonts), served as files beside the app. */
const FONT_FILES: Record<string, string[]> = {
  'dejavu sans': ['DejaVuSans.ttf', 'DejaVuSans-Bold.ttf'],
  'dejavu serif': ['DejaVuSerif.ttf', 'DejaVuSerif-Bold.ttf'],
  'dejavu sans mono': ['DejaVuSansMono.ttf', 'DejaVuSansMono-Bold.ttf'],
  'noto sans': ['NotoSans-Regular.ttf', 'NotoSans-Bold.ttf'],
  'noto serif': ['NotoSerif-Regular.ttf', 'NotoSerif-Bold.ttf'],
  'noto sans devanagari': ['NotoSansDevanagari-Regular.ttf', 'NotoSansDevanagari-Bold.ttf'],
  anton: ['Anton-Regular.ttf'],
  caveat: ['Caveat.ttf'],
  'permanent marker': ['PermanentMarker-Regular.ttf'],
  'instrument serif': ['InstrumentSerif-Regular.ttf', 'InstrumentSerif-Italic.ttf'],
};

/** Font files for the families the captions file names (styles and `\fn` overrides), regular and bold. */
function fontUrls(ass: string) {
  const families = new Set<string>(['dejavu sans']);
  for (const [, name] of ass.matchAll(/^Style:\s*[^,]*,([^,]+),/gm)) families.add(name!.trim().toLowerCase());
  for (const [, name] of ass.matchAll(/\\fn([^\\}]+)/g)) families.add(name!.trim().toLowerCase());
  // Devanagari glyphs are only needed when the captions have them.
  if (!/[ऀ-ॿ]/.test(ass)) families.delete('noto sans devanagari');
  return [...families].flatMap((family) => FONT_FILES[family] ?? []).map((file) => `${FONTS}/${file}`);
}

function canRunRenderer() {
  return typeof WebAssembly === 'object' && typeof Worker === 'function' && typeof OffscreenCanvas === 'function' &&
    'transferControlToOffscreen' in HTMLCanvasElement.prototype;
}

type TrackMode = 'loading' | 'libass' | 'plain';

/**
 * One ASS file drawn by libass (JASSUB, WebAssembly) on its own canvas inside `holder`, at clip time `time`.
 * 'plain' means libass could not run here (no WebAssembly, workers or OffscreenCanvas, or it failed to start).
 */
function useLibassTrack(ass: string | null, time: number, frame: FrameSize) {
  const holder = useRef<HTMLDivElement>(null);
  const renderer = useRef<JassubInstance | null>(null);
  const [mode, setMode] = useState<TrackMode>('loading');
  const [fontsMissing, setFontsMissing] = useState(false);

  useEffect(() => {
    const element = holder.current;
    if (!element || !ass?.trim()) return;
    if (!canRunRenderer()) { setMode('plain'); return; }
    let cancelled = false;
    // A canvas hands its drawing to the worker once, so each renderer gets a fresh one.
    const canvas = document.createElement('canvas');
    canvas.className = 'absolute inset-0 h-full w-full';
    element.appendChild(canvas);
    let instance: JassubInstance | null = null;
    void (async () => {
      try {
        const fonts = fontUrls(ass);
        const probe = await fetch(fonts[0]!, { method: 'HEAD' }).catch(() => null);
        if (!cancelled) setFontsMissing(!probe?.ok);
        const { default: JASSUB } = await import('jassub');
        if (cancelled) return;
        instance = new JASSUB({
          canvas, subContent: ass,
          wasmUrl: `${RENDERER}/jassub-worker.wasm`, wasmWorkerUrl: `${location.origin}${RENDERER}/jassub-worker.js`,
          modernWasmUrl: `${RENDERER}/jassub-worker-modern.wasm`, modernWasmWorkerUrl: `${location.origin}${RENDERER}/jassub-worker-modern.js`,
          fonts: probe?.ok ? fonts : [],
          // Without the server's fonts, libass falls back to the renderer's bundled font.
          ...(probe?.ok ? { availableFonts: { 'dejavu sans': `${FONTS}/DejaVuSans.ttf` }, defaultFont: 'dejavu sans' } : {}),
          // Never ask for the viewer's own fonts: the export only has the server's.
          queryFonts: false,
        });
        await Promise.race([
          instance.ready,
          new Promise((_, reject) => setTimeout(() => reject(new Error('Caption renderer timed out')), 20_000)),
        ]);
        if (cancelled) return;
        renderer.current = instance;
        setMode('libass');
      } catch (error) {
        console.warn('Caption renderer unavailable; showing approximate captions', error);
        if (!cancelled) setMode('plain');
      }
    })();
    return () => {
      cancelled = true;
      renderer.current = null;
      void instance?.destroy().catch(() => undefined);
      canvas.remove();
    };
  }, [ass]);

  useEffect(() => {
    if (mode !== 'libass') return;
    void renderer.current?.manualRender({ mediaTime: time, width: frame.width, height: frame.height, expectedDisplayTime: 0 })
      .catch(() => undefined);
  }, [time, mode, frame.width, frame.height]);

  return { holder, mode, fontsMissing };
}

export interface ProgressBar { position: 'TOP' | 'BOTTOM'; color: string; durationSec: number }

/** Bar height in pixels of the export's frame, as in the render (the same on every shape). */
const PROGRESS_BAR_PX = 12;

/**
 * Everything the export draws over the picture, in the export's order, at clip time `time`: the captions and
 * the template graphics (each an ASS file drawn by libass, as FFmpeg does), the emoji stickers and the progress
 * bar. Without WebAssembly or workers the captions become a plain line of the spoken words, labelled as an
 * approximation, and the template graphics are left out.
 */
export function CaptionLayer({ ass, overlayAss = null, exact, time, cueTime = time, cues, stickers = [], progressBar = null, frame = VERTICAL_FRAME }: {
  /** `time` is on the export's (finished) timeline; `cueTime` on the timeline of `cues`, the clip's own words. */
  ass: string; overlayAss?: string | null; exact: boolean; time: number; cueTime?: number; cues: readonly Cue[];
  stickers?: readonly Sticker[]; progressBar?: ProgressBar | null;
  /** The export's frame in pixels; the layer fills a box of the same shape. */
  frame?: FrameSize;
}) {
  const captions = useLibassTrack(ass, time, frame);
  const overlay = useLibassTrack(overlayAss, time, frame);
  const FRAME = frame;
  const mode = captions.mode;
  const cue = mode === 'plain' ? cues.find((c) => cueTime >= c.startSec && cueTime < c.endSec) : undefined;
  const label = mode === 'plain' ? 'Approximate preview'
    : mode === 'libass' && captions.fontsMissing ? 'Approximate preview: some caption fonts did not load'
      : mode === 'libass' && !exact ? 'Captions may look slightly different in the finished clip' : null;
  return (
    <div className="pointer-events-none absolute inset-0" aria-hidden={mode === 'libass'}>
      <div ref={captions.holder} className="absolute inset-0">
        {cue && (
          <p className="absolute inset-x-[6%] bottom-[22%] text-center text-lg font-extrabold leading-tight text-white [text-shadow:0_0_4px_#000,0_2px_2px_#000]">
            {(cue.words?.length ? cue.words : [{ ...cue }]).map((w, i) => (
              <span key={i} className={cueTime >= w.startSec && cueTime < w.endSec ? 'text-yellow-300' : undefined}>{w.text} </span>
            ))}
          </p>
        )}
      </div>
      {/* Template graphics (hook title, lower third, end card) are drawn after the captions in the export. */}
      <div ref={overlay.holder} className="absolute inset-0" />
      {/* Stickers sit above both and slide up 40 px over their first 0.15 s, as in the export's overlay. */}
      {stickers.filter((s) => time >= s.atSec && time <= s.atSec + s.durationSec).map((s) => (
        // eslint-disable-next-line @next/next/no-img-element -- a small fixed image from our own API
        <img key={`${s.code}-${s.atSec}`} src={`${API_BASE}/api/v1/editor/stickers/${s.code}.png`} alt=""
          className="absolute"
          style={{
            left: `${(s.x / FRAME.width) * 100}%`,
            top: `${((s.y + 40 * Math.max(0, 1 - (time - s.atSec) / 0.15)) / FRAME.height) * 100}%`,
            width: `${(s.sizePx / FRAME.width) * 100}%`,
            height: `${(s.sizePx / FRAME.height) * 100}%`,
          }} />
      ))}
      {/* The progress bar slides in from the left over the whole clip, on top of everything, at 95 % opacity. */}
      {progressBar && (
        <div className="absolute inset-x-0 opacity-95"
          style={{
            [progressBar.position === 'TOP' ? 'top' : 'bottom']: 0,
            height: `${(PROGRESS_BAR_PX / FRAME.height) * 100}%`,
            backgroundColor: progressBar.color,
            transform: `translateX(${(Math.min(1, time / Math.max(0.1, progressBar.durationSec)) - 1) * 100}%)`,
          }} />
      )}
      {label && <span className="absolute left-2 top-2 rounded bg-black/60 px-1.5 py-0.5 text-[11px] font-medium text-white">{label}</span>}
    </div>
  );
}
