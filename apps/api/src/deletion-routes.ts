import type { FastifyInstance } from 'fastify';
import type { PrismaClient } from '@prisma/client';
import { DeleteAccountRequestSchema, DeleteWorkspaceRequestSchema } from '@clip-network/shared';
import { requireAuth } from './auth.js';
import {
  cancelWorkspaceDeletion, DELETION_GRACE_DAYS, scheduleAccountDeletion, scheduleWorkspaceDeletion, type AuditFn,
} from './services/data-deletion.js';

const day = (date: Date) => date.toISOString().slice(0, 10);

/** Asking for (and cancelling) workspace and account deletion. The deleting itself is the worker's upkeep pass. */
export function registerDeletionRoutes(app: FastifyInstance, prisma: PrismaClient, deps: { logAudit: AuditFn }) {
  app.post('/api/v1/workspace/deletion', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'OWNER');
    if (!ctx) return;
    const parsed = DeleteWorkspaceRequestSchema.safeParse(request.body);
    const workspace = await prisma.workspace.findUnique({ where: { id: ctx.workspaceId }, select: { name: true, deletionScheduledAt: true } });
    if (!workspace) return reply.status(404).send({ success: false, error: 'That workspace no longer exists.' });
    if (!parsed.success || parsed.data.confirmName !== workspace.name.trim()) {
      return reply.status(400).send({ success: false, error: 'Type the workspace name exactly as shown to confirm.' });
    }
    if (workspace.deletionScheduledAt) {
      return reply.status(409).send({ success: false, error: `This workspace is already being deleted on ${day(workspace.deletionScheduledAt)}.` });
    }
    const at = await scheduleWorkspaceDeletion(prisma, ctx.workspaceId, ctx.userId);
    if (!at) return reply.status(409).send({ success: false, error: 'This workspace is already being deleted.' });
    await deps.logAudit('WORKSPACE_DELETION_REQUESTED', 'Workspace', ctx.workspaceId, { deleteOn: at.toISOString() }, ctx.workspaceId, ctx.userId);
    return { success: true, data: { deletionScheduledAt: at, graceDays: DELETION_GRACE_DAYS } };
  });

  app.delete('/api/v1/workspace/deletion', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'OWNER');
    if (!ctx) return;
    if (!await cancelWorkspaceDeletion(prisma, ctx.workspaceId)) {
      return reply.status(409).send({ success: false, error: 'This workspace is not being deleted.' });
    }
    await deps.logAudit('WORKSPACE_DELETION_CANCELLED', 'Workspace', ctx.workspaceId, {}, ctx.workspaceId, ctx.userId);
    return { success: true, data: { deletionScheduledAt: null } };
  });

  /** What deleting the account would take with it, before the person confirms. */
  app.get('/api/v1/account/deletion', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'VIEWER');
    if (!ctx) return;
    const memberships = await prisma.workspaceMember.findMany({
      where: { userId: ctx.userId },
      select: { role: true, workspace: { select: { name: true, members: { select: { userId: true, role: true } } } } },
    });
    const deletedWith: string[] = [];
    const blocking: string[] = [];
    const leaving: string[] = [];
    for (const { role, workspace } of memberships) {
      const others = workspace.members.filter((member) => member.userId !== ctx.userId);
      if (role === 'OWNER' && !others.length) deletedWith.push(workspace.name);
      else if (role === 'OWNER' && !others.some((member) => member.role === 'OWNER')) blocking.push(workspace.name);
      else leaving.push(workspace.name);
    }
    return { success: true, data: { graceDays: DELETION_GRACE_DAYS, deletedWith, blocking, leaving } };
  });

  app.post('/api/v1/account/deletion', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'VIEWER');
    if (!ctx) return;
    // A developer key cannot delete the person behind it.
    if (ctx.authMethod !== 'SESSION') return reply.status(403).send({ success: false, error: 'Sign in to delete your account.' });
    const parsed = DeleteAccountRequestSchema.safeParse(request.body);
    if (!parsed.success || parsed.data.confirmEmail.toLowerCase() !== ctx.email.toLowerCase()) {
      return reply.status(400).send({ success: false, error: 'Type your email address exactly to confirm.' });
    }
    const result = await scheduleAccountDeletion(prisma, ctx.userId);
    if (!result.ok) {
      return reply.status(409).send({
        success: false,
        error: `Other people use ${result.blocking.join(', ')} and nobody else owns ${result.blocking.length === 1 ? 'it' : 'them'}. ` +
          'Make someone else an owner, or delete the workspace first.',
      });
    }
    await deps.logAudit('ACCOUNT_DELETION_REQUESTED', 'User', ctx.userId, { deleteOn: result.at.toISOString(), workspaces: result.workspaces }, ctx.workspaceId, ctx.userId);
    return { success: true, data: { deletionScheduledAt: result.at, graceDays: DELETION_GRACE_DAYS } };
  });
}
