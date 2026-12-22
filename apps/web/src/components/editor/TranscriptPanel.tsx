'use client';

import React, { useEffect, useRef, useState } from 'react';
import { EyeOff, Pencil, RotateCcw, Scissors } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useClock, wordAt, type PlayClock } from '@/lib/play-clock';
import { isCut, type FlatWord, type TimeRange } from '@/lib/transcript-edits';

/**
 * The clip's words, editable as text: click a word to play from it, shift-click to select a run, then cut it
 * (Delete), restore it, hide it from the captions or fix its spelling (Enter or double-click). Cut words stay
 * visible, struck through, so they can be restored.
 */
export function TranscriptPanel({ words, cuts, clock, editable, fixable = editable, onSeek, onCut, onRestore, onHide, onEditText }: {
  words: readonly FlatWord[];
  cuts: readonly TimeRange[];
  clock: PlayClock;
  editable: boolean;
  /** Whether words may be fixed or hidden (not while a new length waits for its word timings). */
  fixable?: boolean;
  onSeek: (sec: number) => void;
  onCut: (from: number, to: number) => void;
  onRestore: (from: number, to: number) => void;
  onHide: (indices: number[]) => void;
  onEditText: (index: number, text: string) => void;
}) {
  const active = useClock(clock, (t) => wordAt(words, t));
  const text = useRef<HTMLParagraphElement>(null);
  // While the clip plays on, the word being said stays in view.
  useEffect(() => { if (active >= 0) text.current?.querySelector('[data-active]')?.scrollIntoView({ block: 'nearest' }); }, [active]);
  const [anchor, setAnchor] = useState<number | null>(null);
  const [focus, setFocus] = useState<number | null>(null);
  const [editing, setEditing] = useState<number | null>(null);
  const [draft, setDraft] = useState('');
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { if (editing !== null) input.current?.select(); }, [editing]);
  // A selection that no longer fits (the captions changed length) is dropped.
  useEffect(() => {
    if ((anchor !== null && anchor >= words.length) || (focus !== null && focus >= words.length)) { setAnchor(null); setFocus(null); }
  }, [words.length, anchor, focus]);

  const from = anchor === null || focus === null ? null : Math.min(anchor, focus);
  const to = anchor === null || focus === null ? null : Math.max(anchor, focus);
  const selected = from === null || to === null ? [] : words.slice(from, to + 1);
  const allCut = selected.length > 0 && selected.every((w) => isCut(cuts, w));
  const allHidden = selected.length > 0 && selected.every((w) => w.hidden);

  const startEditing = (index: number) => {
    if (!fixable) return;
    setEditing(index);
    setDraft(words[index]!.text);
  };
  const commit = () => {
    if (editing !== null && draft.trim() && draft.trim() !== words[editing]!.text) onEditText(editing, draft);
    setEditing(null);
  };
  const cutOrRestore = () => {
    if (from === null || to === null) return;
    if (allCut) onRestore(from, to); else onCut(from, to);
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {editable && (
        <div className="flex flex-wrap items-center gap-1 border-b border-border px-3 py-2">
          <Button size="sm" variant="secondary" disabled={!selected.length} title="Cut the chosen words from the clip (Delete)" onClick={cutOrRestore}>
            {allCut ? <RotateCcw className="mr-1 h-3.5 w-3.5" /> : <Scissors className="mr-1 h-3.5 w-3.5" />}{allCut ? 'Restore' : 'Cut'}
          </Button>
          <Button size="sm" variant="ghost" disabled={!fixable || !selected.length || selected.some((w) => w.word === null)}
            title="Keep the words but leave them out of the captions" onClick={() => from !== null && to !== null && onHide(Array.from({ length: to - from + 1 }, (_, i) => from + i))}>
            <EyeOff className="mr-1 h-3.5 w-3.5" />{allHidden ? 'Show' : 'Hide'}
          </Button>
          <Button size="sm" variant="ghost" disabled={!fixable || selected.length !== 1} title="Correct the spelling (Enter)" onClick={() => from !== null && startEditing(from)}>
            <Pencil className="mr-1 h-3.5 w-3.5" />Fix
          </Button>
        </div>
      )}
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3 text-sm leading-7 outline-hidden" tabIndex={0}
        aria-label="Transcript. Shift-click to select words; Delete cuts them, Enter fixes a word."
        onKeyDown={(e) => {
          if (!editable || editing !== null) return;
          if ((e.key === 'Delete' || e.key === 'Backspace') && selected.length) { e.preventDefault(); cutOrRestore(); }
          if (e.key === 'Enter' && selected.length === 1 && from !== null) { e.preventDefault(); startEditing(from); }
          if (e.key === 'Escape') { setAnchor(null); setFocus(null); }
        }}>
        <p ref={text}>
          {words.map((w, i) => {
            const cut = isCut(cuts, w);
            const inSelection = from !== null && to !== null && i >= from && i <= to;
            if (editing === i) {
              return (
                <React.Fragment key={i}>
                  <input ref={input} value={draft} aria-label="Fix this word" onChange={(e) => setDraft(e.target.value)} onBlur={commit}
                    onKeyDown={(e) => { if (e.key === 'Enter') commit(); if (e.key === 'Escape') setEditing(null); e.stopPropagation(); }}
                    className="w-28 rounded border border-foreground bg-background px-1 text-sm" />{' '}
                </React.Fragment>
              );
            }
            return (
              <React.Fragment key={i}>
                <button type="button" data-active={i === active || undefined} title={cut ? 'Cut from the clip' : w.hidden ? 'Hidden from the captions' : undefined}
                  onClick={(e) => {
                    if (e.shiftKey && anchor !== null) setFocus(i); else { setAnchor(i); setFocus(i); }
                    onSeek(w.startSec);
                  }}
                  onDoubleClick={() => startEditing(i)}
                  className={[
                    'rounded px-0.5',
                    i === active && !cut ? 'bg-foreground text-background' : inSelection ? 'bg-foreground/20' : 'hover:bg-secondary',
                    cut ? 'text-muted-foreground line-through decoration-2' : '',
                    w.hidden && !cut ? 'italic text-muted-foreground underline decoration-dotted' : '',
                  ].join(' ')}>
                  {w.text}
                </button>{' '}
              </React.Fragment>
            );
          })}
        </p>
      </div>
    </div>
  );
}
