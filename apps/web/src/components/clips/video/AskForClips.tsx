'use client';

import React, { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';

/** Kinds of clip a creator can ask for, as the API names them (shared STRATEGY_MODES), with the words they see. */
export const CLIP_KINDS = [
  { mode: 'FUNNY', label: 'Funny moments' },
  { mode: 'STORIES', label: 'Stories' },
  { mode: 'TEACHING', label: 'Lessons and advice' },
  { mode: 'TOPICS', label: 'One per topic' },
] as const;
export type ClipKind = (typeof CLIP_KINDS)[number]['mode'];

/** Asks typed by creators, shown as the field's example. */
const EXAMPLE = 'Find the ten funniest moments';

/**
 * "Ask for clips": new clips from this recording for what the creator asks, in their own words or as a kind of clip.
 * Ready only once the recording's clips are; until then it says when it will be.
 */
export function AskForClips({ ready, busy, onAsk }: {
  ready: boolean; busy: boolean; onAsk: (ask: { ask: string; mode: ClipKind | undefined }) => void;
}) {
  const [ask, setAsk] = useState('');
  const [mode, setMode] = useState<ClipKind | undefined>(undefined);
  const can = ready && !busy && (ask.trim().length > 0 || mode !== undefined);
  return (
    <form aria-labelledby="ask-for-clips" className="space-y-3 rounded-lg border border-border surface p-4"
      onSubmit={(event) => { event.preventDefault(); if (can) onAsk({ ask: ask.trim(), mode }); }}>
      <div className="space-y-0.5">
        <h2 id="ask-for-clips" className="text-sm font-medium">Ask for clips</h2>
        <p className="text-xs text-muted-foreground">
          {ready ? 'Say what to find, or pick a kind. Moments already clipped are skipped.' : 'You can ask once this recording\u2019s clips are ready.'}
        </p>
      </div>
      <Input value={ask} maxLength={300} disabled={!ready} onChange={(event) => setAsk(event.target.value)}
        placeholder={EXAMPLE} aria-label="What to find in this recording" className="h-10" />
      <div role="group" aria-label="Kind of clip" className="flex flex-wrap gap-2">
        {CLIP_KINDS.map((kind) => (
          <button key={kind.mode} type="button" disabled={!ready} aria-pressed={mode === kind.mode}
            onClick={() => setMode(mode === kind.mode ? undefined : kind.mode)}
            className={cn('h-8 rounded-md border px-3 text-xs font-medium transition-colors disabled:opacity-50',
              mode === kind.mode ? 'border-foreground bg-foreground text-background' : 'border-border hover:bg-muted')}>
            {kind.label}
          </button>
        ))}
      </div>
      <Button type="submit" size="lg" variant="outline" className="w-full" disabled={!can}>
        {busy ? 'Finding them\u2026' : 'Find these clips'}
      </Button>
    </form>
  );
}
