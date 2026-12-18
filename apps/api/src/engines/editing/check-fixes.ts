import type { ClipJob, PrismaClient } from '@prisma/client';
import { planCheckFixes, type CheckFixPlan, type EditCheck } from '@clip-network/clip-engine';
import { readEditPlan, type EditingStyleSpec, type StoryBeat } from '@clip-network/shared';
import { readVersionSpec } from './version-spec.js';

/** The current version's stored spec, when the caller already loaded it (undefined: load it here). */
export type LoadedVersion = { editSpecJson: string } | null | undefined;

/** The current version's spec row, or null when the clip has none. */
export function loadCurrentVersion(prisma: PrismaClient, clip: Pick<ClipJob, 'id' | 'currentVersion'>) {
  return prisma.clipVersion.findUnique({
    where: { clipId_version: { clipId: clip.id, version: clip.currentVersion } }, select: { editSpecJson: true },
  });
}

type FixClip = Pick<ClipJob, 'id' | 'currentVersion' | 'executionStatus' | 'editReviewJson' | 'durationSec' | 'startSec' | 'endSec' | 'styleJson' | 'contentType'>;

/** Story beats of the version shown now (planStoryBeats, stored with its timing); null before they existed. */
export async function storyBeatsForClip(
  prisma: PrismaClient, clip: Pick<ClipJob, 'id' | 'currentVersion' | 'executionStatus'>, loaded?: LoadedVersion,
): Promise<StoryBeat[] | null> {
  if (clip.executionStatus !== 'COMPLETED') return null;
  const version = loaded !== undefined ? loaded : await loadCurrentVersion(prisma, clip);
  const plan = version ? readEditPlan(readVersionSpec(version).timing?.plan) : null;
  return plan?.beats.length ? plan.beats : null;
}

/**
 * What a one-click fix of the clip's flagged checks would change (planCheckFixes), from the current version's
 * cuts and timing. Null when the clip has no finished render or no checks to go by.
 */
export async function checkFixPlanForClip(prisma: PrismaClient, clip: FixClip, loaded?: LoadedVersion): Promise<CheckFixPlan | null> {
  if (clip.executionStatus !== 'COMPLETED' || !clip.editReviewJson) return null;
  const checks = JSON.parse(clip.editReviewJson) as EditCheck[];
  if (!checks.some((check) => !check.ok)) return null;
  const version = loaded !== undefined ? loaded : await loadCurrentVersion(prisma, clip);
  const spec = version ? readVersionSpec(version) : null;
  const clipDurationSec = spec ? spec.endSec - spec.startSec : clip.endSec - clip.startSec;
  return planCheckFixes({
    checks, clipDurationSec, finishedDurationSec: clip.durationSec ?? clipDurationSec,
    parts: spec?.timing?.parts ?? null, transitionSec: spec?.timing?.transitionSec ?? 0, cuts: spec?.cuts ?? [],
    style: clip.styleJson ? JSON.parse(clip.styleJson) as EditingStyleSpec : null,
    gameplay: clip.contentType === 'GAMEPLAY',
  });
}
