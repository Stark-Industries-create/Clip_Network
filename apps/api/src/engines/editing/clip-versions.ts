import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ClipJob, ClipVersion, Prisma, PrismaClient } from '@prisma/client';
import { alignTranscriptToSpeechWindows, buildWordSyncedAss, type TimedSpeechCue } from '@clip-network/clip-engine';
import { frameSizeOf, parseCreativeSignals, signalsForVersion, type CaptionStyleId, type ClipEdits, type CropBox, type EditingStyleSpec, type OutputFormat, type ReviewAction, type TextBox } from '@clip-network/shared';
import { emitEngineEvent } from '../events.js';
import type { S3StorageConfig } from '../../integrations/storage.js';
import {
  DEFAULT_RENDER_FAILURE, MAX_RENDER_ATTEMPTS, produceClipMedia, RENDER_HEARTBEAT_MS, RENDER_LEASE_MS, type RenderStage,
} from './render-clip.js';

/** Posts a reviewer blocked by rejecting a clip; a new version of the clip unblocks them. */
export const REVIEWER_REJECTED_MESSAGE = 'Clip rejected by human reviewer.';
const VERSION_EXHAUSTED_MESSAGE = 'Making this version stopped responding several times. Try the edit again.';

/** Everything that defines one version of a clip. */
export interface VersionSpec {
  title: string;
  startSec: number;
  endSec: number;
  layout: string;
  captionStyle: string;
  /** Editing style id ("plain" for the caption preset only); absent in versions made before styles existed. */
  editingStyleId?: string | null;
  /** The style's full settings for this version; null renders the plain caption preset. */
  style?: EditingStyleSpec | null;
  /** Free-text instructions this version was made from, in the person's words. */
  instructions?: string;
  /** What the edit planner changed because of those instructions. */
  plannedChanges?: string[];
  /** What this version changed compared with the version it was made from. */
  changes: string[];
  /** Crop box (fractions of the source picture); absent or null: the whole picture. */
  crop?: CropBox | null;
  /** Parts cut out in the editor (clip seconds); absent or empty: nothing cut. */
  cuts?: { startSec: number; endSec: number }[];
  /** Manual framing from the editor (clip seconds); absent or null: speakers followed automatically. */
  reframe?: { points: { t: number; centerX: number }[] } | null;
  /** Free text boxes from the editor (clip seconds). */
  texts?: TextBox[];
  /** Shape of the video; absent: 9:16 (every version before formats existed). */
  format?: OutputFormat;
}

export function specOfClip(
  clip: Pick<ClipJob, 'title' | 'startSec' | 'endSec' | 'layout' | 'captionStyle' | 'editingStyleId' | 'styleJson' | 'cropJson'>, changes: string[] = [],
): VersionSpec {
  return {
    title: clip.title, startSec: clip.startSec, endSec: clip.endSec, layout: clip.layout, captionStyle: clip.captionStyle,
    editingStyleId: clip.editingStyleId, style: clip.styleJson ? JSON.parse(clip.styleJson) as EditingStyleSpec : null, changes,
    crop: clip.cropJson ? JSON.parse(clip.cropJson) as CropBox : null,
  };
}

export function parseSpec(version: Pick<ClipVersion, 'editSpecJson'>): VersionSpec {
  return JSON.parse(version.editSpecJson) as VersionSpec;
}

function renderStatusOf(clip: Pick<ClipJob, 'executionStatus'>) {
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

/** Version 1 is the clip as first rendered. Its row is written the first time anything needs it. */
export async function ensureOriginalVersion(tx: Prisma.TransactionClient, clip: ClipJob) {
  const existing = await tx.clipVersion.findUnique({ where: { clipId_version: { clipId: clip.id, version: 1 } } });
  if (existing) return existing;
  return tx.clipVersion.create({
    data: {
      workspaceId: clip.workspaceId, clipId: clip.id, version: 1, kind: 'ORIGINAL',
      editSpecJson: JSON.stringify(specOfClip(clip)), renderStatus: renderStatusOf(clip),
      outputKey: clip.outputMp4Path, thumbnailKey: clip.thumbnailKey, durationSec: clip.durationSec,
      creativeSignalsJson: await versionSignalsJson(tx, clip.id, {
        layout: clip.layout, captionStyle: clip.captionStyle, durationSec: clip.durationSec, format: clip.outputFormat, edited: false,
      }),
    },
  });
}

/** Versions of a clip, newest first. Version 1 is shown from the clip itself until its row exists. */
export async function listClipVersions(prisma: PrismaClient, clip: ClipJob) {
  const rows = await prisma.clipVersion.findMany({ where: { clipId: clip.id }, orderBy: { version: 'desc' } });
  const versions = rows.map((row) => ({
    id: row.id, version: row.version, kind: row.kind, spec: parseSpec(row),
    captions: row.captionsJson ? JSON.parse(row.captionsJson) as TimedSpeechCue[] : null,
    renderStatus: row.renderStatus, errorMessage: row.errorMessage, hasVideo: Boolean(row.outputKey),
    durationSec: row.durationSec, createdById: row.createdById, createdAt: row.createdAt,
  }));
  if (!rows.some((row) => row.version === 1)) {
    versions.push({
      id: `${clip.id}:1`, version: 1, kind: 'ORIGINAL', spec: specOfClip(clip), captions: null,
      renderStatus: renderStatusOf(clip), errorMessage: clip.errorMessage, hasVideo: Boolean(clip.outputMp4Path),
      durationSec: clip.durationSec, createdById: null, createdAt: clip.createdAt,
    });
  }
  return versions;
}

export async function recordReview(
  tx: Prisma.TransactionClient,
  event: { workspaceId: string; clipId: string; clipVersion: number; actorId?: string | undefined; action: ReviewAction; notes?: string | undefined },
) {
  return tx.reviewEvent.create({
    data: {
      workspaceId: event.workspaceId, clipId: event.clipId, clipVersion: event.clipVersion, action: event.action,
      actorId: event.actorId ?? null, notes: event.notes?.trim() ? event.notes.trim() : null,
    },
  });
}

/** The person's view of the clip is out of date, or another version is still being made. */
export class VersionConflictError extends Error {}

/**
 * Queue a new version of a clip made from `edits` (or a regeneration). The worker renders it; the clip keeps
 * showing its current version until the new one renders successfully.
 */
export async function createClipVersion(
  prisma: PrismaClient,
  input: {
    clip: ClipJob; baseVersion: number; kind: 'EDIT' | 'REGENERATE'; edits: ClipEdits;
    actorId?: string | undefined; notes?: string | undefined;
    /** A new editing style, resolved by the caller (spec null means the plain caption preset). */
    style?: { id: string; spec: EditingStyleSpec | null } | undefined;
    instructions?: { text: string; changes: string[] } | undefined;
  },
) {
  const { clip, edits } = input;
  if (input.baseVersion !== clip.currentVersion) {
    throw new VersionConflictError('This clip has a newer version. Reload it and make your change again.');
  }
  const changes: string[] = (Object.keys(edits) as (keyof ClipEdits)[]).filter((key) => edits[key] !== undefined);
  if (input.instructions) changes.push('instructions');
  const spec: VersionSpec = {
    title: edits.title ?? clip.title,
    startSec: edits.trim?.startSec ?? clip.startSec,
    endSec: edits.trim?.endSec ?? clip.endSec,
    layout: edits.layout ?? clip.layout,
    captionStyle: edits.captionStyle ?? clip.captionStyle,
    editingStyleId: input.style ? input.style.id : clip.editingStyleId,
    style: input.style ? input.style.spec : clip.styleJson ? JSON.parse(clip.styleJson) as EditingStyleSpec : null,
    ...(input.instructions ? { instructions: input.instructions.text, plannedChanges: input.instructions.changes } : {}),
    changes,
    crop: edits.crop !== undefined ? edits.crop : clip.cropJson ? JSON.parse(clip.cropJson) as CropBox : null,
  };
  const durationSec = spec.endSec - spec.startSec;
  // Cuts carry over to the next version while the cut of the recording stays the same, like typed captions.
  const base = await prisma.clipVersion.findUnique({ where: { clipId_version: { clipId: clip.id, version: clip.currentVersion } } });
  const baseCuts = base && !edits.trim ? parseSpec(base).cuts ?? [] : [];
  const cuts = edits.cuts ?? baseCuts;
  if (cuts.some((cut) => cut.endSec > durationSec + 0.05)) throw new RangeError('A cut ends after the clip ends.');
  if (cuts.some((cut, index) => index > 0 && cut.startSec < cuts[index - 1]!.endSec)) throw new RangeError('Cuts overlap. Put them in order without overlaps.');
  if (cuts.reduce((sum, cut) => sum + cut.endSec - cut.startSec, 0) > durationSec - 1) throw new RangeError('Keep at least one second of the clip.');
  if (cuts.length) spec.cuts = cuts;
  // Framing and text boxes are timed in clip seconds, so they also carry over only while the cut stays the same.
  const baseSpec = base && !edits.trim ? parseSpec(base) : null;
  const reframe = edits.reframe !== undefined ? edits.reframe : baseSpec?.reframe ?? null;
  if (reframe?.points.some((point) => point.t > durationSec + 0.05)) throw new RangeError('A framing point is after the clip ends.');
  if (reframe) spec.reframe = reframe;
  const texts = edits.texts ?? baseSpec?.texts ?? [];
  if (texts.some((box) => box.startSec > durationSec)) throw new RangeError('A text box starts after the clip ends.');
  if (texts.length) spec.texts = texts;
  // The shape carries over to every later version, whatever else changes.
  const format = edits.format ?? (base ? parseSpec(base).format : undefined);
  if (format && format !== 'VERTICAL_9_16') spec.format = format;
  // A clip cut from a platform recording can reach further into it (the render fetches that part); an
  // uploaded clip only has the part it was made from.
  if (spec.startSec < clip.sourceOffsetSec && !clip.sourceSectionUrl) {
    throw new RangeError('The clip cannot start before the part of the recording it was made from.');
  }
  const captions = edits.captions;
  if (captions?.some((cue) => cue.endSec > durationSec + 0.05)) {
    throw new RangeError('A caption ends after the clip ends. Shorten it or make the clip longer.');
  }
  if (captions?.some((cue, index) => index > 0 && cue.startSec < captions[index - 1]!.endSec - 0.001)) {
    throw new RangeError('Captions overlap. Put them in order without overlaps.');
  }
  // Typed captions carry over to the next version only while the cut stays the same.
  const keptCaptions = !edits.trim && input.kind === 'EDIT' ? base?.captionsJson ?? null : null;
  const captionsJson = captions ? JSON.stringify(captions) : keptCaptions;

  return prisma.$transaction(async (tx) => {
    // One edit at a time: a version still being made would be overtaken by this one.
    const pending = await tx.clipVersion.count({ where: { clipId: clip.id, version: { gt: 1 }, renderStatus: { in: ['QUEUED', 'RUNNING'] } } });
    if (pending) throw new VersionConflictError('A new version of this clip is still being made. Wait for it to finish.');
    await ensureOriginalVersion(tx, clip);
    const latest = await tx.clipVersion.findFirst({ where: { clipId: clip.id }, orderBy: { version: 'desc' }, select: { version: true } });
    const version = await tx.clipVersion.create({
      data: {
        workspaceId: clip.workspaceId, clipId: clip.id, version: (latest?.version ?? 1) + 1, kind: input.kind,
        editSpecJson: JSON.stringify(spec), captionsJson, renderStatus: 'QUEUED', durationSec,
        createdById: input.actorId ?? null,
        creativeSignalsJson: await versionSignalsJson(tx, clip.id, {
          layout: spec.layout, captionStyle: spec.captionStyle, format: spec.format, edited: true,
          // What is posted: the cut of the recording minus the parts cut out in the editor.
          durationSec: durationSec - (spec.cuts ?? []).reduce((sum, cut) => sum + cut.endSec - cut.startSec, 0),
        }),
      },
    });
    await recordReview(tx, {
      workspaceId: clip.workspaceId, clipId: clip.id, clipVersion: version.version, actorId: input.actorId,
      action: input.kind, notes: input.notes,
    });
    return version;
  });
}

/** Clip-relative timings (SFX cues, speaker turns) re-based onto a new cut; items outside it are dropped. */
export function shiftTimings(json: string, deltaSec: number, durationSec: number) {
  const items = JSON.parse(json) as Record<string, unknown>[];
  return JSON.stringify(items.flatMap((item) => {
    if (typeof item['atSec'] === 'number') {
      const atSec = item['atSec'] - deltaSec;
      return atSec >= 0 && atSec < durationSec ? [{ ...item, atSec }] : [];
    }
    if (typeof item['start'] === 'number' && typeof item['end'] === 'number') {
      const start = Math.max(0, item['start'] - deltaSec);
      const end = Math.min(durationSec, item['end'] - deltaSec);
      return end > start ? [{ ...item, start, end }] : [];
    }
    return [item];
  }));
}

/** The clip as this version would render it. */
export function clipForVersion(clip: ClipJob, spec: VersionSpec): ClipJob {
  const durationSec = Math.round((spec.endSec - spec.startSec) * 1000) / 1000;
  const recut = spec.startSec !== clip.startSec || spec.endSec !== clip.endSec;
  const restyled = spec.captionStyle !== clip.captionStyle;
  const deltaSec = spec.startSec - clip.startSec;
  return {
    ...clip,
    title: spec.title, startSec: spec.startSec, endSec: spec.endSec, durationSec,
    layout: spec.layout, captionStyle: spec.captionStyle,
    // Starting earlier than the clip's part of the recording: the render fetches a section from the new start.
    ...(clip.sourceSectionUrl && spec.startSec < clip.sourceOffsetSec ? { sourceOffsetSec: spec.startSec } : {}),
    // Versions from before crop boxes keep whatever the clip has.
    ...(spec.crop !== undefined ? { cropJson: spec.crop ? JSON.stringify(spec.crop) : null } : {}),
    // Versions from before editing styles keep whatever the clip has.
    ...(spec.editingStyleId !== undefined
      ? { editingStyleId: spec.editingStyleId ?? null, styleJson: spec.style ? JSON.stringify(spec.style) : null }
      : {}),
    sfxCuesJson: recut ? shiftTimings(clip.sfxCuesJson, deltaSec, durationSec) : clip.sfxCuesJson,
    speakerTurnsJson: recut ? shiftTimings(clip.speakerTurnsJson, deltaSec, durationSec) : clip.speakerTurnsJson,
    // Captions spread over the new length; clips with speech timing regenerate them from the rendered audio.
    assScript: recut || restyled
      ? buildWordSyncedAss(alignTranscriptToSpeechWindows(clip.transcript, [{ startSec: 0, endSec: durationSec }]), spec.captionStyle as CaptionStyleId)
      : clip.assScript,
  };
}

/**
 * Render one queued version. On success it becomes the clip's current version and goes back to review;
 * on failure only the version is marked failed and the clip keeps its current video.
 */
export async function renderClipVersion(prisma: PrismaClient, versionId: string, storage: S3StorageConfig) {
  const startedAt = new Date();
  const claim = await prisma.clipVersion.updateMany({
    where: {
      id: versionId,
      OR: [
        { renderStatus: 'QUEUED' },
        { renderStatus: 'RUNNING', updatedAt: { lt: new Date(startedAt.getTime() - RENDER_LEASE_MS) }, renderAttempts: { lt: MAX_RENDER_ATTEMPTS } },
      ],
    },
    data: { renderStatus: 'RUNNING', errorMessage: null, updatedAt: startedAt, renderAttempts: { increment: 1 } },
  });
  if (!claim.count) return null;
  const version = await prisma.clipVersion.findUniqueOrThrow({ where: { id: versionId }, include: { clip: true } });
  // Same lease scheme as clip renders: updatedAt is the lease and every final write checks it.
  let lease = startedAt;
  let renewal: Promise<void> = Promise.resolve();
  const heartbeat = setInterval(() => {
    renewal = renewal.then(async () => {
      const next = new Date();
      const kept = await prisma.clipVersion.updateMany({ where: { id: versionId, renderStatus: 'RUNNING', updatedAt: lease }, data: { updatedAt: next } });
      if (kept.count) lease = next;
    }).catch((error: unknown) => {
      console.warn('Version render lease renewal failed', versionId, error instanceof Error ? error.message : 'UnknownError');
    });
  }, RENDER_HEARTBEAT_MS);
  const stopHeartbeat = async () => {
    clearInterval(heartbeat);
    await renewal;
  };
  const spec = parseSpec(version);
  const userCaptions = version.captionsJson ? JSON.parse(version.captionsJson) as TimedSpeechCue[] : undefined;
  const edited = clipForVersion(version.clip, spec);
  const stage: RenderStage = { message: DEFAULT_RENDER_FAILURE };
  let directory: string | undefined;
  try {
    directory = await mkdtemp(join(tmpdir(), 'clip-network-'));
    const media = await produceClipMedia(prisma, edited, storage, directory, stage, {
      ...(userCaptions ? { userCaptions } : {}),
      ...(spec.cuts?.length ? { cuts: spec.cuts } : {}),
      ...(spec.reframe ? { reframe: spec.reframe } : {}),
      ...(spec.texts?.length ? { texts: spec.texts } : {}),
      // Only versions in another shape than 9:16 carry one.
      ...(spec.format ? { frame: frameSizeOf(spec.format) } : {}),
    });
    await stopHeartbeat();
    const compliancePassed = version.clip.compliancePassed;
    await prisma.$transaction(async (tx) => {
      const done = await tx.clipVersion.updateMany({
        where: { id: versionId, renderStatus: 'RUNNING', updatedAt: lease },
        data: { renderStatus: 'COMPLETED', outputKey: media.objectKey, thumbnailKey: media.thumbnailKey, errorMessage: null },
      });
      if (!done.count) return;
      // Only a newer version replaces what the clip shows.
      const promoted = await tx.clipJob.updateMany({
        where: { id: version.clipId, currentVersion: { lt: version.version } },
        data: {
          title: edited.title, startSec: edited.startSec, endSec: edited.endSec, durationSec: media.durationSec, cropJson: edited.cropJson,
          // The grid and players take the video's shape from the clip.
          outputFormat: spec.format ?? 'VERTICAL_9_16',
          sourceOffsetSec: edited.sourceOffsetSec,
          detectedLogosJson: media.footageLogos ? JSON.stringify(media.footageLogos) : null,
          logosCheckedAt: media.footageLogos ? new Date() : null,
          layout: edited.layout, captionStyle: edited.captionStyle, sfxCuesJson: edited.sfxCuesJson,
          editingStyleId: media.style.id, styleJson: media.style.spec ? JSON.stringify(media.style.spec) : null,
          speakerTurnsJson: edited.speakerTurnsJson,
          assScript: media.captionUpdate?.assScript ?? edited.assScript,
          transcript: media.captionUpdate?.transcript ?? edited.transcript,
          outputMp4Path: media.objectKey, thumbnailKey: media.thumbnailKey, currentVersion: version.version,
          executionStatus: 'COMPLETED', errorMessage: null, completedAt: new Date(),
          // The new version needs its own review and brand check before anything posts it.
          approvalStatus: !compliancePassed ? 'DISQUALIFIED' : media.qualityIssue ? 'NEEDS_REVIEW' : 'AWAITING_APPROVAL',
          approvedAt: null, qualityIssue: media.qualityIssue ?? null, editReviewJson: media.editReview ? JSON.stringify(media.editReview) : null,
          campaignEvaluatedAt: null, campaignAutoPublish: false,
          executionLogsJson: JSON.stringify([
            ...(JSON.parse(version.clip.executionLogsJson) as string[]),
            `Made version ${version.version} (${spec.changes.join(', ') || 'regenerated'})`,
            ...media.notes,
          ]),
        },
      });
      if (!promoted.count) return;
      await tx.publishPost.updateMany({
        where: { clipJobId: version.clipId, status: 'BLOCKED', errorMessage: REVIEWER_REJECTED_MESSAGE },
        data: { status: 'AWAITING_APPROVAL', errorMessage: null },
      });
      await emitEngineEvent(tx, { workspaceId: version.workspaceId, type: 'clip.ready', subjectId: version.clipId });
    });
  } catch (error) {
    console.error('Clip version rendering failed', versionId, error);
    await stopHeartbeat();
    await prisma.clipVersion.updateMany({
      where: { id: versionId, renderStatus: 'RUNNING', updatedAt: lease },
      data: { renderStatus: 'FAILED', errorMessage: stage.message },
    });
  } finally {
    clearInterval(heartbeat);
    if (directory) await rm(directory, { recursive: true, force: true });
  }
  return prisma.clipVersion.findUniqueOrThrow({ where: { id: versionId } });
}

/** Versions waiting to be rendered (or whose render stopped responding), oldest first. */
export function readyVersions(prisma: PrismaClient, workspaceId: string, take: number) {
  return prisma.clipVersion.findMany({
    where: {
      workspaceId,
      OR: [
        { renderStatus: 'QUEUED' },
        { renderStatus: 'RUNNING', updatedAt: { lt: new Date(Date.now() - RENDER_LEASE_MS) }, renderAttempts: { lt: MAX_RENDER_ATTEMPTS } },
      ],
    },
    orderBy: { createdAt: 'asc' }, take, select: { id: true },
  });
}

/** Version renders that kept dying end as FAILED, like clip renders; the clip is unaffected. */
export async function failExhaustedVersionRenders(prisma: PrismaClient, workspaceId: string) {
  const result = await prisma.clipVersion.updateMany({
    where: {
      workspaceId, renderStatus: 'RUNNING', renderAttempts: { gte: MAX_RENDER_ATTEMPTS },
      updatedAt: { lt: new Date(Date.now() - RENDER_LEASE_MS) },
    },
    data: { renderStatus: 'FAILED', errorMessage: VERSION_EXHAUSTED_MESSAGE },
  });
  return result.count;
}
