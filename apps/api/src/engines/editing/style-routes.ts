import type { FastifyInstance } from 'fastify';
import { Prisma, type PrismaClient } from '@prisma/client';
import {
  PlanEditingStyleRequestSchema, SaveEditingStyleRequestSchema, SetDefaultEditingStyleRequestSchema, DEFAULT_EDITING_STYLE_SPEC,
} from '@clip-network/shared';
import { requireAuth, requirePermission } from '../../auth.js';
import type { LogAudit } from '../shared.js';
import { listStyles, planStyle, resolveStyle } from './editing-styles.js';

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
}
