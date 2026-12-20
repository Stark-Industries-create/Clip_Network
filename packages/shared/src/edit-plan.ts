import { z } from 'zod';

/**
 * The edit plan a render stores with its version: the parts of the recording it keeps and the story beats of the
 * finished clip. One format for the render, the editor and the edit check, versioned so older versions stay
 * readable when it grows (cold opens and clips cut from more than one recording come next).
 */

export const EDIT_PLAN_SCHEMA_VERSION = 1;

/** The parts of a short story, in the order a viewer meets them. */
export const STORY_BEAT_KINDS = ['HOOK', 'SETUP', 'PEAK', 'PAYOFF'] as const;
export type StoryBeatKind = (typeof STORY_BEAT_KINDS)[number];

const seconds = z.number().finite().min(0);

export const StoryBeatSchema = z.object({
  kind: z.enum(STORY_BEAT_KINDS),
  /** Finished-clip seconds. */
  startSec: seconds,
  endSec: seconds,
  /** The words said in the beat, shortened. */
  text: z.string().max(200),
}).refine((beat) => beat.endSec > beat.startSec, { message: 'A beat must end after it starts.' });
export type StoryBeat = z.infer<typeof StoryBeatSchema>;

export const EditPlanSchema = z.object({
  schemaVersion: z.literal(EDIT_PLAN_SCHEMA_VERSION),
  /** Kept parts of the clip, in clip seconds and in order. */
  segments: z.array(z.object({ startSec: seconds, endSec: seconds })).min(1),
  /**
   * A cold open: parts of the clip played once before the kept parts (clip seconds, in order), repeating its peak
   * line word for word. Absent without one. The beats are then on the finished timeline after it.
   */
  coldOpen: z.array(z.object({ startSec: seconds, endSec: seconds })).min(1).optional(),
  /** Story beats in viewer order; empty when the clip is too short or has too few sentences to have them. */
  beats: z.array(StoryBeatSchema).max(STORY_BEAT_KINDS.length),
});
export type EditPlan = z.infer<typeof EditPlanSchema>;

/** A stored plan, or null when it is missing or from a format this code does not read. */
export function readEditPlan(value: unknown): EditPlan | null {
  const parsed = EditPlanSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}
