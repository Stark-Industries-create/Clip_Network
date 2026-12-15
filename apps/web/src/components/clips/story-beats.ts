import { StoryBeatSchema, type StoryBeat, type StoryBeatKind } from '@clip-network/shared';

export type { StoryBeat };

export const BEAT_LABELS: Record<StoryBeatKind, string> = { HOOK: 'Hook', SETUP: 'Setup', PEAK: 'Peak', PAYOFF: 'Payoff' };

/** The API's `storyBeats` (planStoryBeats in clip-engine), or null when missing; beats that do not parse are left out. */
export function readStoryBeats(value: unknown): StoryBeat[] | null {
  if (!Array.isArray(value)) return null;
  const beats = value.flatMap((item) => {
    const parsed = StoryBeatSchema.safeParse(item);
    return parsed.success ? [parsed.data] : [];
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
