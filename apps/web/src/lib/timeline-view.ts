/** What the editor's timeline shows: the clip with a little of the recording on both sides, and the ruler over it. */

/** Clip seconds: negative before the clip starts, past its length after it ends. */
export interface TimelineView { fromSec: number; toSec: number }

/** How much of the recording the trim handles may reach, in clip seconds, and the lengths a clip may have. */
export interface TrimLimits { earliestSec: number; latestSec: number; minSec: number; maxSec: number }

/** The clip plus up to 15% of its length (2 to 12 s) of recording on each side, where there is any. */
export function timelineView(durationSec: number, limits: Pick<TrimLimits, 'earliestSec' | 'latestSec'> | null): TimelineView {
  if (!limits) return { fromSec: 0, toSec: durationSec };
  const side = Math.min(12, Math.max(2, durationSec * 0.15));
  return { fromSec: Math.max(-side, Math.min(0, limits.earliestSec)), toSec: Math.min(durationSec + side, Math.max(durationSec, limits.latestSec)) };
}

/** Where a trim handle may go: inside the recording, leaving a clip that is neither too short nor too long. */
export function clampTrim(edge: 'start' | 'end', t: number, durationSec: number, limits: TrimLimits): number {
  const [low, high] = edge === 'start'
    ? [Math.max(limits.earliestSec, durationSec - limits.maxSec), durationSec - limits.minSec]
    : [limits.minSec, Math.min(limits.latestSec, limits.maxSec)];
  // The handle's own place always counts as allowed, so a clip already outside the limits does not jump.
  const own = edge === 'start' ? 0 : durationSec;
  return Math.round(Math.min(Math.max(high, own), Math.max(Math.min(low, own), t)) * 100) / 100;
}

const STEPS = [0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60];

/** Ruler marks inside the clip, far enough apart (`gapPx`) for their labels. */
export function rulerMarks(view: TimelineView, durationSec: number, widthPx: number, gapPx = 72): number[] {
  const perPx = (view.toSec - view.fromSec) / Math.max(1, widthPx);
  const step = STEPS.find((s) => s / perPx >= gapPx) ?? 120;
  const marks: number[] = [];
  for (let i = 0; i * step <= durationSec + 0.001; i += 1) marks.push(Math.round(i * step * 10) / 10);
  return marks;
}
