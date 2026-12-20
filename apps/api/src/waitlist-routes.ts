import { randomBytes, randomInt } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { Prisma, type PrismaClient } from '@prisma/client';
import { AdminWaitlistUpdateSchema, WaitlistAccessSchema, WaitlistJoinSchema } from '@clip-network/shared';
import { requireSuperAdmin } from './auth.js';
import { sendTransactionalEmail } from './integrations/email.js';
import { countryFromRequest } from './services/geo-country.js';
import { savePlatformSettings } from './platform-settings.js';

/**
 * Beta waitlist. While WAITLIST_MODE is "on" (environment, or the switch on the admin Waitlist page), new accounts can only be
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

/** Places a confirmed referral moves the person who shared the link up the line. */
export const REFERRAL_JUMP = 5;

/** The email sent when someone joins the waitlist (also previewed in the admin Email page). */
export const WAITLIST_JOINED_EMAIL = {
  headline: 'You are on the Clip Network waitlist',
  message: `Open your page to see your place in line and get your invite link. Every friend who joins with your link and confirms their email moves you up ${REFERRAL_JUMP} places. We will email you again when your spot opens.`,
  actionLabel: 'See my place in line',
} as const;

/** The email sent when an admin approves someone from the waitlist. */
export const WAITLIST_APPROVED_EMAIL = {
  headline: 'Your Clip Network beta spot is ready',
  message: 'Your spot is open. Create your workspace with this email address, paste one past stream and your first clip is ready in minutes.',
  actionLabel: 'Create my workspace',
  image: 'paste',
} as const;

// No 0/O or 1/I/L, so a code read aloud or retyped still works.
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

function newReferralCode(): string {
  let code = '';
  for (let i = 0; i < 8; i += 1) code += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
  return code;
}

function siteUrl(): string {
  return (process.env['PUBLIC_SITE_URL']?.trim() || process.env['PUBLIC_APP_URL']?.trim() || '').replace(/\/$/, '');
}

/**
 * Where someone stands: one more than the people still waiting who joined before them, minus REFERRAL_JUMP
 * places for each friend who joined with their link and confirmed their email. Never better than first.
 */
export async function waitlistStanding(prisma: PrismaClient, entry: { id: string; createdAt: Date }) {
  const [ahead, waiting, referrals] = await Promise.all([
    prisma.waitlistEntry.count({ where: { status: 'WAITING', createdAt: { lt: entry.createdAt } } }),
    prisma.waitlistEntry.count({ where: { status: 'WAITING' } }),
    prisma.waitlistEntry.count({ where: { referredById: entry.id, confirmedAt: { not: null } } }),
  ]);
  return { position: Math.max(1, ahead + 1 - REFERRAL_JUMP * referrals), waiting, referrals };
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

  // Public, rate limited (COSTLY_ROUTE_LIMITS). Always answers the same way, so it never reveals who is listed:
  // the place in line and the invite link go only to the email address, in the background, so the reply
  // takes as long for a new address as for one already on the list.
  app.post('/api/v1/waitlist', async (request, reply) => {
    const parsed = WaitlistJoinSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ success: false, errorCode: 'VALIDATION_ERROR', error: 'Enter a valid email address.' });
    }
    const { email, name, role, source, website, ref } = parsed.data;
    if (!website) {
      const normalized = email.toLowerCase();
      const existing = await prisma.waitlistEntry.findUnique({ where: { email: normalized }, select: { id: true } });
      if (!existing) {
        const referrer = ref
          ? await prisma.waitlistEntry.findUnique({ where: { referralCode: ref.toUpperCase() }, select: { id: true } })
          : null;
        const accessToken = randomBytes(24).toString('hex');
        let created: { id: string } | null = null;
        for (let attempt = 0; attempt < 3 && !created; attempt += 1) {
          try {
            created = await prisma.waitlistEntry.create({
              data: {
                email: normalized, name: name || null, role: role ?? null, source: source || null,
                country: countryFromRequest(request), referralCode: newReferralCode(), accessToken,
                referredById: referrer?.id ?? null,
              },
              select: { id: true },
            });
          } catch (error) {
            // A clash on the email means a second request for the same address won the race: nothing to do.
            // A clash on the referral code is retried with a new code.
            if (!(error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002')) throw error;
            const target = JSON.stringify(error.meta?.['target'] ?? '');
            if (!target.includes('referralCode')) break;
          }
        }
        if (created) {
          void sendTransactionalEmail({
            to: normalized,
            kind: 'ACTIVITY',
            ...(name ? { recipientName: name } : {}),
            ...WAITLIST_JOINED_EMAIL,
            actionUrl: `${siteUrl()}/waitlist#t=${accessToken}`,
          }).catch((error: unknown) => request.log.warn({ err: error }, 'Waitlist welcome email failed'));
        }
      }
    }
    return reply.status(202).send({ success: true });
  });

  // Public, rate limited. The place-in-line page: the secret from the email both opens it and confirms the
  // address, which is what lets this person count as a referral for whoever invited them.
  app.post('/api/v1/waitlist/me', async (request, reply) => {
    const parsed = WaitlistAccessSchema.safeParse(request.body);
    if (!parsed.success) return reply.status(404).send({ success: false, errorCode: 'NOT_FOUND', error: 'That link is not valid.' });
    const entry = await prisma.waitlistEntry.findUnique({ where: { accessToken: parsed.data.token } });
    if (!entry) return reply.status(404).send({ success: false, errorCode: 'NOT_FOUND', error: 'That link is not valid.' });
    if (!entry.confirmedAt) await prisma.waitlistEntry.update({ where: { id: entry.id }, data: { confirmedAt: new Date() } });
    if (entry.status === 'APPROVED') {
      return { success: true, data: { status: 'APPROVED', email: entry.email, referralCode: entry.referralCode } };
    }
    const standing = await waitlistStanding(prisma, entry);
    return {
      success: true,
      data: { status: 'WAITING', email: entry.email, referralCode: entry.referralCode, jump: REFERRAL_JUMP, ...standing },
    };
  });

  app.get('/api/v1/admin/waitlist', async (request, reply) => {
    const ctx = await requireSuperAdmin(prisma, request, reply);
    if (!ctx) return;
    const query = request.query as { status?: string; q?: string };
    // CONFIRMED: waiting people who opened their place-in-line link, so the address is real and theirs. They are
    // the most likely to sign up once approved; listed first in line first, so approving from the top is fair.
    const confirmedOnly = query.status === 'CONFIRMED';
    const status = confirmedOnly ? 'WAITING' : query.status === 'WAITING' || query.status === 'APPROVED' ? query.status : undefined;
    const q = typeof query.q === 'string' ? query.q.trim().toLowerCase().slice(0, 100) : '';
    const [entries, waiting, approved, confirmed] = await Promise.all([
      prisma.waitlistEntry.findMany({
        where: { ...(status ? { status } : {}), ...(confirmedOnly ? { confirmedAt: { not: null } } : {}), ...(q ? { email: { contains: q } } : {}) },
        orderBy: { createdAt: confirmedOnly ? 'asc' : 'desc' },
        take: 500,
      }),
      prisma.waitlistEntry.count({ where: { status: 'WAITING' } }),
      prisma.waitlistEntry.count({ where: { status: 'APPROVED' } }),
      prisma.waitlistEntry.count({ where: { status: 'WAITING', confirmedAt: { not: null } } }),
    ]);
    // Approved people who have created an account, so the admin sees who still has not.
    const accounts = new Set((await prisma.user.findMany({
      where: { email: { in: entries.filter((e) => e.status === 'APPROVED').map((e) => e.email) } }, select: { email: true },
    })).map((u) => u.email));
    const referralCounts = await prisma.waitlistEntry.groupBy({
      by: ['referredById'],
      where: { referredById: { in: entries.map((e) => e.id) }, confirmedAt: { not: null } },
      _count: { _all: true },
    });
    const referrals = new Map(referralCounts.map((r) => [r.referredById, r._count._all]));
    const rows = entries.map(({ accessToken: _secret, ...e }) => ({ ...e, referrals: referrals.get(e.id) ?? 0, registered: accounts.has(e.email) }));
    const fromUs = await prisma.waitlistEntry.count({ where: { country: 'US' } });
    return { success: true, data: { entries: rows, counts: { waiting, approved, confirmed, fromUs }, waitlistMode: waitlistMode() } };
  });

  // The switch on the admin Waitlist page. Saved as a platform setting, so it outlasts restarts, overrides the
  // environment and reaches every API and worker process within 30 seconds.
  app.put('/api/v1/admin/waitlist/mode', async (request, reply) => {
    const ctx = await requireSuperAdmin(prisma, request, reply);
    if (!ctx) return;
    const on = (request.body as { on?: unknown } | null)?.on;
    if (typeof on !== 'boolean') return reply.status(400).send({ success: false, errorCode: 'VALIDATION_ERROR', error: 'Say whether the waitlist is on.' });
    await savePlatformSettings(prisma, { WAITLIST_MODE: on ? 'on' : 'off' }, ctx.userId);
    await logAudit('WAITLIST_MODE_CHANGED', 'PlatformSetting', 'WAITLIST_MODE', { on }, undefined, ctx.userId);
    return { success: true, data: { waitlistMode: waitlistMode() } };
  });

  app.get('/api/v1/admin/waitlist/export', async (request, reply) => {
    const ctx = await requireSuperAdmin(prisma, request, reply);
    if (!ctx) return;
    const entries = await prisma.waitlistEntry.findMany({ orderBy: { createdAt: 'asc' } });
    const rows = [
      ['email', 'name', 'role', 'source', 'country', 'status', 'joined', 'confirmed', 'approved'].map(csvCell).join(','),
      ...entries.map((e) => [
        e.email, e.name, e.role, e.source, e.country, e.status, e.createdAt.toISOString(),
        e.confirmedAt?.toISOString() ?? '', e.approvedAt?.toISOString() ?? '',
      ].map(csvCell).join(',')),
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
          ...WAITLIST_APPROVED_EMAIL,
          actionUrl: `${appUrl}/register?email=${encodeURIComponent(entry.email)}`,
        }).catch(() => ({ delivered: false }));
        if (sent.delivered) emailed += 1;
      }
    }
    await logAudit('WAITLIST_UPDATED', 'WaitlistEntry', ids.length === 1 ? ids[0]! : 'bulk', { status, changed: changing.length, emailed }, undefined, ctx.userId);
    return { success: true, data: { changed: changing.length, emailed } };
  });
}
