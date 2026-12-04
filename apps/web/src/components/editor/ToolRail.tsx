'use client';

import { useState, type ReactNode } from 'react';
import {
  CAPTION_ANIMATION_LABELS, CAPTION_ANIMATIONS, CAPTION_FONTS, CAPTION_POSITION_LABELS, CAPTION_POSITIONS, COLOR_PROFILE_LABELS,
  COLOR_PROFILES, LUT_IDS, LUT_LABELS, NO_TEMPLATES, SFX_PROFILE_LABELS, SFX_PROFILES, TRANSITION_LABELS,
  TRANSITIONS, type CaptionLook, type EditingStyleSpec,
} from '@clip-network/shared';
import { Button } from '@/components/ui/button';
import { Select as UiSelect } from '@/components/ui/select';
import { Slider } from '@/components/ui/slider';

export interface StyleChoice { id: string | null; spec: EditingStyleSpec | null }
export interface StyleOption { id: string; name: string; description?: string | null; spec: EditingStyleSpec }

type Tab = 'captions' | 'elements' | 'text' | 'crop' | 'colour' | 'audio';
const TABS: Tab[] = ['captions', 'elements', 'text', 'crop', 'colour', 'audio'];

/**
 * The editor's tools for the clip's look: caption presets and type, graphics and motion, colour and sound. Every
 * change is part of the draft (undoable) and shows in the preview; "Save as style" keeps the look for other clips.
 * `onChange` gets a key naming what changed, so dragging one slider counts as one change.
 */
export function ToolRail({ style, presets, editable, onChange, onSave, crop, text, music }: {
  style: StyleChoice;
  presets: StyleOption[];
  editable: boolean;
  /** The Crop and Text tabs, drawn by the page (they edit framing and text boxes, not the look). */
  crop: ReactNode;
  text: ReactNode;
  /** Music tracks in the workspace's library. */
  music: { id: string; name: string }[];
  onChange: (next: StyleChoice, key: string) => void;
  onSave: (name: string) => Promise<string | null>;
}) {
  const [tab, setTab] = useState<Tab>('captions');
  const [saveName, setSaveName] = useState('');
  const [saveState, setSaveState] = useState<string | null>(null);
  const spec = style.spec;
  const set = (key: string, next: EditingStyleSpec) => onChange({ id: style.id, spec: next }, key);
  const captions = (key: keyof CaptionLook, value: CaptionLook[keyof CaptionLook]) => spec && set(`captions.${key}`, { ...spec, captions: { ...spec.captions, [key]: value } });
  const templates = spec?.templates ?? NO_TEMPLATES;

  return (
    <div className="flex min-h-0 flex-1 flex-col text-xs">
      <div className="grid grid-cols-3 border-b border-border text-[11px] font-semibold" role="tablist">
        {TABS.map((name) => (
          <button key={name} type="button" role="tab" aria-selected={tab === name} onClick={() => setTab(name)}
            className={`px-1 py-2 capitalize ${tab === name ? 'border-b-2 border-primary' : 'text-muted-foreground hover:text-foreground'}`}>{name}</button>
        ))}
      </div>
      <fieldset disabled={!editable} className="min-h-0 flex-1 space-y-4 overflow-y-auto p-3 disabled:opacity-60">
        {tab === 'captions' && (
          <>
            <Section title="Style">
              <div className="grid grid-cols-2 gap-1.5">
                {presets.map((option) => (
                  <button key={option.id} type="button" title={option.description ?? undefined}
                    onClick={() => onChange({ id: option.id, spec: option.spec }, `preset.${option.id}`)}
                    className={`rounded-md border px-2 py-1.5 text-left ${style.id === option.id ? 'border-primary bg-primary/10' : 'border-border hover:bg-secondary'}`}>
                    {option.name}
                  </button>
                ))}
                <button type="button" onClick={() => onChange({ id: 'plain', spec: null }, 'preset.plain')}
                  className={`rounded-md border px-2 py-1.5 text-left ${!spec ? 'border-primary bg-primary/10' : 'border-border hover:bg-secondary'}`}>Plain captions</button>
              </div>
            </Section>
            {!spec ? (
              <p className="text-muted-foreground">Plain captions use the clip&apos;s caption preset. Pick a style to change type, colour, graphics and sound.</p>
            ) : (
              <>
                <Toggle label="Show captions" checked={spec.captions.enabled} onChange={(v) => captions('enabled', v)} />
                <Section title="Type">
                  <Select label="Font" value={spec.captions.font} options={CAPTION_FONTS.map((f) => [f, f])} onChange={(v) => captions('font', v as CaptionLook['font'])} />
                  <Range label="Size" min={32} max={110} value={spec.captions.sizePx} onChange={(v) => captions('sizePx', v)} />
                  <Toggle label="Bold" checked={spec.captions.bold} onChange={(v) => captions('bold', v)} />
                  <Toggle label="Capitals" checked={spec.captions.uppercase} onChange={(v) => captions('uppercase', v)} />
                  <Range label="Words per line" min={1} max={6} value={spec.captions.wordsPerLine} onChange={(v) => captions('wordsPerLine', v)} />
                  <Range label="Lines" min={1} max={3} value={spec.captions.lines} onChange={(v) => captions('lines', v)} />
                  <Select label="Position" value={spec.captions.position} options={CAPTION_POSITIONS.map((p) => [p, CAPTION_POSITION_LABELS[p]])}
                    onChange={(v) => captions('position', v as CaptionLook['position'])} />
                </Section>
                <Section title="Colour">
                  <Colour label="Text" value={spec.captions.textColor} onChange={(v) => captions('textColor', v)} />
                  <Colour label="Highlight" value={spec.captions.highlightColor} onChange={(v) => captions('highlightColor', v)} />
                  <Colour label="Outline" value={spec.captions.outlineColor} onChange={(v) => captions('outlineColor', v)} />
                  <Range label="Outline width" min={0} max={12} value={spec.captions.outlinePx} onChange={(v) => captions('outlinePx', v)} />
                  <Range label="Shadow" min={0} max={8} value={spec.captions.shadowPx} onChange={(v) => captions('shadowPx', v)} />
                  <Toggle label="Box behind the words" checked={spec.captions.background} onChange={(v) => captions('background', v)} />
                  {spec.captions.background && (
                    <>
                      <Colour label="Box" value={spec.captions.backgroundColor} onChange={(v) => captions('backgroundColor', v)} />
                      <Range label="Box opacity" min={0} max={100} value={spec.captions.backgroundOpacity} onChange={(v) => captions('backgroundOpacity', v)} />
                    </>
                  )}
                </Section>
                <Section title="Effects">
                  <Select label="Animation" value={spec.captions.animation} options={CAPTION_ANIMATIONS.map((a) => [a, CAPTION_ANIMATION_LABELS[a]])}
                    onChange={(v) => captions('animation', v as CaptionLook['animation'])} />
                  <Toggle label="Highlight key words" checked={spec.captions.keywordHighlight} onChange={(v) => captions('keywordHighlight', v)} />
                  <Toggle label="Emoji for words like fire, money, love" checked={spec.captions.emoji} onChange={(v) => captions('emoji', v)} />
                </Section>
              </>
            )}
          </>
        )}
        {tab === 'elements' && spec && (
          <>
            <Section title="Graphics">
              <Toggle label="Title card at the start" checked={templates.hookTitle} onChange={(v) => set('templates.hookTitle', { ...spec, templates: { ...templates, hookTitle: v } })} />
              <Toggle label="Creator name near the start" checked={templates.lowerThird} onChange={(v) => set('templates.lowerThird', { ...spec, templates: { ...templates, lowerThird: v } })} />
              <label className="block space-y-1">
                <span className="text-muted-foreground">Closing card (empty for none)</span>
                <input type="text" maxLength={60} value={templates.endCard ?? ''} placeholder="Follow for more"
                  onChange={(e) => set('templates.endCard', { ...spec, templates: { ...templates, endCard: e.target.value.trim() ? e.target.value : null } })}
                  className="w-full rounded-md border border-border bg-background px-2 py-1" />
              </label>
              <Select label="Progress bar" value={templates.progressBar ?? 'NONE'} options={[['NONE', 'None'], ['TOP', 'Top'], ['BOTTOM', 'Bottom']]}
                onChange={(v) => set('templates.progressBar', { ...spec, templates: { ...templates, progressBar: v === 'NONE' ? null : v as 'TOP' | 'BOTTOM' } })} />
            </Section>
            <Section title="Zooms and cuts">
              <Range label="Zoom punch-ins" min={0} max={4} value={spec.motion.punchIns} onChange={(v) => set('motion.punchIns', { ...spec, motion: { ...spec.motion, punchIns: v } })} />
              <Range label="Zoom (%)" min={105} max={130} value={spec.motion.punchInZoomPct} onChange={(v) => set('motion.punchInZoomPct', { ...spec, motion: { ...spec.motion, punchInZoomPct: v } })} />
              <Toggle label="Remove pauses" checked={!!spec.motion.removePauses} onChange={(v) => set('motion.removePauses', { ...spec, motion: { ...spec.motion, removePauses: v } })} />
              <Toggle label="Remove filler words" checked={!!spec.motion.removeFillers} onChange={(v) => set('motion.removeFillers', { ...spec, motion: { ...spec.motion, removeFillers: v } })} />
              {spec.motion.removePauses && (
                <Select label="Between parts" value={spec.motion.transition ?? 'CUT'} options={TRANSITIONS.map((t) => [t, TRANSITION_LABELS[t]])}
                  onChange={(v) => set('motion.transition', { ...spec, motion: { ...spec.motion, transition: v as (typeof TRANSITIONS)[number] } })} />
              )}
            </Section>
          </>
        )}
        {tab === 'colour' && spec && (
          <Section title="Look">
            <Select label="Look" value={spec.color.profile} options={COLOR_PROFILES.map((p) => [p, COLOR_PROFILE_LABELS[p]])}
              onChange={(v) => set('color.profile', { ...spec, color: { ...spec.color, profile: v as EditingStyleSpec['color']['profile'] } })} />
            <Range label="Strength" min={0} max={100} value={spec.color.intensity} onChange={(v) => set('color.intensity', { ...spec, color: { ...spec.color, intensity: v } })} />
            <Select label="Grade" value={spec.color.lut ?? 'NONE'} options={[['NONE', 'None'], ...LUT_IDS.map((l) => [l, LUT_LABELS[l]] as [string, string])]}
              onChange={(v) => set('color.lut', { ...spec, color: { ...spec.color, lut: v === 'NONE' ? null : v as (typeof LUT_IDS)[number] } })} />
            {spec.color.lut && (
              <Range label="Grade strength" min={0} max={100} value={spec.color.lutStrength ?? 100} onChange={(v) => set('color.lutStrength', { ...spec, color: { ...spec.color, lutStrength: v } })} />
            )}
          </Section>
        )}
        {tab === 'audio' && spec && (
          <Section title="Sound">
            <Select label="Sound effects" value={spec.audio.sfx} options={SFX_PROFILES.map((p) => [p, SFX_PROFILE_LABELS[p]])}
              onChange={(v) => set('audio.sfx', { ...spec, audio: { ...spec.audio, sfx: v as EditingStyleSpec['audio']['sfx'] } })} />
            <Toggle label="Remove background noise" checked={spec.audio.denoise} onChange={(v) => set('audio.denoise', { ...spec, audio: { ...spec.audio, denoise: v } })} />
            <Toggle label="Clearer voice" checked={spec.audio.voiceEq} onChange={(v) => set('audio.voiceEq', { ...spec, audio: { ...spec.audio, voiceEq: v } })} />
            <Toggle label="Even out loud and quiet speech" checked={spec.audio.compress} onChange={(v) => set('audio.compress', { ...spec, audio: { ...spec.audio, compress: v } })} />
            <Select label="Music from your library" value={spec.audio.musicTrackId ?? 'NONE'}
              options={[['NONE', music.length ? 'No music' : 'No music in the library yet'], ...music.map((m) => [m.id, m.name] as [string, string])]}
              onChange={(v) => set('audio.musicTrackId', { ...spec, audio: { ...spec.audio, musicTrackId: v === 'NONE' ? null : v } })} />
            {spec.audio.musicTrackId && (
              <>
                <Range label="Music level (dB)" min={-30} max={-6} value={spec.audio.musicVolumeDb ?? -18}
                  onChange={(v) => set('audio.musicVolumeDb', { ...spec, audio: { ...spec.audio, musicVolumeDb: v } })} />
                <Toggle label="Quieter while someone speaks" checked={spec.audio.duckMusic ?? true}
                  onChange={(v) => set('audio.duckMusic', { ...spec, audio: { ...spec.audio, duckMusic: v } })} />
              </>
            )}
            <p className="text-muted-foreground">Sound changes are heard in the export; the preview plays the recording&apos;s own sound.</p>
          </Section>
        )}
        {tab === 'text' && text}
        {tab === 'crop' && crop}
        {tab !== 'captions' && tab !== 'text' && tab !== 'crop' && !spec && <p className="text-muted-foreground">Plain captions have no graphics, colour or sound settings. Pick a style on the Captions tab.</p>}
      </fieldset>
      {editable && spec && (
        <form className="space-y-1.5 border-t border-border p-3" onSubmit={(e) => {
          e.preventDefault();
          if (saveName.trim().length < 2) return;
          setSaveState('Saving…');
          void onSave(saveName.trim()).then((error) => { setSaveState(error ?? 'Saved. It is now in the style list for every clip.'); if (!error) setSaveName(''); });
        }}>
          <label className="block text-muted-foreground" htmlFor="save-style">Save this look as a style</label>
          <div className="flex gap-1.5">
            <input id="save-style" value={saveName} maxLength={60} placeholder="Name" onChange={(e) => setSaveName(e.target.value)}
              className="min-w-0 flex-1 rounded-md border border-border bg-background px-2 py-1" />
            <Button type="submit" size="sm" variant="secondary" disabled={saveName.trim().length < 2}>Save</Button>
          </div>
          {saveState && <p className="text-muted-foreground" aria-live="polite">{saveState}</p>}
        </form>
      )}
    </div>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return <section className="space-y-2"><h3 className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{title}</h3>{children}</section>;
}

function Toggle({ label, checked, onChange }: { label: string; checked: boolean; onChange: (value: boolean) => void }) {
  return (
    <label className="flex items-center justify-between gap-2">
      <span>{label}</span>
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} className="h-4 w-4 accent-[hsl(var(--primary))]" />
    </label>
  );
}

function Range({ label, min, max, value, onChange }: { label: string; min: number; max: number; value: number; onChange: (value: number) => void }) {
  return (
    <label className="block space-y-1">
      <span className="flex justify-between"><span>{label}</span><span className="tabular-nums text-muted-foreground">{value}</span></span>
      <Slider min={min} max={max} value={value} onChange={(e) => onChange(Number(e.target.value))} className="w-full accent-[hsl(var(--primary))]" />
    </label>
  );
}

function Select({ label, value, options, onChange }: { label: string; value: string; options: [string, string][]; onChange: (value: string) => void }) {
  return (
    <label className="block space-y-1">
      <span className="text-muted-foreground">{label}</span>
      <UiSelect size="sm" value={value} onChange={(e) => onChange(e.target.value)}>
        {options.map(([v, text]) => <option key={v} value={v}>{text}</option>)}
      </UiSelect>
    </label>
  );
}

function Colour({ label, value, onChange }: { label: string; value: string; onChange: (value: string) => void }) {
  return (
    <label className="flex items-center justify-between gap-2">
      <span>{label}</span>
      <input type="color" value={value} onChange={(e) => onChange(e.target.value.toUpperCase())} className="h-6 w-10 cursor-pointer rounded border border-border bg-transparent" />
    </label>
  );
}
