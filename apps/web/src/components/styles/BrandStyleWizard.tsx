'use client';

import React, { useEffect, useId, useRef, useState } from 'react';
import { Check, ChevronLeft, ChevronRight, ImagePlus, Trash2, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import type { EditingStyle, EditingStyleSpec } from '@/lib/editing-style';
import { usePrefersReducedMotion } from '@/components/home/HeroClip';
import { CaptionPreview } from './CaptionPreview';
import { PREVIEW_ASPECTS, aspectRatio, colorFilter, sampleFor, type PreviewAspect } from './studio-data';

export interface WizardResult { name: string; spec: EditingStyleSpec; description: string; makeDefault: boolean }

const STEPS = ['Shape', 'Captions', 'Logo'] as const;
const LOGO_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/svg+xml'];
const LOGO_MAX_BYTES = 5 * 1024 * 1024;

/** A small outline of a shape, for the shape rows. */
function ShapeIcon({ ratio }: { ratio: number }) {
  const w = ratio >= 1 ? 30 : 30 * ratio;
  const h = ratio >= 1 ? 30 / ratio : 30;
  return (
    <span aria-hidden className="flex h-9 w-9 shrink-0 items-center justify-center">
      <span className="rounded-[3px] border-2 border-current" style={{ width: w, height: h }} />
    </span>
  );
}

/** Step 1: the shape rows, as radio buttons. */
function ShapeStep({ aspect, onAspect }: { aspect: PreviewAspect; onAspect: (a: PreviewAspect) => void }) {
  return (
    <fieldset className="space-y-2">
      <legend className="sr-only">Shape</legend>
      {PREVIEW_ASPECTS.map((option) => {
        const selected = aspect === option.id;
        return (
          <label key={option.id} className={`flex cursor-pointer items-center gap-4 rounded-xl border p-3 transition-all duration-150 ease-out motion-reduce:transition-none has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring ${
            selected ? 'border-primary bg-primary/10' : 'border-border hover:border-foreground/30 hover:bg-secondary/50'}`}>
            <input type="radio" name="wizard-aspect" value={option.id} checked={selected} onChange={() => onAspect(option.id)} className="sr-only" />
            <span className={selected ? 'text-foreground' : 'text-muted-foreground'}><ShapeIcon ratio={option.ratio} /></span>
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-semibold"><span className="tabular-nums">{option.id}</span> <span className="font-normal text-muted-foreground">· {option.label}</span></span>
              <span className="block truncate text-xs text-muted-foreground">{option.platforms.join(' · ')}</span>
            </span>
            <span aria-hidden className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full border-2 transition-all duration-150 ease-out ${
              selected ? 'border-primary bg-primary text-primary-foreground' : 'border-input'}`}>
              {selected && <Check className="h-3 w-3" strokeWidth={3} />}
            </span>
          </label>
        );
      })}
      <p className="pt-1 text-xs text-muted-foreground">This sets the preview shape. Each clip&apos;s shape can still be changed in the editor.</p>
    </fieldset>
  );
}

/** One caption style card: the sample clip in that style, playing while it is picked. */
function CaptionCard({ style, selected, onSelect, reduced }: { style: EditingStyle; selected: boolean; onSelect: () => void; reduced: boolean }) {
  const sample = sampleFor(style.id);
  const video = useRef<HTMLVideoElement>(null);
  const [hover, setHover] = useState(false);
  const live = !reduced && (selected || hover);
  useEffect(() => {
    const el = video.current;
    if (!el) return;
    if (live) void el.play().catch(() => undefined);
    else el.pause();
  }, [live]);
  return (
    <label onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)}
      className="group block w-[46%] shrink-0 cursor-pointer snap-start sm:w-[31%]">
      <input type="radio" name="wizard-caption" checked={selected} onChange={onSelect} className="peer sr-only" />
      <span className={`relative block aspect-[9/16] overflow-hidden rounded-xl border-2 bg-black transition-all duration-150 ease-out motion-reduce:transition-none peer-focus-visible:ring-2 peer-focus-visible:ring-ring peer-focus-visible:ring-offset-2 peer-focus-visible:ring-offset-card ${
        selected ? 'border-primary' : 'border-transparent group-hover:border-foreground/30'}`}>
        {sample ? (
          <video ref={video} src={sample.video} poster={sample.poster} muted loop playsInline preload="none" aria-hidden className="h-full w-full object-cover" />
        ) : (
          // Styles without a sample clip: their captions over a neutral picture, tinted with their colour look.
          <span aria-hidden className="absolute inset-0 flex items-end justify-center pb-[18%]">
            <span className="absolute inset-0" style={{ background: 'linear-gradient(165deg, #3a4a5c 0%, #7a6450 50%, #22262c 100%)', filter: colorFilter(style.spec.color) }} />
            <span className="relative w-full px-2"><CaptionPreview captions={style.spec.captions} scale={0.17} playing={live} /></span>
          </span>
        )}
        {selected && (
          <span aria-hidden className="absolute right-2 top-2 flex h-6 w-6 items-center justify-center rounded-full bg-primary text-primary-foreground shadow">
            <Check className="h-3.5 w-3.5" strokeWidth={3} />
          </span>
        )}
      </span>
      <span className="mt-2 block text-sm font-medium">{style.name}</span>
      <span className="line-clamp-2 block text-xs leading-snug text-muted-foreground">{style.description}</span>
    </label>
  );
}

/** Step 2: the built-in styles as a paged row of cards. */
function CaptionStep({ styles, styleId, onStyle }: { styles: EditingStyle[]; styleId: string; onStyle: (id: string) => void }) {
  const reduced = usePrefersReducedMotion();
  const row = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ start: true, end: false });
  const measure = () => {
    const el = row.current;
    if (el) setEdges({ start: el.scrollLeft < 4, end: el.scrollLeft + el.clientWidth >= el.scrollWidth - 4 });
  };
  useEffect(measure, [styles.length]);
  const page = (direction: 1 | -1) => row.current?.scrollBy({ left: direction * row.current.clientWidth, behavior: reduced ? 'auto' : 'smooth' });
  return (
    <fieldset>
      <legend className="sr-only">Caption style</legend>
      <div className="mb-3 flex items-center justify-between gap-2">
        <p className="text-xs text-muted-foreground">Each preview is the same moment edited in that style. You can fine-tune everything afterwards.</p>
        <div className="flex shrink-0 gap-1">
          <Button type="button" variant="outline" size="icon" className="h-8 w-8" aria-label="Previous styles" disabled={edges.start} onClick={() => page(-1)}>
            <ChevronLeft className="h-4 w-4" />
          </Button>
          <Button type="button" variant="outline" size="icon" className="h-8 w-8" aria-label="More styles" disabled={edges.end} onClick={() => page(1)}>
            <ChevronRight className="h-4 w-4" />
          </Button>
        </div>
      </div>
      <div ref={row} onScroll={measure} className="-mx-1 flex snap-x snap-mandatory gap-3 overflow-x-auto px-1 pb-2 [scrollbar-width:none]">
        {styles.map((style) => (
          <CaptionCard key={style.id} style={style} selected={style.id === styleId} onSelect={() => onStyle(style.id)} reduced={reduced} />
        ))}
      </div>
    </fieldset>
  );
}

interface Box { x: number; y: number; w: number }

/**
 * Step 3: an optional logo, dropped or picked, then placed on a preview frame by dragging it (or its corner
 * handles to resize), or with the arrow keys and +/-. Kept in this preview only: rendered clips have no logo layer.
 */
function LogoStep({ aspect, poster, logo, onLogo, box, onBox }: {
  aspect: PreviewAspect;
  poster: string | null;
  logo: { url: string; name: string; ratio: number } | null;
  onLogo: (file: File | null) => void;
  box: Box;
  onBox: (box: Box) => void;
}) {
  const frame = useRef<HTMLDivElement>(null);
  const drag = useRef<{ mode: 'move' | 'nw' | 'ne' | 'sw' | 'se'; startX: number; startY: number; box: Box } | null>(null);
  const [over, setOver] = useState(false);
  const hintId = useId();
  const ratio = aspectRatio(aspect);
  // The logo's height as a share of the frame height, from its width and the picture's own shape.
  const heightOf = (w: number) => {
    const el = frame.current;
    if (!el || !logo) return w;
    return (w * el.clientWidth) / logo.ratio / el.clientHeight;
  };
  const clamp = (b: Box): Box => {
    const w = Math.min(0.8, Math.max(0.08, b.w));
    const h = heightOf(w);
    return { w, x: Math.min(1 - w, Math.max(0, b.x)), y: Math.min(Math.max(0, 1 - h), Math.max(0, b.y)) };
  };
  const start = (mode: NonNullable<typeof drag.current>['mode']) => (e: React.PointerEvent) => {
    e.stopPropagation();
    e.preventDefault();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    drag.current = { mode, startX: e.clientX, startY: e.clientY, box };
  };
  const move = (e: React.PointerEvent) => {
    const d = drag.current;
    const el = frame.current;
    if (!d || !el) return;
    const dx = (e.clientX - d.startX) / el.clientWidth;
    const dy = (e.clientY - d.startY) / el.clientHeight;
    if (d.mode === 'move') return onBox(clamp({ ...d.box, x: d.box.x + dx, y: d.box.y + dy }));
    // Resize from a corner: the opposite corner stays put.
    const grow = d.mode === 'ne' || d.mode === 'se' ? dx : -dx;
    const w = Math.min(0.8, Math.max(0.08, d.box.w + grow));
    const x = d.mode === 'nw' || d.mode === 'sw' ? d.box.x + d.box.w - w : d.box.x;
    const y = d.mode === 'nw' || d.mode === 'ne' ? d.box.y + heightOf(d.box.w) - heightOf(w) : d.box.y;
    onBox(clamp({ x, y, w }));
  };
  const end = () => { drag.current = null; };
  const onKey = (e: React.KeyboardEvent) => {
    const stepBy = e.shiftKey ? 0.05 : 0.01;
    const changes: Partial<Box> | null = e.key === 'ArrowLeft' ? { x: box.x - stepBy } : e.key === 'ArrowRight' ? { x: box.x + stepBy }
      : e.key === 'ArrowUp' ? { y: box.y - stepBy } : e.key === 'ArrowDown' ? { y: box.y + stepBy }
        : e.key === '+' || e.key === '=' ? { w: box.w + 0.02 } : e.key === '-' ? { w: box.w - 0.02 } : null;
    if (!changes) return;
    e.preventDefault();
    onBox(clamp({ ...box, ...changes }));
  };

  if (!logo) {
    return (
      <label
        onDragOver={(e) => { e.preventDefault(); setOver(true); }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => { e.preventDefault(); setOver(false); onLogo(e.dataTransfer.files[0] ?? null); }}
        className={`flex min-h-56 cursor-pointer flex-col items-center justify-center gap-3 rounded-xl border-2 border-dashed p-6 text-center transition-all duration-150 ease-out motion-reduce:transition-none has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring ${
          over ? 'border-primary bg-primary/10' : 'border-input hover:border-foreground/40 hover:bg-secondary/40'}`}>
        <input type="file" accept={LOGO_TYPES.join(',')} className="sr-only" onChange={(e) => { onLogo(e.target.files?.[0] ?? null); e.target.value = ''; }} />
        <span className="flex h-11 w-11 items-center justify-center rounded-full bg-secondary"><ImagePlus className="h-5 w-5" aria-hidden /></span>
        <span className="text-sm font-medium">Drop your logo here, or choose a file</span>
        <span className="text-xs text-muted-foreground">PNG, JPG, WebP or SVG, up to 5 MB. A transparent PNG looks best.</span>
      </label>
    );
  }

  const height = heightOf(box.w);
  return (
    <div className="grid items-start gap-4 sm:grid-cols-[auto_minmax(0,1fr)]">
      <div
        ref={frame}
        onPointerMove={move} onPointerUp={end} onPointerCancel={end}
        className="relative mx-auto touch-none overflow-hidden rounded-xl border border-border bg-black"
        style={{ aspectRatio: `${ratio}`, width: `min(100%, calc(min(340px, 46vh) * ${ratio}))` }}
      >
        {poster ? <img src={poster} alt="" className="absolute inset-0 h-full w-full object-cover opacity-90" /> : (
          <div className="absolute inset-0" style={{ background: 'linear-gradient(165deg, #3a4a5c 0%, #7a6450 50%, #22262c 100%)' }} />
        )}
        <div
          role="group" tabIndex={0} aria-label={`Logo, ${Math.round(box.x * 100)}% from the left, ${Math.round(box.y * 100)}% from the top`}
          aria-describedby={hintId} onKeyDown={onKey} onPointerDown={start('move')}
          className="absolute cursor-move outline outline-1 outline-primary focus-visible:outline-2 focus-visible:outline-offset-2"
          style={{ left: `${box.x * 100}%`, top: `${box.y * 100}%`, width: `${box.w * 100}%`, height: `${height * 100}%` }}
        >
          <img src={logo.url} alt="" draggable={false} className="pointer-events-none h-full w-full select-none object-contain" />
          {(['nw', 'ne', 'sw', 'se'] as const).map((corner) => (
            <span key={corner} aria-hidden onPointerDown={start(corner)}
              className={`absolute h-3 w-3 rounded-sm border-2 border-primary bg-background ${
                corner === 'nw' ? '-left-1.5 -top-1.5 cursor-nwse-resize' : corner === 'ne' ? '-right-1.5 -top-1.5 cursor-nesw-resize'
                  : corner === 'sw' ? '-bottom-1.5 -left-1.5 cursor-nesw-resize' : '-bottom-1.5 -right-1.5 cursor-nwse-resize'}`} />
          ))}
        </div>
      </div>
      <div className="min-w-0 space-y-3 sm:max-w-56">
        <p className="truncate text-sm font-medium" title={logo.name}>{logo.name}</p>
        <p id={hintId} className="text-xs text-muted-foreground">Drag the logo, or its corners to resize. With the keyboard: arrow keys move it (Shift for bigger steps), + and − resize.</p>
        <Button type="button" variant="ghost" size="sm" onClick={() => onLogo(null)}><Trash2 className="h-3.5 w-3.5" aria-hidden /> Remove logo</Button>
      </div>
    </div>
  );
}

/**
 * "Set up your brand style": a three-step guide (shape, caption style, logo) that saves a new style
 * built on the chosen preset. Uses the native <dialog> like components/ui/dialog: focus stays inside,
 * Escape closes it. Only the caption style is saved; the shape and logo are not fields of a style.
 */
export function BrandStyleWizard({ open, onClose, presets, onCreate, takenNames }: {
  open: boolean;
  onClose: () => void;
  presets: EditingStyle[];
  /** Saves the style; resolves to an error message, or null when it was saved. */
  onCreate: (result: WizardResult, aspect: PreviewAspect) => Promise<string | null>;
  takenNames: string[];
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const titleId = useId();
  const stepId = useId();
  const [step, setStep] = useState(0);
  const [aspect, setAspect] = useState<PreviewAspect>('9:16');
  const [styleId, setStyleId] = useState('');
  const [logo, setLogo] = useState<{ url: string; name: string; ratio: number } | null>(null);
  const [box, setBox] = useState<Box>({ x: 0.68, y: 0.04, w: 0.26 });
  const [name, setName] = useState('');
  const [makeDefault, setMakeDefault] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  // A fresh start each time it opens.
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (open && !el.open) {
      setStep(0); setAspect('9:16'); setStyleId(presets[0]?.id ?? ''); setLogo(null); setBox({ x: 0.68, y: 0.04, w: 0.26 });
      let n = 1;
      while (takenNames.includes(n === 1 ? 'My brand style' : `My brand style ${n}`)) n += 1;
      setName(n === 1 ? 'My brand style' : `My brand style ${n}`);
      setMakeDefault(true); setError(''); setSaving(false);
      el.showModal();
    }
    if (!open && el.open) el.close();
    // takenNames and presets are read when it opens; later changes don't restart the guide.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  useEffect(() => () => { if (logo) URL.revokeObjectURL(logo.url); }, [logo]);
  useEffect(() => { if (open) heading.current?.focus(); }, [step, open]);

  const preset = presets.find((s) => s.id === styleId) ?? presets[0];

  function pickLogo(file: File | null) {
    setError('');
    if (!file) return setLogo(null);
    if (!LOGO_TYPES.includes(file.type)) return setError('Pick a PNG, JPG, WebP or SVG image.');
    if (file.size > LOGO_MAX_BYTES) return setError('That image is over 5 MB. Pick a smaller one.');
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => setLogo({ url, name: file.name, ratio: img.naturalWidth && img.naturalHeight ? img.naturalWidth / img.naturalHeight : 1 });
    img.onerror = () => { URL.revokeObjectURL(url); setError('That image could not be read. Try another file.'); };
    img.src = url;
  }

  async function save() {
    if (!preset || name.trim().length < 2) return;
    setSaving(true);
    setError('');
    const message = await onCreate({
      name: name.trim(), spec: structuredClone(preset.spec), description: `Brand style based on ${preset.name}.`, makeDefault,
    }, aspect);
    setSaving(false);
    if (message) setError(message);
  }

  const last = step === STEPS.length - 1;
  const titles = ['Pick your aspect ratio', 'Choose an animated caption style', 'Add your logo (optional)'];

  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      aria-describedby={stepId}
      onClose={onClose}
      onCancel={(e) => { e.preventDefault(); if (!saving) onClose(); }}
      onClick={(e) => { if (e.target === ref.current && !saving) onClose(); }}
      className="m-auto max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-3xl overflow-hidden rounded-2xl border border-border bg-card p-0 text-card-foreground shadow-2xl backdrop:bg-black/40 dark:backdrop:bg-black/60 cn-dialog"
    >
      {open && (
        <div className="flex max-h-[calc(100dvh-2rem)] flex-col">
          <header className="space-y-4 border-b border-border px-5 pb-4 pt-5 sm:px-6">
            <div className="flex items-start justify-between gap-4">
              <div>
                <p className="text-xs font-semibold uppercase tracking-[0.14em] text-muted-foreground">Step {step + 1} of {STEPS.length} · {STEPS[step]}</p>
                <h2 id={titleId} className="mt-1 font-display text-xl font-semibold">Set up your brand style</h2>
              </div>
              <Button variant="ghost" size="icon" aria-label="Close" disabled={saving} onClick={onClose}><X className="h-4 w-4" /></Button>
            </div>
            <ol className="grid grid-cols-3 gap-1.5" aria-label="Progress">
              {STEPS.map((label, i) => (
                <li key={label} aria-current={i === step ? 'step' : undefined}>
                  <span className={`block h-1 rounded-full transition-all duration-150 ease-out motion-reduce:transition-none ${i <= step ? 'bg-primary' : 'bg-secondary'}`} />
                  <span className="sr-only">{label}{i < step ? ', done' : i === step ? ', current' : ''}</span>
                </li>
              ))}
            </ol>
          </header>

          <div className="min-h-0 flex-1 overflow-y-auto px-5 py-5 sm:px-6">
            <h3 ref={heading} id={stepId} tabIndex={-1} className="mb-4 font-display text-base font-semibold outline-none">{titles[step]}</h3>
            {step === 0 && <ShapeStep aspect={aspect} onAspect={setAspect} />}
            {step === 1 && <CaptionStep styles={presets} styleId={preset?.id ?? ''} onStyle={setStyleId} />}
            {step === 2 && (
              <div className="space-y-5">
                <LogoStep aspect={aspect} poster={preset ? sampleFor(preset.id)?.poster ?? null : null} logo={logo} onLogo={pickLogo} box={box} onBox={setBox} />
                <p className="rounded-lg border border-border bg-muted/50 px-3 py-2 text-xs text-muted-foreground">
                  Clips don&apos;t carry logos yet, so the logo and where you put it stay in this preview and aren&apos;t saved with the style.
                </p>
                <div className="grid gap-4 border-t border-border pt-4 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end">
                  <div className="space-y-1">
                    <Label htmlFor="wizard-name">Style name</Label>
                    <Input id="wizard-name" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} />
                  </div>
                  <div className="flex h-9 items-center gap-3">
                    <span className="text-sm">Use for new clips</span>
                    <Switch aria-label="Use for new clips" checked={makeDefault} onCheckedChange={setMakeDefault} />
                  </div>
                </div>
              </div>
            )}
            {error && <p role="alert" className="mt-4 text-sm text-destructive">{error}</p>}
          </div>

          <footer className="flex items-center justify-between gap-2 border-t border-border px-5 py-3 sm:px-6">
            <Button variant="ghost" disabled={step === 0 || saving} onClick={() => { setError(''); setStep((s) => s - 1); }}>
              <ChevronLeft className="h-4 w-4" aria-hidden /> Back
            </Button>
            {last ? (
              <Button className="font-semibold" disabled={saving || name.trim().length < 2 || !preset} onClick={() => void save()}>{saving ? 'Saving…' : 'Save style'}</Button>
            ) : (
              <Button className="font-semibold" disabled={step === 1 && !preset} onClick={() => { setError(''); setStep((s) => s + 1); }}>
                Next <ChevronRight className="h-4 w-4" aria-hidden />
              </Button>
            )}
          </footer>
        </div>
      )}
    </dialog>
  );
}
