import type { StoryBeat } from '@clip-network/shared';
import { timedWords, type TimedSpeechCue } from './caption-engine.js';
import { partOffsets, type TimeRange } from './edit-plan.js';

/**
 * A cold open: the clip starts with a short repeat of its own peak line, then plays whole and in its original
 * order. Only words actually said are repeated, cut at word edges; nothing is reordered after the repeat and
 * nothing is reworded. Opt-in (a style's `motion.coldOpen` or the clip's own setting), never forced.
 */

/** Shortest repeat worth showing: under this it reads as a glitch rather than a teaser. */
export const COLD_OPEN_MIN_SEC = 1.5;
/** Longest repeat: a teaser, not a second copy of the clip. */
export const COLD_OPEN_MAX_SEC = 4;
/** Picture kept before the first word and after the last, so neither is clipped. */
const LEAD_SEC = 0.08;
const TAIL_SEC = 0.12;
/** Pieces shorter than this are dropped (as `subtractRanges` drops them). */
const MIN_PIECE_SEC = 0.1;

const round = (value: number) => Math.round(value * 1000) / 1000;

export interface ColdOpenInput {
  /** The kept parts (clip seconds), in order. */
  parts: readonly TimeRange[];
  /** Overlap at each join of the kept parts. */
  blendSec: number;
  /** The words on the finished timeline of the kept parts alone (before any cold open). */
  bodyCues: readonly TimedSpeechCue[];
  /** Story beats of the kept parts (planStoryBeats on `bodyCues`); the PEAK beat is the line repeated. */
  beats: readonly StoryBeat[];
  /** Length of the kept parts on the finished timeline. */
  bodyDurationSec: number;
}

export interface ColdOpenPlan {
  /** The repeat as parts of the clip (clip seconds, in order), all inside the kept parts. */
  parts: TimeRange[];
  /** The stretch of the kept parts it repeats (finished seconds of the kept parts alone). */
  repeats: TimeRange;
}

/** Where the line ends naturally: a word followed by punctuation. */
const endsClause = (text: string) => /[,.!?;:…]["')\]]?$/.test(text.trim());

/**
 * Picks the repeat: from the first word of the peak line, as many of its words as fit in COLD_OPEN_MAX_SEC,
 * ending at a clause break when one leaves at least COLD_OPEN_MIN_SEC. A peak line shorter than the minimum
 * runs on into the words said right after it, in order. Null without a peak line, or when even that is too short.
 */
export function planColdOpen(input: ColdOpenInput): ColdOpenPlan | null {
  const peak = input.beats.find((beat) => beat.kind === 'PEAK');
  if (!peak) return null;
  const words = input.bodyCues.flatMap((cue) => timedWords(cue))
    .filter((word) => word.endSec > word.startSec)
    .sort((a, b) => a.startSec - b.startSec);
  const first = words.findIndex((word) => word.startSec >= peak.startSec - 0.05 && word.startSec < peak.endSec);
  if (first < 0) return null;
  const from = round(Math.max(first > 0 ? words[first - 1]!.endSec : 0, words[first]!.startSec - LEAD_SEC, 0));
  const length = (index: number) => words[index]!.endSec - from;
  // Words of the peak line that fit; past the line only while still under the minimum.
  let last = first;
  while (last + 1 < words.length && length(last + 1) <= COLD_OPEN_MAX_SEC
    && (words[last + 1]!.startSec < peak.endSec - 0.01 || length(last) < COLD_OPEN_MIN_SEC)) last += 1;
  if (length(last) < COLD_OPEN_MIN_SEC) return null;
  // A clause break inside the repeat ends it more cleanly than a word cut off by the limit.
  if (!endsClause(words[last]!.text) && words[last]!.endSec < peak.endSec - 0.05) {
    for (let index = last - 1; index >= first && length(index) >= COLD_OPEN_MIN_SEC; index -= 1) {
      if (endsClause(words[index]!.text)) { last = index; break; }
    }
  }
  const next = words[last + 1];
  const to = round(Math.min(from + COLD_OPEN_MAX_SEC, input.bodyDurationSec,
    next ? Math.min(words[last]!.endSec + TAIL_SEC, next.startSec) : words[last]!.endSec + TAIL_SEC));
  const parts = clipRangesOf({ startSec: from, endSec: to }, input.parts, input.blendSec);
  if (!parts.length) return null;
  return { parts, repeats: { startSec: from, endSec: to } };
}

/**
 * A stretch of the kept parts' finished timeline as parts of the clip (clip seconds). With a transition the
 * pieces overlap by its length, as the kept parts do, so joined the same way they play exactly that stretch.
 */
export function clipRangesOf(window: TimeRange, parts: readonly TimeRange[], blendSec: number): TimeRange[] {
  const offsets = partOffsets(parts, blendSec);
  const pieces: TimeRange[] = [];
  parts.forEach((part, index) => {
    const at = offsets[index]!;
    const from = Math.max(window.startSec, at);
    const to = Math.min(window.endSec, at + part.endSec - part.startSec);
    if (to - from >= Math.max(MIN_PIECE_SEC, blendSec * 2 + 0.05)) {
      pieces.push({ startSec: round(part.startSec + from - at), endSec: round(part.startSec + to - at) });
    }
  });
  return pieces;
}
