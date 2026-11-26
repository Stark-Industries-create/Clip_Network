import type { FastifyInstance } from 'fastify';
import type { PrismaClient } from '@prisma/client';
import { MarkNotificationsReadRequestSchema } from '@clip-network/shared';
import { requireAuth } from './auth.js';

/** The signed-in person's notifications in the current workspace: the bell in the top bar. */
export function registerNotificationRoutes(app: FastifyInstance, prisma: PrismaClient) {
  app.get('/api/v1/notifications', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'VIEWER');
    if (!ctx) return;
    const where = { userId: ctx.userId, workspaceId: ctx.workspaceId };
    const [items, unread] = await Promise.all([
      prisma.notification.findMany({
        where, orderBy: { createdAt: 'desc' }, take: 30,
        select: { id: true, kind: true, title: true, body: true, link: true, readAt: true, createdAt: true },
      }),
      prisma.notification.count({ where: { ...where, readAt: null } }),
    ]);
    return { success: true, data: { items, unread } };
  });

  app.post('/api/v1/notifications/read', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'VIEWER');
    if (!ctx) return;
    const parsed = MarkNotificationsReadRequestSchema.safeParse(request.body);
    if (!parsed.success) return reply.status(400).send({ success: false, error: 'Choose which notifications to mark as read.' });
    const result = await prisma.notification.updateMany({
      where: {
        userId: ctx.userId, workspaceId: ctx.workspaceId, readAt: null,
        ...('ids' in parsed.data ? { id: { in: parsed.data.ids } } : {}),
      },
      data: { readAt: new Date() },
    });
    return { success: true, data: { marked: result.count } };
  });
}
