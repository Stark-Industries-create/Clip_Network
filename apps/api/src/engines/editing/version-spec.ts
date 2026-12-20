import type { ClipJob, ClipVersion, Prisma } from '@prisma/client';
import type { TimedSpeechCue, TimeRange } from '@clip-network/clip-engine';
import { parseCreativeSignals, signalsForVersion, type CropBox, type EditingStyleSpec, type EditPlan, type OutputFormat } from '@clip-network/shared';
import type { VersionSpec } from './clip-versions.js';
import type { EditQualitySnapshot } from './edit-quality.js';

/** Private inputs of the rendered cut. Captions in the editor are a separate display track.
 * Kept with the version so a cache eviction or a model upgrade cannot move its cuts.
 */
export interface VersionTiming {
  speech: TimedSpeechCue[] | null;
  sound: TimeRange[] | null;
  transitionSec: number;
  parts: TimeRange[];
  /** The cold open played before the parts (clip seconds, exact; `plan.coldOpen` rounds them); absent without one. */
  coldOpen?: TimeRange[];
  cutaways: TimeRange[];
  /** Kept parts and story beats (EditPlanSchema, read with readEditPlan); absent on versions rendered before it. */
  plan?: EditPlan;
}

export function readVersionSpec(version: Pick<ClipVersion, 'editSpecJson'>) {
  return JSON.parse(version.editSpecJson) as VersionSpec & { timing?: VersionTiming; quality?: EditQualitySnapshot };
}

export function specOfClip(
  clip: Pick<ClipJob, 'title' | 'startSec' | 'endSec' | 'layout' | 'captionStyle' | 'editingStyleId' | 'styleJson' | 'cropJson'> & Partial<Pick<ClipJob, 'outputFormat'>>, changes: string[] = [],
): VersionSpec {
  return {
    ...(clip.outputFormat && clip.outputFormat !== 'VERTICAL_9_16' ? { format: clip.outputFormat as OutputFormat } : {}),
    title: clip.title, startSec: clip.startSec, endSec: clip.endSec, layout: clip.layout, captionStyle: clip.captionStyle,
    editingStyleId: clip.editingStyleId, style: clip.styleJson ? JSON.parse(clip.styleJson) as EditingStyleSpec : null, changes,
    crop: clip.cropJson ? JSON.parse(clip.cropJson) as CropBox : null,
  };
}

export function renderStatusOf(clip: Pick<ClipJob, 'executionStatus'>) {
  return clip.executionStatus === 'COMPLETED' ? 'COMPLETED' : clip.executionStatus === 'FAILED' ? 'FAILED' : 'QUEUED';
}

/**
 * Creative signals of a version as it will be posted: the candidate's signals (Highlight) with this
 * version's layout, captions, length and shape. Null for clips that have no stored signals (made by hand,
 * or before signals existed).
 */
export async function versionSignalsJson(tx: Prisma.TransactionClient, clipId: string,
  version: { layout: string; captionStyle: string; durationSec: number; format?: string | undefined; edited: boolean }) {
  const highlight = await tx.highlight.findUnique({ where: { clipId }, select: { creativeSignalsJson: true } });
  const base = parseCreativeSignals(highlight?.creativeSignalsJson);
  return base ? JSON.stringify(signalsForVersion(base, version)) : null;
}

/** Version 1 is the clip as first rendered. Its row is written with timing data or on the first edit. */
export async function ensureOriginalVersion(tx: Prisma.TransactionClient, clip: ClipJob, timing?: VersionTiming, quality?: EditQualitySnapshot) {
  const existing = await tx.clipVersion.findUnique({ where: { clipId_version: { clipId: clip.id, version: 1 } } });
  if (existing) {
    if (!timing) return existing;
    return tx.clipVersion.update({
      where: { id: existing.id },
      data: {
        editSpecJson: JSON.stringify({ ...specOfClip(clip), timing, ...(quality ? { quality } : {}) }), renderStatus: renderStatusOf(clip),
        outputKey: clip.outputMp4Path, thumbnailKey: clip.thumbnailKey, durationSec: clip.durationSec, errorMessage: null,
      },
    });
  }
  return tx.clipVersion.create({
    data: {
      workspaceId: clip.workspaceId, clipId: clip.id, version: 1, kind: 'ORIGINAL',
      editSpecJson: JSON.stringify({ ...specOfClip(clip), timing, ...(quality ? { quality } : {}) }), renderStatus: renderStatusOf(clip),
      outputKey: clip.outputMp4Path, thumbnailKey: clip.thumbnailKey, durationSec: clip.durationSec,
      creativeSignalsJson: await versionSignalsJson(tx, clip.id, {
        layout: clip.layout, captionStyle: clip.captionStyle, durationSec: clip.durationSec, format: clip.outputFormat, edited: false,
      }),
    },
  });
}
