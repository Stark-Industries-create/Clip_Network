import { mkdir, mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ClipJob, EditorFrame, PrismaClient } from '@prisma/client';
import { createHash } from 'node:crypto';
import type { TimedSpeechCue } from '@clip-network/clip-engine';
import { frameSizeOf, PLAIN_STYLE_ID } from '@clip-network/shared';
import { currentEdits, type EditorDraft } from './editor-captions.js';
import {
  buildTenantClipObjectKey, createPresignedS3Url, listObjectKeys, type S3StorageConfig,
} from '../../integrations/storage.js';
import {
  DEFAULT_RENDER_FAILURE, downloadSource, FrameCutError, MAX_SOURCE_BYTES, pickCachedSection, produceClipMedia, putFile,
  sectionCacheFolder, type RenderStage,
} from './render-clip.js';

/** The export's frame rate: a frame request is rounded to one of its frames. */
export const FRAME_RATE = 30;
/** A frame nobody picked up in this long is dropped: the person has moved on. */
export const FRAME_EXPIRY_MS = 60_000;
/** A frame being made for longer than this was left by a stopped worker and may be taken again. */
export const FRAME_LEASE_MS = 90_000;
export const MAX_FRAME_ATTEMPTS = 2;
/**
 * A frame still RUNNING this long after its last try was claimed counts as abandoned. Much longer than the lease,
 * because the worker does not renew the row while it works and a slow first frame (one that needs its part of the
 * recording fetched) can take a few minutes; the editor has given up on it long before this.
 */
export const FRAME_STUCK_MS = 10 * 60_000;
const CUT_MESSAGE = new FrameCutError().message;

/**
 * One row per distinct frame: the clip as it is now (its version and last change), the unsaved edits it is
 * shown with (a hash of them) and the frame number.
 */
export function editorFrameKey(clip: Pick<ClipJob, 'id' | 'currentVersion' | 'updatedAt'>, frame: number, draftJson: string | null = null) {
  const edits = draftJson ? `:${createHash('sha256').update(draftJson).digest('hex').slice(0, 16)}` : '';
  return `${clip.id}:${clip.currentVersion}:${clip.updatedAt.getTime()}${edits}:${frame}`;
}

/** The frame number (at 30 fps) for clip time `atSec`, inside the clip. */
export function frameNumber(atSec: number, durationSec: number) {
  const last = Math.max(0, Math.floor(durationSec * FRAME_RATE) - 1);
  return Math.min(last, Math.max(0, Math.round(atSec * FRAME_RATE)));
}

/**
 * The editor's exact frame at clip time `atSec`: the stored one when it was made, otherwise queued for the
 * worker. A failed frame is tried again until it has been tried MAX_FRAME_ATTEMPTS times, then the failure
 * stands until it is older than FRAME_EXPIRY_MS; a moment the export cuts out is never tried again.
 */
export async function requestEditorFrame(prisma: PrismaClient, clip: ClipJob, atSec: number, draft: EditorDraft | null = null): Promise<EditorFrame> {
  const frame = frameNumber(atSec, draft?.trim ? draft.trim.endSec - draft.trim.startSec : clip.endSec - clip.startSec);
  const draftJson = draft && Object.values(draft).some((value) => value !== undefined) ? JSON.stringify(draft) : null;
  const frameKey = editorFrameKey(clip, frame, draftJson);
  const existing = await prisma.editorFrame.findUnique({ where: { frameKey } });
  // A moment the export cuts out never has a frame, so that failure is final and is never queued again.
  if (existing?.status === 'FAILED' && existing.errorMessage !== CUT_MESSAGE) {
    // A failure old enough that the person has surely moved on and come back starts over with a full set of tries.
    if (existing.updatedAt.getTime() < Date.now() - FRAME_EXPIRY_MS) {
      return prisma.editorFrame.update({ where: { id: existing.id }, data: { status: 'QUEUED', errorMessage: null, attempts: 0, createdAt: new Date() } });
    }
    // A recent failure is tried again while tries are left. The count is kept as it is: resetting it here would
    // let every poll from the editor queue the frame again, so the cap would never be reached, the worker would
    // keep running ffmpeg for a frame that cannot be made, and the editor would never get the final answer.
    if (existing.attempts < MAX_FRAME_ATTEMPTS) {
      return prisma.editorFrame.update({ where: { id: existing.id }, data: { status: 'QUEUED', errorMessage: null, createdAt: new Date() } });
    }
  }
  // A frame whose last try was cut short (its worker stopped mid-render) and has no tries left would otherwise stay
  // RUNNING for good: the worker only takes stopped frames back while tries are left. Once it is clearly abandoned
  // it counts as failed, so the editor gets the final answer and the expiry above gives it a fresh set of tries.
  if (existing?.status === 'RUNNING' && existing.attempts >= MAX_FRAME_ATTEMPTS &&
    existing.updatedAt.getTime() < Date.now() - FRAME_STUCK_MS) {
    return prisma.editorFrame.update({ where: { id: existing.id }, data: { status: 'FAILED', errorMessage: 'The frame could not be made.' } });
  }
  if (existing) return existing;
  try {
    return await prisma.editorFrame.create({
      data: { workspaceId: clip.workspaceId, clipId: clip.id, frameKey, atSec: frame / FRAME_RATE, draftJson },
    });
  } catch {
    // Two requests for the same frame at once: the other one created it.
    return prisma.editorFrame.findUniqueOrThrow({ where: { frameKey } });
  }
}

/** Takes the newest waiting frame (or one a stopped worker left behind) for this process; null when there is none. */
export async function claimEditorFrame(prisma: PrismaClient, now = new Date()): Promise<EditorFrame | null> {
  // Frames nobody waits for any more are not made.
  await prisma.editorFrame.updateMany({
    where: { status: 'QUEUED', createdAt: { lt: new Date(now.getTime() - FRAME_EXPIRY_MS) } },
    data: { status: 'FAILED', errorMessage: 'No longer needed' },
  });
  // Newest first: the frame a person is looking at now matters more than one they scrolled past.
  const candidate = await prisma.editorFrame.findFirst({
    where: { OR: [
      { status: 'QUEUED' },
      { status: 'RUNNING', updatedAt: { lt: new Date(now.getTime() - FRAME_LEASE_MS) }, attempts: { lt: MAX_FRAME_ATTEMPTS } },
    ] },
    orderBy: { createdAt: 'desc' },
  });
  if (!candidate) return null;
  const claimed = await prisma.editorFrame.updateMany({
    where: { id: candidate.id, status: candidate.status, updatedAt: candidate.updatedAt },
    data: { status: 'RUNNING', attempts: { increment: 1 } },
  });
  return claimed.count ? prisma.editorFrame.findUnique({ where: { id: candidate.id } }) : null;
}

/** Sections this process downloaded, so further frames of the same clip skip the download. */
const localSections = new Map<string, { path: string; startSec: number }>();
const LOCAL_SECTION_LIMIT = 2;

async function localSection(storage: S3StorageConfig, clip: ClipJob) {
  if (!clip.sourceSectionUrl) return undefined;
  const section = pickCachedSection(await listObjectKeys(storage, sectionCacheFolder(clip.sourceSectionUrl)), clip.sourceOffsetSec, clip.endSec + 1);
  if (!section) return undefined;
  const kept = localSections.get(section.key);
  if (kept && await stat(kept.path).then(() => true, () => false)) {
    // Most recently used last.
    localSections.delete(section.key);
    localSections.set(section.key, kept);
    return kept;
  }
  const folder = join(tmpdir(), 'clip-network-editor-sections');
  await mkdir(folder, { recursive: true });
  const path = join(folder, `${Date.now()}-${localSections.size}.mp4`);
  await downloadSource(storage, section.key, path, MAX_SOURCE_BYTES);
  const entry = { path, startSec: section.fromSec };
  localSections.set(section.key, entry);
  while (localSections.size > LOCAL_SECTION_LIMIT) {
    const [oldestKey, oldest] = localSections.entries().next().value as [string, { path: string }];
    localSections.delete(oldestKey);
    await rm(oldest.path, { force: true });
  }
  return entry;
}

/**
 * Makes a claimed frame with the export's own pipeline (`produceClipMedia` in still mode) and stores it.
 * The clip is rendered as it is now, with the current version's typed captions, so the frame is what an
 * export of the current settings shows at that moment.
 */
export async function makeEditorFrame(prisma: PrismaClient, storage: S3StorageConfig, row: EditorFrame) {
  let directory: string | undefined;
  try {
    const stored = await prisma.clipJob.findUnique({ where: { id: row.clipId } });
    if (!stored) throw new Error('That clip no longer exists.');
    const asked = row.draftJson ? JSON.parse(row.draftJson) as EditorDraft : {};
    // A new length is a new cut of the recording, rendered as a version with that trim would be.
    const retrimmed = asked.trim !== undefined && (asked.trim.startSec !== stored.startSec || asked.trim.endSec !== stored.endSec);
    const trimmed = retrimmed
      ? {
        ...stored, startSec: asked.trim!.startSec, endSec: asked.trim!.endSec, durationSec: Math.round((asked.trim!.endSec - asked.trim!.startSec) * 1000) / 1000,
        // Earlier than the clip's part of the recording: that part is fetched, as an export would.
        sourceOffsetSec: Math.min(stored.sourceOffsetSec, asked.trim!.startSec),
      }
      : stored;
    // A look being tried: rendered as a version with that look would be.
    const laid = asked.layout ? { ...trimmed, layout: asked.layout } : trimmed;
    const clip = asked.style === undefined ? laid : asked.style.spec
      ? { ...laid, editingStyleId: asked.style.id, styleJson: JSON.stringify(asked.style.spec) }
      : { ...laid, editingStyleId: PLAIN_STYLE_ID, styleJson: null };
    // The unsaved edits the frame was asked with, over the current version's cuts and typed captions.
    const saved = await currentEdits(prisma, clip);
    const current = retrimmed ? { cuts: [], captions: null, reframe: null, texts: [], format: saved.format } : saved;
    const draft = asked;
    const userCaptions: TimedSpeechCue[] | undefined = (draft.captions !== undefined ? draft.captions : current.captions) ?? undefined;
    const cuts = draft.cuts ?? current.cuts;
    const reframe = draft.reframe !== undefined ? draft.reframe : current.reframe;
    const texts = draft.texts ?? current.texts;
    directory = await mkdtemp(join(tmpdir(), 'clip-network-frame-'));
    const section = await localSection(storage, clip);
    const stage: RenderStage = { message: DEFAULT_RENDER_FAILURE };
    await produceClipMedia(prisma, clip, storage, directory, stage, {
      still: { atSec: row.atSec, file: 'frame.jpg' },
      ...(section ? { section } : {}),
      ...(userCaptions ? { userCaptions } : {}),
      ...(cuts.length ? { cuts } : {}),
      ...(reframe ? { reframe } : {}),
      ...(texts.length ? { texts } : {}),
      frame: frameSizeOf(draft.format ?? current.format),
    });
    const objectKey = buildTenantClipObjectKey(clip.workspaceId, clip.id, `editor-frame-${row.id}.jpg`);
    await putFile(storage, objectKey, join(directory, 'frame.jpg'), 'image/jpeg');
    await prisma.editorFrame.update({ where: { id: row.id }, data: { status: 'DONE', objectKey, errorMessage: null } });
  } catch (error) {
    const message = error instanceof FrameCutError ? CUT_MESSAGE : 'The frame could not be made.';
    console.warn('Editor frame failed', row.id, error instanceof Error ? error.message.slice(0, 300) : 'unknown');
    await prisma.editorFrame.update({ where: { id: row.id }, data: { status: 'FAILED', errorMessage: message } }).catch(() => undefined);
  } finally {
    if (directory) await rm(directory, { recursive: true, force: true });
  }
}

/** The stored JPEG of a finished frame. */
export async function readEditorFrame(storage: S3StorageConfig, objectKey: string) {
  const response = await fetch(createPresignedS3Url({ config: storage, method: 'GET', objectKey }), { signal: AbortSignal.timeout(10_000) });
  if (!response.ok) throw new Error(`Frame read failed: ${response.status}`);
  return Buffer.from(await response.arrayBuffer());
}

/**
 * Makes editor frames one at a time, apart from the job pool: a person is waiting for each one, so it never
 * queues behind clip renders or the plan's job limit. Returns a function that stops the loop.
 */
export function startEditorFrameLoop(deps: { prisma: PrismaClient; storage: S3StorageConfig; idleMs?: number }) {
  let stopping = false;
  let wake: (() => void) | null = null;
  const done = (async () => {
    while (!stopping) {
      let row: EditorFrame | null = null;
      try {
        row = await claimEditorFrame(deps.prisma);
      } catch (error) {
        console.error('Editor frame claim failed', error instanceof Error ? error.message : 'unknown');
      }
      if (row) {
        await makeEditorFrame(deps.prisma, deps.storage, row);
        continue;
      }
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, deps.idleMs ?? 400);
        wake = () => { clearTimeout(timer); resolve(); };
      });
    }
  })();
  return async () => {
    stopping = true;
    wake?.();
    await done;
  };
}
