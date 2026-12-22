import type { FastifyInstance } from 'fastify';
import type { PrismaClient } from '@prisma/client';
import { STICKER_CODES, type TimedSpeechCue } from '@clip-network/clip-engine';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { requireAuth, requirePermission } from '../../auth.js';
import { getS3StorageConfig } from '../../integrations/storage.js';
import type { LogAudit } from '../shared.js';
import { cachedCutJson, editorMediaState } from './editor-assets.js';
import { currentEdits, editorCaptions, sourceLines, type EditorDraft } from './editor-captions.js';
import { CLIP_EDIT_MAX_SEC, CLIP_EDIT_MIN_SEC, EditorColourRequestSchema, EditorDraftSchema } from '@clip-network/shared';
import { readEditorFrame, requestEditorFrame } from './editor-frames.js';
import { soloFraming, stickerDirectory } from './render-clip.js';
import { colourLookupPng } from './editor-colour.js';
import { styleForClip } from './editing-styles.js';
import { timelineExport } from './timeline-export.js';

/** How far the "Full source" tab reaches either side of a clip cut from a platform recording. */
const SOURCE_REACH_SEC = 60;

/** A draft is the editor's whole edit document; this keeps one from growing without bound. */
const MAX_DRAFT_BYTES = 200_000;

/** `{ baseVersion, spec }` where spec is a plain object; anything else is refused. */
function readDraft(body: unknown): { baseVersion: number; spec: Record<string, unknown> } | null {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  const { baseVersion, spec, ...rest } = body as Record<string, unknown>;
  if (Object.keys(rest).length || !Number.isInteger(baseVersion) || (baseVersion as number) < 1) return null;
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) return null;
  return { baseVersion: baseVersion as number, spec: spec as Record<string, unknown> };
}

/**
 * The full clip editor's data (M9.1): everything the page needs to open a clip, and its autosaved draft.
 * Nothing here renders: "Export clip" makes a new version through the existing version route.
 */
export function registerEditorRoutes(app: FastifyInstance, prisma: PrismaClient, deps: { logAudit: LogAudit }) {
  const { logAudit } = deps;

  app.get('/api/v1/clips/:id/editor', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'VIEWER');
    if (!ctx) return;
    const { id } = request.params as { id: string };
    const clip = await prisma.clipJob.findFirst({ where: { id, workspaceId: ctx.workspaceId } });
    if (!clip) return reply.status(404).send({ success: false, error: 'That clip no longer exists.' });
    const draft = await prisma.clipDraft.findUnique({ where: { clipId: clip.id } });
    const edits = await currentEdits(prisma, clip);
    const creatorStyle = await prisma.creatorAccount.findUnique({ where: { id: clip.creatorId }, select: { editingStyleId: true } });
    const currentStyle = await styleForClip(prisma, clip, creatorStyle?.editingStyleId);
    const storage = getS3StorageConfig();
    const browserStorage = getS3StorageConfig(true);
    let media = null;
    let mediaPending = false;
    let cues: TimedSpeechCue[] | null = null;
    let shots: unknown[] = [];
    // `?wait=0`: never wait for the first proxy build; the editor opens on the current version and asks again.
    const wait = (request.query as { wait?: string }).wait !== '0';
    if (storage && browserStorage) {
      try {
        let state;
        [state, cues] = await Promise.all([
          editorMediaState(storage, browserStorage, clip, wait),
          edits.captions ?? edits.timing?.speech ?? cachedCutJson<TimedSpeechCue[]>(storage, clip, 'captions'),
        ]);
        media = state.media;
        mediaPending = state.pending;
        const framing = await cachedCutJson<{ stdout: string }>(storage, clip, 'framing', '', soloFraming(currentStyle.spec));
        if (framing) shots = (JSON.parse(framing.stdout) as { shots?: unknown[] }).shots ?? [];
      } catch (error) {
        request.log.warn({ err: error }, 'Editor data partly unavailable');
      }
    }
    // Captions typed or edited in the current version win over the words heard in the audio.
    cues = edits.captions ?? edits.timing?.speech ?? cues;
    const current = {
      baseVersion: clip.currentVersion, trim: { startSec: clip.startSec, endSec: clip.endSec }, cuts: edits.cuts,
      layout: clip.layout, crop: clip.cropJson ? JSON.parse(clip.cropJson) as unknown : null,
      style: { id: clip.editingStyleId }, title: clip.title, format: edits.format,
    };
    return {
      success: true,
      data: {
        clip: {
          id: clip.id, title: clip.title, startSec: clip.startSec, endSec: clip.endSec, durationSec: clip.durationSec,
          currentVersion: clip.currentVersion, executionStatus: clip.executionStatus, layout: clip.layout,
          transcript: clip.transcript, sourceVideoId: clip.sourceVideoId,
        },
        spec: draft ? JSON.parse(draft.specJson) as unknown : current,
        draft: draft ? { baseVersion: draft.baseVersion, updatedAt: draft.updatedAt, stale: draft.baseVersion !== clip.currentVersion } : null,
        // The current version's cuts (clip seconds) and look: what "no changes" means for the editor.
        currentCuts: edits.cuts,
        currentStyle,
        currentReframe: edits.reframe,
        currentTexts: edits.texts,
        // The current version's shape (VERTICAL_9_16 for every clip until the editor exports another).
        currentFormat: edits.format,
        // Word timings of the clip's own audio (clip-relative seconds), when a render cached them; typed or edited
        // captions of the current version instead when it has them.
        captions: cues,
        // Speaker close-ups (clip-relative seconds, centres 0-1 of the source width), when a render cached them.
        shots,
        // A small proxy of the recording around the clip; null: the editor shows the current version instead.
        media,
        // True while that proxy is still being made in the background: ask again in a few seconds.
        mediaPending,
      },
    };
  });

  // The captions file the export burns in (ASS, clip seconds, on the clip's frame), for the preview's libass renderer.
  app.get('/api/v1/clips/:id/editor/captions', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'VIEWER');
    if (!ctx) return;
    const { id } = request.params as { id: string };
    const clip = await prisma.clipJob.findFirst({ where: { id, workspaceId: ctx.workspaceId } });
    if (!clip) return reply.status(404).send({ success: false, error: 'That clip no longer exists.' });
    try {
      return { success: true, data: await editorCaptions(prisma, getS3StorageConfig(), clip) };
    } catch (error) {
      request.log.warn({ err: error }, 'Editor captions unavailable');
      return reply.status(503).send({ success: false, error: 'The captions could not be prepared. Try again in a moment.' });
    }
  });

  // The clip as an editable timeline for Premiere Pro or DaVinci Resolve: an XML sequence, its captions as SRT
  // and a signed link to the source footage the sequence points at.
  app.get('/api/v1/clips/:id/export/timeline', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'VIEWER');
    if (!ctx) return;
    const { id } = request.params as { id: string };
    const clip = await prisma.clipJob.findFirst({ where: { id, workspaceId: ctx.workspaceId } });
    if (!clip) return reply.status(404).send({ success: false, error: 'That clip no longer exists.' });
    const storage = getS3StorageConfig();
    const browserStorage = getS3StorageConfig(true);
    if (!storage || !browserStorage) return reply.status(503).send({ success: false, error: 'Storage is not set up, so the source footage cannot be shared.' });
    try {
      const result = await timelineExport(prisma, storage, browserStorage, clip);
      if (!result) return reply.status(409).send({ success: false, error: 'The source footage for this clip is no longer stored, so a timeline cannot be made.' });
      return { success: true, data: result };
    } catch (error) {
      request.log.warn({ err: error }, 'Timeline export failed');
      return reply.status(503).send({ success: false, error: 'The timeline could not be made. Try again in a moment.' });
    }
  });

  // The recording's lines around the clip, for extending it: up to a minute either side for a clip cut from a
  // platform recording (the render fetches that part), otherwise only the part it was made from. `previewFrom`
  // and `previewTo` say how much of it the editor's video covers.
  app.get('/api/v1/clips/:id/editor/source', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'VIEWER');
    if (!ctx) return;
    const { id } = request.params as { id: string };
    const clip = await prisma.clipJob.findFirst({ where: { id, workspaceId: ctx.workspaceId } });
    if (!clip) return reply.status(404).send({ success: false, error: 'That clip no longer exists.' });
    const storage = getS3StorageConfig();
    const browserStorage = getS3StorageConfig(true);
    const limits = { minSec: CLIP_EDIT_MIN_SEC, maxSec: CLIP_EDIT_MAX_SEC };
    try {
      const wait = (request.query as { wait?: string }).wait !== '0';
      const media = storage && browserStorage ? (await editorMediaState(storage, browserStorage, clip, wait)).media : null;
      if (!media) {
        return { success: true, data: { lines: [], earliestSec: clip.startSec, latestSec: clip.endSec, previewFrom: clip.startSec, previewTo: clip.endSec, ...limits } };
      }
      const previewFrom = media.startSec;
      const previewTo = media.startSec + media.durationSec;
      const earliestSec = clip.sourceSectionUrl ? Math.max(0, clip.startSec - SOURCE_REACH_SEC) : Math.max(clip.sourceOffsetSec, previewFrom);
      const latestSec = clip.sourceSectionUrl ? clip.endSec + SOURCE_REACH_SEC : previewTo;
      const lines = await sourceLines(prisma, storage, clip, earliestSec, latestSec);
      return { success: true, data: { lines, earliestSec, latestSec: Math.min(latestSec, lines.at(-1)?.endSec ?? latestSec), previewFrom, previewTo, ...limits } };
    } catch (error) {
      request.log.warn({ err: error }, 'Recording transcript unavailable');
      return reply.status(503).send({ success: false, error: 'The transcript of the recording could not be loaded. Try again in a moment.' });
    }
  });

  // The preview's layers for unsaved edits (cuts, edited captions): the same payload as the captions route.
  app.post('/api/v1/clips/:id/editor/preview', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'VIEWER');
    if (!ctx) return;
    const { id } = request.params as { id: string };
    const parsed = EditorDraftSchema.safeParse(request.body);
    if (!parsed.success) return reply.status(400).send({ success: false, error: 'The edits could not be read. Reload the editor.' });
    const clip = await prisma.clipJob.findFirst({ where: { id, workspaceId: ctx.workspaceId } });
    if (!clip) return reply.status(404).send({ success: false, error: 'That clip no longer exists.' });
    try {
      return { success: true, data: await editorCaptions(prisma, getS3StorageConfig(), clip, parsed.data as EditorDraft) };
    } catch (error) {
      request.log.warn({ err: error }, 'Editor preview unavailable');
      return reply.status(503).send({ success: false, error: 'The preview could not be prepared. Try again in a moment.' });
    }
  });

  // One frame made by the worker with the export's full pipeline, for the paused preview: `t` in clip seconds and
  // optionally the unsaved edits. 200 with the JPEG when it is ready, 202 while it is being made (ask again
  // shortly), 422 when the export has no such frame.
  app.post('/api/v1/clips/:id/editor/frame', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'VIEWER');
    if (!ctx) return;
    const { id } = request.params as { id: string };
    const body = (request.body ?? {}) as { t?: unknown; draft?: unknown };
    const atSec = Number(body.t);
    if (!Number.isFinite(atSec) || atSec < 0) return reply.status(400).send({ success: false, error: 'Give the time of the frame in seconds.' });
    const draft = body.draft === undefined || body.draft === null ? null : EditorDraftSchema.safeParse(body.draft);
    if (draft && !draft.success) return reply.status(400).send({ success: false, error: 'The edits could not be read. Reload the editor.' });
    const clip = await prisma.clipJob.findFirst({ where: { id, workspaceId: ctx.workspaceId } });
    if (!clip) return reply.status(404).send({ success: false, error: 'That clip no longer exists.' });
    const storage = getS3StorageConfig();
    if (!storage) return reply.status(503).send({ success: false, error: 'Exact frames need file storage, which is not set up.' });
    const frame = await requestEditorFrame(prisma, clip, atSec, draft?.success ? draft.data as EditorDraft : null);
    if (frame.status === 'FAILED') return reply.status(422).send({ success: false, error: frame.errorMessage ?? 'The frame could not be made.' });
    if (frame.status !== 'DONE' || !frame.objectKey) return reply.status(202).send({ success: true, data: { status: frame.status, atSec: frame.atSec } });
    try {
      const image = await readEditorFrame(storage, frame.objectKey);
      return reply.header('Cache-Control', 'private, max-age=3600').header('X-Frame-Time', String(frame.atSec)).type('image/jpeg').send(image);
    } catch (error) {
      request.log.warn({ err: error }, 'Editor frame unreadable');
      return reply.status(503).send({ success: false, error: 'The frame could not be loaded. Try again in a moment.' });
    }
  });

  // The colour emoji images renders draw as stickers (Twemoji, CC-BY 4.0), for the editor's preview.
  app.get('/api/v1/editor/stickers/:file', async (request, reply) => {
    const code = /^([0-9a-f]+)\.png$/.exec((request.params as { file: string }).file)?.[1];
    const dir = await stickerDirectory();
    if (!code || !STICKER_CODES.includes(code) || !dir) return reply.status(404).send({ success: false, error: 'No such sticker.' });
    return reply.header('Cache-Control', 'public, max-age=86400').type('image/png').send(await readFile(join(dir, `${code}.png`)));
  });

  // The clip's colour as a lookup table made by FFmpeg from the render's own filters, for the preview's colour layer.
  // The colour being tried in the editor can be sent as `{ color }`; without it, the clip's own.
  app.post('/api/v1/clips/:id/editor/colour.png', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'VIEWER');
    if (!ctx) return;
    const { id } = request.params as { id: string };
    const parsed = EditorColourRequestSchema.safeParse(request.body ?? {});
    if (!parsed.success) return reply.status(400).send({ success: false, error: 'The colour could not be read.' });
    const clip = await prisma.clipJob.findFirst({ where: { id, workspaceId: ctx.workspaceId } });
    if (!clip) return reply.status(404).send({ success: false, error: 'That clip no longer exists.' });
    const creator = await prisma.creatorAccount.findUnique({ where: { id: clip.creatorId }, select: { editingStyleId: true } });
    const color = parsed.data.color ?? (await styleForClip(prisma, clip, creator?.editingStyleId)).spec?.color;
    const lookup = color ? colourLookupPng(color) : null;
    if (!lookup) return reply.status(404).send({ success: false, error: 'This clip keeps its original colour.' });
    try {
      return reply.header('Cache-Control', 'private, max-age=600').type('image/png').send(await lookup);
    } catch (error) {
      request.log.warn({ err: error }, 'Colour lookup unavailable');
      return reply.status(503).send({ success: false, error: 'The colour preview could not be prepared.' });
    }
  });

  app.put('/api/v1/clips/:id/draft', async (request, reply) => {
    const ctx = await requirePermission(prisma, request, reply, 'clip.edit');
    if (!ctx) return;
    const { id } = request.params as { id: string };
    const parsed = readDraft(request.body);
    if (!parsed) return reply.status(400).send({ success: false, error: 'The edits could not be read. Reload the editor.' });
    const specJson = JSON.stringify(parsed.spec);
    if (specJson.length > MAX_DRAFT_BYTES) return reply.status(400).send({ success: false, error: 'These edits are too large to save.' });
    const clip = await prisma.clipJob.findFirst({ where: { id, workspaceId: ctx.workspaceId }, select: { id: true } });
    if (!clip) return reply.status(404).send({ success: false, error: 'That clip no longer exists.' });
    const saved = await prisma.clipDraft.upsert({
      where: { clipId: clip.id },
      create: { clipId: clip.id, workspaceId: ctx.workspaceId, baseVersion: parsed.baseVersion, specJson, updatedById: ctx.userId },
      update: { baseVersion: parsed.baseVersion, specJson, updatedById: ctx.userId },
    });
    return { success: true, data: { updatedAt: saved.updatedAt } };
  });

  app.delete('/api/v1/clips/:id/draft', async (request, reply) => {
    const ctx = await requirePermission(prisma, request, reply, 'clip.edit');
    if (!ctx) return;
    const { id } = request.params as { id: string };
    const clip = await prisma.clipJob.findFirst({ where: { id, workspaceId: ctx.workspaceId }, select: { id: true } });
    if (!clip) return reply.status(404).send({ success: false, error: 'That clip no longer exists.' });
    const removed = await prisma.clipDraft.deleteMany({ where: { clipId: clip.id } });
    if (removed.count) await logAudit('CLIP_EDITS_RESET', 'ClipJob', clip.id, {}, ctx.workspaceId, ctx.userId);
    return { success: true, data: { reset: removed.count > 0 } };
  });
}
