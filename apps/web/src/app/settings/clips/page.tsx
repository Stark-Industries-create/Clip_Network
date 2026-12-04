'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { AppShell } from '@/components/layout/AppShell';
import { SettingsTabs } from '@/components/layout/SettingsTabs';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useAuth } from '@/components/providers/AuthProvider';
import { apiRequest } from '@/lib/saas-types';
import {
  DEFAULT_SCORE_WEIGHTS, DURATION_PRESET_LABELS, DURATION_PRESETS, MODEL_SCORED_DIMENSIONS, SCORE_DIMENSION_LABELS, SCORE_DIMENSIONS,
  type DurationPreset, type ScoreWeights,
} from '@/lib/scoring';

interface ScoringProfile {
  durationPreset: DurationPreset;
  customMinSec: number | null;
  customMaxSec: number | null;
  weights: ScoreWeights;
  weightsCustomized: boolean;
  lengths: { minSec: number; targetSec: number; maxSec: number; questionMaxSec: number };
  llmRanking: boolean;
}

const WEIGHT_LABELS = ['Ignore', 'A little', 'Some', 'Normal', 'A lot', 'Most'];

/**
 * How automatic clips are chosen from recordings: their length, and how much each quality of a moment
 * counts when choosing between candidates. Admins change it; everyone else can see it.
 */
export default function ClipChoiceSettingsPage() {
  const { token, notify, workspaceRole } = useAuth();
  const canEdit = workspaceRole === 'OWNER' || workspaceRole === 'ADMIN';
  const [profile, setProfile] = useState<ScoringProfile | null>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [preset, setPreset] = useState<DurationPreset>('AUTO');
  const [minSec, setMinSec] = useState('20');
  const [maxSec, setMaxSec] = useState('45');
  const [weights, setWeights] = useState<ScoreWeights>(DEFAULT_SCORE_WEIGHTS);
  const [weightsTouched, setWeightsTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const apply = (p: ScoringProfile) => {
    setProfile(p);
    setPreset(p.durationPreset);
    setMinSec(String(p.customMinSec ?? 20));
    setMaxSec(String(p.customMaxSec ?? 45));
    setWeights(p.weights);
    setWeightsTouched(false);
  };

  const load = useCallback(async () => {
    if (!token) return;
    const res = await apiRequest<ScoringProfile>('/api/v1/workspace/scoring-profile', { token });
    if (res.ok && res.json.data) {
      apply(res.json.data);
      setState('ready');
    } else {
      setState('error');
    }
  }, [token]);

  useEffect(() => { void load(); }, [load]);

  async function save(resetWeights = false) {
    if (!token) return;
    setBusy(true);
    setError('');
    const res = await apiRequest<ScoringProfile>('/api/v1/workspace/scoring-profile', {
      method: 'PUT', token, body: {
        durationPreset: preset,
        ...(preset === 'CUSTOM' ? { customMinSec: Number(minSec), customMaxSec: Number(maxSec) } : {}),
        ...(resetWeights ? { weights: null } : weightsTouched ? { weights } : {}),
      },
    });
    setBusy(false);
    if (!res.ok || !res.json.data) {
      setError(typeof res.json.error === 'string' ? res.json.error : 'Could not save. Check the lengths and weights.');
      return;
    }
    apply(res.json.data);
    notify('Saved. New recordings use these settings; clips already made stay as they are.', 'success');
  }

  return (
    <AppShell title="Clip choice" subtitle="How long automatic clips are, and which moments win." breadcrumb="SETTINGS / CLIP CHOICE">
      <SettingsTabs />
      {state === 'loading' && <p role="status" className="text-sm text-muted-foreground">Loading…</p>}
      {state === 'error' && (
        <div role="alert" className="flex items-center gap-3 text-sm">
          <span>Could not load these settings.</span>
          <Button size="sm" variant="outline" onClick={() => void load()}>Retry</Button>
        </div>
      )}
      {profile && (
        <div className="max-w-3xl space-y-6">
          {!canEdit && <p className="text-xs text-muted-foreground">Only workspace admins can change these settings.</p>}

          <section className="space-y-4 rounded-xl border border-border bg-card/60 p-5">
            <div>
              <h2 className="font-display text-sm font-semibold">Clip length</h2>
              <p className="text-xs text-muted-foreground">Clips always start and end on whole sentences, so lengths vary a little around your choice.</p>
            </div>
            <fieldset className="grid gap-2 sm:grid-cols-2" disabled={!canEdit || busy}>
              <legend className="sr-only">Clip length</legend>
              {DURATION_PRESETS.map((value) => (
                <label key={value} className={`flex cursor-pointer items-center gap-2 rounded-md border px-3 py-2 text-sm ${preset === value ? 'border-primary bg-primary/5' : 'border-border'}`}>
                  <input type="radio" name="duration" value={value} checked={preset === value} onChange={() => setPreset(value)} />
                  {DURATION_PRESET_LABELS[value]}
                </label>
              ))}
            </fieldset>
            {preset === 'CUSTOM' && (
              <div className="flex flex-wrap items-end gap-3">
                <div className="space-y-1">
                  <Label htmlFor="min-sec">Shortest (seconds)</Label>
                  <Input id="min-sec" type="number" min={8} max={180} className="w-28" value={minSec} disabled={!canEdit || busy}
                    onChange={(e) => setMinSec(e.target.value)} />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="max-sec">Longest (seconds)</Label>
                  <Input id="max-sec" type="number" min={8} max={180} className="w-28" value={maxSec} disabled={!canEdit || busy}
                    onChange={(e) => setMaxSec(e.target.value)} />
                </div>
              </div>
            )}
            <p className="text-xs text-muted-foreground">
              Saved setting: clips of {profile.lengths.minSec}–{Math.max(profile.lengths.maxSec, profile.lengths.questionMaxSec)} seconds, aiming for about {profile.lengths.targetSec}.
              {' '}Moments longer than a minute are chosen by our own rules rather than by AI.
            </p>
          </section>

          <section className="space-y-4 rounded-xl border border-border bg-card/60 p-5">
            <div>
              <h2 className="font-display text-sm font-semibold">What matters most</h2>
              <p className="text-xs text-muted-foreground">
                When there are more good moments than clips to make, these weights decide which win.
                {profile.weightsCustomized ? ' You are using your own weights.' : ' You are using the default weights.'}
              </p>
              {!profile.llmRanking && (
                <p className="mt-1 text-xs text-warning">
                  AI ranking is not available yet, so only length, topic and campaign fit can be scored. The other qualities count once it is.
                </p>
              )}
            </div>
            <div className="space-y-3">
              {SCORE_DIMENSIONS.map((dimension) => (
                <div key={dimension} className="grid items-center gap-2 sm:grid-cols-[12rem_1fr_6rem]">
                  <div>
                    <Label htmlFor={`w-${dimension}`}>{SCORE_DIMENSION_LABELS[dimension].label}</Label>
                    <p className="text-[11px] text-muted-foreground">
                      {SCORE_DIMENSION_LABELS[dimension].help}
                      {!profile.llmRanking && MODEL_SCORED_DIMENSIONS.includes(dimension) ? ' Needs AI ranking.' : ''}
                    </p>
                  </div>
                  <input id={`w-${dimension}`} type="range" min={0} max={5} step={1} value={weights[dimension]}
                    disabled={!canEdit || busy} className="w-full" aria-valuetext={WEIGHT_LABELS[weights[dimension]]}
                    onChange={(e) => { setWeights({ ...weights, [dimension]: Number(e.target.value) }); setWeightsTouched(true); }} />
                  <span className="text-xs text-muted-foreground">{WEIGHT_LABELS[weights[dimension]]}</span>
                </div>
              ))}
            </div>
          </section>

          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
          {canEdit && (
            <div className="sticky bottom-0 z-10 -mx-1 flex flex-wrap items-center justify-end gap-2 border-t border-border bg-background/90 px-1 py-3 backdrop-blur">
              {profile.weightsCustomized && (
                <Button variant="ghost" disabled={busy} onClick={() => void save(true)}>Use default weights</Button>
              )}
              <Button disabled={busy} onClick={() => void save()}>{busy ? 'Saving…' : 'Save changes'}</Button>
            </div>
          )}
        </div>
      )}
    </AppShell>
  );
}
