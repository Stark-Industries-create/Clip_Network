'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Play, Volume2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { AppShell } from '@/components/layout/AppShell';
import { useAuth } from '@/components/providers/AuthProvider';
import { apiRequest, type Creator } from '@/lib/saas-types';
import { humanize } from '@/lib/humanize';
import { Select } from '@/components/ui/select';

const CAPTION_PRESETS = ['HIGH_ENERGY', 'BOLD_CREATOR', 'CLEAN_MINIMAL', 'PODCAST_PREMIUM'] as const;
const LAYOUT_PRESETS = ['SPLIT_FACECAM_BOTTOM', 'CENTER_CROP_9_16', 'PIP_FACECAM', 'TWO_SPEAKER_SPLIT'] as const;

export default function NewClipPage() {
  const router = useRouter();
  const { token, workspace, refreshSession, notify } = useAuth();
  const [creators, setCreators] = useState<Creator[]>([]);
  const [creatorId, setCreatorId] = useState('');
  // Empty by default: sample values here were easy to submit by mistake as a real clip.
  const [sourceUrl, setSourceUrl] = useState('');
  const [title, setTitle] = useState('');
  const [startSec, setStartSec] = useState(0);
  const [endSec, setEndSec] = useState(30);
  const [transcriptText, setTranscriptText] = useState('');
  const [captionStyle, setCaptionStyle] = useState<(typeof CAPTION_PRESETS)[number]>('HIGH_ENERGY');
  const [layout, setLayout] = useState<(typeof LAYOUT_PRESETS)[number]>('SPLIT_FACECAM_BOTTOM');
  const [enableSfx, setEnableSfx] = useState(true);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    if (!token) return;
    const res = await apiRequest<Creator[]>('/api/v1/creators', { token });
    if (res.ok && res.json.data) {
      setCreators(res.json.data);
      if (res.json.data[0] && !creatorId) setCreatorId(res.json.data[0].id);
    }
  }, [token, creatorId]);

  useEffect(() => {
    void load();
  }, [load]);

  const selectedCreator = creators.find((c) => c.id === creatorId);

  async function handleGenerate(e: React.FormEvent) {
    e.preventDefault();
    if (!token || !creatorId) {
      notify('Select or add a creator first.', 'error');
      return;
    }
    setBusy(true);
    const res = await apiRequest<{ clip: { id: string } }>('/api/v1/clips/ingest', {
      method: 'POST',
      token,
      body: {
        creatorId,
        sourceUrl,
        title,
        startSec,
        endSec,
        transcriptText,
        captionStyle,
        layout,
        enableSfx,
      },
    });
    setBusy(false);
    if (res.ok && res.json.data) {
      await refreshSession();
      notify('Clip created. Opening it now.', 'success');
      router.push(`/clips/${res.json.data.clip.id}`);
    } else if (res.status === 402) {
      notify("You've used all your clips for this month. Upgrade your plan to make more.", 'error');
      router.push('/settings/billing');
    } else {
      notify(typeof res.json.error === 'string' ? res.json.error : 'Could not create the clip. Try again.', 'error');
    }
  }

  return (
    <AppShell
      title="Cut a clip by hand"
      subtitle="Pick a moment; we add captions and sound effects and check your brand rules."
      breadcrumb="OPERATIONS / NEW CLIP / BY HAND"
    >
      <div className="grid gap-6 lg:grid-cols-12">
        <form
          onSubmit={handleGenerate}
          className="lg:col-span-8 rounded-lg border border-border bg-card p-6 space-y-4"
        >
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1">
              <Label htmlFor="manual-creator">Creator</Label>
              <Select
                id="manual-creator"
                className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm"
                value={creatorId}
                onChange={(e) => setCreatorId(e.target.value)}
              >
                {creators.length === 0 && <option value="">No creators added yet</option>}
                {creators.map((c) => (
                  <option key={c.id} value={c.id}>{c.displayName} (@{c.handle} • {humanize(c.platform)})</option>
                ))}
              </Select>
            </div>
            <div className="space-y-1">
              <Label htmlFor="manual-source-url">Video link</Label>
              <Input id="manual-source-url" required type="url" placeholder="https://www.youtube.com/watch?v=…" value={sourceUrl} onChange={(e) => setSourceUrl(e.target.value)} />
            </div>
          </div>

          <div className="space-y-1">
            <Label htmlFor="manual-title">Title</Label>
            <Input id="manual-title" required placeholder="What happens in this moment" value={title} onChange={(e) => setTitle(e.target.value)} />
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1">
              <Label htmlFor="manual-start">Start time (seconds)</Label>
              <Input id="manual-start" type="number" min={0} value={startSec} onChange={(e) => setStartSec(Number(e.target.value))} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="manual-end">End time (seconds)</Label>
              <Input id="manual-end" type="number" min={1} value={endSec} onChange={(e) => setEndSec(Number(e.target.value))} />
            </div>
          </div>

          <div className="space-y-1">
            <Label htmlFor="manual-transcript">What is said in the clip</Label>
            <textarea
              id="manual-transcript"
              required
              rows={3}
              placeholder="What is said during the clip, used for captions and your brand rules"
              value={transcriptText}
              onChange={(e) => setTranscriptText(e.target.value)}
              className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
            />
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1">
              <Label htmlFor="manual-caption-style">Caption style</Label>
              <Select
                id="manual-caption-style"
                className="h-10 w-full rounded-md border border-input bg-background px-3 text-xs"
                value={captionStyle}
                onChange={(e) => setCaptionStyle(e.target.value as (typeof CAPTION_PRESETS)[number])}
              >
                {CAPTION_PRESETS.map((p) => <option key={p} value={p}>{humanize(p)}</option>)}
              </Select>
            </div>
            <div className="space-y-1">
              <Label htmlFor="manual-layout">Layout</Label>
              <Select
                id="manual-layout"
                className="h-10 w-full rounded-md border border-input bg-background px-3 text-xs"
                value={layout}
                onChange={(e) => setLayout(e.target.value as (typeof LAYOUT_PRESETS)[number])}
              >
                {LAYOUT_PRESETS.map((l) => <option key={l} value={l}>{humanize(l)}</option>)}
              </Select>
            </div>
          </div>

          <div className="flex items-center justify-between border-t border-border pt-4">
            <label className="flex items-center gap-2 text-xs">
              <Switch checked={enableSfx} onCheckedChange={setEnableSfx} />
              <Volume2 className="h-3.5 w-3.5 text-primary" />
              <span>Sound effects</span>
            </label>
            <Button type="submit" disabled={busy || !creatorId}>
              <Play className="mr-1.5 h-3.5 w-3.5" />
              {busy ? 'Making clip…' : 'Make clip'}
            </Button>
          </div>
        </form>

        {/* Summary & quota impact */}
        <div className="lg:col-span-4 rounded-lg border border-border bg-card p-5 space-y-4 h-fit text-xs">
          <h2 className="font-display text-sm font-semibold">Summary</h2>
          <div className="space-y-2 border-y border-border py-3">
            <div className="flex justify-between">
              <span className="text-muted-foreground">Creator</span>
              <span className="font-medium">{selectedCreator ? selectedCreator.displayName : 'None'}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-muted-foreground">Required topics</span>
              <span>{selectedCreator?.requiredTopics.join(', ') || 'Any'}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-muted-foreground">Uses from your plan</span>
              <span className="tabular-nums">
                +1 clip ({(workspace?.clipsUsedThisPeriod ?? 0) + 1}/{workspace?.monthlyClipLimit ?? 10})
              </span>
            </div>
          </div>
          {creators.length === 0 && (
            <Button variant="outline" size="sm" className="w-full" asChild>
              <Link href="/creators">Add your first creator</Link>
            </Button>
          )}
        </div>
      </div>
    </AppShell>
  );
}
