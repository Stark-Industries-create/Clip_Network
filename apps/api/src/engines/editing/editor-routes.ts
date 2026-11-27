import type { FastifyInstance } from 'fastify';
import type { PrismaClient } from '@prisma/client';
import type { TimedSpeechCue } from '@clip-network/clip-engine';
import { requireAuth, requirePermission } from '../../auth.js';
import { getS3StorageConfig } from '../../integrations/storage.js';
import type { LogAudit } from '../shared.js';
import { cachedCutJson, editorMedia } from './editor-assets.js';
import { editorCaptions } from './editor-captions.js';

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
    const storage = getS3StorageConfig();
    const browserStorage = getS3StorageConfig(true);
    let media = null;
    let cues: TimedSpeechCue[] | null = null;
    let shots: unknown[] = [];
    if (storage && browserStorage) {
      try {
        [media, cues] = await Promise.all([
          editorMedia(storage, browserStorage, clip),
          cachedCutJson<TimedSpeechCue[]>(storage, clip, 'captions'),
        ]);
        const framing = await cachedCutJson<{ stdout: string }>(storage, clip, 'framing');
        if (framing) shots = (JSON.parse(framing.stdout) as { shots?: unknown[] }).shots ?? [];
      } catch (error) {
        request.log.warn({ err: error }, 'Editor data partly unavailable');
      }
    }
    const current = {
      baseVersion: clip.currentVersion, trim: { startSec: clip.startSec, endSec: clip.endSec }, cuts: [],
      layout: clip.layout, crop: clip.cropJson ? JSON.parse(clip.cropJson) as unknown : null,
      style: { id: clip.editingStyleId }, title: clip.title,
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
        // Word timings of the clip's own audio (clip-relative seconds), when a render cached them.
        captions: cues,
        // Speaker close-ups (clip-relative seconds, centres 0-1 of the source width), when a render cached them.
        shots,
        // A small proxy of the recording around the clip; null: the editor shows the current version instead.
        media,
      },
    };
  });

  // The captions file the export burns in (ASS, clip seconds, 1080x1920), for the preview's libass renderer.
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
