import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { Prisma, type PrismaClient } from '@prisma/client';
import {
  PlanEditingStyleRequestSchema, SaveEditingStyleRequestSchema, SetDefaultEditingStyleRequestSchema, DEFAULT_EDITING_STYLE_SPEC,
} from '@clip-network/shared';
import { requireAuth, requirePermission } from '../../auth.js';
import type { LogAudit } from '../shared.js';
import { createPresignedS3Url, deleteObject, getS3StorageConfig } from '../../integrations/storage.js';
import { listStyles, planStyle, OWN_STYLE, resolveStyle, styleRefusal } from './editing-styles.js';
import { measureReference, REFERENCE_MAX_BYTES, ReferenceClipError, referencePlan } from './reference-style.js';

const REFERENCE_TYPES = new Set(['video/mp4', 'video/quicktime', 'video/webm']);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const ReferencePlanRequestSchema = PlanEditingStyleRequestSchema.pick({ baseStyleId: true, baseSpec: true });
/** Where a reference clip waits between its upload and its measurement; it is deleted once measured. */
export const referenceObjectKey = (workspaceId: string, referenceId: string) => `workspaces/${workspaceId}/style-references/${referenceId}`;

/**
 * Editing styles: the ten built-ins, the workspace's own styles, the workspace default, and a planner that
 * turns plain-language instructions into style settings. Admins manage styles; editors can preview plans.
 */
export function registerEditingStyleRoutes(app: FastifyInstance, prisma: PrismaClient, deps: { logAudit: LogAudit }) {
  const { logAudit } = deps;
  const NAME_TAKEN = 'A style with that name already exists. Choose another name.';

  app.get('/api/v1/editing-styles', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'VIEWER');
    if (!ctx) return;
    return { success: true, data: await listStyles(prisma, ctx.workspaceId) };
  });

  app.post('/api/v1/editing-styles', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'ADMIN');
    if (!ctx) return;
    const parsed = SaveEditingStyleRequestSchema.safeParse(request.body);
    if (!parsed.success) return reply.status(400).send({ success: false, error: parsed.error.flatten() });
    const refused = await styleRefusal(prisma, ctx.workspaceId, OWN_STYLE);
    if (refused) return reply.status(402).send(refused);
    if (await prisma.editingStyle.count({ where: { workspaceId: ctx.workspaceId } }) >= 50) {
      return reply.status(400).send({ success: false, error: 'A workspace can keep up to 50 styles. Delete one you no longer use.' });
    }
    try {
      const row = await prisma.editingStyle.create({
        data: {
          workspaceId: ctx.workspaceId, name: parsed.data.name, description: parsed.data.description ?? null,
          specJson: JSON.stringify(parsed.data.spec), instructions: parsed.data.instructions ?? null, createdById: ctx.userId,
        },
      });
      await logAudit('EDITING_STYLE_CREATED', 'EditingStyle', row.id, { name: row.name }, ctx.workspaceId, ctx.userId);
      return reply.status(201).send({ success: true, data: { id: row.id, name: row.name } });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        return reply.status(409).send({ success: false, error: NAME_TAKEN });
      }
      throw error;
    }
  });

  app.put('/api/v1/editing-styles/:id', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'ADMIN');
    if (!ctx) return;
    const { id } = request.params as { id: string };
    const parsed = SaveEditingStyleRequestSchema.safeParse(request.body);
    if (!parsed.success) return reply.status(400).send({ success: false, error: parsed.error.flatten() });
    const existing = await prisma.editingStyle.findFirst({ where: { id, workspaceId: ctx.workspaceId } });
    if (!existing) return reply.status(404).send({ success: false, error: 'That style no longer exists.' });
    const refused = await styleRefusal(prisma, ctx.workspaceId, existing.id);
    if (refused) return reply.status(402).send(refused);
    try {
      await prisma.editingStyle.update({
        where: { id: existing.id },
        data: {
          name: parsed.data.name, description: parsed.data.description ?? null, specJson: JSON.stringify(parsed.data.spec),
          instructions: parsed.data.instructions ?? null,
        },
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        return reply.status(409).send({ success: false, error: NAME_TAKEN });
      }
      throw error;
    }
    // Clips already made keep the settings they were rendered with; only new clips use the change.
    await logAudit('EDITING_STYLE_UPDATED', 'EditingStyle', existing.id, { name: parsed.data.name }, ctx.workspaceId, ctx.userId);
    return { success: true, data: { id: existing.id } };
  });

  app.delete('/api/v1/editing-styles/:id', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'ADMIN');
    if (!ctx) return;
    const { id } = request.params as { id: string };
    const existing = await prisma.editingStyle.findFirst({ where: { id, workspaceId: ctx.workspaceId } });
    if (!existing) return reply.status(404).send({ success: false, error: 'That style no longer exists.' });
    // Creators and the workspace default that used it fall back to the workspace default / plain captions.
    const [creators] = await prisma.$transaction([
      prisma.creatorAccount.updateMany({ where: { workspaceId: ctx.workspaceId, editingStyleId: existing.id }, data: { editingStyleId: null } }),
      prisma.workspace.updateMany({ where: { id: ctx.workspaceId, defaultEditingStyleId: existing.id }, data: { defaultEditingStyleId: null } }),
      prisma.editingStyle.delete({ where: { id: existing.id } }),
    ]);
    await logAudit('EDITING_STYLE_DELETED', 'EditingStyle', existing.id, { name: existing.name, creatorsReset: creators.count }, ctx.workspaceId, ctx.userId);
    return { success: true, data: { id: existing.id, creatorsReset: creators.count } };
  });

  app.put('/api/v1/workspace/editing-style', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'ADMIN');
    if (!ctx) return;
    const parsed = SetDefaultEditingStyleRequestSchema.safeParse(request.body);
    if (!parsed.success) return reply.status(400).send({ success: false, error: parsed.error.flatten() });
    const id = parsed.data.editingStyleId;
    if (id && !(await resolveStyle(prisma, ctx.workspaceId, id))) {
      return reply.status(400).send({ success: false, error: 'That editing style no longer exists. Pick another one.' });
    }
    const refused = await styleRefusal(prisma, ctx.workspaceId, id);
    if (refused) return reply.status(402).send(refused);
    await prisma.workspace.update({ where: { id: ctx.workspaceId }, data: { defaultEditingStyleId: id } });
    await logAudit('DEFAULT_EDITING_STYLE_SET', 'Workspace', ctx.workspaceId, { editingStyleId: id }, ctx.workspaceId, ctx.userId);
    return { success: true, data: { defaultStyleId: id } };
  });

  // Preview what free-text instructions would change, without saving anything.
  app.post('/api/v1/editing-styles/plan', async (request, reply) => {
    const ctx = await requirePermission(prisma, request, reply, 'clip.edit');
    if (!ctx) return;
    const parsed = PlanEditingStyleRequestSchema.safeParse(request.body);
    if (!parsed.success) return reply.status(400).send({ success: false, error: parsed.error.flatten() });
    let baseId = parsed.data.baseStyleId;
    if (!baseId) {
      baseId = (await prisma.workspace.findUnique({ where: { id: ctx.workspaceId }, select: { defaultEditingStyleId: true } }))?.defaultEditingStyleId ?? undefined;
    }
    const base = await resolveStyle(prisma, ctx.workspaceId, baseId);
    if (parsed.data.baseStyleId && !base) return reply.status(400).send({ success: false, error: 'That editing style no longer exists. Pick another one.' });
    const plan = await planStyle(parsed.data.instructions, parsed.data.baseSpec ?? base?.spec ?? DEFAULT_EDITING_STYLE_SPEC);
    return { success: true, data: { ...plan, baseStyleId: base?.id ?? null } };
  });

  // "Edit mine like this one": the browser uploads a short reference clip straight to storage, then asks for a plan.
  app.post('/api/v1/editing-styles/reference', async (request, reply) => {
    const ctx = await requirePermission(prisma, request, reply, 'clip.edit');
    if (!ctx) return;
    const body = (request.body ?? {}) as { bytes?: unknown; contentType?: unknown };
    const bytes = Number(body.bytes);
    if (!Number.isSafeInteger(bytes) || bytes <= 0 || bytes > REFERENCE_MAX_BYTES) {
      return reply.status(400).send({ success: false, error: 'Use a reference video of 150 MB or less.' });
    }
    if (typeof body.contentType !== 'string' || !REFERENCE_TYPES.has(body.contentType)) {
      return reply.status(400).send({ success: false, error: 'Use an MP4, MOV or WebM video.' });
    }
    const storage = getS3StorageConfig(true);
    if (!storage) return reply.status(503).send({ success: false, error: 'Video storage is temporarily unavailable. Try again shortly.' });
    const referenceId = randomUUID();
    return reply.status(201).send({
      success: true,
      data: {
        referenceId,
        uploadUrl: createPresignedS3Url({
          config: storage, method: 'PUT', objectKey: referenceObjectKey(ctx.workspaceId, referenceId), contentLength: bytes, expiresSec: 900,
        }),
      },
    });
  });

  // Measures the uploaded reference, deletes it, and returns the base style with the reference's pace and colour.
  app.post('/api/v1/editing-styles/reference/:referenceId/plan', async (request, reply) => {
    const ctx = await requirePermission(prisma, request, reply, 'clip.edit');
    if (!ctx) return;
    const { referenceId } = request.params as { referenceId: string };
    if (!UUID.test(referenceId)) return reply.status(404).send({ success: false, error: 'That reference video is gone. Upload it again.' });
    const parsed = ReferencePlanRequestSchema.safeParse(request.body ?? {});
    if (!parsed.success) return reply.status(400).send({ success: false, error: parsed.error.flatten() });
    const base = parsed.data.baseStyleId ? await resolveStyle(prisma, ctx.workspaceId, parsed.data.baseStyleId) : null;
    if (parsed.data.baseStyleId && !base) return reply.status(400).send({ success: false, error: 'That editing style no longer exists. Pick another one.' });
    const storage = getS3StorageConfig();
    if (!storage) return reply.status(503).send({ success: false, error: 'Video storage is temporarily unavailable. Try again shortly.' });
    const key = referenceObjectKey(ctx.workspaceId, referenceId);
    const head = await fetch(createPresignedS3Url({ config: storage, method: 'HEAD', objectKey: key, expiresSec: 60 }),
      { method: 'HEAD', redirect: 'error', signal: AbortSignal.timeout(15_000) }).catch(() => null);
    if (head?.status === 404) return reply.status(404).send({ success: false, error: 'That reference video is gone. Upload it again.' });
    try {
      const measures = await measureReference(createPresignedS3Url({ config: storage, method: 'GET', objectKey: key, expiresSec: 600 }));
      return { success: true, data: referencePlan(parsed.data.baseSpec ?? base?.spec ?? DEFAULT_EDITING_STYLE_SPEC, measures) };
    } catch (error) {
      if (error instanceof ReferenceClipError) return reply.status(400).send({ success: false, error: error.message });
      request.log.warn({ err: error instanceof Error ? error.message : 'UnknownError' }, 'Reference clip measurement failed');
      return reply.status(422).send({ success: false, error: 'We could not read that video. Try an MP4 under 3 minutes.' });
    } finally {
      // The reference is only read, never kept.
      await deleteObject(storage, key).catch(() => undefined);
    }
  });
}
