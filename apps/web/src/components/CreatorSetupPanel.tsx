'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { Check, Loader2, Radio } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { StylePreview } from '@/components/styles/StylePreview';
import { useAuth } from '@/components/providers/AuthProvider';
import { apiRequest } from '@/lib/saas-types';
import { usePolling } from '@/lib/use-polling';
import type { EditingStyleSpec } from '@/lib/editing-style';
import { friendlyError } from '@/lib/humanize';

export interface SetupCreator {
  id: string;
  displayName: string;
  editingStyleId: string | null;
  defaultLayout: string;
  clipLengthPreset: string | null;
  enableSfx: boolean;
}

interface StyleOption { id: string; name: string; spec: EditingStyleSpec }
interface StyleList { builtIn: StyleOption[]; custom: StyleOption[]; defaultStyleId: string | null }

interface Recording {
  id: string;
  title: string;
  detectionStatus: string;
  automationError: string | null;
  analysisStartedAt: string | null;
  analysisProgress: number | null;
  clips: { id: string; executionStatus: string }[];
}

const LAYOUTS: { id: string; label: string; hint: string }[] = [
  { id: 'SPLIT_FACECAM_BOTTOM', label: 'Game and facecam', hint: 'Gameplay on top, the streamer below' },
  { id: 'PIP_FACECAM', label: 'Facecam above the scene', hint: 'The whole scene, nothing cut off' },
  { id: 'CENTER_CROP_9_16', label: 'Follow the speaker', hint: 'Talk, podcasts and IRL' },
  { id: 'TWO_SPEAKER_SPLIT', label: 'Two speakers', hint: 'One face above the other' },
];

const LENGTHS: { id: string | null; label: string }[] = [
  { id: null, label: 'Workspace setting' },
  { id: 'AUTO', label: 'Automatic' },
  { id: '15', label: '15 s' },
  { id: '30', label: '30 s' },
  { id: '45', label: '45 s' },
  { id: '60', label: '1 min' },
  { id: '90', label: '1½ min' },
];

const DONE = new Set(['CLIPPED', 'NEEDS_REVIEW', 'MOMENTS_READY']);

/** The recording the first scan is clipping: the newest one that was not skipped. */
function current(recordings: Recording[]) {
  return recordings.find((r) => r.detectionStatus !== 'SKIPPED') ?? null;
}

/** Where the newest broadcast is, in plain words, with a share done when there is one. */
function status(r: Recording | null, name: string): { text: string; share: number | null; busy: boolean } {
  if (!r) return { text: `Looking at ${name}'s channel for broadcasts…`, share: null, busy: true };
  if (r.detectionStatus === 'LIVE') return { text: `${name} is live. Clips are made as soon as the broadcast ends.`, share: null, busy: false };
  if (r.detectionStatus === 'FINALIZING') return { text: 'The platform is still preparing the recording.', share: null, busy: true };
  if (r.detectionStatus === 'DETECTED') {
    return r.analysisStartedAt
      ? { text: `Finding the best moments in "${r.title}"`, share: r.analysisProgress, busy: true }
      : { text: friendlyError(r.automationError, `"${r.title}" is next in line.`), share: null, busy: true };
  }
  const ready = r.clips.filter((c) => c.executionStatus === 'COMPLETED').length;
  if (r.detectionStatus === 'PROCESSING') {
    return { text: `Making clips: ${ready} of ${r.clips.length} ready`, share: r.clips.length ? ready / r.clips.length : null, busy: true };
  }
  if (r.detectionStatus === 'MOMENTS_READY') return { text: `The best moments of "${r.title}" are found. Pick which become clips.`, share: 1, busy: false };
  if (r.detectionStatus === 'CLIPPED') return { text: `${ready} ${ready === 1 ? 'clip is' : 'clips are'} ready from "${r.title}".`, share: 1, busy: false };
  if (r.detectionStatus === 'NEEDS_REVIEW') return { text: `${ready} of ${r.clips.length} clips were made; some need a look.`, share: 1, busy: false };
  return { text: friendlyError(r.automationError, 'Waiting for the next broadcast.'), share: null, busy: false };
}

/**
 * Shown right after a channel is added: the newest broadcast is scanned in the background while the person
 * chooses how this creator's clips look. Choices are saved to the creator, so they apply to the clips of
 * this broadcast that are not made yet and to every broadcast after it: clipping stays automatic.
 */
export function CreatorSetupPanel({ creator, onDone }: { creator: SetupCreator; onDone: () => void }) {
  const { token, notify } = useAuth();
  const [settings, setSettings] = useState(creator);
  const [styles, setStyles] = useState<StyleList | null>(null);
  const [stylesFailed, setStylesFailed] = useState(false);
  const [recordings, setRecordings] = useState<Recording[] | null>(null);
  const [saving, setSaving] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);

  const loadStyles = useCallback(async () => {
    if (!token) return;
    setStylesFailed(false);
    const res = await apiRequest<StyleList>('/api/v1/editing-styles', { token });
    if (res.ok && res.json.data) setStyles(res.json.data);
    else setStylesFailed(true);
  }, [token]);
  useEffect(() => { void loadStyles(); }, [loadStyles]);

  const recording = recordings ? current(recordings) : null;
  const finished = !!recording && DONE.has(recording.detectionStatus);
  usePolling(async () => {
    if (!token) return;
    const res = await apiRequest<Recording[]>(`/api/v1/monitor/videos?creatorId=${encodeURIComponent(creator.id)}`, { token });
    if (res.ok && res.json.data) setRecordings(res.json.data);
  }, 4000, !finished);

  async function save(key: keyof SetupCreator, value: SetupCreator[keyof SetupCreator]) {
    if (!token || saving) return;
    const before = settings;
    setSettings({ ...settings, [key]: value });
    setSaving(key);
    setSaved(null);
    const res = await apiRequest(`/api/v1/creators/${creator.id}`, { method: 'PATCH', token, body: { [key]: value } });
    setSaving(null);
    if (res.ok) {
      setSaved(key);
    } else {
      setSettings(before);
      notify(typeof res.json.error === 'string' ? res.json.error : 'Could not save that. Try again.', 'error');
    }
  }

  const now = status(recording, creator.displayName);
  const styleOptions = styles ? [...styles.builtIn, ...styles.custom] : [];
  const workspaceStyle = styles?.defaultStyleId ? styleOptions.find((s) => s.id === styles.defaultStyleId)?.name : null;
  const savedNote = (key: string) => (saving === key
    ? <span className="inline-flex items-center gap-1 text-xs text-muted-foreground"><Loader2 className="h-3 w-3 animate-spin" /> Saving</span>
    : saved === key ? <span className="inline-flex items-center gap-1 text-xs text-muted-foreground"><Check className="h-3 w-3" /> Saved</span> : null);
  const chip = (active: boolean) => `rounded-full border px-3 py-1.5 text-xs transition-colors disabled:opacity-60 ${active
    ? 'border-foreground/45 bg-foreground/[0.08] text-foreground' : 'border-border text-muted-foreground hover:border-foreground/30 hover:text-foreground'}`;

  return (
    <section aria-labelledby="setup-title" className="mt-4 rounded-xl border border-border bg-background/40 p-4">
      <div aria-live="polite" className="rounded-lg border border-border bg-card p-3">
        <p className="flex items-center gap-2 text-sm">
          {now.busy ? <Loader2 className="h-4 w-4 shrink-0 animate-spin text-muted-foreground" />
            : recording?.detectionStatus === 'LIVE' ? <Radio className="h-4 w-4 shrink-0 text-foreground" />
              : <Check className="h-4 w-4 shrink-0 text-foreground" />}
          <span className="min-w-0 truncate">{now.text}</span>
          {now.share !== null && now.busy && <span className="ml-auto shrink-0 tabular-nums text-xs text-muted-foreground">{Math.round(now.share * 100)}%</span>}
        </p>
        {now.busy && (
          <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-muted" role="progressbar" aria-label="Progress"
            aria-valuemin={0} aria-valuemax={100} aria-valuenow={now.share === null ? undefined : Math.round(now.share * 100)}>
            <div className={`h-full rounded-full bg-foreground/75 transition-[width] duration-700 ${now.share === null ? 'w-1/3 animate-pulse' : ''}`}
              style={now.share === null ? undefined : { width: `${Math.max(4, now.share * 100)}%` }} />
          </div>
        )}
        {finished && (
          recording.detectionStatus === 'MOMENTS_READY'
            ? <Link href={`/clips/new/video/${recording.id}`} className="mt-2 inline-block text-sm font-medium text-foreground underline underline-offset-4">Pick moments</Link>
            : <Link href="/approvals" className="mt-2 inline-block text-sm font-medium text-foreground underline underline-offset-4">Review the clips</Link>
        )}
      </div>

      <h3 id="setup-title" className="mt-5 flex items-center gap-2 font-display text-sm font-semibold">
        While that runs: how should {creator.displayName}&apos;s clips look?
      </h3>
      <p className="mt-1 text-xs text-muted-foreground">
        Saved to {creator.displayName}. Used for this broadcast&apos;s clips that are not made yet, and for every broadcast after it.
      </p>

      <div className="mt-4">
        <div className="flex items-center justify-between"><p className="text-xs font-medium">Style</p>{savedNote('editingStyleId')}</div>
        {stylesFailed ? (
          <p className="mt-2 text-xs text-muted-foreground">Styles could not be loaded. <button type="button" className="underline" onClick={() => void loadStyles()}>Retry</button></p>
        ) : !styles ? (
          <div className="mt-2 grid grid-cols-3 gap-2 sm:grid-cols-6">{Array.from({ length: 6 }, (_, i) => <div key={i} className="aspect-[9/16] animate-pulse rounded-lg bg-muted" />)}</div>
        ) : (
          <div className="mt-2 grid grid-cols-3 gap-2 sm:grid-cols-6" role="radiogroup" aria-label="Style">
            <button type="button" role="radio" aria-checked={settings.editingStyleId === null} disabled={!!saving}
              onClick={() => void save('editingStyleId', null)}
              className={`flex aspect-[9/16] flex-col items-center justify-center rounded-lg border p-2 text-center text-xs transition-colors disabled:opacity-60 ${settings.editingStyleId === null ? 'border-foreground/70 ring-2 ring-foreground/25' : 'border-border hover:border-foreground/30'}`}>
              <span className="font-medium">Workspace default</span>
              <span className="mt-1 text-muted-foreground">{workspaceStyle ?? 'Plain captions'}</span>
            </button>
            {styleOptions.map((style) => (
              <button key={style.id} type="button" role="radio" aria-checked={settings.editingStyleId === style.id} disabled={!!saving}
                onClick={() => void save('editingStyleId', style.id)} className="group text-left disabled:opacity-60">
                <div className={`overflow-hidden rounded-lg border transition-colors ${settings.editingStyleId === style.id ? 'border-foreground/70 ring-2 ring-foreground/25' : 'border-border group-hover:border-foreground/30'}`}>
                  <StylePreview spec={style.spec} className="aspect-[9/16] w-full" />
                </div>
                <span className="mt-1 block truncate text-xs text-muted-foreground group-hover:text-foreground">{style.name}</span>
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="mt-5 grid gap-5 lg:grid-cols-2">
        <div>
          <div className="flex items-center justify-between"><p className="text-xs font-medium">Layout</p>{savedNote('defaultLayout')}</div>
          <div className="mt-2 grid grid-cols-2 gap-2" role="radiogroup" aria-label="Layout">
            {LAYOUTS.map((layout) => (
              <button key={layout.id} type="button" role="radio" aria-checked={settings.defaultLayout === layout.id} disabled={!!saving}
                onClick={() => void save('defaultLayout', layout.id)}
                className={`rounded-lg border p-2.5 text-left transition-colors disabled:opacity-60 ${settings.defaultLayout === layout.id ? 'border-foreground/45 bg-foreground/[0.08]' : 'border-border hover:border-foreground/30'}`}>
                <span className="block text-xs font-medium">{layout.label}</span>
                <span className="block text-xs text-muted-foreground">{layout.hint}</span>
              </button>
            ))}
          </div>
        </div>
        <div>
          <div className="flex items-center justify-between"><p className="text-xs font-medium">Clip length</p>{savedNote('clipLengthPreset')}</div>
          <div className="mt-2 flex flex-wrap gap-2" role="radiogroup" aria-label="Clip length">
            {LENGTHS.map((length) => (
              <button key={length.label} type="button" role="radio" aria-checked={settings.clipLengthPreset === length.id} disabled={!!saving}
                onClick={() => void save('clipLengthPreset', length.id)} className={chip(settings.clipLengthPreset === length.id)}>
                {length.label}
              </button>
            ))}
          </div>
          <div className="mt-4 flex items-center justify-between"><p className="text-xs font-medium">Sound effects</p>{savedNote('enableSfx')}</div>
          <div className="mt-2 flex gap-2" role="radiogroup" aria-label="Sound effects">
            {[true, false].map((on) => (
              <button key={String(on)} type="button" role="radio" aria-checked={settings.enableSfx === on} disabled={!!saving}
                onClick={() => void save('enableSfx', on)} className={chip(settings.enableSfx === on)}>{on ? 'On' : 'Off'}</button>
            ))}
          </div>
        </div>
      </div>

      <div className="mt-5 flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3">
        <p className="text-xs text-muted-foreground">Clips already made keep their look; make a new version of one to change it.</p>
        <Button size="sm" variant="outline" onClick={onDone}>Done</Button>
      </div>
    </section>
  );
}
