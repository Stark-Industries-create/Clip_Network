import type { FastifyInstance } from 'fastify';
import type { PrismaClient } from '@prisma/client';
import { AdminWaitlistUpdateSchema, WaitlistJoinSchema } from '@clip-network/shared';
import { requireSuperAdmin } from './auth.js';
import { sendTransactionalEmail } from './integrations/email.js';

/**
 * Beta waitlist. While WAITLIST_MODE is "on" (environment or the Control Center), new accounts can only be
 * created for emails a super admin has approved here, emails with a pending team invite, or the very first
 * account on a fresh install (so the owner can sign up and be made super admin).
 */
export function waitlistMode(): boolean {
  return (process.env['WAITLIST_MODE'] ?? '').trim().toLowerCase() === 'on';
}

export async function signupAllowed(prisma: PrismaClient, email: string): Promise<boolean> {
  if (!waitlistMode()) return true;
  const normalized = email.trim().toLowerCase();
  const [entry, invite, users] = await Promise.all([
    prisma.waitlistEntry.findUnique({ where: { email: normalized }, select: { status: true } }),
    prisma.workspaceInvite.findFirst({ where: { email: normalized, acceptedAt: null, expiresAt: { gt: new Date() } }, select: { id: true } }),
    prisma.user.count(),
  ]);
  return users === 0 || entry?.status === 'APPROVED' || Boolean(invite);
}

export const WAITLIST_CLOSED_MESSAGE = 'Clip Network is in private beta. Join the waitlist and we will email you when your spot is ready.';

/** CSV cell: quoted, and cells that a spreadsheet would run as a formula start with an apostrophe. */
function csvCell(value: string | null | undefined): string {
  let text = value ?? '';
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
}

export function registerWaitlistRoutes(
  app: FastifyInstance,
  prisma: PrismaClient,
  logAudit: (action: string, entityType: string, entityId: string, details: unknown, workspaceId?: string, userId?: string) => Promise<void>,
) {
  // Public: tells the web app whether sign-up is open or the waitlist form should show.
  app.get('/api/v1/waitlist/status', async () => ({ success: true, data: { waitlistMode: waitlistMode() } }));

  // Public, rate limited (COSTLY_ROUTE_LIMITS). Always answers the same way, so it never reveals who is listed.
  app.post('/api/v1/waitlist', async (request, reply) => {
    const parsed = WaitlistJoinSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ success: false, errorCode: 'VALIDATION_ERROR', error: 'Enter a valid email address.' });
    }
    const { email, name, role, source, website } = parsed.data;
    if (!website) {
      await prisma.waitlistEntry.upsert({
        where: { email: email.toLowerCase() },
        update: {},
        create: { email: email.toLowerCase(), name: name || null, role: role ?? null, source: source || null },
      });
    }
    return reply.status(202).send({ success: true });
  });

  app.get('/api/v1/admin/waitlist', async (request, reply) => {
    const ctx = await requireSuperAdmin(prisma, request, reply);
    if (!ctx) return;
    const query = request.query as { status?: string; q?: string };
    const status = query.status === 'WAITING' || query.status === 'APPROVED' ? query.status : undefined;
    const q = typeof query.q === 'string' ? query.q.trim().toLowerCase().slice(0, 100) : '';
    const [entries, waiting, approved] = await Promise.all([
      prisma.waitlistEntry.findMany({
        where: { ...(status ? { status } : {}), ...(q ? { email: { contains: q } } : {}) },
        orderBy: { createdAt: 'desc' },
        take: 500,
      }),
      prisma.waitlistEntry.count({ where: { status: 'WAITING' } }),
      prisma.waitlistEntry.count({ where: { status: 'APPROVED' } }),
    ]);
    return { success: true, data: { entries, counts: { waiting, approved }, waitlistMode: waitlistMode() } };
  });

  app.get('/api/v1/admin/waitlist/export', async (request, reply) => {
    const ctx = await requireSuperAdmin(prisma, request, reply);
    if (!ctx) return;
    const entries = await prisma.waitlistEntry.findMany({ orderBy: { createdAt: 'asc' } });
    const rows = [
      ['email', 'name', 'role', 'source', 'status', 'joined', 'approved'].map(csvCell).join(','),
      ...entries.map((e) => [e.email, e.name, e.role, e.source, e.status, e.createdAt.toISOString(), e.approvedAt?.toISOString() ?? ''].map(csvCell).join(',')),
    ];
    await logAudit('WAITLIST_EXPORTED', 'WaitlistEntry', 'all', { rows: entries.length }, undefined, ctx.userId);
    return reply
      .header('Content-Type', 'text/csv; charset=utf-8')
      .header('Content-Disposition', `attachment; filename="waitlist-${new Date().toISOString().slice(0, 10)}.csv"`)
      .send(`${rows.join('\n')}\n`);
  });

  // Approve (or move back) people in bulk. Newly approved people get an email with the sign-up link.
  app.patch('/api/v1/admin/waitlist', async (request, reply) => {
    const ctx = await requireSuperAdmin(prisma, request, reply);
    if (!ctx) return;
    const parsed = AdminWaitlistUpdateSchema.safeParse(request.body);
    if (!parsed.success) return reply.status(400).send({ success: false, errorCode: 'VALIDATION_ERROR', error: 'Pick at least one person.' });
    const { ids, status } = parsed.data;
    const changing = await prisma.waitlistEntry.findMany({ where: { id: { in: ids }, status: { not: status } } });
    await prisma.waitlistEntry.updateMany({
      where: { id: { in: changing.map((e) => e.id) } },
      data: { status, approvedAt: status === 'APPROVED' ? new Date() : null },
    });
    let emailed = 0;
    if (status === 'APPROVED') {
      const appUrl = (process.env['PUBLIC_APP_URL'] ?? '').replace(/\/$/, '');
      for (const entry of changing) {
        const sent = await sendTransactionalEmail({
          to: entry.email,
          kind: 'ACTIVITY',
          ...(entry.name ? { recipientName: entry.name } : {}),
          headline: 'Your Clip Network beta spot is ready',
          message: 'You can now create your workspace. Sign up with this email address to get started.',
          actionLabel: 'Create my workspace',
          actionUrl: `${appUrl}/register?email=${encodeURIComponent(entry.email)}`,
        }).catch(() => ({ delivered: false }));
        if (sent.delivered) emailed += 1;
      }
    }
    await logAudit('WAITLIST_UPDATED', 'WaitlistEntry', ids.length === 1 ? ids[0]! : 'bulk', { status, changed: changing.length, emailed }, undefined, ctx.userId);
    return { success: true, data: { changed: changing.length, emailed } };
  });
}
