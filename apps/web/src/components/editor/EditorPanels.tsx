'use client';

import { ArrowDown, ArrowUp, Eye, EyeOff, Plus, Trash2 } from 'lucide-react';
import { OUTPUT_FORMATS, TEXT_BOX_PRESETS, type OutputFormat } from '@clip-network/shared/client';
import type { TextBox } from '@clip-network/shared';
import { Button } from '@/components/ui/button';
import { Select } from '@/components/ui/select';
import { Slider } from '@/components/ui/slider';
import { FineTune } from './FineTune';

export interface ReframePoint { t: number; centerX: number }
export type Reframe = { points: ReframePoint[] } | null;

export const LAYOUT_LABELS: Record<string, string> = {
  CENTER_CROP_9_16: 'Follow the speaker (9:16)',
  TWO_SPEAKER_SPLIT: 'Two speakers stacked',
  SPLIT_FACECAM_BOTTOM: 'Gameplay with the facecam below',
  PIP_FACECAM: 'Facecam above the scene',
};
export const FORMAT_LABELS: Record<OutputFormat, string> = {
  VERTICAL_9_16: '9:16 vertical (Shorts, Reels, TikTok)',
  PORTRAIT_4_5: '4:5 portrait (feed posts)',
  SQUARE_1_1: '1:1 square',
  LANDSCAPE_16_9: '16:9 landscape (YouTube)',
};
const PRESET_LABELS: Record<TextBox['preset'], string> = { PLAIN: 'Outlined words', CARD: 'Dark card', LABEL: 'Light label' };
const stamp = (sec: number) => `${Math.floor(sec / 60)}:${(sec % 60).toFixed(1).padStart(4, '0')}`;

/**
 * Crop and reframe: the shape of the video, the layout, and whether the window follows the speakers or points
 * set by hand (at the playhead, or by dragging the picture in the preview); the window glides between points.
 * 16:9 shows the recording's own framing, so it has no layout or framing to choose.
 */
export function CropPanel({ format, onFormat, layout, onLayout, reframe, onReframe, time, center, editable }: {
  format: OutputFormat; onFormat: (format: OutputFormat) => void;
  layout: string; onLayout: (layout: string) => void;
  reframe: Reframe; onReframe: (next: Reframe, key: string) => void;
  /** Clip time of the playhead, and where the window is now (0-1 of the source width). */
  time: number; center: number;
  editable: boolean;
}) {
  const landscape = format === 'LANDSCAPE_16_9';
  const following = layout === 'CENTER_CROP_9_16' && !landscape;
  return (
    <fieldset disabled={!editable} className="space-y-4 disabled:opacity-60">
      <label className="block space-y-1">
        <span className="text-muted-foreground">Format</span>
        <Select value={format} onChange={(e) => onFormat(e.target.value as OutputFormat)} className="w-full rounded-md border border-border bg-background px-2 py-1">
          {OUTPUT_FORMATS.map((value) => <option key={value} value={value}>{FORMAT_LABELS[value]}</option>)}
        </Select>
      </label>
      {landscape && <p className="text-muted-foreground">16:9 keeps the recording as it was filmed: no crop, layout or speaker framing.</p>}
      {!landscape && <label className="block space-y-1">
        <span className="text-muted-foreground">Layout</span>
        <Select value={layout} onChange={(e) => onLayout(e.target.value)} className="w-full rounded-md border border-border bg-background px-2 py-1">
          {Object.entries(LAYOUT_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </Select>
      </label>}
      {!following && !landscape && <p className="text-muted-foreground">This layout shows in paused frames; while playing, the preview keeps the speaker framing.</p>}
      {following && (
        <div className="space-y-2">
          <p className="font-semibold">Framing</p>
          <label className="flex items-center gap-2">
            <input type="radio" checked={!reframe} onChange={() => onReframe(null, 'reframe.mode')} /> Follow the speakers automatically
          </label>
          <label className="flex items-center gap-2">
            <input type="radio" checked={!!reframe} onChange={() => onReframe({ points: [{ t: Math.round(time * 10) / 10, centerX: center }] }, 'reframe.mode')} /> Set by hand
          </label>
          {reframe && (
            <>
              <p className="text-muted-foreground">Drag the picture left or right in the preview to move the window at the playhead. It glides from one point to the next.</p>
              <Button size="sm" variant="secondary" onClick={() => onReframe(withPoint(reframe, { t: Math.round(time * 10) / 10, centerX: center }), 'reframe.add')}>
                <Plus className="mr-1 h-3.5 w-3.5" />Point at {stamp(time)}
              </Button>
              <ol className="space-y-1.5">
                {reframe.points.map((point, i) => (
                  <li key={`${point.t}`} className="flex items-center gap-2">
                    <span className="w-10 font-mono tabular-nums">{stamp(point.t)}</span>
                    <Slider min={0} max={1} step={0.01} value={point.centerX} aria-label={`Window position at ${stamp(point.t)}`}
                      onChange={(e) => onReframe({ points: reframe.points.map((p, j) => (j === i ? { ...p, centerX: Number(e.target.value) } : p)) }, `reframe.${i}`)}
                      className="min-w-0 flex-1 accent-[hsl(var(--primary))]" />
                    <button type="button" aria-label="Remove this point" disabled={reframe.points.length === 1}
                      onClick={() => onReframe({ points: reframe.points.filter((_, j) => j !== i) }, 'reframe.remove')}
                      className="rounded p-1 hover:bg-secondary disabled:opacity-30"><Trash2 className="h-3.5 w-3.5" /></button>
                  </li>
                ))}
              </ol>
            </>
          )}
        </div>
      )}
    </fieldset>
  );
}

/** A point at `point.t`, replacing one within a tenth of a second; points stay in time order. */
export function withPoint(reframe: { points: ReframePoint[] }, point: ReframePoint): { points: ReframePoint[] } {
  return { points: [...reframe.points.filter((p) => Math.abs(p.t - point.t) >= 0.1), point].sort((a, b) => a.t - b.t).slice(0, 60) };
}

/**
 * Text boxes and their layers: add one at the playhead, edit its words, look, timing and size, show or hide it,
 * move it up or down (later boxes are drawn on top) or delete it. Drag a selected box in the preview to place it.
 */
export function TextPanel({ texts, onTexts, selected, onSelect, time, durationSec, editable }: {
  texts: TextBox[]; onTexts: (next: TextBox[], key: string) => void;
  selected: string | null; onSelect: (id: string | null) => void;
  time: number; durationSec: number; editable: boolean;
}) {
  const update = (id: string, change: Partial<TextBox>, key: string) => onTexts(texts.map((box) => (box.id === id ? { ...box, ...change } : box)), `text.${id}.${key}`);
  const move = (index: number, by: number) => {
    const next = [...texts];
    const [box] = next.splice(index, 1);
    next.splice(index + by, 0, box!);
    onTexts(next, 'text.order');
  };
  return (
    <fieldset disabled={!editable} className="space-y-3 disabled:opacity-60">
      <Button size="sm" variant="secondary" disabled={texts.length >= 30} onClick={() => {
        const id = Math.random().toString(36).slice(2, 10);
        const startSec = Math.round(Math.min(time, Math.max(0, durationSec - 0.5)) * 10) / 10;
        onTexts([...texts, { id, text: 'Your text', startSec, endSec: Math.min(durationSec, startSec + 3), x: 540, y: 520, preset: 'CARD' }], `text.add.${id}`);
        onSelect(id);
      }}>
        <Plus className="mr-1 h-3.5 w-3.5" />Text at {stamp(time)}
      </Button>
      {!texts.length && <p className="text-muted-foreground">No text boxes yet. Later boxes are drawn on top of earlier ones.</p>}
      <ol className="space-y-2">
        {texts.map((box, i) => (
          <li key={box.id} className={`space-y-1.5 rounded-md border p-2 ${selected === box.id ? 'border-foreground' : 'border-border'}`}
            onFocusCapture={() => onSelect(box.id)} onClick={() => onSelect(box.id)}>
            <div className="flex items-center gap-1">
              <input value={box.text} maxLength={120} aria-label="Words"
                onChange={(e) => e.target.value.trim() && update(box.id, { text: e.target.value }, 'text')}
                className="min-w-0 flex-1 rounded border border-border bg-background px-1.5 py-0.5" />
              <button type="button" aria-label={box.hidden ? 'Show' : 'Hide'} onClick={() => update(box.id, { hidden: !box.hidden || undefined }, 'hidden')}
                className="rounded p-1 hover:bg-secondary">{box.hidden ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}</button>
              <button type="button" aria-label="Move up" disabled={i === 0} onClick={() => move(i, -1)} className="rounded p-1 hover:bg-secondary disabled:opacity-30"><ArrowUp className="h-3.5 w-3.5" /></button>
              <button type="button" aria-label="Move down" disabled={i === texts.length - 1} onClick={() => move(i, 1)} className="rounded p-1 hover:bg-secondary disabled:opacity-30"><ArrowDown className="h-3.5 w-3.5" /></button>
              <button type="button" aria-label="Delete" onClick={() => onTexts(texts.filter((b) => b.id !== box.id), `text.delete.${box.id}`)}
                className="rounded p-1 hover:bg-secondary"><Trash2 className="h-3.5 w-3.5" /></button>
            </div>
            <Select value={box.preset} aria-label="Look" onChange={(e) => update(box.id, { preset: e.target.value as TextBox['preset'] }, 'preset')}
              className="w-full rounded border border-border bg-background px-1 py-0.5">
              {TEXT_BOX_PRESETS.map((p) => <option key={p} value={p}>{PRESET_LABELS[p]}</option>)}
            </Select>
            <FineTune>
            <div className="grid grid-cols-2 gap-1.5">
              <label className="col-span-2 flex items-center gap-1">Size
                <Slider min={24} max={140} value={box.sizePx ?? 60} onChange={(e) => update(box.id, { sizePx: Number(e.target.value) }, 'size')}
                  className="min-w-0 flex-1 accent-[hsl(var(--primary))]" />
              </label>
              <label className="flex items-center gap-1">From
                <input type="number" step={0.1} min={0} max={durationSec} value={box.startSec} aria-label="Starts at (seconds)"
                  onChange={(e) => { const v = Number(e.target.value); if (v >= 0 && v < box.endSec - 0.1) update(box.id, { startSec: v }, 'start'); }}
                  className="w-full rounded border border-border bg-background px-1 py-0.5" />
              </label>
              <label className="flex items-center gap-1">to
                <input type="number" step={0.1} min={0} max={durationSec} value={box.endSec} aria-label="Ends at (seconds)"
                  onChange={(e) => { const v = Number(e.target.value); if (v <= durationSec && v > box.startSec + 0.1) update(box.id, { endSec: v }, 'end'); }}
                  className="w-full rounded border border-border bg-background px-1 py-0.5" />
              </label>
            </div>
            </FineTune>
          </li>
        ))}
      </ol>
    </fieldset>
  );
}
