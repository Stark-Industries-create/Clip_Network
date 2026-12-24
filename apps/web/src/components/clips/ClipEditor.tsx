'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Plus, Scissors, Trash2, Wand2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { useAuth } from '@/components/providers/AuthProvider';
import { PlanOffer } from '@/components/PlanOffer';
import { API_BASE, apiRequest } from '@/lib/saas-types';
import { humanize } from '@/lib/humanize';
import { PLAIN_STYLE_ID, summarizeStyle, type EditingStyle, type EditingStyleList } from '@/lib/editing-style';
import { Select } from '@/components/ui/select';
import { Slider } from '@/components/ui/slider';
import { workspaceHeader } from '@/lib/active-workspace';

const LAYOUTS = ['SPLIT_FACECAM_BOTTOM', 'CENTER_CROP_9_16', 'PIP_FACECAM', 'TWO_SPEAKER_SPLIT'] as const;
const CAPTION_STYLES = ['HIGH_ENERGY', 'BOLD_CREATOR', 'CLEAN_MINIMAL', 'PODCAST_PREMIUM'] as const;
const LENGTHS = [15, 30, 45, 60, 90, 120] as const;
const MIN_SEC = 3;
const MAX_SEC = 180;
/** How far around the current cut the trim handles can reach, in seconds. */
const REACH_SEC = 30;

export interface EditableClip {
  id: string;
  title: string;
  layout: string;
  captionStyle: string;
  durationSec: number;
  startSec?: number;
  endSec?: number;
  sourceOffsetSec?: number;
  currentVersion?: number;
  /** Editing style the current version was made with ("plain" or null: the caption style only). */
  editingStyleId?: string | null;
  /** Crop box of the current version as JSON ({x,y,width,height} fractions), or null for the whole picture. */
  cropJson?: string | null;
  sourceVideo?: { thumbnailUrl: string | null } | null;
}

interface Crop { x: number; y: number; width: number; height: number }
const FULL: Crop = { x: 0, y: 0, width: 1, height: 1 };
const parseCrop = (json: string | null | undefined): Crop | null => {
  try { return json ? JSON.parse(json) as Crop : null; } catch { return null; }
};
const sameCrop = (a: Crop | null, b: Crop | null) => JSON.stringify(a) === JSON.stringify(b);
const clamp01 = (value: number) => Math.min(1, Math.max(0, value));
const fine = (value: number) => Math.round(value * 1000) / 1000;

/**
 * A box over the source picture (16:9): drag it to move, sliders set its size. The boxed area fills the
 * vertical frame, replacing automatic framing.
 */
function CropBoxEditor({ crop, onChange, thumbnail }: { crop: Crop; onChange: (crop: Crop) => void; thumbnail: string | null | undefined }) {
  const frame = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; y: number; start: Crop } | null>(null);
  const move = (event: React.PointerEvent) => {
    const box = frame.current?.getBoundingClientRect();
    if (!drag.current || !box) return;
    const dx = (event.clientX - drag.current.x) / box.width;
    const dy = (event.clientY - drag.current.y) / box.height;
    const start = drag.current.start;
    onChange({ ...start, x: fine(clamp01(Math.min(1 - start.width, start.x + dx))), y: fine(clamp01(Math.min(1 - start.height, start.y + dy))) });
  };
  const resize = (key: 'width' | 'height', value: number) => {
    const size = Math.min(1, Math.max(0.2, value));
    const along = key === 'width' ? 'x' : 'y';
    onChange({ ...crop, [key]: fine(size), [along]: fine(Math.min(crop[along], 1 - size)) });
  };
  return (
    <div className="space-y-2">
      <div ref={frame} className="relative aspect-video w-full overflow-hidden rounded-md border border-border bg-muted"
        style={thumbnail ? { backgroundImage: `url(${thumbnail})`, backgroundSize: 'cover', backgroundPosition: 'center' } : undefined}>
        <div role="slider" aria-label="Crop position" aria-valuetext={`${Math.round(crop.x * 100)}% from left, ${Math.round(crop.y * 100)}% from top`}
          tabIndex={0}
          className="absolute cursor-move border-2 border-foreground bg-foreground/10 shadow-[0_0_0_9999px_rgba(0,0,0,0.55)] touch-none"
          style={{ left: `${crop.x * 100}%`, top: `${crop.y * 100}%`, width: `${crop.width * 100}%`, height: `${crop.height * 100}%` }}
          onPointerDown={(e) => { (e.target as HTMLElement).setPointerCapture(e.pointerId); drag.current = { x: e.clientX, y: e.clientY, start: crop }; }}
          onPointerMove={move} onPointerUp={() => { drag.current = null; }}
          onKeyDown={(e) => {
            const step = 0.02;
            const moves: Record<string, Partial<Crop>> = {
              ArrowLeft: { x: Math.max(0, crop.x - step) }, ArrowRight: { x: Math.min(1 - crop.width, crop.x + step) },
              ArrowUp: { y: Math.max(0, crop.y - step) }, ArrowDown: { y: Math.min(1 - crop.height, crop.y + step) },
            };
            if (moves[e.key]) { e.preventDefault(); onChange({ ...crop, ...moves[e.key] }); }
          }} />
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div className="space-y-1">
          <Label htmlFor="crop-width">Width ({Math.round(crop.width * 100)}%)</Label>
          <Slider id="crop-width" min={20} max={100} className="w-full" value={Math.round(crop.width * 100)}
            onChange={(e) => resize('width', Number(e.target.value) / 100)} />
        </div>
        <div className="space-y-1">
          <Label htmlFor="crop-height">Height ({Math.round(crop.height * 100)}%)</Label>
          <Slider id="crop-height" min={20} max={100} className="w-full" value={Math.round(crop.height * 100)}
            onChange={(e) => resize('height', Number(e.target.value) / 100)} />
        </div>
      </div>
      <p className="text-xs text-muted-foreground">Drag the box or use the arrow keys to set the frame.</p>
    </div>
  );
}

interface Cue { startSec: number; endSec: number; text: string }

const round = (value: number) => Math.round(value * 10) / 10;
const clock = (sec: number) => `${Math.floor(sec / 60)}:${(sec % 60).toFixed(1).padStart(4, '0')}`;

/** Parses the clip's WebVTT captions into cues (only what the API produces: one cue per block). */
function parseVtt(vtt: string): Cue[] {
  const toSec = (t: string) => t.split(':').reverse().reduce((sum, part, i) => sum + Number(part) * 60 ** i, 0);
  return vtt.split(/\r?\n\r?\n/).flatMap((block) => {
    const lines = block.split(/\r?\n/);
    const timing = lines.findIndex((line) => line.includes('-->'));
    if (timing < 0) return [];
    const [from, to] = lines[timing]!.split('-->').map((part) => part.trim().split(' ')[0]!);
    const text = lines.slice(timing + 1).join(' ').replace(/<[^>]+>/g, '').trim();
    return text ? [{ startSec: round(toSec(from!)), endSec: round(toSec(to!)), text }] : [];
  });
}

/**
 * Make a new version of a clip: trim it on a timeline, change its layout, caption style, title or caption
 * text, or make it again at a set length. The clip keeps its current version until the new one is ready.
 */
export function ClipEditor({ clip, busyElsewhere, onQueued }: {
  clip: EditableClip;
  /** True while another version is still being made: a new edit would conflict. */
  busyElsewhere: boolean;
  onQueued: () => Promise<void> | void;
}) {
  const { token, notify } = useAuth();
  const origStart = clip.startSec ?? 0;
  const origEnd = clip.endSec ?? clip.durationSec;
  const floor = Math.max(clip.sourceOffsetSec ?? 0, origStart - REACH_SEC);
  const ceiling = origEnd + REACH_SEC;
  const [start, setStart] = useState(origStart);
  const [end, setEnd] = useState(origEnd);
  const [title, setTitle] = useState(clip.title);
  const [layout, setLayout] = useState(clip.layout);
  const [captionStyle, setCaptionStyle] = useState(clip.captionStyle);
  const currentCrop = useMemo(() => parseCrop(clip.cropJson), [clip.cropJson]);
  const [crop, setCrop] = useState<Crop | null>(currentCrop);
  const [cues, setCues] = useState<Cue[] | null>(null);
  const [captionsError, setCaptionsError] = useState(false);
  const [notes, setNotes] = useState('');
  const currentStyle = clip.editingStyleId ?? PLAIN_STYLE_ID;
  const [styleId, setStyleId] = useState(currentStyle);
  const [styles, setStyles] = useState<EditingStyle[]>([]);
  const [instructions, setInstructions] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  // Start again from the clip as it is now whenever a new version becomes current.
  useEffect(() => {
    setStart(origStart); setEnd(origEnd); setTitle(clip.title); setLayout(clip.layout); setCaptionStyle(clip.captionStyle);
    setStyleId(currentStyle); setCues(null); setError(''); setInstructions(''); setCrop(currentCrop);
  }, [clip.currentVersion, origStart, origEnd, clip.title, clip.layout, clip.captionStyle, currentStyle, currentCrop]);

  useEffect(() => {
    if (!token) return;
    void apiRequest<EditingStyleList>('/api/v1/editing-styles', { token }).then((res) => {
      if (res.ok && res.json.data) setStyles([...res.json.data.custom, ...res.json.data.builtIn]);
    });
  }, [token]);

  const length = round(end - start);
  const recut = start !== origStart || end !== origEnd;
  const edits = useMemo(() => {
    const out: Record<string, unknown> = {};
    if (recut) out['trim'] = { startSec: start, endSec: end };
    if (layout !== clip.layout) out['layout'] = layout;
    if (captionStyle !== clip.captionStyle) out['captionStyle'] = captionStyle;
    if (styleId !== currentStyle) out['editingStyleId'] = styleId;
    if (title.trim() && title.trim() !== clip.title) out['title'] = title.trim();
    if (cues) out['captions'] = cues.filter((cue) => cue.text.trim());
    if (!sameCrop(crop, currentCrop)) out['crop'] = crop;
    return out;
  }, [recut, start, end, layout, captionStyle, styleId, currentStyle, title, cues, crop, currentCrop, clip.layout, clip.captionStyle, clip.title]);
  const lengthProblem = length < MIN_SEC ? `A clip must be at least ${MIN_SEC} seconds long.`
    : length > MAX_SEC ? `A clip can be at most ${MAX_SEC} seconds long.` : '';

  async function editCaptions() {
    if (!token) return;
    setCaptionsError(false);
    try {
      const res = await fetch(`${API_BASE}/api/v1/clips/${clip.id}/captions.vtt`, { credentials: 'include', headers: workspaceHeader() });
      if (!res.ok) throw new Error('captions');
      const parsed = parseVtt(await res.text());
      setCues(parsed.length ? parsed : [{ startSec: 0, endSec: Math.min(3, length), text: '' }]);
    } catch {
      setCaptionsError(true);
    }
  }

  async function submit(path: 'versions' | 'regenerate', body: Record<string, unknown>, done: string) {
    if (!token) return;
    setBusy(true);
    setError('');
    const res = await apiRequest<{ plannedChanges?: string[] }>(`/api/v1/clips/${clip.id}/${path}`, {
      method: 'POST', token, body: { baseVersion: clip.currentVersion ?? 1, ...body, ...(notes.trim() ? { notes: notes.trim() } : {}) },
    });
    setBusy(false);
    if (!res.ok) {
      setError(typeof res.json.error === 'string' ? res.json.error : 'Could not make the new version. Try again.');
      return;
    }
    setNotes('');
    setInstructions('');
    const changes = res.json.data?.plannedChanges;
    notify(changes?.length ? `${done} Changes: ${changes.join(', ')}.` : done, 'success');
    await onQueued();
  }

  const disabled = busy || busyElsewhere;
  const pct = (value: number) => `${((value - floor) / (ceiling - floor)) * 100}%`;

  return (
    // Sits inside the clip page's "Quick changes" box, so it draws no box of its own.
    <div className="space-y-5 p-4">
      <div className="flex items-center gap-2">
        <Scissors className="h-4 w-4 text-muted-foreground" aria-hidden />
        <h3 className="font-display text-sm font-semibold">Edit clip</h3>
      </div>
      {busyElsewhere && (
        <p className="text-xs text-muted-foreground">A new version is being made. You can edit again when it is ready.</p>
      )}

      <fieldset className="space-y-3" disabled={disabled}>
        <legend className="text-xs font-medium text-muted-foreground">Cut</legend>
        <div className="relative h-6" aria-hidden>
          <div className="absolute inset-x-0 top-1/2 h-1.5 -translate-y-1/2 rounded bg-muted" />
          <div className="absolute top-1/2 h-1.5 -translate-y-1/2 rounded bg-foreground"
            style={{ left: pct(start), width: `calc(${pct(end)} - ${pct(start)})` }} />
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1">
            <Label htmlFor="trim-start">Start ({clock(start)})</Label>
            <Slider id="trim-start" className="w-full" min={floor} max={ceiling} step={0.1}
              value={start} onChange={(e) => setStart(Math.min(Number(e.target.value), round(end - MIN_SEC)))} />
          </div>
          <div className="space-y-1">
            <Label htmlFor="trim-end">End ({clock(end)})</Label>
            <Slider id="trim-end" className="w-full" min={floor} max={ceiling} step={0.1}
              value={end} onChange={(e) => setEnd(Math.max(Number(e.target.value), round(start + MIN_SEC)))} />
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="text-muted-foreground">Length {length}s</span>
          <Button type="button" size="sm" variant="ghost" onClick={() => setStart((v) => Math.max(floor, round(v - 1)))}>Start 1s earlier</Button>
          <Button type="button" size="sm" variant="ghost" onClick={() => setEnd((v) => round(v + 1))}>End 1s later</Button>
          {recut && <Button type="button" size="sm" variant="ghost" onClick={() => { setStart(origStart); setEnd(origEnd); }}>Undo cut</Button>}
        </div>
        {lengthProblem && <p className="text-xs text-destructive">{lengthProblem}</p>}
      </fieldset>

      <fieldset className="grid gap-3 sm:grid-cols-2" disabled={disabled}>
        <div className="space-y-1 sm:col-span-2">
          <Label htmlFor="edit-title">Title</Label>
          <Input id="edit-title" value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} />
        </div>
        <div className="space-y-1">
          <Label htmlFor="edit-layout">Layout</Label>
          <Select id="edit-layout" className="h-9 w-full rounded-md border border-border bg-background px-2 text-sm" value={layout}
            onChange={(e) => setLayout(e.target.value)}>
            {LAYOUTS.map((value) => <option key={value} value={value}>{humanize(value)}</option>)}
          </Select>
          {(layout === 'PIP_FACECAM' || layout === 'TWO_SPEAKER_SPLIT') && (
            <p className="text-xs text-muted-foreground">
              {layout === 'PIP_FACECAM' ? 'Needs a facecam in the video.' : 'Needs two people on screen for most of the clip.'}{' '}
              If they cannot be found, the whole scene is shown instead.
            </p>
          )}
        </div>
        <div className="space-y-2 sm:col-span-2">
          <div className="flex items-center justify-between gap-3">
            <Label htmlFor="edit-crop">Crop the picture</Label>
            <Switch id="edit-crop" checked={crop !== null} onCheckedChange={(on) => setCrop(on ? (currentCrop ?? { x: 0.25, y: 0, width: 0.5, height: 1 }) : null)} />
          </div>
          {crop && <CropBoxEditor crop={crop} onChange={setCrop} thumbnail={clip.sourceVideo?.thumbnailUrl} />}
          {crop && sameCrop(crop, FULL) && <p className="text-xs text-muted-foreground">The box covers the whole picture, so nothing is cropped.</p>}
        </div>
        <div className="space-y-1">
          <Label htmlFor="edit-editing-style">Editing style</Label>
          <Select id="edit-editing-style" className="h-9 w-full rounded-md border border-border bg-background px-2 text-sm" value={styleId}
            onChange={(e) => setStyleId(e.target.value)}>
            <option value={PLAIN_STYLE_ID}>Plain captions (no style)</option>
            {styles.filter((style) => !style.locked || style.id === styleId).map((style) => <option key={style.id} value={style.id}>{style.name}</option>)}
            {styleId !== PLAIN_STYLE_ID && !styles.some((style) => style.id === styleId) && <option value={styleId}>Current style</option>}
          </Select>
          {styles.some((style) => style.locked) && <PlanOffer>Every other style is part of Starter.</PlanOffer>}
        </div>
        {styleId === PLAIN_STYLE_ID ? (
          <div className="space-y-1">
            <Label htmlFor="edit-style">Caption style</Label>
            <Select id="edit-style" className="h-9 w-full rounded-md border border-border bg-background px-2 text-sm" value={captionStyle}
              onChange={(e) => setCaptionStyle(e.target.value)}>
              {CAPTION_STYLES.map((value) => <option key={value} value={value}>{humanize(value)}</option>)}
            </Select>
          </div>
        ) : (
          <p className="self-end text-xs text-muted-foreground">
            {styles.find((style) => style.id === styleId) ? `${summarizeStyle(styles.find((style) => style.id === styleId)!.spec)}.` : 'The style this clip was made with.'}
          </p>
        )}
      </fieldset>

      <fieldset className="space-y-2" disabled={disabled}>
        <legend className="text-xs font-medium text-muted-foreground">Captions</legend>
        {!cues ? (
          <div className="flex flex-wrap items-center gap-2">
            <Button type="button" size="sm" variant="outline" onClick={() => void editCaptions()}>Write the captions myself</Button>
            {captionsError && (
              <span role="alert" className="text-xs text-destructive">Could not load the current captions. Try again.</span>
            )}
          </div>
        ) : (
          <div className="space-y-2">
            <p className="text-xs text-muted-foreground">Times in seconds. These replace the generated captions.</p>
            {cues.map((cue, index) => (
              <div key={index} className="grid grid-cols-[4.5rem_4.5rem_1fr_auto] items-center gap-2">
                <Input aria-label={`Caption ${index + 1} starts`} type="number" step={0.1} min={0} value={cue.startSec}
                  onChange={(e) => setCues(cues.map((c, i) => (i === index ? { ...c, startSec: Number(e.target.value) } : c)))} />
                <Input aria-label={`Caption ${index + 1} ends`} type="number" step={0.1} min={0} value={cue.endSec}
                  onChange={(e) => setCues(cues.map((c, i) => (i === index ? { ...c, endSec: Number(e.target.value) } : c)))} />
                <Input aria-label={`Caption ${index + 1} text`} value={cue.text} maxLength={300}
                  onChange={(e) => setCues(cues.map((c, i) => (i === index ? { ...c, text: e.target.value } : c)))} />
                <Button type="button" size="sm" variant="ghost" aria-label={`Remove caption ${index + 1}`}
                  onClick={() => setCues(cues.filter((_, i) => i !== index))}><Trash2 className="h-3.5 w-3.5" /></Button>
              </div>
            ))}
            <div className="flex gap-2">
              <Button type="button" size="sm" variant="ghost" onClick={() => {
                const last = cues.at(-1);
                const from = last ? last.endSec : 0;
                setCues([...cues, { startSec: from, endSec: round(Math.min(length, from + 2)), text: '' }]);
              }}><Plus className="mr-1 h-3.5 w-3.5" /> Add caption</Button>
              <Button type="button" size="sm" variant="ghost" onClick={() => setCues(null)}>Use generated captions</Button>
            </div>
          </div>
        )}
      </fieldset>

      <div className="space-y-1">
        <Label htmlFor="edit-notes">Note for the reviewer (optional)</Label>
        <Input id="edit-notes" value={notes} maxLength={500} disabled={disabled} onChange={(e) => setNotes(e.target.value)}
          placeholder="What you changed and why" />
      </div>
      {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
      {/* White, not lime: on the clip's page the lime button is the one that approves and posts. */}
      <Button variant="selected" disabled={disabled || Boolean(lengthProblem) || Object.keys(edits).length === 0}
        onClick={() => void submit('versions', { edits }, 'Making the new version.')}>
        {busy ? 'Saving…' : 'Make new version'}
      </Button>

      <div className="space-y-2 border-t border-border pt-4">
        <div className="flex items-center gap-2">
          <Wand2 className="h-4 w-4 text-muted-foreground" aria-hidden />
          <h4 className="text-xs font-medium">Change it with words</h4>
        </div>
        <p className="text-xs text-muted-foreground">Say what to change about the look or sound, for example &ldquo;bigger captions at the top, warmer colours, no sound effects&rdquo;.</p>
        <div className="flex flex-wrap gap-2">
          <Input aria-label="What to change" className="min-w-[16rem] flex-1" value={instructions} maxLength={1000} disabled={disabled}
            onChange={(e) => setInstructions(e.target.value)} placeholder="What should change?" />
          <Button type="button" size="sm" variant="outline" disabled={disabled || instructions.trim().length < 3}
            onClick={() => void submit('regenerate', { instructions: instructions.trim() }, 'Making a new version.')}>Make it</Button>
        </div>
      </div>

      <div className="space-y-2 border-t border-border pt-4">
        <div className="flex items-center gap-2">
          <Wand2 className="h-4 w-4 text-muted-foreground" aria-hidden />
          <h4 className="text-xs font-medium">Make it again at a set length</h4>
        </div>
        <p className="text-xs text-muted-foreground">Keeps the same moment in the middle and makes fresh captions and framing.</p>
        <div className="flex flex-wrap gap-2">
          {LENGTHS.map((sec) => (
            <Button key={sec} type="button" size="sm" variant="outline" disabled={disabled}
              onClick={() => void submit('regenerate', { durationSec: sec }, `Making a ${sec}-second version.`)}>{sec}s</Button>
          ))}
        </div>
      </div>
    </div>
  );
}
