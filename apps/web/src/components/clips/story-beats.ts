import type { StoryBeat, StoryBeatKind } from '@clip-network/shared';

export type { StoryBeat };

const KINDS: ReadonlySet<string> = new Set<StoryBeatKind>(['HOOK', 'SETUP', 'PEAK', 'PAYOFF']);
const isSeconds = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0;

/**
 * The same check as StoryBeatSchema in the shared package, written without zod so the clip page does not ship the
 * validation library (story-beats.test.ts compares the two on random input). Unknown keys are dropped, like zod does.
 */
export function parseStoryBeat(item: unknown): StoryBeat | null {
  if (typeof item !== 'object' || item === null) return null;
  const { kind, startSec, endSec, text } = item as Record<string, unknown>;
  if (typeof kind !== 'string' || !KINDS.has(kind)) return null;
  if (!isSeconds(startSec) || !isSeconds(endSec) || endSec <= startSec) return null;
  if (typeof text !== 'string' || text.length > 200) return null;
  return { kind: kind as StoryBeatKind, startSec, endSec, text };
}

export const BEAT_LABELS: Record<StoryBeatKind, string> = { HOOK: 'Hook', SETUP: 'Setup', PEAK: 'Peak', PAYOFF: 'Payoff' };

/** The API's `storyBeats` (planStoryBeats in clip-engine), or null when missing; beats that do not parse are left out. */
export function readStoryBeats(value: unknown): StoryBeat[] | null {
  if (!Array.isArray(value)) return null;
  const beats = value.flatMap((item) => {
    const beat = parseStoryBeat(item);
    return beat ? [beat] : [];
  });
  return beats.length ? beats.sort((a, b) => a.startSec - b.startSec) : null;
}

/** Where a beat sits on a timeline of `totalSec`, as left and width percentages clamped to the timeline. */
export function beatSpan(beat: StoryBeat, totalSec: number) {
  if (!(totalSec > 0)) return { left: 0, width: 0 };
  const start = Math.min(Math.max(beat.startSec, 0), totalSec);
  const end = Math.min(Math.max(beat.endSec, start), totalSec);
  return { left: (start / totalSec) * 100, width: ((end - start) / totalSec) * 100 };
}
