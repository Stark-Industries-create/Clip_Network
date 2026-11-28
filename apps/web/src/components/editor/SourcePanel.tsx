'use client';

import { type TimeRange } from '@/lib/transcript-edits';

export interface SourceLine { startSec: number; endSec: number; text: string }
export interface SourceInfo {
  lines: SourceLine[]; earliestSec: number; latestSec: number; minSec: number; maxSec: number;
  /** The part of the recording the editor's video covers; lines outside it play only after export. */
  previewFrom: number; previewTo: number;
}

const stamp = (sec: number) => `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, '0')}`;

/**
 * The recording's lines around the clip ("Full source"): the clip's own lines are marked, and any line can
 * become the clip's new start or end. Only lines the editor's video covers are listed, so the preview can play
 * them; a length outside what clips allow is refused with the reason.
 */
export function SourcePanel({ source, trim, original, editable, onTrim, onSeek }: {
  source: SourceInfo | null;
  trim: TimeRange;
  /** The current version's start and end, to show what changed. */
  original: TimeRange;
  editable: boolean;
  onTrim: (trim: TimeRange) => void;
  /** Plays from a moment of the recording inside the clip. */
  onSeek: (recordingSec: number) => void;
}) {
  if (!source) return <p className="px-4 py-3 text-sm text-muted-foreground">Loading the recording&apos;s transcript…</p>;
  if (!source.lines.length) {
    return <p className="px-4 py-3 text-sm text-muted-foreground">The recording&apos;s transcript is not available for this clip, so it cannot be extended here.</p>;
  }
  const length = (next: TimeRange) => next.endSec - next.startSec;
  const why = (next: TimeRange) => (length(next) < source.minSec ? `A clip needs at least ${source.minSec} s.`
    : length(next) > source.maxSec ? `A clip can be at most ${source.maxSec} s.` : null);
  const changed = trim.startSec !== original.startSec || trim.endSec !== original.endSec;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="border-b border-border px-4 py-2 text-xs text-muted-foreground">
        <p>Clip: {stamp(trim.startSec)}–{stamp(trim.endSec)} of the recording ({length(trim).toFixed(1)} s).
          {changed && editable && <button type="button" className="ml-2 underline" onClick={() => onTrim(original)}>Back to {stamp(original.startSec)}–{stamp(original.endSec)}</button>}</p>
        {changed && <p className="mt-1">Caption fixes start again after a new length is exported: its words are timed then.</p>}
        {(trim.startSec < source.previewFrom - 0.05 || trim.endSec > source.previewTo + 0.05) && (
          <p className="mt-1">Part of the new length is outside the editor&apos;s video: it shows in paused frames now and plays after export.</p>
        )}
      </div>
      <ol className="min-h-0 flex-1 space-y-1 overflow-y-auto px-2 py-2 text-sm">
        {source.lines.map((line) => {
          const inside = line.endSec > trim.startSec + 0.05 && line.startSec < trim.endSec - 0.05;
          const playable = line.startSec >= source.previewFrom - 0.05 && line.endSec <= source.previewTo + 0.05;
          const asStart = { startSec: line.startSec, endSec: Math.max(trim.endSec, line.endSec) };
          const asEnd = { startSec: Math.min(trim.startSec, line.startSec), endSec: line.endSec };
          const startProblem = why(asStart);
          const endProblem = why(asEnd);
          return (
            <li key={`${line.startSec}`} className={`group rounded-md px-2 py-1.5 ${inside ? 'bg-primary/10' : 'text-muted-foreground'}`}>
              <button type="button" disabled={!inside} onClick={() => onSeek(line.startSec)} className="block w-full text-left disabled:cursor-default">
                <span className="mr-2 font-mono text-[11px] tabular-nums">{stamp(line.startSec)}</span>{line.text}
                {!playable && <span className="ml-1 text-[10px] uppercase tracking-wide opacity-70">after export</span>}
              </button>
              {editable && (
                <div className="mt-1 flex gap-2 text-xs">
                  {line.startSec !== trim.startSec && (
                    <button type="button" disabled={!!startProblem} title={startProblem ?? undefined} onClick={() => onTrim(asStart)}
                      className="rounded border border-border px-1.5 py-0.5 hover:bg-secondary disabled:opacity-40">Start here</button>
                  )}
                  {line.endSec !== trim.endSec && (
                    <button type="button" disabled={!!endProblem} title={endProblem ?? undefined} onClick={() => onTrim(asEnd)}
                      className="rounded border border-border px-1.5 py-0.5 hover:bg-secondary disabled:opacity-40">End here</button>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ol>
    </div>
  );
}
