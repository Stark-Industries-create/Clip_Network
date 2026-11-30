'use client';

import Link from 'next/link';
import React, { useCallback, useEffect, useState } from 'react';
import { Wand2 } from 'lucide-react';
import { AppShell } from '@/components/layout/AppShell';
import { SettingsTabs } from '@/components/layout/SettingsTabs';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { useAuth } from '@/components/providers/AuthProvider';
import { StylePreview } from '@/components/styles/StylePreview';
import { apiRequest } from '@/lib/saas-types';
import {
  CAPTION_ANIMATION_LABELS, CAPTION_ANIMATIONS, CAPTION_FONTS, CAPTION_POSITION_LABELS, CAPTION_POSITIONS, COLOR_PROFILE_LABELS,
  COLOR_PROFILES, LUT_IDS, LUT_LABELS, NO_TEMPLATES, TRANSITION_LABELS, TRANSITIONS, type LutId, type Transition, SFX_PROFILE_LABELS, SFX_PROFILES, summarizeStyle, type CaptionLook, type EditingStyle, type EditingStyleList,
  type EditingStyleSpec,
} from '@/lib/editing-style';

interface Draft {
  /** Saved style being changed; empty for a new one. */
  id: string | null;
  name: string;
  description: string;
  instructions: string;
  spec: EditingStyleSpec;
}

const selectClass = 'h-9 w-full rounded-md border border-border bg-background px-2 text-sm';

function Row({ label, help, children }: { label: string; help?: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-4 py-1">
      <div>
        <p className="text-sm">{label}</p>
        {help && <p className="text-[11px] text-muted-foreground">{help}</p>}
      </div>
      {children}
    </div>
  );
}

/**
 * Editing styles: the look and sound of clips. Pick a built-in style as the workspace default, or copy one
 * and change it (by hand or by describing it in words). Clips keep the style they were made with.
 */
export default function EditingStylesPage() {
  const { token, notify, workspaceRole } = useAuth();
  const canEdit = workspaceRole === 'OWNER' || workspaceRole === 'ADMIN';
  const [list, setList] = useState<EditingStyleList | null>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [draft, setDraft] = useState<Draft | null>(null);
  const [describe, setDescribe] = useState('');
  const [planned, setPlanned] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const [music, setMusic] = useState<{ id: string; name: string }[]>([]);
  const [stockFootage, setStockFootage] = useState(false);

  const load = useCallback(async () => {
    if (!token) return;
    // The music list and stock footage status only fill pickers; the page works without them.
    void apiRequest<{ assets: { id: string; name: string; kind: string }[]; stockFootage: boolean }>('/api/v1/media-assets', { token })
      .then((media) => {
        if (!media.ok || !media.json.data) return;
        setMusic(media.json.data.assets.filter((asset) => asset.kind === 'MUSIC'));
        setStockFootage(media.json.data.stockFootage);
      }).catch(() => undefined);
    const res = await apiRequest<EditingStyleList>('/api/v1/editing-styles', { token });
    if (res.ok && res.json.data) {
      setList(res.json.data);
      setState('ready');
    } else {
      setState('error');
    }
  }, [token]);
  useEffect(() => { void load(); }, [load]);

  const errorText = (json: { error?: unknown }, fallback: string) => (typeof json.error === 'string' ? json.error : fallback);

  async function makeDefault(id: string | null) {
    if (!token) return;
    setBusy(true);
    const res = await apiRequest('/api/v1/workspace/editing-style', { method: 'PUT', token, body: { editingStyleId: id } });
    setBusy(false);
    if (!res.ok) return notify(errorText(res.json, 'Could not change the default style.'), 'error');
    notify(id ? 'New clips will use this style.' : 'New clips will use plain captions.', 'success');
    await load();
  }

  async function remove(style: EditingStyle) {
    if (!token || !window.confirm(`Delete "${style.name}"? Clips already made keep their look; creators using it go back to the workspace default.`)) return;
    setBusy(true);
    const res = await apiRequest(`/api/v1/editing-styles/${style.id}`, { method: 'DELETE', token });
    setBusy(false);
    if (!res.ok) return notify(errorText(res.json, 'Could not delete the style.'), 'error');
    notify('Style deleted.', 'success');
    if (draft?.id === style.id) setDraft(null);
    await load();
  }

  function edit(style: EditingStyle, copy: boolean) {
    setDraft({
      id: copy ? null : style.id, name: copy ? `${style.name} (my version)` : style.name,
      description: style.description ?? '', instructions: style.instructions ?? '', spec: structuredClone(style.spec),
    });
    setDescribe('');
    setPlanned(null);
    setError('');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  async function applyDescription() {
    if (!token || !draft || describe.trim().length < 3) return;
    setBusy(true);
    setError('');
    const res = await apiRequest<{ spec: EditingStyleSpec; changes: string[]; understood: boolean; plannedBy: string }>(
      '/api/v1/editing-styles/plan', { method: 'POST', token, body: { instructions: describe.trim(), baseSpec: draft.spec } });
    setBusy(false);
    if (!res.ok || !res.json.data) return setError(errorText(res.json, 'Could not read those instructions. Try again.'));
    if (!res.json.data.understood) {
      setPlanned([]);
      return;
    }
    const instructions = [draft.instructions, describe.trim()].filter(Boolean).join('\n');
    setDraft({ ...draft, spec: res.json.data.spec, instructions });
    setPlanned(res.json.data.changes);
  }

  async function save() {
    if (!token || !draft) return;
    setBusy(true);
    setError('');
    const body = {
      name: draft.name.trim(), spec: draft.spec,
      ...(draft.description.trim() ? { description: draft.description.trim() } : {}),
      ...(draft.instructions.trim() ? { instructions: draft.instructions.trim().slice(0, 1000) } : {}),
    };
    const res = draft.id
      ? await apiRequest(`/api/v1/editing-styles/${draft.id}`, { method: 'PUT', token, body })
      : await apiRequest('/api/v1/editing-styles', { method: 'POST', token, body });
    setBusy(false);
    if (!res.ok) return setError(errorText(res.json, 'Could not save. Check the name and settings.'));
    notify(draft.id ? 'Style saved. New clips use it; clips already made keep their look.' : 'Style saved.', 'success');
    setDraft(null);
    await load();
  }

  const setCaptions = (changes: Partial<CaptionLook>) => draft && setDraft({ ...draft, spec: { ...draft.spec, captions: { ...draft.spec.captions, ...changes } } });
  const setSpec = <K extends keyof EditingStyleSpec>(key: K, changes: Partial<EditingStyleSpec[K]>) =>
    draft && setDraft({ ...draft, spec: { ...draft.spec, [key]: { ...draft.spec[key], ...changes } } });

  const card = (style: EditingStyle) => {
    const isDefault = list?.defaultStyleId === style.id;
    return (
      <li key={style.id} className={`flex gap-3 rounded-lg border bg-card p-3 ${isDefault ? 'border-primary' : 'border-border'}`}>
        <StylePreview spec={style.spec} />
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="font-display text-sm font-semibold">{style.name}</h3>
            {isDefault && <Badge>Default</Badge>}
            {!style.builtIn && <Badge variant="outline">Yours</Badge>}
          </div>
          {style.description && <p className="text-xs text-muted-foreground">{style.description}</p>}
          <p className="text-[11px] text-muted-foreground">{summarizeStyle(style.spec)}.</p>
          {canEdit && (
            <div className="mt-auto flex flex-wrap gap-1 pt-2">
              {!isDefault && <Button size="sm" variant="outline" disabled={busy} onClick={() => void makeDefault(style.id)}>Use for new clips</Button>}
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => edit(style, style.builtIn)}>{style.builtIn ? 'Copy and change' : 'Change'}</Button>
              {!style.builtIn && <Button size="sm" variant="ghost" disabled={busy} onClick={() => void remove(style)}>Delete</Button>}
            </div>
          )}
        </div>
      </li>
    );
  };

  return (
    <AppShell title="Editing styles" subtitle="How clips look and sound: captions, colour, sound effects and zooms." breadcrumb="SETTINGS / EDITING STYLES">
      <SettingsTabs />
      {state === 'loading' && <p role="status" className="text-sm text-muted-foreground">Loading styles…</p>}
      {state === 'error' && (
        <div role="alert" className="flex items-center gap-3 text-sm">
          <span>Could not load editing styles.</span>
          <Button size="sm" variant="outline" onClick={() => void load()}>Retry</Button>
        </div>
      )}
      {list && (
        <div className="space-y-6">
          {!canEdit && <p className="text-xs text-muted-foreground">Only workspace admins can change styles and the default.</p>}
          <div className="flex flex-wrap items-center gap-3 rounded-lg border border-border bg-card p-4 text-sm">
            <span>
              New clips use{' '}
              <strong>{list.defaultStyleId ? [...list.builtIn, ...list.custom].find((s) => s.id === list.defaultStyleId)?.name ?? 'a deleted style' : 'plain captions (no style)'}</strong>
              {' '}unless a creator has their own style. Clips already made keep their look.
            </span>
            {canEdit && list.defaultStyleId && (
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => void makeDefault(null)}>Use plain captions instead</Button>
            )}
          </div>

          {draft && (
            <section className="grid gap-6 rounded-lg border border-primary/40 bg-card p-5 lg:grid-cols-[minmax(0,1fr)_auto]" aria-label="Style editor">
              <div className="min-w-0 space-y-5">
              <div className="flex flex-wrap items-start gap-5">
                <div className="lg:hidden"><StylePreview spec={draft.spec} /></div>
                <div className="min-w-[16rem] flex-1 space-y-3">
                  <div className="space-y-1">
                    <Label htmlFor="style-name">Name</Label>
                    <Input id="style-name" value={draft.name} maxLength={60} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="style-description">Description (optional)</Label>
                    <Input id="style-description" value={draft.description} maxLength={200} onChange={(e) => setDraft({ ...draft, description: e.target.value })} />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="style-describe">Describe the changes</Label>
                    <div className="flex gap-2">
                      <Input id="style-describe" value={describe} maxLength={1000} placeholder="e.g. bigger captions at the top, warmer colours, no sound effects"
                        onChange={(e) => setDescribe(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') void applyDescription(); }} />
                      <Button variant="outline" disabled={busy || describe.trim().length < 3} onClick={() => void applyDescription()}>
                        <Wand2 className="mr-1 h-3.5 w-3.5" aria-hidden /> Apply
                      </Button>
                    </div>
                    {planned && planned.length > 0 && <p role="status" className="text-xs text-muted-foreground">Changed: {planned.join(', ')}.</p>}
                    {planned && planned.length === 0 && (
                      <p role="status" className="text-xs text-warning">Nothing changed: we could not tell what to change. Try words like &ldquo;bigger captions&rdquo; or &ldquo;black and white&rdquo;.</p>
                    )}
                  </div>
                </div>
              </div>

              <div className="grid gap-6 lg:grid-cols-2">
                <fieldset className="space-y-2">
                  <legend className="mb-1 font-display text-sm font-semibold">Captions</legend>
                  <Row label="Show captions"><Switch aria-label="Show captions" checked={draft.spec.captions.enabled} onCheckedChange={(v) => setCaptions({ enabled: v })} /></Row>
                  <div className="grid grid-cols-2 gap-3">
                    <div className="space-y-1">
                      <Label htmlFor="cap-font">Font</Label>
                      <select id="cap-font" className={selectClass} value={draft.spec.captions.font}
                        onChange={(e) => setCaptions({ font: e.target.value as CaptionLook['font'] })}>
                        {CAPTION_FONTS.map((f) => <option key={f} value={f}>{f}</option>)}
                      </select>
                    </div>
                    <div className="space-y-1">
                      <Label htmlFor="cap-position">Position</Label>
                      <select id="cap-position" className={selectClass} value={draft.spec.captions.position}
                        onChange={(e) => setCaptions({ position: e.target.value as CaptionLook['position'] })}>
                        {CAPTION_POSITIONS.map((p) => <option key={p} value={p}>{CAPTION_POSITION_LABELS[p]}</option>)}
                      </select>
                    </div>
                    <div className="col-span-2 space-y-1">
                      <Label htmlFor="cap-animation">Animation</Label>
                      <select id="cap-animation" className={selectClass} value={draft.spec.captions.animation}
                        onChange={(e) => setCaptions({ animation: e.target.value as CaptionLook['animation'] })}>
                        {CAPTION_ANIMATIONS.map((a) => <option key={a} value={a}>{CAPTION_ANIMATION_LABELS[a]}</option>)}
                      </select>
                    </div>
                    <div className="space-y-1">
                      <Label htmlFor="cap-size">Size ({draft.spec.captions.sizePx})</Label>
                      <input id="cap-size" type="range" min={32} max={110} className="w-full accent-primary" value={draft.spec.captions.sizePx}
                        onChange={(e) => setCaptions({ sizePx: Number(e.target.value) })} />
                    </div>
                    <div className="space-y-1">
                      <Label htmlFor="cap-outline">Outline ({draft.spec.captions.outlinePx})</Label>
                      <input id="cap-outline" type="range" min={0} max={12} className="w-full accent-primary" value={draft.spec.captions.outlinePx}
                        onChange={(e) => setCaptions({ outlinePx: Number(e.target.value) })} />
                    </div>
                    <div className="space-y-1">
                      <Label htmlFor="cap-words">Words per line ({draft.spec.captions.wordsPerLine})</Label>
                      <input id="cap-words" type="range" min={1} max={6} className="w-full accent-primary" value={draft.spec.captions.wordsPerLine}
                        onChange={(e) => setCaptions({ wordsPerLine: Number(e.target.value) })} />
                    </div>
                    <div className="space-y-1">
                      <Label htmlFor="cap-lines">Lines ({draft.spec.captions.lines})</Label>
                      <input id="cap-lines" type="range" min={1} max={3} className="w-full accent-primary" value={draft.spec.captions.lines}
                        onChange={(e) => setCaptions({ lines: Number(e.target.value) })} />
                    </div>
                  </div>
                  <div className="grid grid-cols-3 gap-3">
                    {([['textColor', 'Text'], ['highlightColor', 'Highlight'], ['outlineColor', 'Outline']] as const).map(([key, label]) => (
                      <div key={key} className="space-y-1">
                        <Label htmlFor={`cap-${key}`}>{label}</Label>
                        <input id={`cap-${key}`} type="color" className="h-9 w-full cursor-pointer rounded-md border border-border bg-background"
                          value={draft.spec.captions[key]} onChange={(e) => setCaptions({ [key]: e.target.value.toUpperCase() })} />
                      </div>
                    ))}
                  </div>
                  <Row label="Bold"><Switch aria-label="Bold" checked={draft.spec.captions.bold} onCheckedChange={(v) => setCaptions({ bold: v })} /></Row>
                  <Row label="Capital letters"><Switch aria-label="Capital letters" checked={draft.spec.captions.uppercase} onCheckedChange={(v) => setCaptions({ uppercase: v })} /></Row>
                  <Row label="Highlight key words" help="Numbers, the creator's topics and long words.">
                    <Switch aria-label="Highlight key words" checked={draft.spec.captions.keywordHighlight} onCheckedChange={(v) => setCaptions({ keywordHighlight: v })} />
                  </Row>
                  <Row label="Symbols after some words" help="For example ★ after “amazing” or $ after “money”.">
                    <Switch aria-label="Symbols after some words" checked={draft.spec.captions.emoji} onCheckedChange={(v) => setCaptions({ emoji: v })} />
                  </Row>
                  <Row label="Box behind captions"><Switch aria-label="Box behind captions" checked={draft.spec.captions.background} onCheckedChange={(v) => setCaptions({ background: v })} /></Row>
                  {draft.spec.captions.background && (
                    <div className="grid grid-cols-2 gap-3">
                      <div className="space-y-1">
                        <Label htmlFor="cap-box">Box colour</Label>
                        <input id="cap-box" type="color" className="h-9 w-full cursor-pointer rounded-md border border-border bg-background"
                          value={draft.spec.captions.backgroundColor} onChange={(e) => setCaptions({ backgroundColor: e.target.value.toUpperCase() })} />
                      </div>
                      <div className="space-y-1">
                        <Label htmlFor="cap-opacity">Box strength ({draft.spec.captions.backgroundOpacity}%)</Label>
                        <input id="cap-opacity" type="range" min={0} max={100} className="w-full accent-primary" value={draft.spec.captions.backgroundOpacity}
                          onChange={(e) => setCaptions({ backgroundOpacity: Number(e.target.value) })} />
                      </div>
                    </div>
                  )}
                </fieldset>

                <div className="space-y-6">
                  <fieldset className="space-y-2">
                    <legend className="mb-1 font-display text-sm font-semibold">Sound</legend>
                    <Row label="Remove background noise" help="Fans, hum and hiss."><Switch aria-label="Remove background noise" checked={draft.spec.audio.denoise} onCheckedChange={(v) => setSpec('audio', { denoise: v })} /></Row>
                    <Row label="Clearer voice" help="Cuts rumble and lifts speech."><Switch aria-label="Clearer voice" checked={draft.spec.audio.voiceEq} onCheckedChange={(v) => setSpec('audio', { voiceEq: v })} /></Row>
                    <Row label="Even out loud and quiet speech"><Switch aria-label="Even out loud and quiet speech" checked={draft.spec.audio.compress} onCheckedChange={(v) => setSpec('audio', { compress: v })} /></Row>
                    <div className="space-y-1">
                      <Label htmlFor="sfx">Sound effects</Label>
                      <select id="sfx" className={selectClass} value={draft.spec.audio.sfx}
                        onChange={(e) => setSpec('audio', { sfx: e.target.value as EditingStyleSpec['audio']['sfx'] })}>
                        {SFX_PROFILES.map((p) => <option key={p} value={p}>{SFX_PROFILE_LABELS[p]}</option>)}
                      </select>
                    </div>
                    <p className="text-[11px] text-muted-foreground">Speech always stays louder than effects. Recorded effects uploaded to the media library replace the built-in ones.</p>
                    <div className="space-y-1">
                      <Label htmlFor="music">Background music</Label>
                      <select id="music" className={selectClass} value={draft.spec.audio.musicTrackId ?? ''}
                        onChange={(e) => setSpec('audio', { musicTrackId: e.target.value || null })}>
                        <option value="">No music</option>
                        {music.map((track) => <option key={track.id} value={track.id}>{track.name}</option>)}
                      </select>
                      {music.length === 0 && (
                        <p className="text-[11px] text-muted-foreground">Upload music you have the rights to in <Link className="underline" href="/settings/media">Media library</Link>.</p>
                      )}
                    </div>
                    <div className="grid grid-cols-2 gap-3">
                      <div className="space-y-1">
                        <Label htmlFor="music-volume">Music level ({draft.spec.audio.musicVolumeDb ?? -18} dB)</Label>
                        <input id="music-volume" type="range" min={-30} max={-6} className="w-full accent-primary" value={draft.spec.audio.musicVolumeDb ?? -18}
                          disabled={!draft.spec.audio.musicTrackId} onChange={(e) => setSpec('audio', { musicVolumeDb: Number(e.target.value) })} />
                      </div>
                      <Row label="Quieter while someone speaks">
                        <Switch aria-label="Quieter while someone speaks" checked={draft.spec.audio.duckMusic ?? true} disabled={!draft.spec.audio.musicTrackId}
                          onCheckedChange={(v) => setSpec('audio', { duckMusic: v })} />
                      </Row>
                    </div>
                  </fieldset>

                  <fieldset className="space-y-2">
                    <legend className="mb-1 font-display text-sm font-semibold">Colour</legend>
                    <div className="grid grid-cols-2 gap-3">
                      <div className="space-y-1">
                        <Label htmlFor="color-profile">Look</Label>
                        <select id="color-profile" className={selectClass} value={draft.spec.color.profile}
                          onChange={(e) => setSpec('color', { profile: e.target.value as EditingStyleSpec['color']['profile'] })}>
                          {COLOR_PROFILES.map((p) => <option key={p} value={p}>{COLOR_PROFILE_LABELS[p]}</option>)}
                        </select>
                      </div>
                      <div className="space-y-1">
                        <Label htmlFor="color-strength">Strength ({draft.spec.color.intensity}%)</Label>
                        <input id="color-strength" type="range" min={0} max={100} className="w-full accent-primary" value={draft.spec.color.intensity}
                          disabled={draft.spec.color.profile === 'NONE'} onChange={(e) => setSpec('color', { intensity: Number(e.target.value) })} />
                      </div>
                    </div>
                    <div className="grid grid-cols-2 gap-3">
                      <div className="space-y-1">
                        <Label htmlFor="color-grade">Colour grade</Label>
                        <select id="color-grade" className={selectClass} value={draft.spec.color.lut ?? ''}
                          onChange={(e) => setSpec('color', { lut: (e.target.value || null) as LutId | null })}>
                          <option value="">No grade</option>
                          {LUT_IDS.map((id) => <option key={id} value={id}>{LUT_LABELS[id]}</option>)}
                        </select>
                      </div>
                      <div className="space-y-1">
                        <Label htmlFor="grade-strength">Grade strength ({draft.spec.color.lutStrength ?? 100}%)</Label>
                        <input id="grade-strength" type="range" min={0} max={100} className="w-full accent-primary"
                          value={draft.spec.color.lutStrength ?? 100} disabled={!draft.spec.color.lut}
                          onChange={(e) => setSpec('color', { lutStrength: Number(e.target.value) })} />
                      </div>
                    </div>
                  </fieldset>

                  <fieldset className="space-y-2">
                    <legend className="mb-1 font-display text-sm font-semibold">Zoom punch-ins</legend>
                    <p className="text-[11px] text-muted-foreground">A quick zoom on emphatic sentences, at least four seconds apart.</p>
                    <div className="grid grid-cols-2 gap-3">
                      <div className="space-y-1">
                        <Label htmlFor="zoom-count">At most per clip ({draft.spec.motion.punchIns})</Label>
                        <input id="zoom-count" type="range" min={0} max={4} className="w-full accent-primary" value={draft.spec.motion.punchIns}
                          onChange={(e) => setSpec('motion', { punchIns: Number(e.target.value) })} />
                      </div>
                      <div className="space-y-1">
                        <Label htmlFor="zoom-amount">Zoom ({draft.spec.motion.punchInZoomPct}%)</Label>
                        <input id="zoom-amount" type="range" min={105} max={130} className="w-full accent-primary" value={draft.spec.motion.punchInZoomPct}
                          disabled={draft.spec.motion.punchIns === 0} onChange={(e) => setSpec('motion', { punchInZoomPct: Number(e.target.value) })} />
                      </div>
                    </div>
                  </fieldset>

                  <fieldset className="space-y-2">
                    <legend className="mb-1 font-display text-sm font-semibold">Pauses and cuts</legend>
                    <Row label="Remove pauses" help="Cuts out silences longer than about half a second.">
                      <Switch aria-label="Remove pauses" checked={draft.spec.motion.removePauses ?? false} onCheckedChange={(v) => setSpec('motion', { removePauses: v })} />
                    </Row>
                    <div className="space-y-1">
                      <Label htmlFor="transition">Between cuts</Label>
                      <select id="transition" className={selectClass} value={draft.spec.motion.transition ?? 'CUT'} disabled={!draft.spec.motion.removePauses}
                        onChange={(e) => setSpec('motion', { transition: e.target.value as Transition })}>
                        {TRANSITIONS.map((t) => <option key={t} value={t}>{TRANSITION_LABELS[t]}</option>)}
                      </select>
                    </div>
                  </fieldset>

                  <fieldset className="space-y-2">
                    <legend className="mb-1 font-display text-sm font-semibold">Cutaway shots</legend>
                    <div className="space-y-1">
                      <Label htmlFor="broll">At most per clip ({draft.spec.motion.broll ?? 0})</Label>
                      <input id="broll" type="range" min={0} max={3} className="w-full accent-primary" value={draft.spec.motion.broll ?? 0}
                        onChange={(e) => setSpec('motion', { broll: Number(e.target.value) })} />
                    </div>
                    <p className="text-[11px] text-muted-foreground">
                      Up to 3 seconds of footage over the speaker when they talk about something you can show. Footage from your media library
                      comes first (matched by its tags); {stockFootage ? 'otherwise free stock footage from Pexels is used.' : 'stock footage is not set up, so only your library is used.'}
                    </p>
                  </fieldset>

                  <fieldset className="space-y-2">
                    <legend className="mb-1 font-display text-sm font-semibold">Graphics</legend>
                    <Row label="Title card" help="The clip's title over the first seconds.">
                      <Switch aria-label="Title card" checked={draft.spec.templates?.hookTitle ?? false}
                        onCheckedChange={(v) => setSpec('templates', { ...NO_TEMPLATES, ...draft.spec.templates, hookTitle: v })} />
                    </Row>
                    <Row label="Name tag" help="The creator's name slides in near the start.">
                      <Switch aria-label="Name tag" checked={draft.spec.templates?.lowerThird ?? false}
                        onCheckedChange={(v) => setSpec('templates', { ...NO_TEMPLATES, ...draft.spec.templates, lowerThird: v })} />
                    </Row>
                    <Row label="Progress bar" help="A thin bar in the highlight colour that fills as the clip plays.">
                      <select aria-label="Progress bar" value={draft.spec.templates?.progressBar ?? ''}
                        onChange={(e) => setSpec('templates', { ...NO_TEMPLATES, ...draft.spec.templates,
                          progressBar: e.target.value === 'TOP' || e.target.value === 'BOTTOM' ? e.target.value : null })}
                        className="h-8 rounded-md border border-border bg-background px-2 text-xs">
                        <option value="">None</option>
                        <option value="TOP">At the top</option>
                        <option value="BOTTOM">At the bottom</option>
                      </select>
                    </Row>
                    <div className="space-y-1">
                      <Label htmlFor="end-card">Closing card (leave empty for none)</Label>
                      <Input id="end-card" maxLength={60} placeholder="Follow for more" value={draft.spec.templates?.endCard ?? ''}
                        onChange={(e) => setSpec('templates', { ...NO_TEMPLATES, ...draft.spec.templates, endCard: e.target.value.trim() ? e.target.value : null })} />
                    </div>
                  </fieldset>
                </div>
              </div>

              {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
              <div className="flex flex-wrap gap-2">
                <Button disabled={busy || draft.name.trim().length < 2} onClick={() => void save()}>{busy ? 'Saving…' : draft.id ? 'Save changes' : 'Save style'}</Button>
                <Button variant="ghost" disabled={busy} onClick={() => setDraft(null)}>Cancel</Button>
              </div>
              </div>
              {/* Stays in view while the settings below are changed. */}
              <aside className="hidden lg:block" aria-label="Preview">
                <div className="sticky top-4 space-y-2">
                  <StylePreview spec={draft.spec} />
                  <p className="max-w-[135px] text-[11px] text-muted-foreground">{summarizeStyle(draft.spec)}</p>
                </div>
              </aside>
            </section>
          )}

          {list.custom.length > 0 && (
            <section className="space-y-2">
              <h2 className="font-display text-sm font-semibold">Your styles ({list.custom.length})</h2>
              <ul className="grid gap-3 xl:grid-cols-2">{list.custom.map(card)}</ul>
            </section>
          )}
          <section className="space-y-2">
            <h2 className="font-display text-sm font-semibold">Built-in styles</h2>
            <ul className="grid gap-3 xl:grid-cols-2">{list.builtIn.map(card)}</ul>
          </section>
        </div>
      )}
    </AppShell>
  );
}
