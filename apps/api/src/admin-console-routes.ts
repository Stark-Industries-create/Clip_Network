import { diskSpace, minFreeDiskBytes } from './services/storage-limit.js';
import type { FastifyInstance } from 'fastify';
import type { Prisma, PrismaClient } from '@prisma/client';
import { SAAS_PLANS, type PlanTier } from '@clip-network/shared';
import { requireSuperAdmin } from './auth.js';
import { isCreemConfigured } from './integrations/creem.js';
import { isLiveEmailConfigured } from './integrations/email.js';
import { getS3StorageConfig } from './integrations/storage.js';
import { queueMetrics } from './services/queue-metrics.js';
import { onlineNow, onlineSince } from './services/presence.js';
import { PAUSED_MESSAGE, postingPauseState, setPostingPause } from './services/posting-pause.js';
import { releaseHeldPosts } from './engines/distribution/publish-clip.js';
import { routeStatsSinceSec, routeSummary } from './services/route-stats.js';
import { hostname } from 'node:os';
import { geoSourceStatus } from './services/geo-country.js';
import { computeJourney, siteJourney, SITE_STEPS, type SiteStep } from './services/journey-funnel.js';
import { groupCancelReasons } from './services/cancel-reasons.js';
import { loadKpis } from './services/saas-kpis.js';
import { isGiven, isPaying, monthlyUsd, recurringUsd } from './services/paying.js';
import { contains, withSearch } from './services/text-search.js';
import { clipMakingPaused } from './services/clip-making-pause.js';
import { countPerDay, globeTimeline, type GlobeEvent } from './admin-globe.js';

/**
 * The admin console's read models (apps/web/src/app/admin). Every route is for company admins only
 * (requireSuperAdmin). Numbers come straight from the database; where nothing has been recorded the
 * answer says so (zero, null or an empty list) rather than estimating.
 *
 * Locations are two-letter country codes only (services/geo-country.ts). The globe returns counts per
 * country and an event feed without names, emails or addresses.
 */

type AuditFn = (action: string, entityType: string, entityId: string, details: unknown, workspaceId?: string, userId?: string) => Promise<void>;

const DAY_MS = 86_400_000;
const PAID_TIERS = (Object.keys(SAAS_PLANS) as PlanTier[]).filter((tier) => SAAS_PLANS[tier].priceMonthlyUsd > 0);

export function clampInt(raw: unknown, fallback: number, min: number, max: number) {
  const n = Math.floor(Number(raw));
  return Number.isFinite(n) && raw !== undefined && raw !== '' ? Math.min(max, Math.max(min, n)) : fallback;
}

/** Days offered by the range picker. */
function rangeDays(raw: unknown, fallback = 30) {
  const n = Number(raw);
  return [7, 30, 90, 365].includes(n) ? n : fallback;
}

export function dayKey(date: Date) {
  return date.toISOString().slice(0, 10);
}

/** One entry per UTC day from `from` up to and including the day of `to`. */
export function emptySeries<T extends object>(from: Date, to: Date, make: () => T) {
  const days: Array<{ date: string } & T> = [];
  const start = Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), from.getUTCDate());
  for (let t = start; t <= to.getTime(); t += DAY_MS) days.push({ date: dayKey(new Date(t)), ...make() });
  return days;
}

/** Paid minus refunded, per currency, in minor units. */
export function netByCurrency(invoices: Array<{ status: string; amountCents: number; currency: string }>) {
  const totals = new Map<string, number>();
  for (const inv of invoices) {
    const sign = inv.status === 'PAID' ? 1 : inv.status === 'REFUNDED' ? -1 : 0;
    if (!sign) continue;
    totals.set(inv.currency, (totals.get(inv.currency) ?? 0) + sign * inv.amountCents);
  }
  return [...totals.entries()].map(([currency, cents]) => ({ currency, cents })).sort((a, b) => b.cents - a.cents);
}

/** A short device description from a user agent, so staff never read raw agent strings. */
export function deviceLabel(userAgent: string | null | undefined) {
  const ua = userAgent ?? '';
  if (!ua) return 'Unknown device';
  const browser = /Edg\//.test(ua) ? 'Edge' : /OPR\//.test(ua) ? 'Opera' : /Firefox\//.test(ua) ? 'Firefox'
    : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : /curl|node|python|axios|lightmyrequest/i.test(ua) ? 'Script' : 'Browser';
  const os = /iPhone|iPad/.test(ua) ? 'iOS' : /Android/.test(ua) ? 'Android' : /Windows/.test(ua) ? 'Windows'
    : /Mac OS X|Macintosh/.test(ua) ? 'macOS' : /Linux/.test(ua) ? 'Linux' : '';
  return os ? `${browser} on ${os}` : browser;
}

function parseDetails(details: string) {
  try {
    const value = JSON.parse(details) as unknown;
    return value && typeof value === 'object' ? value as Record<string, unknown> : { note: String(value) };
  } catch {
    return details ? { note: details } : {};
  }
}

/** The billing filter. "Paid up" needs a running subscription; a paid plan staff gave away is a choice of its own. */
function billingWhere(status: string | undefined): Prisma.WorkspaceWhereInput {
  const paidPlan = { subscriptionStatus: 'ACTIVE', planTier: { in: PAID_TIERS } };
  if (status === 'ACTIVE') return { ...paidPlan, billingSubscriptionId: { not: null } };
  if (status === 'GIVEN') return { ...paidPlan, billingSubscriptionId: null };
  return status === 'PAST_DUE' || status === 'CANCELLED' ? { subscriptionStatus: status } : {};
}

export function registerAdminConsoleRoutes(app: FastifyInstance, prisma: PrismaClient, deps: {
  logAudit: AuditFn;
  /** Posts one post with the app's usual follow-up (sandbox numbers, audit); used when posting resumes. */
  executePublishPost?: (postId: string, workspaceId: string) => Promise<unknown>;
}) {
  // -----------------------------------------------------------------------------------------------------------
  // Overview: the KPIs and a daily series for the chosen range, with the previous range for comparison.
  app.get('/api/v1/admin/console/overview', async (request, reply) => {
    const ctx = await requireSuperAdmin(prisma, request, reply);
    if (!ctx) return;
    const days = rangeDays((request.query as { days?: string }).days);
    const now = new Date();
    const from = new Date(now.getTime() - days * DAY_MS);
    const previousFrom = new Date(from.getTime() - days * DAY_MS);
    const ago = (d: number) => new Date(now.getTime() - d * DAY_MS);

    const [
      workspaces, signupsBefore, signupRows, active24h, active7d, active30d,
      invoicesNow, invoicesBefore, clipsNow, clipsBefore, failedClips, failedPosts, failedVersions,
      newWorkspaces, openTickets, urgentTickets, totalUsers, queue, online,
    ] = await Promise.all([
      prisma.workspace.findMany({ select: { planTier: true, subscriptionStatus: true, billingSubscriptionId: true } }),
      prisma.user.count({ where: { createdAt: { gte: previousFrom, lt: from } } }),
      prisma.user.findMany({ where: { createdAt: { gte: from } }, select: { createdAt: true }, take: 50_000 }),
      prisma.session.findMany({ where: { createdAt: { gte: ago(1) } }, distinct: ['userId'], select: { userId: true } }),
      prisma.session.findMany({ where: { createdAt: { gte: ago(7) } }, distinct: ['userId'], select: { userId: true } }),
      prisma.session.findMany({ where: { createdAt: { gte: ago(30) } }, distinct: ['userId'], select: { userId: true } }),
      prisma.subscriptionInvoice.findMany({ where: { createdAt: { gte: from } }, select: { status: true, amountCents: true, currency: true, createdAt: true }, take: 50_000 }),
      prisma.subscriptionInvoice.findMany({ where: { createdAt: { gte: previousFrom, lt: from } }, select: { status: true, amountCents: true, currency: true }, take: 50_000 }),
      prisma.clipJob.findMany({ where: { executionStatus: 'COMPLETED', completedAt: { gte: from } }, select: { completedAt: true }, take: 100_000 }),
      prisma.clipJob.count({ where: { executionStatus: 'COMPLETED', completedAt: { gte: previousFrom, lt: from } } }),
      prisma.clipJob.findMany({ where: { executionStatus: { in: ['FAILED', 'TIMED_OUT'] }, updatedAt: { gte: from } }, select: { updatedAt: true }, take: 50_000 }),
      prisma.publishPost.count({ where: { status: 'FAILED', updatedAt: { gte: from } } }),
      prisma.clipVersion.count({ where: { renderStatus: 'FAILED', updatedAt: { gte: from } } }),
      prisma.workspace.count({ where: { createdAt: { gte: from } } }),
      prisma.supportTicket.count({ where: { status: { not: 'RESOLVED' } } }),
      prisma.supportTicket.count({ where: { status: { not: 'RESOLVED' }, priority: 'HIGH' } }),
      prisma.user.count(),
      queueMetrics(prisma, now),
      onlineNow(prisma, now),
    ]);

    const series = emptySeries(from, now, () => ({ signups: 0, revenueCents: 0, clips: 0, failed: 0 }));
    const byDay = new Map(series.map((point) => [point.date, point]));
    for (const row of signupRows) { const p = byDay.get(dayKey(row.createdAt)); if (p) p.signups += 1; }
    for (const row of invoicesNow) {
      const p = byDay.get(dayKey(row.createdAt));
      if (p && row.currency === 'USD') p.revenueCents += row.status === 'PAID' ? row.amountCents : row.status === 'REFUNDED' ? -row.amountCents : 0;
    }
    for (const row of clipsNow) { const p = row.completedAt ? byDay.get(dayKey(row.completedAt)) : undefined; if (p) p.clips += 1; }
    for (const row of failedClips) { const p = byDay.get(dayKey(row.updatedAt)); if (p) p.failed += 1; }

    const waiting = queue.waiting.analysis.count + queue.waiting.render.count + queue.waiting.versions.count + queue.waiting.scheduledPosts.count;
    return {
      success: true,
      data: {
        range: { days, from: from.toISOString(), to: now.toISOString() },
        revenue: {
          mrrUsd: recurringUsd(workspaces),
          payingWorkspaces: workspaces.filter(isPaying).length,
          pastDueWorkspaces: workspaces.filter((w) => w.subscriptionStatus === 'PAST_DUE').length,
          collected: netByCurrency(invoicesNow),
          collectedBefore: netByCurrency(invoicesBefore),
          failedPayments: invoicesNow.filter((inv) => inv.status === 'FAILED').length,
          paymentsConfigured: isCreemConfigured(),
        },
        signups: { current: signupRows.length, previous: signupsBefore, totalUsers },
        /** Signed-in people seen in the last five minutes. */
        online,
        activeUsers: { last24h: active24h.length, last7d: active7d.length, last30d: active30d.length },
        workspaces: { total: workspaces.length, newInRange: newWorkspaces },
        clips: { rendered: clipsNow.length, renderedBefore: clipsBefore },
        failures: { clips: failedClips.length, posts: failedPosts, versions: failedVersions },
        queue: {
          waiting, oldestWaitSec: queue.oldestWaitSec, workers: queue.workers.replicas,
          running: queue.running.analysis + queue.running.render + queue.running.versions, advice: queue.advice,
        },
        support: { open: openTickets, urgent: urgentTickets },
        series,
      },
    };
  });

  // -----------------------------------------------------------------------------------------------------------
  // Globe: activity per country and a feed of recent events. No names, emails or addresses.
  app.get('/api/v1/admin/console/globe', async (request, reply) => {
    const ctx = await requireSuperAdmin(prisma, request, reply);
    if (!ctx) return;
    const requested = Number((request.query as { hours?: string }).hours);
    const hours = [24, 168, 720].includes(requested) ? requested : 168;
    const since = new Date(Date.now() - hours * 3_600_000);
    const [signups, signIns, payments] = await Promise.all([
      prisma.user.findMany({ where: { createdAt: { gte: since } }, select: { id: true, signupCountry: true, createdAt: true }, orderBy: { createdAt: 'desc' }, take: 20_000 }),
      prisma.session.findMany({ where: { createdAt: { gte: since } }, select: { id: true, userId: true, country: true, createdAt: true }, orderBy: { createdAt: 'asc' }, take: 20_000 }),
      prisma.subscriptionInvoice.findMany({
        where: { createdAt: { gte: since }, status: { in: ['PAID', 'FAILED', 'REFUNDED'] } },
        select: {
          id: true, status: true, amountCents: true, currency: true, planTier: true, country: true, createdAt: true,
          workspace: { select: { members: { where: { role: 'OWNER' }, take: 1, select: { user: { select: { signupCountry: true } } } } } },
        },
        orderBy: { createdAt: 'desc' },
        take: 20_000,
      }),
    ]);

    type CountryRow = { code: string; signups: number; signIns: number; payments: number; revenueCents: number };
    type FeedItem = { id: string; kind: 'payment' | 'payment_failed' | 'refund' | 'signup' | 'signin'; country: string | null; at: string; amountCents?: number; currency?: string; plan?: string };
    const countries = new Map<string, CountryRow>();
    const bucket = (code: string) => {
      let row = countries.get(code);
      if (!row) { row = { code, signups: 0, signIns: 0, payments: 0, revenueCents: 0 }; countries.set(code, row); }
      return row;
    };
    const feed: FeedItem[] = [];
    const events: GlobeEvent[] = [];
    let located = 0;
    let total = 0;

    for (const user of signups) {
      total += 1;
      if (user.signupCountry) { located += 1; bucket(user.signupCountry).signups += 1; }
      feed.push({ id: `u_${user.id}`, kind: 'signup', country: user.signupCountry, at: user.createdAt.toISOString() });
      events.push({ at: user.createdAt, kind: 'signup' });
    }
    // Signing up opens a session too; that first session counts as the sign-up only.
    const newUsers = new Set(signups.map((u) => u.id));
    const firstSessionSeen = new Set<string>();
    for (const session of signIns) {
      if (newUsers.has(session.userId) && !firstSessionSeen.has(session.userId)) { firstSessionSeen.add(session.userId); continue; }
      total += 1;
      if (session.country) { located += 1; bucket(session.country).signIns += 1; }
      feed.push({ id: `s_${session.id}`, kind: 'signin', country: session.country, at: session.createdAt.toISOString() });
      events.push({ at: session.createdAt, kind: 'signin' });
    }
    for (const inv of payments) {
      total += 1;
      const country = inv.country ?? inv.workspace.members[0]?.user.signupCountry ?? null;
      const kind = inv.status === 'PAID' ? 'payment' : inv.status === 'FAILED' ? 'payment_failed' : 'refund';
      if (country) {
        located += 1;
        const row = bucket(country);
        if (kind === 'payment') { row.payments += 1; if (inv.currency === 'USD') row.revenueCents += inv.amountCents; }
        if (kind === 'refund' && inv.currency === 'USD') row.revenueCents -= inv.amountCents;
      }
      feed.push({ id: `p_${inv.id}`, kind, country, at: inv.createdAt.toISOString(), amountCents: inv.amountCents, currency: inv.currency, plan: inv.planTier });
      events.push({ at: inv.createdAt, kind, amountCents: inv.amountCents, currency: inv.currency });
    }
    feed.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
    const weight = (row: CountryRow) => row.payments + row.signups + row.signIns;

    return {
      success: true,
      data: {
        hours,
        countries: [...countries.values()].sort((a, b) => weight(b) - weight(a)),
        recent: feed.slice(0, 40),
        coverage: { events: total, located },
        // Every event in the period, located or not, per UTC hour (24 hours) or day.
        timeline: globeTimeline(events, new Date(), hours),
        sources: geoSourceStatus(),
        paymentsConfigured: isCreemConfigured(),
      },
    };
  });

  // -----------------------------------------------------------------------------------------------------------
  // People: search, filters, pages; a detail view; sign out everywhere.
  app.get('/api/v1/admin/console/users', async (request, reply) => {
    const ctx = await requireSuperAdmin(prisma, request, reply);
    if (!ctx) return;
    const query = request.query as { q?: string; status?: string; role?: string; verified?: string; page?: string; pageSize?: string };
    const q = (query.q ?? '').trim().slice(0, 100);
    const page = clampInt(query.page, 1, 1, 10_000);
    const pageSize = clampInt(query.pageSize, 25, 5, 100);
    const base: Prisma.UserWhereInput = {
      ...(query.status === 'ONLINE' ? { presence: { seenAt: { gte: onlineSince() } } } : {}),
      ...(query.status === 'ACTIVE' || query.status === 'SUSPENDED' ? { status: query.status } : {}),
      ...(query.role === 'SUPER_ADMIN' || query.role === 'USER' ? { systemRole: query.role } : {}),
      ...(query.verified === 'yes' ? { emailVerifiedAt: { not: null } } : query.verified === 'no' ? { emailVerifiedAt: null } : {}),
    };
    const [rows, total] = await withSearch((ci) => {
      const where: Prisma.UserWhereInput = q ? { ...base, OR: [{ email: contains(q.toLowerCase(), ci) }, { name: contains(q, ci) }, { id: q }] } : base;
      return Promise.all([
        prisma.user.findMany({
          where,
          select: {
            id: true, name: true, email: true, systemRole: true, status: true, emailVerifiedAt: true, onboardingCompleted: true,
            totpEnabledAt: true, signupCountry: true, createdAt: true, deletionScheduledAt: true, presence: { select: { seenAt: true } },
            _count: { select: { memberships: true } },
            sessions: { orderBy: { createdAt: 'desc' }, take: 1, select: { createdAt: true, country: true } },
          },
          orderBy: { createdAt: 'desc' },
          skip: (page - 1) * pageSize,
          take: pageSize,
        }),
        prisma.user.count({ where }),
      ]);
    });
    // Figures for everyone, whatever the filters: the page's at-a-glance strip and the sign-ups bars.
    const now = new Date();
    const SIGNUP_DAYS = 30;
    const signupsSince = new Date(Math.floor(now.getTime() / 86_400_000) * 86_400_000 - (SIGNUP_DAYS - 1) * 86_400_000);
    const [everyone, confirmed, twoFactor, suspended, onboarded, recentSignups, online] = await Promise.all([
      prisma.user.count(),
      prisma.user.count({ where: { emailVerifiedAt: { not: null } } }),
      prisma.user.count({ where: { totpEnabledAt: { not: null } } }),
      prisma.user.count({ where: { status: 'SUSPENDED' } }),
      prisma.user.count({ where: { onboardingCompleted: true } }),
      prisma.user.findMany({ where: { createdAt: { gte: signupsSince } }, select: { createdAt: true } }),
      onlineNow(prisma, now),
    ]);
    const summary = {
      online, everyone, confirmed, twoFactor, suspended, onboarded,
      signupsByDay: countPerDay(recentSignups.map((u) => u.createdAt), now, SIGNUP_DAYS),
    };
    return {
      success: true,
      data: {
        total, page, pageSize, summary,
        items: rows.map((u) => ({
          id: u.id, name: u.name, email: u.email, systemRole: u.systemRole, status: u.status,
          emailVerified: Boolean(u.emailVerifiedAt), onboardingCompleted: u.onboardingCompleted, twoFactor: Boolean(u.totpEnabledAt),
          country: u.signupCountry ?? u.sessions[0]?.country ?? null, createdAt: u.createdAt, lastSignInAt: u.sessions[0]?.createdAt ?? null,
          online: Boolean(u.presence && u.presence.seenAt >= onlineSince(now)),
          workspaces: u._count.memberships, deletionScheduledAt: u.deletionScheduledAt,
        })),
      },
    };
  });

  app.get('/api/v1/admin/console/users/:userId', async (request, reply) => {
    const ctx = await requireSuperAdmin(prisma, request, reply);
    if (!ctx) return;
    const { userId } = request.params as { userId: string };
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true, name: true, email: true, systemRole: true, status: true, emailVerifiedAt: true, onboardingCompleted: true,
        totpEnabledAt: true, signupCountry: true, createdAt: true, deletionScheduledAt: true, presence: { select: { seenAt: true } },
        memberships: { select: { role: true, createdAt: true, workspace: { select: { id: true, name: true, planTier: true, subscriptionStatus: true, billingSubscriptionId: true } } } },
        sessions: { where: { expiresAt: { gt: new Date() } }, orderBy: { createdAt: 'desc' }, take: 20, select: { id: true, country: true, userAgent: true, createdAt: true, expiresAt: true } },
        supportTickets: { orderBy: { createdAt: 'desc' }, take: 10, select: { id: true, subject: true, status: true, priority: true, createdAt: true } },
      },
    });
    if (!user) return reply.status(404).send({ success: false, error: 'This person no longer has an account.' });
    const activity = await prisma.auditLog.findMany({ where: { userId }, orderBy: { createdAt: 'desc' }, take: 15, select: { id: true, action: true, entityType: true, createdAt: true } });
    return {
      success: true,
      data: {
        id: user.id, name: user.name, email: user.email, systemRole: user.systemRole, status: user.status,
        emailVerified: Boolean(user.emailVerifiedAt), onboardingCompleted: user.onboardingCompleted, twoFactor: Boolean(user.totpEnabledAt),
        lastSeenAt: user.presence?.seenAt ?? null, online: Boolean(user.presence && user.presence.seenAt >= onlineSince()),
        country: user.signupCountry, createdAt: user.createdAt, deletionScheduledAt: user.deletionScheduledAt,
        workspaces: user.memberships.map(({ workspace: { billingSubscriptionId, ...w }, ...m }) => ({ ...w, given: isGiven({ ...w, billingSubscriptionId }), role: m.role, joinedAt: m.createdAt })),
        sessions: user.sessions.map((s) => ({ id: s.id, country: s.country, device: deviceLabel(s.userAgent), createdAt: s.createdAt, expiresAt: s.expiresAt })),
        tickets: user.supportTickets,
        activity,
      },
    };
  });

  app.post('/api/v1/admin/console/users/:userId/sign-out', async (request, reply) => {
    const ctx = await requireSuperAdmin(prisma, request, reply);
    if (!ctx) return;
    const { userId } = request.params as { userId: string };
    if (userId === ctx.userId) return reply.status(400).send({ success: false, error: 'Use Settings to sign yourself out.' });
    const user = await prisma.user.findUnique({ where: { id: userId }, select: { id: true } });
    if (!user) return reply.status(404).send({ success: false, error: 'This person no longer has an account.' });
    const removed = await prisma.session.deleteMany({ where: { userId } });
    await deps.logAudit('ADMIN_USER_SIGNED_OUT', 'User', userId, { sessions: removed.count }, undefined, ctx.userId);
    return { success: true, data: { sessionsEnded: removed.count } };
  });

  // -----------------------------------------------------------------------------------------------------------
  // Workspaces: search, plan and billing filters, pages; a detail view.
  app.get('/api/v1/admin/console/workspaces', async (request, reply) => {
    const ctx = await requireSuperAdmin(prisma, request, reply);
    if (!ctx) return;
    const query = request.query as { q?: string; plan?: string; status?: string; page?: string; pageSize?: string };
    const q = (query.q ?? '').trim().slice(0, 100);
    const page = clampInt(query.page, 1, 1, 10_000);
    const pageSize = clampInt(query.pageSize, 25, 5, 100);
    const base: Prisma.WorkspaceWhereInput = {
      ...(query.plan && query.plan in SAAS_PLANS ? { planTier: query.plan } : {}),
      AND: [billingWhere(query.status)],
    };
    const [rows, total] = await withSearch((ci) => {
      const where: Prisma.WorkspaceWhereInput = q ? {
        ...base,
        OR: [{ name: contains(q, ci) }, { slug: contains(q.toLowerCase(), ci) }, { id: q },
          { members: { some: { role: 'OWNER', user: { email: contains(q.toLowerCase(), ci) } } } }],
      } : base;
      return Promise.all([
        prisma.workspace.findMany({
          where,
          select: {
            id: true, name: true, slug: true, planTier: true, subscriptionStatus: true, billingSubscriptionId: true, billingProviderMode: true,
            clipsUsedThisPeriod: true, monthlyClipLimit: true, createdAt: true, deletionScheduledAt: true,
            members: { where: { role: 'OWNER' }, take: 1, select: { user: { select: { id: true, name: true, email: true } } } },
            _count: { select: { members: true, creators: true, clips: true } },
          },
          orderBy: { createdAt: 'desc' },
          skip: (page - 1) * pageSize,
          take: pageSize,
        }),
        prisma.workspace.count({ where }),
      ]);
    });
    return {
      success: true,
      data: {
        total, page, pageSize,
        items: rows.map((w) => ({
          id: w.id, name: w.name, slug: w.slug, planTier: w.planTier, subscriptionStatus: w.subscriptionStatus,
          billingProviderMode: w.billingProviderMode, clipsUsed: w.clipsUsedThisPeriod, clipLimit: w.monthlyClipLimit,
          owner: w.members[0]?.user ?? null, members: w._count.members, creators: w._count.creators, clips: w._count.clips,
          mrrUsd: monthlyUsd(w), given: isGiven(w), createdAt: w.createdAt, deletionScheduledAt: w.deletionScheduledAt,
        })),
      },
    };
  });

  app.get('/api/v1/admin/console/workspaces/:workspaceId', async (request, reply) => {
    const ctx = await requireSuperAdmin(prisma, request, reply);
    if (!ctx) return;
    const { workspaceId } = request.params as { workspaceId: string };
    const w = await prisma.workspace.findUnique({
      where: { id: workspaceId },
      select: {
        id: true, name: true, slug: true, planTier: true, subscriptionStatus: true, billingProviderMode: true, billingEventAt: true,
        clipsUsedThisPeriod: true, monthlyClipLimit: true, bonusClips: true, analysisSecondsUsed: true, periodResetAt: true, primaryPlatform: true,
        autoPublishEnabled: true, createdAt: true, deletionScheduledAt: true, billingCustomerId: true, billingSubscriptionId: true,
        members: { select: { role: true, createdAt: true, user: { select: { id: true, name: true, email: true, status: true } } }, orderBy: { createdAt: 'asc' } },
        invoices: { orderBy: { createdAt: 'desc' }, take: 12, select: { id: true, planTier: true, amountCents: true, currency: true, status: true, providerMode: true, createdAt: true } },
        supportTickets: { orderBy: { createdAt: 'desc' }, take: 5, select: { id: true, subject: true, status: true, priority: true, createdAt: true } },
        _count: { select: { creators: true, socialAccounts: true, clips: true, publishPosts: true } },
      },
    });
    if (!w) return reply.status(404).send({ success: false, error: 'This workspace no longer exists.' });
    const [clipStates, postStates, activity] = await Promise.all([
      prisma.clipJob.groupBy({ by: ['executionStatus'], where: { workspaceId }, _count: { _all: true } }),
      prisma.publishPost.groupBy({ by: ['status'], where: { workspaceId }, _count: { _all: true } }),
      prisma.auditLog.findMany({ where: { workspaceId }, orderBy: { createdAt: 'desc' }, take: 15, select: { id: true, action: true, entityType: true, createdAt: true } }),
    ]);
    const { billingCustomerId, billingSubscriptionId, members, invoices, supportTickets, _count, ...rest } = w;
    return {
      success: true,
      data: {
        ...rest,
        hasBillingCustomer: Boolean(billingCustomerId), hasBillingSubscription: Boolean(billingSubscriptionId),
        mrrUsd: monthlyUsd(w), given: isGiven(w),
        members: members.map((m) => ({ ...m.user, role: m.role, joinedAt: m.createdAt })),
        invoices, tickets: supportTickets, counts: _count,
        clipStates: Object.fromEntries(clipStates.map((row) => [row.executionStatus, row._count._all])),
        postStates: Object.fromEntries(postStates.map((row) => [row.status, row._count._all])),
        activity,
      },
    };
  });

  // -----------------------------------------------------------------------------------------------------------
  // Billing: subscriptions (every workspace on a paid plan or with a billing problem) and payments.
  app.get('/api/v1/admin/console/billing', async (request, reply) => {
    const ctx = await requireSuperAdmin(prisma, request, reply);
    if (!ctx) return;
    const query = request.query as { status?: string; plan?: string; paymentStatus?: string; page?: string };
    const page = clampInt(query.page, 1, 1, 10_000);
    const pageSize = 25;
    const subscriptionWhere: Prisma.WorkspaceWhereInput = {
      OR: [{ planTier: { in: PAID_TIERS } }, { subscriptionStatus: { not: 'ACTIVE' } }],
      AND: [billingWhere(query.status)],
      ...(query.plan && query.plan in SAAS_PLANS ? { planTier: query.plan } : {}),
    };
    const paymentWhere: Prisma.SubscriptionInvoiceWhereInput = ['PAID', 'FAILED', 'REFUNDED', 'CANCELLED'].includes(query.paymentStatus ?? '')
      ? { status: query.paymentStatus! } : {};
    const [all, subscriptions, subscriptionTotal, payments, paymentTotal, cancelled30d] = await Promise.all([
      prisma.workspace.findMany({ select: { planTier: true, subscriptionStatus: true, billingSubscriptionId: true } }),
      prisma.workspace.findMany({
        where: subscriptionWhere,
        select: {
          id: true, name: true, planTier: true, subscriptionStatus: true, billingSubscriptionId: true, billingProviderMode: true, billingEventAt: true, createdAt: true,
          members: { where: { role: 'OWNER' }, take: 1, select: { user: { select: { email: true } } } },
          invoices: { where: { status: 'PAID' }, orderBy: { createdAt: 'desc' }, take: 1, select: { createdAt: true, amountCents: true, currency: true } },
        },
        orderBy: [{ subscriptionStatus: 'desc' }, { createdAt: 'desc' }],
        take: 200,
      }),
      prisma.workspace.count({ where: subscriptionWhere }),
      prisma.subscriptionInvoice.findMany({
        where: paymentWhere,
        select: { id: true, planTier: true, amountCents: true, currency: true, status: true, providerMode: true, country: true, createdAt: true, workspace: { select: { id: true, name: true } } },
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      prisma.subscriptionInvoice.count({ where: paymentWhere }),
      prisma.subscriptionInvoice.count({ where: { status: 'CANCELLED', createdAt: { gte: new Date(Date.now() - 30 * DAY_MS) } } }),
    ]);
    const byPlan = PAID_TIERS.map((tier) => {
      const onTier = all.filter((w) => w.planTier === tier);
      return {
        tier, name: SAAS_PLANS[tier].name, priceMonthlyUsd: SAAS_PLANS[tier].priceMonthlyUsd,
        active: onTier.filter(isPaying).length, given: onTier.filter(isGiven).length, mrrUsd: recurringUsd(onTier),
      };
    });
    return {
      success: true,
      data: {
        summary: {
          mrrUsd: recurringUsd(all),
          active: all.filter(isPaying).length,
          given: all.filter(isGiven).length,
          pastDue: all.filter((w) => w.subscriptionStatus === 'PAST_DUE').length,
          cancelledLast30d: cancelled30d,
          byPlan,
          paymentsConfigured: isCreemConfigured(),
        },
        subscriptions: subscriptions.map((w) => ({
          id: w.id, name: w.name, planTier: w.planTier, subscriptionStatus: w.subscriptionStatus, billingProviderMode: w.billingProviderMode,
          ownerEmail: w.members[0]?.user.email ?? null, lastPayment: w.invoices[0] ?? null, billingEventAt: w.billingEventAt, createdAt: w.createdAt,
          mrrUsd: monthlyUsd(w), given: isGiven(w),
        })),
        subscriptionTotal,
        payments: { items: payments, total: paymentTotal, page, pageSize },
      },
    };
  });

  // -----------------------------------------------------------------------------------------------------------
  // Key figures: revenue health, customer activity and service quality (services/saas-kpis.ts).
  app.get('/api/v1/admin/console/kpis', async (request, reply) => {
    const ctx = await requireSuperAdmin(prisma, request, reply);
    if (!ctx) return;
    return { success: true, data: await loadKpis(prisma, rangeDays((request.query as { days?: string }).days)) };
  });

  // -----------------------------------------------------------------------------------------------------------
  // Analytics: daily series and breakdowns for revenue and usage.
  app.get('/api/v1/admin/console/analytics', async (request, reply) => {
    const ctx = await requireSuperAdmin(prisma, request, reply);
    if (!ctx) return;
    const days = rangeDays((request.query as { days?: string }).days, 90);
    const now = new Date();
    const from = new Date(now.getTime() - days * DAY_MS);
    const [users, sessions, invoices, clips, failed, posts, workspaces, funnel, countries] = await Promise.all([
      prisma.user.findMany({ where: { createdAt: { gte: from } }, select: { createdAt: true }, take: 100_000 }),
      prisma.session.findMany({ where: { createdAt: { gte: from } }, select: { createdAt: true, userId: true }, take: 200_000 }),
      prisma.subscriptionInvoice.findMany({ where: { createdAt: { gte: from } }, select: { createdAt: true, status: true, amountCents: true, currency: true, planTier: true }, take: 100_000 }),
      prisma.clipJob.findMany({ where: { executionStatus: 'COMPLETED', completedAt: { gte: from } }, select: { completedAt: true, durationSec: true }, take: 200_000 }),
      prisma.clipJob.findMany({ where: { executionStatus: { in: ['FAILED', 'TIMED_OUT'] }, updatedAt: { gte: from } }, select: { updatedAt: true }, take: 100_000 }),
      prisma.publishPost.findMany({ where: { status: { in: ['PUBLISHED_LIVE', 'PUBLISHED_SANDBOX'] }, publishedAt: { gte: from } }, select: { publishedAt: true }, take: 200_000 }),
      prisma.workspace.findMany({ select: { planTier: true, subscriptionStatus: true, billingSubscriptionId: true, clipsUsedThisPeriod: true, monthlyClipLimit: true } }),
      prisma.conversionEvent.groupBy({ by: ['eventName'], where: { createdAt: { gte: from } }, _count: { _all: true } }),
      prisma.user.groupBy({ by: ['signupCountry'], where: { createdAt: { gte: from }, signupCountry: { not: null } }, _count: { _all: true } }),
    ]);
    const series = emptySeries(from, now, () => ({ signups: 0, activeUsers: 0, revenueCents: 0, clips: 0, failed: 0, posts: 0 }));
    const byDay = new Map(series.map((point) => [point.date, point]));
    const activePerDay = new Map<string, Set<string>>();
    for (const row of users) { const p = byDay.get(dayKey(row.createdAt)); if (p) p.signups += 1; }
    for (const row of sessions) {
      const key = dayKey(row.createdAt);
      const set = activePerDay.get(key) ?? new Set<string>();
      set.add(row.userId);
      activePerDay.set(key, set);
    }
    for (const [key, set] of activePerDay) { const p = byDay.get(key); if (p) p.activeUsers = set.size; }
    for (const row of invoices) {
      const p = byDay.get(dayKey(row.createdAt));
      if (p && row.currency === 'USD') p.revenueCents += row.status === 'PAID' ? row.amountCents : row.status === 'REFUNDED' ? -row.amountCents : 0;
    }
    for (const row of clips) { const p = row.completedAt ? byDay.get(dayKey(row.completedAt)) : undefined; if (p) p.clips += 1; }
    for (const row of failed) { const p = byDay.get(dayKey(row.updatedAt)); if (p) p.failed += 1; }
    for (const row of posts) { const p = row.publishedAt ? byDay.get(dayKey(row.publishedAt)) : undefined; if (p) p.posts += 1; }

    const plans = (Object.keys(SAAS_PLANS) as PlanTier[]).map((tier) => {
      const tierWs = workspaces.filter((w) => w.planTier === tier);
      const used = tierWs.reduce((sum, w) => sum + w.clipsUsedThisPeriod, 0);
      const limit = tierWs.reduce((sum, w) => sum + w.monthlyClipLimit, 0);
      return {
        tier, name: SAAS_PLANS[tier].name, workspaces: tierWs.length, active: tierWs.filter(isPaying).length,
        given: tierWs.filter(isGiven).length, mrrUsd: recurringUsd(tierWs), clipsUsed: used, clipLimit: limit,
        usagePct: limit > 0 ? Math.round((used / limit) * 1000) / 10 : 0,
      };
    });
    const revenueByPlan = new Map<string, number>();
    for (const inv of invoices) if (inv.status === 'PAID' && inv.currency === 'USD') revenueByPlan.set(inv.planTier, (revenueByPlan.get(inv.planTier) ?? 0) + inv.amountCents);
    const clipMinutes = Math.round(clips.reduce((sum, c) => sum + (c.durationSec || 0), 0) / 6) / 10;

    // New-workspace activation: of the workspaces created in the range, how many reached each step of the first-clip
    // path, and how long their first finished clip took (median hours from sign-up). Uploads count like a channel, and a
    // download counts like a post: most people use their clips without approving them.
    const fresh = { createdAt: { gte: from } };
    const [created, withSource, withMoments, withClip, usedClips, firstClips] = await Promise.all([
      prisma.workspace.count({ where: fresh }),
      prisma.workspace.count({ where: { ...fresh, channelVideos: { some: {} } } }),
      prisma.workspace.count({ where: { ...fresh, highlights: { some: {} } } }),
      prisma.workspace.count({ where: { ...fresh, clips: { some: { executionStatus: 'COMPLETED' } } } }),
      Promise.all([
        prisma.conversionEvent.findMany({ where: { eventName: 'CLIP_DOWNLOADED', workspaceId: { not: null }, createdAt: { gte: from } }, distinct: ['workspaceId'], select: { workspaceId: true } }),
        prisma.workspace.findMany({ where: { ...fresh, publishPosts: { some: { status: { in: ['PUBLISHED_LIVE', 'PUBLISHED_SANDBOX'] } } } }, select: { id: true } }),
        prisma.workspace.findMany({ where: fresh, select: { id: true } }),
      ]).then(([downloaded, published, freshIds]) => {
        const used = new Set([...downloaded.map((row) => row.workspaceId), ...published.map((row) => row.id)]);
        return freshIds.filter((row) => used.has(row.id)).length;
      }),
      prisma.workspace.findMany({
        where: { ...fresh, clips: { some: { executionStatus: 'COMPLETED', completedAt: { not: null } } } }, take: 10_000,
        select: { createdAt: true, clips: { where: { executionStatus: 'COMPLETED', completedAt: { not: null } }, orderBy: { completedAt: 'asc' }, take: 1, select: { completedAt: true } } },
      }),
    ]);
    const hoursToFirst = firstClips
      .map((w) => (w.clips[0]?.completedAt ? (w.clips[0].completedAt.getTime() - w.createdAt.getTime()) / 3_600_000 : null))
      .filter((h): h is number => h !== null && h >= 0).sort((x, y) => x - y);
    const activation = {
      steps: [
        { step: 'Signed up', workspaces: created }, { step: 'Added a video or channel', workspaces: withSource },
        { step: 'Moments found', workspaces: withMoments }, { step: 'Clip made', workspaces: withClip },
        { step: 'Downloaded or posted a clip', workspaces: usedClips },
      ],
      medianHoursToFirstClip: hoursToFirst.length ? Math.round(hoursToFirst[Math.floor(hoursToFirst.length / 2)]! * 10) / 10 : null,
    };

    const journey = await journeyReport(prisma, from);

    // Why people cancel: the reasons and notes the cancel route records, at most 10k events, newest first.
    const cancels = groupCancelReasons(await prisma.conversionEvent.findMany({
      where: { eventName: 'SUBSCRIPTION_CANCEL_REQUESTED', createdAt: { gte: from } },
      select: { metadataJson: true, createdAt: true }, orderBy: { createdAt: 'desc' }, take: 10_000,
    }));

    return {
      success: true,
      data: {
        range: { days, from: from.toISOString(), to: now.toISOString() },
        journey,
        series,
        totals: {
          signups: users.length, revenue: netByCurrency(invoices), clips: clips.length, failed: failed.length, posts: posts.length, clipMinutes,
          activeUsers: new Set(sessions.map((s) => s.userId)).size,
        },
        plans,
        revenueByPlan: [...revenueByPlan.entries()].map(([tier, cents]) => ({ tier, cents })).sort((a, b) => b.cents - a.cents),
        activation,
        funnel: funnel.map((row) => ({ eventName: row.eventName, count: row._count._all })).sort((a, b) => b.count - a.count),
        signupCountries: countries.map((row) => ({ code: row.signupCountry ?? '', count: row._count._all })).sort((a, b) => b.count - a.count).slice(0, 12),
        cancelReasons: cancels.reasons,
        cancelNotes: cancels.notes,
      },
    };
  });

  // -----------------------------------------------------------------------------------------------------------
  // Audit log: every recorded action, newest first, with filters and a cursor.
  app.get('/api/v1/admin/console/audit', async (request, reply) => {
    const ctx = await requireSuperAdmin(prisma, request, reply);
    if (!ctx) return;
    const query = request.query as { q?: string; action?: string; entityType?: string; actor?: string; cursor?: string; take?: string; days?: string };
    const take = clampInt(query.take, 50, 10, 200);
    const q = (query.q ?? '').trim().slice(0, 100);
    const days = Number(query.days);
    const base: Prisma.AuditLogWhereInput = {
      ...(query.action ? { action: query.action } : query.actor === 'admin' ? { action: { startsWith: 'ADMIN_' } } : {}),
      ...(query.entityType ? { entityType: query.entityType } : {}),
      ...([1, 7, 30, 90].includes(days) ? { createdAt: { gte: new Date(Date.now() - days * DAY_MS) } } : {}),
    };
    const [rows, actions, entityTypes] = await Promise.all([
      withSearch((ci) => prisma.auditLog.findMany({
        where: q ? { ...base, OR: [{ entityId: q }, { userId: q }, { workspaceId: q }, { details: contains(q, ci) }, { action: contains(q.toUpperCase(), ci) }] } : base,
        include: { workspace: { select: { id: true, name: true } } },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: take + 1,
        ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
      })),
      prisma.auditLog.groupBy({ by: ['action'], _count: { _all: true }, orderBy: { action: 'asc' } }),
      prisma.auditLog.groupBy({ by: ['entityType'], _count: { _all: true }, orderBy: { entityType: 'asc' } }),
    ]);
    const page = rows.slice(0, take);
    const actorIds = [...new Set(page.map((row) => row.userId).filter((id): id is string => Boolean(id)))];
    const actors = actorIds.length
      ? await prisma.user.findMany({ where: { id: { in: actorIds } }, select: { id: true, name: true, email: true, systemRole: true } })
      : [];
    const actorById = new Map(actors.map((a) => [a.id, a]));
    return {
      success: true,
      data: {
        items: page.map((row) => ({
          id: row.id, action: row.action, entityType: row.entityType, entityId: row.entityId, details: parseDetails(row.details),
          workspace: row.workspace,
          actor: row.userId ? actorById.get(row.userId) ?? { id: row.userId, name: 'Deleted account', email: null, systemRole: 'USER' } : null,
          createdAt: row.createdAt,
        })),
        nextCursor: rows.length > take ? page.at(-1)!.id : null,
        actions: actions.map((row) => ({ action: row.action, count: row._count._all })),
        entityTypes: entityTypes.map((row) => ({ entityType: row.entityType, count: row._count._all })),
      },
    };
  });

  // -----------------------------------------------------------------------------------------------------------
  // Posting pause: one switch that holds every post on every platform (for a deploy or an incident).
  async function pauseReport(now = new Date()) {
    const [state, scheduled, automatic, uploading, platformScheduled, instagramWaiting] = await Promise.all([
      postingPauseState(prisma),
      // Held now: posts that go out when posting resumes.
      prisma.publishPost.count({ where: { status: 'SCHEDULED', externalPostId: null, scheduledFor: { lte: now } } }),
      prisma.publishPost.count({ where: { status: 'AWAITING_APPROVAL', externalPostId: null, errorMessage: PAUSED_MESSAGE } }),
      // Uploads that passed the check before the pause: they finish.
      prisma.publishPost.count({ where: { status: 'PUBLISHING' } }),
      // Already uploaded with a future time: the platform publishes these itself, a pause cannot hold them.
      prisma.publishPost.count({ where: { status: 'SUBMITTED', scheduledFor: { gt: now }, platform: { not: 'INSTAGRAM_REELS' } } }),
      // Uploaded to Instagram, waiting for the step that makes them live; Instagram drops them after about a day.
      prisma.publishPost.count({ where: { status: 'SUBMITTED', platform: 'INSTAGRAM_REELS' } }),
    ]);
    return { ...state, waiting: scheduled + automatic, uploading, platformScheduled, instagramWaiting };
  }

  app.get('/api/v1/admin/posting-pause', async (request, reply) => {
    const ctx = await requireSuperAdmin(prisma, request, reply);
    if (!ctx) return;
    return { success: true, data: await pauseReport() };
  });

  app.put('/api/v1/admin/posting-pause', async (request, reply) => {
    const ctx = await requireSuperAdmin(prisma, request, reply);
    if (!ctx) return;
    const body = (request.body ?? {}) as { paused?: unknown; reason?: unknown };
    if (typeof body.paused !== 'boolean') return reply.status(400).send({ success: false, error: 'Choose pause or resume.' });
    const reason = typeof body.reason === 'string' && body.reason.trim() ? body.reason.trim().slice(0, 200) : null;
    const before = await postingPauseState(prisma);
    await setPostingPause(prisma, body.paused, reason, ctx.userId);
    if (before.paused !== body.paused) {
      await deps.logAudit(body.paused ? 'ADMIN_POSTING_PAUSED' : 'ADMIN_POSTING_RESUMED', 'PostingPause', 'global', { reason }, undefined, ctx.userId);
      // Automatic posts held without a schedule go through the usual checks again, in the background: real uploads
      // can take minutes each. Scheduled posts need nothing; the worker picks them up.
      const send = deps.executePublishPost;
      if (!body.paused && send) {
        void releaseHeldPosts(prisma, send).catch((error: unknown) => {
          request.log.error({ error: error instanceof Error ? error.message : 'unknown' }, 'Releasing held posts failed');
        });
      }
    }
    return { success: true, data: await pauseReport() };
  });

  // -----------------------------------------------------------------------------------------------------------
  // System health: database, workers, queue, failures in the last day, connected services, location sources.
  app.get('/api/v1/admin/console/health', async (request, reply) => {
    const ctx = await requireSuperAdmin(prisma, request, reply);
    if (!ctx) return;
    const now = new Date();
    const dayAgo = new Date(now.getTime() - DAY_MS);
    const weekAgo = new Date(now.getTime() - 7 * DAY_MS);
    const started = performance.now();
    let databaseOk = true;
    try { await prisma.workerHeartbeat.findFirst({ select: { id: true } }); } catch { databaseOk = false; }
    const databaseMs = Math.round((performance.now() - started) * 10) / 10;
    const [heartbeats, queue, failedClips, failedPosts, failedVersions, doneClips, signIns, locatedSignIns, makingPaused, online] = await Promise.all([
      prisma.workerHeartbeat.findMany({ orderBy: { seenAt: 'desc' }, take: 50, select: { id: true, seenAt: true, activeTasks: true } }),
      queueMetrics(prisma, now),
      prisma.clipJob.count({ where: { executionStatus: { in: ['FAILED', 'TIMED_OUT'] }, updatedAt: { gte: dayAgo } } }),
      prisma.publishPost.count({ where: { status: 'FAILED', updatedAt: { gte: dayAgo } } }),
      prisma.clipVersion.count({ where: { renderStatus: 'FAILED', updatedAt: { gte: dayAgo } } }),
      prisma.clipJob.count({ where: { executionStatus: 'COMPLETED', completedAt: { gte: dayAgo } } }),
      prisma.session.count({ where: { createdAt: { gte: weekAgo } } }),
      prisma.session.count({ where: { createdAt: { gte: weekAgo }, country: { not: null } } }),
      clipMakingPaused(prisma),
      onlineNow(prisma, now),
    ]);
    const workers = heartbeats.map((w) => ({ id: w.id, seenAt: w.seenAt, activeTasks: w.activeTasks, online: now.getTime() - w.seenAt.getTime() < 5 * 60_000 }));
    const finished = doneClips + failedClips;
    return {
      success: true,
      data: {
        at: now.toISOString(),
        uptimeSec: Math.round(process.uptime()),
        online,
        database: { ok: databaseOk, latencyMs: databaseMs },
        workers: { online: workers.filter((w) => w.online).length, list: workers },
        queue: { waiting: queue.waiting, paying: queue.paying, running: queue.running, oldestWaitSec: queue.oldestWaitSec, advice: queue.advice, lastHour: queue.lastHour, stages: queue.stages },
        // This API process only (each instance counts its own requests), since it last started.
        http: { instance: hostname(), sinceSec: routeStatsSinceSec(), routes: routeSummary().slice(0, 25) },
        lastDay: {
          failedClips, failedPosts, failedVersions, completedClips: doneClips,
          failureRatePct: finished ? Math.round((failedClips / finished) * 1000) / 10 : 0,
        },
        services: { payments: isCreemConfigured(), email: isLiveEmailConfigured(), storage: Boolean(getS3StorageConfig()) },
        disk: await diskSpace().then((disk) => disk && { freeBytes: disk.free, totalBytes: disk.total, minFreeBytes: minFreeDiskBytes() }),
        // Whether countries really arrive: a source can be switched on and still name none.
        location: { ...geoSourceStatus(), signIns7d: signIns, located7d: locatedSignIns },
        clipMakingPaused: makingPaused,
      },
    };
  });
}

/** Rows for computeJourney (services/journey-funnel.ts): waitlist entries and accounts created since `from`. */
export async function journeyReport(prisma: PrismaClient, from: Date) {
  const siteWhere = { eventName: { in: [...SITE_STEPS] }, createdAt: { gte: from } };
  const [siteCounts, firstStep, entries, users] = await Promise.all([
    prisma.conversionEvent.groupBy({ by: ['eventName'], where: siteWhere, _count: { _all: true } }),
    prisma.conversionEvent.findFirst({ where: siteWhere, orderBy: { createdAt: 'asc' }, select: { createdAt: true } }),
    prisma.waitlistEntry.findMany({ where: { createdAt: { gte: from } }, select: { email: true, source: true, createdAt: true, confirmedAt: true, approvedAt: true }, take: 100_000 }),
    prisma.user.findMany({
      where: { createdAt: { gte: from } }, take: 100_000,
      select: { email: true, createdAt: true, signupSource: true, memberships: { where: { role: 'OWNER' }, take: 1, select: { workspaceId: true } } },
    }),
  ]);
  // IN lists in chunks: Postgres takes at most 32,767 bound values in one query.
  async function inChunks<T>(values: string[], query: (chunk: string[]) => Promise<T[]>) {
    const out: T[] = [];
    for (let i = 0; i < values.length; i += 5000) out.push(...await query(values.slice(i, i + 5000)));
    return out;
  }
  const registered = await inChunks(entries.map((e) => e.email.toLowerCase()), (chunk) =>
    prisma.user.findMany({ where: { email: { in: chunk } }, select: { email: true } }));
  const workspaceIds = users.flatMap((u) => u.memberships.map((m) => m.workspaceId));
  const events = await inChunks(workspaceIds, (chunk) => prisma.conversionEvent.findMany({
    where: { workspaceId: { in: chunk }, eventName: { in: ['CLIP_PREVIEW_PLAYED', 'MONITORING_ENABLED', 'LIMIT_REACHED', 'CHECKOUT_STARTED', 'SUBSCRIPTION_ACTIVATED'] } },
    select: { workspaceId: true, eventName: true, createdAt: true },
  }));
  const paying = await inChunks(workspaceIds, (chunk) => prisma.workspace.findMany({
    where: { id: { in: chunk }, planTier: { not: 'FREE' }, billingSubscriptionId: { not: null } }, select: { id: true },
  }));
  const of = (name: string) => events.filter((e) => e.eventName === name && e.workspaceId).map((e) => ({ workspaceId: e.workspaceId!, at: e.createdAt }));
  const site = siteJourney(
    Object.fromEntries(siteCounts.map((row) => [row.eventName, row._count._all])) as Partial<Record<SiteStep, number>>,
    firstStep?.createdAt ?? null,
    firstStep ? users.filter((u) => u.createdAt >= firstStep.createdAt).length : 0,
  );
  const report = computeJourney({
    entries,
    registeredEmails: new Set(registered.map((u) => u.email.toLowerCase())),
    users: users.map((u) => ({ email: u.email, createdAt: u.createdAt, source: u.signupSource, workspaceId: u.memberships[0]?.workspaceId ?? null })),
    plays: of('CLIP_PREVIEW_PLAYED'),
    monitoring: of('MONITORING_ENABLED'),
    limits: of('LIMIT_REACHED'),
    checkouts: of('CHECKOUT_STARTED'),
    paidWorkspaceIds: new Set([...paying.map((w) => w.id), ...of('SUBSCRIPTION_ACTIVATED').map((e) => e.workspaceId)]),
  });
  return { site, ...report };
}
