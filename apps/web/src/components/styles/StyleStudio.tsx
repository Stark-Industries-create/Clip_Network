'use client';

import Link from 'next/link';
import React, { useCallback, useId, useRef, useState } from 'react';
import {
  AudioLines, Captions, ChevronDown, Film, Highlighter, Layers, Megaphone, MicOff, Music, Palette, Redo2, Repeat2, Scissors, Smile, Sparkles,
  Tag, Undo2, Volume2, Wand2, ZoomIn, Clapperboard, Gauge, FileText, Frame, Hash, Maximize2,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select } from '@/components/ui/select';
import { Slider } from '@/components/ui/slider';
import { Switch } from '@/components/ui/switch';
import { Tooltip } from '@/components/ui/tooltip';
import {
  CAPTION_ANIMATION_LABELS, CAPTION_ANIMATIONS, CAPTION_FONTS, CAPTION_POSITION_LABELS, CAPTION_POSITIONS, COLOR_PROFILE_LABELS, COLOR_PROFILES, DEPTH_WORD_LABELS,
  KEY_WORD_LOOKS, keyWordLook, LUT_IDS, LUT_LABELS, NO_TEMPLATES, SFX_PROFILE_LABELS, TRANSITION_LABELS, TRANSITIONS,
  type CaptionLook, type DepthWordLook, type EditingStyleSpec, type LutId, type Transition,
} from '@/lib/editing-style';
import { StudioStage } from './StudioStage';
import type { PreviewAspect } from './studio-data';

/** The style open in the studio. `id` is the saved style being changed; null for a new one. */
export interface Draft {
  id: string | null;
  name: string;
  description: string;
  instructions: string;
  spec: EditingStyleSpec;
}

/**
 * Undo and redo for the draft. Changes less than half a second apart (a slider being dragged, a name being
 * typed) count as one step. `reset` starts a fresh history, for example after switching styles.
 */
export function useDraftHistory() {
  const [state, setState] = useState<{ past: Draft[]; present: Draft | null; future: Draft[] }>({ past: [], present: null, future: [] });
  const last = useRef(0);
  const change = useCallback((next: Draft) => {
    const now = Date.now();
    const merge = now - last.current < 500;
    last.current = now;
    setState((s) => ({
      past: s.present && !merge ? [...s.past, s.present].slice(-50) : s.past,
      present: next, future: [],
    }));
  }, []);
  const undo = useCallback(() => setState((s) => (s.past.length && s.present
    ? { past: s.past.slice(0, -1), present: s.past[s.past.length - 1]!, future: [s.present, ...s.future] } : s)), []);
  const redo = useCallback(() => setState((s) => (s.future.length && s.present
    ? { past: [...s.past, s.present], present: s.future[0]!, future: s.future.slice(1) } : s)), []);
  const reset = useCallback((draft: Draft | null) => { last.current = 0; setState({ past: [], present: draft, future: [] }); }, []);
  return { draft: state.present, change, undo, redo, reset, canUndo: state.past.length > 0, canRedo: state.future.length > 0 };
}

/** One labelled control inside an expanded row. */
function Field({ label, htmlFor, children }: { label: string; htmlFor: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0 space-y-1">
      <Label htmlFor={htmlFor} className="text-xs text-muted-foreground">{label}</Label>
      {children}
    </div>
  );
}

/** An on/off setting inside an expanded row; the switch takes its name from the label text. */
function Toggle({ label, help, checked, onChange, disabled }: { label: string; help?: string; checked: boolean; onChange: (on: boolean) => void; disabled?: boolean }) {
  return (
    <div className="flex items-center justify-between gap-3">
      <div className="min-w-0">
        <p className="text-sm">{label}</p>
        {help && <p className="text-xs text-muted-foreground">{help}</p>}
      </div>
      <Switch aria-label={label} checked={checked} disabled={disabled} onCheckedChange={onChange} />
    </div>
  );
}

function ColorField({ id, label, value, onChange }: { id: string; label: string; value: string; onChange: (hex: string) => void }) {
  return (
    <Field label={label} htmlFor={id}>
      <div className="flex h-9 items-center gap-2 rounded-lg border border-input bg-background px-1.5">
        <input id={id} type="color" value={value} onChange={(e) => onChange(e.target.value.toUpperCase())}
          className="h-6 w-7 shrink-0 cursor-pointer rounded border-0 bg-transparent p-0" />
        <span className="truncate font-mono text-xs text-muted-foreground">{value}</span>
      </div>
    </Field>
  );
}

/**
 * One row of the settings panel: an icon, a name and a one-line summary that opens its detailed settings,
 * with an on/off switch beside it when the setting can be turned off.
 */
function StudioRow({ icon: Icon, title, summary, open, onToggle, on, onSwitch, switchDisabled, children }: {
  icon: React.ComponentType<{ className?: string }>;
  title: string;
  summary: string;
  open: boolean;
  onToggle: () => void;
  on?: boolean;
  onSwitch?: (on: boolean) => void;
  switchDisabled?: boolean;
  children?: React.ReactNode;
}) {
  const panelId = useId();
  // Rows with nothing more to show are plain text beside their switch, not a button that does nothing.
  const Header = children ? 'button' : 'div';
  const headerProps = children ? { type: 'button' as const, onClick: onToggle, 'aria-expanded': open, 'aria-controls': panelId } : {};
  return (
    <div className="border-b border-border last:border-b-0">
      <div className="flex items-center gap-3 px-3 py-2.5">
        <Header {...headerProps}
          className="group flex min-w-0 flex-1 items-center gap-3 rounded-md text-left focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring">
          <span className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border transition-all duration-150 ease-out motion-reduce:transition-none ${
            on === false ? 'border-border bg-transparent text-muted-foreground' : 'border-border bg-muted text-foreground'}`}>
            <Icon className="h-4 w-4" />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block text-sm font-medium">{title}</span>
            <span className="block truncate text-xs text-muted-foreground">{summary}</span>
          </span>
          {children && (
            <ChevronDown aria-hidden className={`h-4 w-4 shrink-0 text-muted-foreground transition-transform duration-150 ease-out motion-reduce:transition-none ${open ? 'rotate-180' : ''}`} />
          )}
        </Header>
        {onSwitch && <Switch aria-label={title} checked={Boolean(on)} disabled={switchDisabled} onCheckedChange={onSwitch} />}
      </div>
      {children && (
        <div id={panelId} inert={!open} className={`grid transition-all duration-150 ease-out motion-reduce:transition-none ${open ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0'}`}>
          <div className="overflow-hidden">
            <div className="space-y-3 px-3 pb-4 pl-14">{children}</div>
          </div>
        </div>
      )}
    </div>
  );
}

function Group({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section aria-label={title}>
      <h3 className="px-3 pb-1 pt-5 font-display text-sm font-semibold">{title}</h3>
      {children}
    </section>
  );
}

/**
 * The split-screen style studio: a top bar to name, undo and save; the settings panel on the left
 * (style, brand and automatic edits, each row opening its details); and the live preview on the right.
 * Every setting here is a field of the saved style (EditingStyleSpec); nothing is preview-only except the shape.
 */
export function StyleStudio({
  draft, onChange, history, onSave, saving, error, onDescribe, describing, planned,
  onReference, matching = false, referenceNote = '',
  canEdit, music, stockFootage, aspect, onAspect,
}: {
  draft: Draft;
  onChange: (draft: Draft) => void;
  history: { undo: () => void; redo: () => void; canUndo: boolean; canRedo: boolean };
  onSave: () => void;
  saving: boolean;
  error: string;
  onDescribe: (text: string) => Promise<boolean>;
  describing: boolean;
  planned: string[] | null;
  /** A reference video to take the pace and colour from; it is measured and deleted, never kept. */
  onReference?: (file: File) => void;
  matching?: boolean;
  referenceNote?: string;
  canEdit: boolean;
  music: { id: string; name: string }[];
  stockFootage: boolean;
  aspect: PreviewAspect;
  onAspect: (aspect: PreviewAspect) => void;
}) {
  const [open, setOpen] = useState<string | null>('captions');
  const [describe, setDescribe] = useState('');
  const referenceInput = useRef<HTMLInputElement>(null);
  const toggle = (id: string) => () => setOpen((current) => (current === id ? null : id));
  const spec = draft.spec;
  const c = spec.captions;
  const depth = spec.motion.depthWords;
  const templates = { ...NO_TEMPLATES, ...spec.templates };
  const sequence = templates.sequence;

  const setCaptions = (changes: Partial<CaptionLook>) => onChange({ ...draft, spec: { ...spec, captions: { ...c, ...changes } } });
  const setSpec = <K extends 'audio' | 'color' | 'motion'>(key: K, changes: Partial<EditingStyleSpec[K]>) =>
    onChange({ ...draft, spec: { ...spec, [key]: { ...spec[key], ...changes } } });
  const setTemplates = (changes: Partial<typeof templates>) => onChange({ ...draft, spec: { ...spec, templates: { ...templates, ...changes } } });

  async function applyDescribe() {
    if (describe.trim().length < 3) return;
    if (await onDescribe(describe.trim())) setDescribe('');
  }

  // Ctrl/Cmd+Z and Ctrl/Cmd+Shift+Z (or Ctrl+Y) outside text fields, which keep their own undo.
  const onKeyDown = (e: React.KeyboardEvent) => {
    const target = e.target as HTMLElement;
    if (!(e.ctrlKey || e.metaKey) || target.closest('input[type="text"], input:not([type]), textarea')) return;
    const key = e.key.toLowerCase();
    if (key === 'z' && !e.shiftKey) { e.preventDefault(); history.undo(); }
    if ((key === 'z' && e.shiftKey) || key === 'y') { e.preventDefault(); history.redo(); }
  };

  const zoomSummary = spec.motion.punchIns ? `Up to ${spec.motion.punchIns} per clip, ${spec.motion.punchInZoomPct}%` : 'Off';
  const track = music.find((m) => m.id === spec.audio.musicTrackId);
  const musicOn = Boolean(spec.audio.musicTrackId || spec.audio.pulseScore);

  return (
    <section aria-label="Style studio" onKeyDown={onKeyDown} className="overflow-hidden rounded-xl border border-border bg-card">
      {/* Top bar: its name, undo/redo, and saving. */}
      <div className="flex flex-wrap items-end gap-3 border-b border-border p-3 sm:p-4">
        <div className="w-full min-w-0 flex-1 space-y-1 sm:w-auto sm:min-w-[12rem] sm:max-w-md">
          <Label htmlFor="studio-name" className="text-xs text-muted-foreground">{draft.id ? 'Style name' : 'Name for your new style'}</Label>
          <Input id="studio-name" value={draft.name} maxLength={60} disabled={!canEdit} onChange={(e) => onChange({ ...draft, name: e.target.value })} />
        </div>
        <div className="flex items-center gap-1">
          <Tooltip content="Undo (Ctrl+Z)">
            <Button variant="ghost" size="icon" aria-label="Undo" disabled={!history.canUndo} onClick={history.undo}><Undo2 className="h-4 w-4" /></Button>
          </Tooltip>
          <Tooltip content="Redo (Ctrl+Shift+Z)" align="end">
            <Button variant="ghost" size="icon" aria-label="Redo" disabled={!history.canRedo} onClick={history.redo}><Redo2 className="h-4 w-4" /></Button>
          </Tooltip>
        </div>
        {canEdit && (
          <div className="flex w-full gap-2 sm:ml-auto sm:w-auto">
            <Button className="flex-1 font-semibold sm:flex-none" disabled={saving || draft.name.trim().length < 2} onClick={onSave}>
              {saving ? 'Saving…' : draft.id ? 'Save changes' : 'Save style'}
            </Button>
          </div>
        )}
        {error && <p role="alert" className="w-full text-sm text-destructive">{error}</p>}
        {!draft.id && canEdit && (
          <p className="w-full text-xs text-muted-foreground">Presets can&apos;t be changed, so saving makes a new style of your own.</p>
        )}
      </div>

      <div className="grid lg:grid-cols-[360px_minmax(0,1fr)]">
        {/* Settings panel. On phones it sits above the preview. */}
        <fieldset disabled={!canEdit} className="min-w-0 border-b border-border lg:border-b-0 lg:border-r">
          <legend className="sr-only">Style settings</legend>
          <div className="space-y-2 border-b border-border p-3">
            <Label htmlFor="studio-describe" className="flex items-center gap-1.5 text-xs text-muted-foreground"><Sparkles className="h-3.5 w-3.5" aria-hidden /> Describe a change</Label>
            <div className="flex gap-2">
              <Input id="studio-describe" value={describe} maxLength={1000} placeholder="e.g. bigger captions at the top, warmer"
                onChange={(e) => setDescribe(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') void applyDescribe(); }} />
              <Button variant="outline" size="icon" aria-label="Apply description" disabled={describing || describe.trim().length < 3} onClick={() => void applyDescribe()}>
                <Wand2 className="h-4 w-4" />
              </Button>
            </div>
            {onReference && (
              <>
                <input ref={referenceInput} type="file" accept="video/mp4,video/quicktime,video/webm" className="sr-only" tabIndex={-1} aria-hidden
                  onChange={(e) => { const file = e.target.files?.[0]; e.target.value = ''; if (file) onReference(file); }} />
                <Button variant="ghost" size="sm" className="h-7 px-2 text-xs" disabled={matching} onClick={() => referenceInput.current?.click()}>
                  <Film className="mr-1.5 h-3.5 w-3.5" aria-hidden />{matching ? 'Measuring the video…' : 'Match a video you like'}
                </Button>
              </>
            )}
            {planned && planned.length > 0 && <p role="status" className="text-xs text-muted-foreground">Changed: {planned.join(', ')}.</p>}
            {referenceNote && <p className="text-xs text-muted-foreground">{referenceNote}</p>}
            {planned && planned.length === 0 && (
              <p role="status" className="text-xs text-warning">Nothing changed. Try words like &ldquo;bigger captions&rdquo; or &ldquo;black and white&rdquo;.</p>
            )}
          </div>

          <Group title="Style">
            <StudioRow icon={FileText} title="About" summary={draft.description || 'Add a short description'} open={open === 'about'} onToggle={toggle('about')}>
              <Field label="Description (optional)" htmlFor="studio-description">
                <Input id="studio-description" value={draft.description} maxLength={200} onChange={(e) => onChange({ ...draft, description: e.target.value })} />
              </Field>
            </StudioRow>
            <StudioRow icon={Captions} title="Captions" open={open === 'captions'} onToggle={toggle('captions')}
              summary={c.enabled ? `${c.font}, ${CAPTION_ANIMATION_LABELS[c.animation].toLowerCase()}` : 'Off'}
              on={c.enabled} onSwitch={(v) => setCaptions({ enabled: v })}>
              <div className="grid grid-cols-2 gap-3">
                <Field label="Font" htmlFor="cap-font">
                  <Select id="cap-font" size="sm" value={c.font} onChange={(e) => setCaptions({ font: e.target.value as CaptionLook['font'] })}>
                    {CAPTION_FONTS.map((f) => <option key={f} value={f}>{f}</option>)}
                  </Select>
                </Field>
                <Field label="Position" htmlFor="cap-position">
                  <Select id="cap-position" size="sm" value={c.position} onChange={(e) => setCaptions({ position: e.target.value as CaptionLook['position'] })}>
                    {CAPTION_POSITIONS.map((p) => <option key={p} value={p}>{CAPTION_POSITION_LABELS[p]}</option>)}
                  </Select>
                </Field>
              </div>
              <Field label="Animation" htmlFor="cap-animation">
                <Select id="cap-animation" size="sm" value={c.animation} onChange={(e) => setCaptions({ animation: e.target.value as CaptionLook['animation'] })}>
                  {CAPTION_ANIMATIONS.map((a) => <option key={a} value={a}>{CAPTION_ANIMATION_LABELS[a]}</option>)}
                </Select>
              </Field>
              <Field label="Key word" htmlFor="cap-key-word">
                <Select id="cap-key-word" size="sm" value={keyWordLook(c)} onChange={(e) => {
                  const look = e.target.value as keyof typeof KEY_WORD_LOOKS | 'CUSTOM';
                  if (look === 'CUSTOM') return;
                  const chosen = KEY_WORD_LOOKS[look];
                  setCaptions({ starWord: chosen.starWord, accent: chosen.accent ? { ...chosen.accent } : null });
                }}>
                  {(Object.keys(KEY_WORD_LOOKS) as (keyof typeof KEY_WORD_LOOKS)[]).map((k) => <option key={k} value={k}>{KEY_WORD_LOOKS[k].label}</option>)}
                  {keyWordLook(c) === 'CUSTOM' && <option value="CUSTOM">Custom</option>}
                </Select>
              </Field>
              <div className="grid grid-cols-2 gap-3">
                <Field label={`Size (${c.sizePx})`} htmlFor="cap-size">
                  <Slider id="cap-size" min={32} max={110} value={c.sizePx} onChange={(e) => setCaptions({ sizePx: Number(e.target.value) })} />
                </Field>
                <Field label={`Outline (${c.outlinePx})`} htmlFor="cap-outline">
                  <Slider id="cap-outline" min={0} max={24} value={c.outlinePx} onChange={(e) => setCaptions({ outlinePx: Number(e.target.value) })} />
                </Field>
                <Field label={`Words per line (${c.wordsPerLine})`} htmlFor="cap-words">
                  <Slider id="cap-words" min={1} max={6} value={c.wordsPerLine} onChange={(e) => setCaptions({ wordsPerLine: Number(e.target.value) })} />
                </Field>
                <Field label={`Lines (${c.lines})`} htmlFor="cap-lines">
                  <Slider id="cap-lines" min={1} max={3} value={c.lines} onChange={(e) => setCaptions({ lines: Number(e.target.value) })} />
                </Field>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <ColorField id="cap-text" label="Text" value={c.textColor} onChange={(v) => setCaptions({ textColor: v })} />
                <ColorField id="cap-spoken" label="Spoken word" value={c.highlightColor} onChange={(v) => setCaptions({ highlightColor: v })} />
                <ColorField id="cap-outline-color" label="Outline" value={c.outlineColor} onChange={(v) => setCaptions({ outlineColor: v })} />
              </div>
              <Toggle label="Bold" checked={c.bold} onChange={(v) => setCaptions({ bold: v })} />
              <Toggle label="Capital letters" checked={c.uppercase} onChange={(v) => setCaptions({ uppercase: v })} />
              <Toggle label="Box behind captions" checked={c.background} onChange={(v) => setCaptions({ background: v })} />
              {c.background && (
                <div className="grid grid-cols-2 gap-3">
                  <ColorField id="cap-box" label="Box colour" value={c.backgroundColor} onChange={(v) => setCaptions({ backgroundColor: v })} />
                  <Field label={`Box strength (${c.backgroundOpacity}%)`} htmlFor="cap-opacity">
                    <Slider id="cap-opacity" min={0} max={100} value={c.backgroundOpacity} onChange={(e) => setCaptions({ backgroundOpacity: Number(e.target.value) })} />
                  </Field>
                </div>
              )}
            </StudioRow>
            <StudioRow icon={Film} title="Scene rules" open={open === 'sequence'} onToggle={toggle('sequence')}
              summary={!sequence ? 'Off' : sequence.trigger === 'MEASURE' ? 'Measurements' : sequence.trigger === 'STEPS' ? 'Ordered steps' : 'Questions'}>
              <Field label="Show a graphic on" htmlFor="sequence-trigger">
                <Select id="sequence-trigger" size="sm" value={sequence?.trigger ?? ''} onChange={e => {
                  const trigger = e.target.value as NonNullable<typeof sequence>['trigger'] | '';
                  if (!trigger) return setTemplates({ sequence: undefined });
                  setTemplates({ sequence: { trigger, limit: trigger === 'STEPS' ? 5 : 2,
                    gapSec: trigger === 'STEPS' ? 3 : 7, sound: trigger !== 'QUESTION' } });
                }}>
                  <option value="">Off</option>
                  <option value="QUESTION">A spoken question</option>
                  <option value="MEASURE">A number with a unit</option>
                  <option value="STEPS">Consecutive steps</option>
                </Select>
              </Field>
              {sequence && <>
                {(templates.studio || templates.hookTitle || templates.lowerThird || templates.endCard || aspect !== '9:16' || c.position !== 'BOTTOM') &&
                  <p role="status" className="text-xs text-amber-600">Scene rules are inactive. Use 9:16, bottom captions and a preset without Studio scenes, headlines, credits or end cards.</p>}
                <Field label={`Maximum graphics · ${sequence.limit}`} htmlFor="scene-limit">
                  <Slider id="scene-limit" min={sequence.trigger === 'STEPS' ? 2 : 1} max={5} value={sequence.limit}
                    onChange={e => setTemplates({ sequence: {...sequence,limit:Number(e.target.value)} })} />
                </Field>
                <Field label={`Minimum spacing · ${sequence.gapSec}s`} htmlFor="scene-gap">
                  <Slider id="scene-gap" min={3} max={15} value={sequence.gapSec}
                    onChange={e => setTemplates({ sequence: {...sequence,gapSec:Number(e.target.value)} })} />
                </Field>
                <Toggle label="Sound on graphic entry only" checked={sequence.sound}
                  onChange={sound => setTemplates({ sequence: {...sequence,sound} })} />
                <p className="text-xs text-muted-foreground">Requires vertical video and bottom captions. Unmatched lines stay on the speaker. {sequence.sound && spec.audio.sfx === 'OFF' && 'Turn on sound effects to hear entries.'}</p>
              </>}
            </StudioRow>
            <StudioRow icon={Megaphone} title="Auto headline" summary={templates.hookTitle ? "The clip's title over the first seconds" : 'Off'}
              open={false} onToggle={() => undefined} on={templates.hookTitle} onSwitch={(v) => setTemplates({ hookTitle: v })} />
            <StudioRow icon={Hash} title="Numbers on cards" summary={templates.statCards ? 'Money, percentages and counts pop up as they are said' : 'Off'}
              open={false} onToggle={() => undefined} on={Boolean(templates.statCards)} onSwitch={(v) => setTemplates({ statCards: v })} />
            <StudioRow icon={Maximize2} title="Full-screen words" open={open === 'cards'} onToggle={toggle('cards')}
              summary={!templates.wordCards ? 'Off' : templates.wordCards.look === 'CUT' ? 'On a flat colour' : 'Over the picture, blurred and dimmed'}
              on={Boolean(templates.wordCards)} onSwitch={(v) => setTemplates({ wordCards: v ? { look: 'CUT', limit: 3, font: 'Anton' } : undefined })}>
              <Field label="Behind the words" htmlFor="cards-look">
                <Select id="cards-look" size="sm" value={templates.wordCards?.look ?? 'CUT'} disabled={!templates.wordCards}
                  onChange={(e) => setTemplates({ wordCards: e.target.value === 'VEIL'
                    ? { look: 'VEIL', limit: templates.wordCards?.limit ?? 3, font: 'Instrument Serif' } : { look: 'CUT', limit: templates.wordCards?.limit ?? 3, font: 'Anton' } })}>
                  <option value="CUT">A flat colour</option>
                  <option value="VEIL">The picture, blurred and dimmed</option>
                </Select>
              </Field>
              <Field label={`At most ${templates.wordCards?.limit ?? 3} in a clip`} htmlFor="cards-limit">
                <Slider id="cards-limit" min={1} max={4} value={templates.wordCards?.limit ?? 3} disabled={!templates.wordCards}
                  onChange={(e) => templates.wordCards && setTemplates({ wordCards: { ...templates.wordCards, limit: Number(e.target.value) } })} />
              </Field>
            </StudioRow>
            <StudioRow icon={Frame} title="Framed speaker" summary={!templates.canvas ? 'Off'
              : aspect !== '9:16' || c.position !== 'BOTTOM' ? 'Needs 9:16 and captions at the bottom' : 'On the caption box colour, with the title above'}
              open={false} onToggle={() => undefined} on={Boolean(templates.canvas)}
              onSwitch={(v) => setTemplates({ canvas: v ? { font: c.font, uppercase: c.uppercase } : undefined })} />
            <StudioRow icon={Palette} title="Colour" open={open === 'color'} onToggle={toggle('color')}
              summary={[COLOR_PROFILE_LABELS[spec.color.profile], spec.color.lut ? LUT_LABELS[spec.color.lut] : null].filter(Boolean).join(' + ')}>
              <div className="grid grid-cols-2 gap-3">
                <Field label="Look" htmlFor="color-profile">
                  <Select id="color-profile" size="sm" value={spec.color.profile} onChange={(e) => setSpec('color', { profile: e.target.value as EditingStyleSpec['color']['profile'] })}>
                    {COLOR_PROFILES.map((p) => <option key={p} value={p}>{COLOR_PROFILE_LABELS[p]}</option>)}
                  </Select>
                </Field>
                <Field label={`Strength (${spec.color.intensity}%)`} htmlFor="color-strength">
                  <Slider id="color-strength" min={0} max={100} value={spec.color.intensity} disabled={spec.color.profile === 'NONE'}
                    onChange={(e) => setSpec('color', { intensity: Number(e.target.value) })} />
                </Field>
                <Field label="Grade" htmlFor="color-grade">
                  <Select id="color-grade" size="sm" value={spec.color.lut ?? ''} onChange={(e) => setSpec('color', { lut: (e.target.value || null) as LutId | null })}>
                    <option value="">No grade</option>
                    {LUT_IDS.map((id) => <option key={id} value={id}>{LUT_LABELS[id]}</option>)}
                  </Select>
                </Field>
                <Field label={`Grade strength (${spec.color.lutStrength ?? 100}%)`} htmlFor="grade-strength">
                  <Slider id="grade-strength" min={0} max={100} value={spec.color.lutStrength ?? 100} disabled={!spec.color.lut}
                    onChange={(e) => setSpec('color', { lutStrength: Number(e.target.value) })} />
                </Field>
              </div>
            </StudioRow>
            <StudioRow icon={Gauge} title="Progress bar" open={open === 'progress'} onToggle={toggle('progress')}
              summary={templates.progressBar ? `Along the ${templates.progressBar === 'TOP' ? 'top' : 'bottom'}, in the highlight colour` : 'Off'}
              on={Boolean(templates.progressBar)} onSwitch={(v) => setTemplates({ progressBar: v ? 'BOTTOM' : null })}>
              <Field label="Where" htmlFor="progress-where">
                <Select id="progress-where" size="sm" value={templates.progressBar ?? 'BOTTOM'} disabled={!templates.progressBar}
                  onChange={(e) => setTemplates({ progressBar: e.target.value === 'TOP' ? 'TOP' : 'BOTTOM' })}>
                  <option value="TOP">At the top</option>
                  <option value="BOTTOM">At the bottom</option>
                </Select>
              </Field>
            </StudioRow>
          </Group>

          <Group title="Brand">
            <StudioRow icon={Tag} title="Intro name tag" summary={templates.lowerThird ? "The creator's name slides in near the start" : 'Off'}
              open={false} onToggle={() => undefined} on={templates.lowerThird} onSwitch={(v) => setTemplates({ lowerThird: v })} />
            <StudioRow icon={Clapperboard} title="Outro card" open={open === 'outro'} onToggle={toggle('outro')}
              summary={templates.endCard ? `“${templates.endCard}”` : 'Off'} on={Boolean(templates.endCard)}
              onSwitch={(v) => setTemplates({ endCard: v ? 'Follow for more' : null })}>
              <Field label="Closing text" htmlFor="end-card">
                <Input id="end-card" maxLength={60} value={templates.endCard ?? ''} disabled={!templates.endCard}
                  onChange={(e) => setTemplates({ endCard: e.target.value.trim() ? e.target.value : null })} />
              </Field>
            </StudioRow>
            <StudioRow icon={Music} title="Music" open={open === 'music'} onToggle={toggle('music')}
              summary={musicOn ? `${track?.name ?? (spec.audio.pulseScore ? 'Low pulse' : 'Library track')}, ${spec.audio.musicVolumeDb ?? -18} dB` : 'No music'}
              on={musicOn}
              onSwitch={(v) => setSpec('audio', { musicTrackId: v ? music[0]?.id ?? null : null, pulseScore: v && !music.length })}>
              <Field label="Track" htmlFor="music-track">
                <Select id="music-track" size="sm" value={spec.audio.musicTrackId ?? (spec.audio.pulseScore ? 'PULSE' : '')} onChange={(e) => setSpec('audio', { pulseScore: e.target.value === 'PULSE', musicTrackId: e.target.value === 'PULSE' ? null : e.target.value || null })}>
                  <option value="">No music</option>
                  <option value="PULSE">Low pulse · 96 BPM</option>
                  {music.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
                </Select>
              </Field>
              {music.length === 0 && (
                <p className="text-xs text-muted-foreground">Upload music you have the rights to in <Link className="underline" href="/settings/media">Media library</Link>.</p>
              )}
              <Field label={`Level (${spec.audio.musicVolumeDb ?? -18} dB)`} htmlFor="music-volume">
                <Slider id="music-volume" min={-30} max={-6} value={spec.audio.musicVolumeDb ?? -18} disabled={!musicOn}
                  onChange={(e) => setSpec('audio', { musicVolumeDb: Number(e.target.value) })} />
              </Field>
              <Toggle label="Quieter while someone speaks" checked={spec.audio.duckMusic ?? true} disabled={!musicOn}
                onChange={(v) => setSpec('audio', { duckMusic: v })} />
            </StudioRow>
          </Group>

          <Group title="Automatic edits">
            <StudioRow icon={Scissors} title="Remove pauses" open={open === 'pauses'} onToggle={toggle('pauses')}
              summary={spec.motion.removePauses ? `Silences cut, ${TRANSITION_LABELS[spec.motion.transition ?? 'CUT'].toLowerCase()}` : 'Off'}
              on={spec.motion.removePauses ?? false} onSwitch={(v) => setSpec('motion', { removePauses: v })}>
              <p className="text-xs text-muted-foreground">Cuts out silences longer than about half a second.</p>
              <Field label="Between cuts" htmlFor="transition">
                <Select id="transition" size="sm" value={spec.motion.transition ?? 'CUT'} disabled={!spec.motion.removePauses}
                  onChange={(e) => setSpec('motion', { transition: e.target.value as Transition })}>
                  {TRANSITIONS.map((t) => <option key={t} value={t}>{TRANSITION_LABELS[t]}</option>)}
                </Select>
              </Field>
            </StudioRow>
            <StudioRow icon={MicOff} title="Remove filler words" summary={spec.motion.removeFillers ? '“Um”, “uh” and “er” cut from video and captions' : 'Off'}
              open={false} onToggle={() => undefined} on={spec.motion.removeFillers ?? false} onSwitch={(v) => setSpec('motion', { removeFillers: v })} />
            <StudioRow icon={Repeat2} title="Cold open" summary={spec.motion.coldOpen ? 'A short repeat of the peak line, then the clip in order' : 'Off'}
              open={false} onToggle={() => undefined} on={spec.motion.coldOpen ?? false} onSwitch={(v) => setSpec('motion', { coldOpen: v })} />
            <StudioRow icon={Highlighter} title="Keyword highlight" open={open === 'keywords'} onToggle={toggle('keywords')}
              summary={c.keywordHighlight ? 'Numbers, topics and long words' : 'Off'} on={c.keywordHighlight} onSwitch={(v) => setCaptions({ keywordHighlight: v })}>
              <ColorField id="cap-highlight" label="Highlight colour (shared with the spoken word)" value={c.highlightColor} onChange={(v) => setCaptions({ highlightColor: v })} />
            </StudioRow>
            <StudioRow icon={Smile} title="Emojis" summary={c.emoji ? 'A symbol after words like “money” or “love”' : 'Off'}
              open={false} onToggle={() => undefined} on={c.emoji} onSwitch={(v) => setCaptions({ emoji: v })} />
            <StudioRow icon={ZoomIn} title="Auto zoom" open={open === 'zoom'} onToggle={toggle('zoom')} summary={zoomSummary}
              on={spec.motion.punchIns > 0} onSwitch={(v) => setSpec('motion', { punchIns: v ? 2 : 0 })}>
              <p className="text-xs text-muted-foreground">A quick zoom on emphatic sentences, at least four seconds apart.</p>
              <div className="grid grid-cols-2 gap-3">
                <Field label={`At most (${spec.motion.punchIns})`} htmlFor="zoom-count">
                  <Slider id="zoom-count" min={0} max={4} value={spec.motion.punchIns} onChange={(e) => setSpec('motion', { punchIns: Number(e.target.value) })} />
                </Field>
                <Field label={`Zoom (${spec.motion.punchInZoomPct}%)`} htmlFor="zoom-amount">
                  <Slider id="zoom-amount" min={105} max={130} value={spec.motion.punchInZoomPct} disabled={spec.motion.punchIns === 0}
                    onChange={(e) => setSpec('motion', { punchInZoomPct: Number(e.target.value) })} />
                </Field>
              </div>
              <Toggle label="Black and white while zoomed" help="Colour returns when the zoom ends." checked={spec.motion.monoPunchIns ?? false}
                disabled={spec.motion.punchIns === 0 && (spec.motion.zoomRhythm ?? 'OFF') === 'OFF'} onChange={(v) => setSpec('motion', { monoPunchIns: v })} />
            </StudioRow>
            <StudioRow icon={Layers} title="Words behind the speaker" open={open === 'depth'} onToggle={toggle('depth')}
              summary={depth ? `Up to ${depth.limit} per clip, ${DEPTH_WORD_LABELS[depth.look].toLowerCase()}` : 'Off'} on={!!depth}
              onSwitch={(v) => setSpec('motion', { depthWords: v ? { look: 'LIGHT', limit: 2 } : undefined })}>
              <Field label="Look" htmlFor="depth-look">
                <Select id="depth-look" size="sm" value={depth?.look ?? 'LIGHT'} disabled={!depth}
                  onChange={(e) => setSpec('motion', { depthWords: { ...depth, limit: depth?.limit ?? 2, look: e.target.value as DepthWordLook } })}>
                  {(Object.keys(DEPTH_WORD_LABELS) as DepthWordLook[]).map((look) => <option key={look} value={look}>{DEPTH_WORD_LABELS[look]}</option>)}
                </Select>
              </Field>
              <Field label={`At most per clip (${depth?.limit ?? 0})`} htmlFor="depth-count">
                <Slider id="depth-count" min={1} max={4} value={depth?.limit ?? 2} disabled={!depth}
                  onChange={(e) => setSpec('motion', { depthWords: { ...depth, look: depth?.look ?? 'LIGHT', limit: Number(e.target.value) } })} />
              </Field>
              <p className="text-xs text-muted-foreground">
                Uses the highlight colour. Works on vertical clips with one clear person; other moments stay as they are.
              </p>
            </StudioRow>
            <StudioRow icon={Volume2} title="Sound effects" open={open === 'sfx'} onToggle={toggle('sfx')} summary={SFX_PROFILE_LABELS[spec.audio.sfx]}
              on={spec.audio.sfx !== 'OFF'} onSwitch={(v) => setSpec('audio', { sfx: v ? 'SUBTLE' : 'OFF' })}>
              <Field label="Strength" htmlFor="sfx">
                <Select id="sfx" size="sm" value={spec.audio.sfx === 'OFF' ? 'SUBTLE' : spec.audio.sfx} disabled={spec.audio.sfx === 'OFF'}
                  onChange={(e) => setSpec('audio', { sfx: e.target.value as EditingStyleSpec['audio']['sfx'] })}>
                  <option value="SUBTLE">Quiet</option>
                  <option value="PUNCHY">Punchy</option>
                </Select>
              </Field>
              <p className="text-xs text-muted-foreground">Speech always stays louder. Effects uploaded to the media library replace the built-in ones.</p>
            </StudioRow>
            <StudioRow icon={Film} title="Cutaway shots" open={open === 'broll'} onToggle={toggle('broll')}
              summary={spec.motion.broll ? `Up to ${spec.motion.broll} per clip` : 'Off'} on={(spec.motion.broll ?? 0) > 0}
              onSwitch={(v) => setSpec('motion', { broll: v ? 1 : 0 })}>
              <Field label={`At most per clip (${spec.motion.broll ?? 0})`} htmlFor="broll">
                <Slider id="broll" min={0} max={3} value={spec.motion.broll ?? 0} onChange={(e) => setSpec('motion', { broll: Number(e.target.value) })} />
              </Field>
              <p className="text-xs text-muted-foreground">
                {spec.motion.contextPanels ? 'Try tagged clips and screenshots first, then look for matching footage in the recording. If nothing matches, stay on the speaker.' :
                  `Up to 3 seconds of footage over the speaker. Your media library comes first. ${stockFootage ? 'Stock footage is available as a fallback.' : 'Stock footage is unavailable.'}`}
              </p>
            </StudioRow>
            <StudioRow icon={AudioLines} title="Voice cleanup" open={open === 'audio'} onToggle={toggle('audio')}
              summary={[spec.audio.denoise && 'noise removed', spec.audio.voiceEq && 'clearer voice', spec.audio.compress && 'levels evened'].filter(Boolean).join(', ') || 'Off'}>
              <Toggle label="Remove background noise" help="Fans, hum and hiss." checked={spec.audio.denoise} onChange={(v) => setSpec('audio', { denoise: v })} />
              <Toggle label="Clearer voice" help="Cuts rumble and lifts speech." checked={spec.audio.voiceEq} onChange={(v) => setSpec('audio', { voiceEq: v })} />
              <Toggle label="Even out loud and quiet speech" checked={spec.audio.compress} onChange={(v) => setSpec('audio', { compress: v })} />
            </StudioRow>
          </Group>
          <p className="border-t border-border px-3 py-3 text-xs text-muted-foreground">
            Clip layout and shape are chosen per clip in the editor.
          </p>
        </fieldset>

        {/* Live preview. Stays in view on wide screens while the panel scrolls. */}
        <div className="min-w-0 bg-background/40 p-4 sm:p-6">
          <div className="lg:sticky lg:top-4">
            <StudioStage spec={spec} aspect={aspect} onAspect={onAspect} editable={canEdit} onPosition={(position) => setCaptions({ position })} />
          </div>
        </div>
      </div>
    </section>
  );
}
