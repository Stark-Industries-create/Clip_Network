/** The editor timeline's maths: segments, snapping and converting the export's times back to clip time. */
import type { FlatWord, TimeRange } from './transcript-edits';

export interface Segment { startSec: number; endSec: number; cut: boolean }

const round = (value: number) => Math.round(value * 1000) / 1000;

/**
 * The clip as segments: split points and the edges of cuts divide it, and each piece is either kept or cut.
 * Splits on their own change nothing in the export; deleting a segment cuts it.
 */
export function segmentsOf(durationSec: number, cuts: readonly TimeRange[], splits: readonly number[]): Segment[] {
  const edges = new Set<number>([0, round(durationSec)]);
  for (const cut of cuts) { edges.add(round(Math.max(0, cut.startSec))); edges.add(round(Math.min(durationSec, cut.endSec))); }
  for (const split of splits) if (split > 0.05 && split < durationSec - 0.05) edges.add(round(split));
  const sorted = [...edges].sort((a, b) => a - b);
  const segments: Segment[] = [];
  for (let i = 1; i < sorted.length; i++) {
    const startSec = sorted[i - 1]!;
    const endSec = sorted[i]!;
    if (endSec - startSec < 0.01) continue;
    const middle = (startSec + endSec) / 2;
    segments.push({ startSec, endSec, cut: cuts.some((c) => middle >= c.startSec && middle < c.endSec) });
  }
  return segments;
}

/**
 * A time snapped into the pause nearest to it (halfway between two words) when one is within `reachSec`, so a
 * split or a cut does not land inside a word; otherwise the time itself.
 */
export function snapToPause(t: number, words: readonly Pick<FlatWord, 'startSec' | 'endSec'>[], reachSec = 0.3): number {
  let best = t;
  let distance = reachSec;
  for (let i = 1; i < words.length; i++) {
    const gap = (words[i - 1]!.endSec + words[i]!.startSec) / 2;
    if (Math.abs(gap - t) < distance) { distance = Math.abs(gap - t); best = gap; }
  }
  return round(best);
}

/**
 * Clip time for a time on the export's (finished) timeline, when parts are removed: the inverse of the
 * render's `mapTime` (during a transition, the later part).
 */
export function clipTimeOf(finishedSec: number, parts: readonly TimeRange[] | null, blendSec: number): number {
  if (!parts?.length) return finishedSec;
  let at = 0;
  for (const [i, part] of parts.entries()) {
    const length = part.endSec - part.startSec;
    const next = parts[i + 1];
    if (!next || finishedSec < at + length - blendSec) return round(part.startSec + Math.max(0, finishedSec - at));
    at += length - blendSec;
  }
  return round(parts.at(-1)!.endSec);
}
