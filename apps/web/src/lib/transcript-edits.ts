/** Edits to a clip made from its transcript in the editor: parts cut out and caption fixes (clip seconds). */

export interface TimeRange { startSec: number; endSec: number }
export interface EditWord { startSec: number; endSec: number; text: string; hidden?: boolean }
export interface EditCue { startSec: number; endSec: number; text: string; speaker?: string; words?: EditWord[] }
export interface TranscriptEdits {
  /** Where the clip starts and ends in the recording (seconds); cuts and captions are relative to its start. */
  trim: TimeRange;
  cuts: TimeRange[];
  captions: EditCue[];
}

/** A word in reading order, with where it lives (a cue without word timings counts as one word). */
export interface FlatWord { cue: number; word: number | null; startSec: number; endSec: number; text: string; hidden: boolean }

export function flatWords(captions: readonly EditCue[]): FlatWord[] {
  return captions.flatMap((cue, c): FlatWord[] => cue.words?.length
    ? cue.words.map((w, i) => ({ cue: c, word: i, startSec: w.startSec, endSec: w.endSec, text: w.text, hidden: !!w.hidden }))
    : [{ cue: c, word: null, startSec: cue.startSec, endSec: cue.endSec, text: cue.text, hidden: false }]);
}

const round = (value: number) => Math.round(value * 1000) / 1000;

/**
 * The part of the clip that cutting words `from`..`to` removes: from halfway into the pause before the first
 * word to halfway into the pause after the last (at most 0.4 s from the words), so the cut lands in silence
 * and neighbouring words stay whole.
 * At either end of the transcript the cut reaches the clip's start or end.
 */
export function cutRangeFor(words: readonly FlatWord[], from: number, to: number, durationSec: number): TimeRange {
  const first = words[Math.min(from, to)]!;
  const last = words[Math.max(from, to)]!;
  const before = words[Math.min(from, to) - 1];
  const after = words[Math.max(from, to) + 1];
  // Halfway into each pause, but never more than 0.4 s from the words, so a long pause keeps a natural gap.
  const startSec = before ? Math.max((before.endSec + first.startSec) / 2, first.startSec - 0.4) : 0;
  const endSec = after ? Math.min((last.endSec + after.startSec) / 2, last.endSec + 0.4) : durationSec;
  return { startSec: round(Math.max(0, startSec)), endSec: round(Math.min(durationSec, Math.max(endSec, startSec + 0.05))) };
}

/**
 * Cuts with `range` added, merged where they touch or overlap, in order. Only the start and end are kept,
 * so a timeline segment (which also carries `cut`) never leaks extra fields into the strict API schema.
 */
export function addCut(cuts: readonly TimeRange[], range: TimeRange): TimeRange[] {
  const all = [...cuts, range].sort((a, b) => a.startSec - b.startSec);
  const merged: TimeRange[] = [];
  for (const cut of all) {
    const last = merged.at(-1);
    if (last && cut.startSec <= last.endSec + 0.001) last.endSec = Math.max(last.endSec, cut.endSec);
    else merged.push({ startSec: cut.startSec, endSec: cut.endSec });
  }
  return merged;
}

/** Seconds of a clip `durationSec` long that are left once `cuts` are taken out. */
export function keptSeconds(cuts: readonly TimeRange[], durationSec: number): number {
  const removed = cuts.reduce((sum, cut) => sum + Math.max(0, Math.min(cut.endSec, durationSec) - Math.max(cut.startSec, 0)), 0);
  return Math.max(0, durationSec - removed);
}

/** Cuts with `range` taken back out (the words in it restored); slivers under 0.05 s are dropped. */
export function removeCut(cuts: readonly TimeRange[], range: TimeRange): TimeRange[] {
  return cuts.flatMap((cut) => {
    if (cut.endSec <= range.startSec || cut.startSec >= range.endSec) return [cut];
    return [{ startSec: cut.startSec, endSec: range.startSec }, { startSec: range.endSec, endSec: cut.endSec }]
      .filter((piece) => piece.endSec - piece.startSec >= 0.05);
  });
}

/** Whether a word is cut out (its middle falls inside a cut). */
export function isCut(cuts: readonly TimeRange[], word: Pick<FlatWord, 'startSec' | 'endSec'>) {
  const middle = (word.startSec + word.endSec) / 2;
  return cuts.some((cut) => middle >= cut.startSec && middle < cut.endSec);
}

/** Captions with the text of one word changed (a cue without word timings changes as a whole). */
export function withWordText(captions: readonly EditCue[], target: FlatWord, text: string): EditCue[] {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (!clean) return [...captions];
  return captions.map((cue, c) => {
    if (c !== target.cue) return cue;
    if (target.word === null || !cue.words) return { ...cue, text: clean };
    const words = cue.words.map((w, i) => (i === target.word ? { ...w, text: clean } : w));
    return { ...cue, words, text: words.map((w) => w.text).join(' ') };
  });
}

/** Captions with these words hidden (or shown again when every one of them is hidden already). */
export function withWordsHidden(captions: readonly EditCue[], targets: readonly FlatWord[]): EditCue[] {
  const hide = !targets.every((t) => t.hidden);
  const chosen = new Set(targets.map((t) => `${t.cue}:${t.word}`));
  return captions.map((cue, c) => {
    if (!cue.words?.length) return cue;
    return { ...cue, words: cue.words.map((w, i) => (chosen.has(`${c}:${i}`) ? { ...w, hidden: hide || undefined } : w)) };
  });
}

/**
 * The captions as the export takes them: hidden words left out, each caption's text made from its words,
 * captions with nothing left dropped, and only the fields the API accepts.
 */
export function exportCaptions(captions: readonly EditCue[]) {
  return captions.flatMap((cue) => {
    if (!cue.words?.length) return [{ startSec: cue.startSec, endSec: cue.endSec, text: cue.text.slice(0, 300) }];
    const words = cue.words.filter((w) => !w.hidden).map((w) => ({ startSec: w.startSec, endSec: w.endSec, text: w.text.slice(0, 60) }));
    if (!words.length) return [];
    return [{ startSec: cue.startSec, endSec: cue.endSec, text: words.map((w) => w.text).join(' ').slice(0, 300), words }];
  });
}

/**
 * Cuts moved onto a new start in the recording: `deltaSec` is how far the start moved (earlier is positive),
 * and anything outside the new length is dropped or trimmed.
 */
export function shiftCuts(cuts: readonly TimeRange[], deltaSec: number, durationSec: number): TimeRange[] {
  return cuts
    .map((cut) => ({ startSec: round(Math.max(0, cut.startSec + deltaSec)), endSec: round(Math.min(durationSec, cut.endSec + deltaSec)) }))
    .filter((cut) => cut.endSec - cut.startSec >= 0.05);
}

/** Recording lines (recording seconds) as captions of a clip starting at `startSec`, without word timings. */
export function linesAsCaptions(lines: readonly (TimeRange & { text: string })[], trim: TimeRange): EditCue[] {
  return lines
    .filter((line) => line.endSec > trim.startSec && line.startSec < trim.endSec)
    .map((line) => ({
      startSec: round(Math.max(0, line.startSec - trim.startSec)),
      endSec: round(Math.min(trim.endSec, line.endSec) - trim.startSec),
      text: line.text,
    }));
}
