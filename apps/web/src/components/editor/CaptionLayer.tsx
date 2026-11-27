'use client';

import { useEffect, useRef, useState } from 'react';
import { API_BASE } from '@/lib/saas-types';

interface Word { startSec: number; endSec: number; text: string }
interface Cue { startSec: number; endSec: number; text: string; words?: Word[] }
/** A colour emoji sticker on the 1080x1920 frame, as the export draws it. */
export interface Sticker { code: string; atSec: number; durationSec: number; x: number; y: number; sizePx: number }
type JassubInstance = InstanceType<typeof import('jassub').default>;

/** The export's frame: the captions file is laid out for it, and libass scales it to the preview. */
const FRAME = { width: 1080, height: 1920 };
const RENDERER = '/caption-renderer';
const FONTS = '/caption-fonts';
/** The renderer's fonts (Debian fonts-dejavu-core and fonts-noto-core), served as files beside the app. */
const FONT_FILES: Record<string, string[]> = {
  'dejavu sans': ['DejaVuSans.ttf', 'DejaVuSans-Bold.ttf'],
  'dejavu serif': ['DejaVuSerif.ttf', 'DejaVuSerif-Bold.ttf'],
  'dejavu sans mono': ['DejaVuSansMono.ttf', 'DejaVuSansMono-Bold.ttf'],
  'noto sans': ['NotoSans-Regular.ttf', 'NotoSans-Bold.ttf'],
  'noto serif': ['NotoSerif-Regular.ttf', 'NotoSerif-Bold.ttf'],
  'noto sans devanagari': ['NotoSansDevanagari-Regular.ttf', 'NotoSansDevanagari-Bold.ttf'],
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

/**
 * The clip's captions over the 9:16 preview, drawn by libass (JASSUB, WebAssembly) from the same ASS file
 * the export burns in, at clip time `time`. Without WebAssembly or workers it shows the spoken words as a
 * plain line, labelled as an approximation.
 */
export function CaptionLayer({ ass, exact, time, cues, stickers = [] }: {
  ass: string; exact: boolean; time: number; cues: readonly Cue[]; stickers?: readonly Sticker[];
}) {
  const holder = useRef<HTMLDivElement>(null);
  const renderer = useRef<JassubInstance | null>(null);
  const [mode, setMode] = useState<'loading' | 'libass' | 'plain'>('loading');
  const [fontsMissing, setFontsMissing] = useState(false);

  useEffect(() => {
    const element = holder.current;
    if (!element || !ass.trim()) return;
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
    void renderer.current?.manualRender({ mediaTime: time, width: FRAME.width, height: FRAME.height, expectedDisplayTime: 0 })
      .catch(() => undefined);
  }, [time, mode]);

  const cue = mode === 'plain' ? cues.find((c) => time >= c.startSec && time < c.endSec) : undefined;
  const label = mode === 'plain' ? 'Approximate preview'
    : mode === 'libass' && fontsMissing ? 'Approximate preview: caption fonts unavailable'
      : mode === 'libass' && !exact ? 'Captions may differ from the export' : null;
  return (
    <div ref={holder} className="pointer-events-none absolute inset-0" aria-hidden={mode === 'libass'}>
      {cue && (
        <p className="absolute inset-x-[6%] bottom-[22%] text-center text-lg font-extrabold leading-tight text-white [text-shadow:0_0_4px_#000,0_2px_2px_#000]">
          {(cue.words?.length ? cue.words : [{ ...cue }]).map((w, i) => (
            <span key={i} className={time >= w.startSec && time < w.endSec ? 'text-yellow-300' : undefined}>{w.text} </span>
          ))}
        </p>
      )}
      {/* Stickers sit above the captions and slide up 40 px over their first 0.15 s, as in the export's overlay. */}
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
      {label && <span className="absolute left-2 top-2 rounded bg-black/60 px-1.5 py-0.5 text-[10px] font-medium text-white">{label}</span>}
    </div>
  );
}
