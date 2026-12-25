'use client';

import React, { useState } from 'react';
import { Input } from '@/components/ui/input';
import { clock, length, movePart, parseClock, type Part } from './replay-length';

/** One end of the part, typed: on a long video a few pixels of the bar are minutes. */
function TimeField({ label, sec, onCommit }: { label: string; sec: number; onCommit: (sec: number) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  const commit = () => {
    const typed = draft === null ? null : parseClock(draft);
    if (typed !== null) onCommit(typed);
    setDraft(null);
  };
  return (
    <label className="flex items-center gap-2 text-xs text-muted-foreground">
      {label}
      <Input value={draft ?? clock(sec)} inputMode="numeric" autoComplete="off" className="h-9 w-24 text-center font-mono text-xs tabular-nums text-foreground pointer-coarse:h-11"
        onFocus={(event) => event.target.select()} onChange={(event) => setDraft(event.target.value)} onBlur={commit}
        onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); commit(); } }} />
    </label>
  );
}

/**
 * The whole video as one bar with a handle at each end of the part to clip. Both handles are native range inputs laid
 * over the bar, so the keyboard, screen readers and touch work as they do on any slider. `frames` are pictures from the
 * video, spread evenly over its length, so the parts can be told apart.
 */
export function PartTimeline({ part, duration, min, max, step, onChange, frames = [] }: {
  part: Part; duration: number;
  /** Shortest and longest part, in seconds. */
  min: number; max: number; step: number;
  onChange: (part: Part) => void;
  frames?: string[];
}) {
  const at = (sec: number) => `${(sec / duration) * 100}%`;
  // The slider only stops on whole steps, so the end of a video of any other length is its last stop.
  const last = Math.ceil(duration / step) * step;
  const handle = (edge: keyof Part, label: string) => (
    <input type="range" className="cn-part" aria-label={label} aria-valuetext={clock(part[edge])}
      min={0} max={last} step={step} value={part[edge] >= duration ? last : part[edge]}
      // The start handle stays on top near the end of the video, where the two would otherwise trap each other.
      style={edge === 'startSec' && part.startSec > duration / 2 ? { zIndex: 2 } : undefined}
      onChange={(event) => onChange(movePart(part, edge, Number(event.target.value), { duration, min, max }))} />
  );
  return (
    <fieldset>
      <legend className="sr-only">Part to clip</legend>
      <div className="flex items-baseline justify-between gap-3 text-sm">
        <span aria-hidden className="font-medium">Part to clip</span>
        <output className="font-mono text-xs tabular-nums text-muted-foreground">{length(part.endSec - part.startSec)}</output>
      </div>
      <div className="relative mt-2 h-16 rounded-md border border-border bg-secondary">
        {frames.length > 0 && (
          <div aria-hidden className="absolute inset-0 flex overflow-hidden rounded-[5px]">
            {frames.map((frame) => <span key={frame} className="h-full flex-1 bg-center bg-repeat-x" style={{ backgroundImage: `url("${frame}")`, backgroundSize: 'auto 100%' }} />)}
          </div>
        )}
        {/* What is left out is dimmed; what is kept shows as it is. */}
        <div aria-hidden className="absolute inset-y-0 left-0 rounded-l-[5px] bg-background/80" style={{ width: at(part.startSec) }} />
        <div aria-hidden className="absolute inset-y-0 right-0 rounded-r-[5px] bg-background/80" style={{ width: at(Math.max(0, duration - part.endSec)) }} />
        <div aria-hidden className="absolute inset-y-0 rounded-[5px] border-y-2 border-foreground"
          style={{ left: at(part.startSec), right: at(Math.max(0, duration - part.endSec)) }} />
        {handle('startSec', 'Start of the part')}
        {handle('endSec', 'End of the part')}
      </div>
      <div className="mt-2 flex justify-between gap-3">
        <TimeField label="From" sec={part.startSec} onCommit={(sec) => onChange(movePart(part, 'startSec', sec, { duration, min, max }))} />
        <TimeField label="To" sec={part.endSec} onCommit={(sec) => onChange(movePart(part, 'endSec', sec, { duration, min, max }))} />
      </div>
    </fieldset>
  );
}
