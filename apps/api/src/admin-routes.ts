import type { FastifyInstance } from 'fastify';
import { ensureCurrentBillingPeriod, watchFromNow, watchingAllowed } from './billing-period.js';
import type { PrismaClient } from '@prisma/client';
import {
  AdminOverridePlanSchema,
  AdminUpdateTicketSchema,
  SAAS_PLANS,
} from '@clip-network/shared';
import { requireSuperAdmin } from './auth.js';
import { retentionReport } from './services/retention-metrics.js';
import { resumePlanHolds } from './engines/distribution/pipeline.js';
import { JOB_ACTIONS, JOB_KINDS, JOB_STATES, listJobs, runJobAction, type JobAction, type JobKind, type JobState } from './services/admin-jobs.js';
import { queueMetrics } from './services/queue-metrics.js';
import { summarizeAnalysisCosts } from './engines/discovery/cascade.js';
import { evaluatePolicies } from './services/policy-eval.js';
import { postingPaused } from './services/posting-pause.js';
import { countPerDay } from './admin-globe.js';
import { clampInt } from './admin-console-routes.js';

const AUDIT_OF: Record<JobAction, string> = { retry: 'ADMIN_JOB_RETRIED', cancel: 'ADMIN_JOB_CANCELLED', next: 'ADMIN_JOB_MOVED_UP' };

export function registerSuperAdminControlCenterRoutes(
  app: FastifyInstance,
  prisma: PrismaClient,
  deps: {
    logAudit: (
      action: string,
      entityType: string,
      entityId: string,
      details: unknown,
      workspaceId?: string,
      userId?: string,
    ) => Promise<void>;
    executePublishPost: (postId: string, workspaceId: string, userId?: string) => Promise<unknown>;
  },
) {
  // Retention around the next stream, by onboarding variant (see services/retention-metrics.ts).
  app.get('/api/v1/admin/retention', async (request, reply) => {
    const ctx = await requireSuperAdmin(prisma, request, reply);
    if (!ctx) return;
    const days = Math.min(365, Math.max(7, Number((request.query as { days?: string }).days) || 90));
    return { success: true, data: { days, variants: await retentionReport(prisma, days) } };
  });

  // 1. Workspaces to watch: overdue, cancelled, or near the month's clip limit. The most pressing first.
  app.get('/api/v1/admin/watchlist', async (request, reply) => {
    const ctx = await requireSuperAdmin(prisma, request, reply);
    if (!ctx) return;
    const monthStart = new Date();
    monthStart.setUTCDate(1);
    monthStart.setUTCHours(0, 0, 0, 0);
    const workspaces = await prisma.workspace.findMany({
      where: { deletionScheduledAt: null },
      select: {
        id: true, name: true, planTier: true, subscriptionStatus: true, clipsUsedThisPeriod: true, monthlyClipLimit: true, periodResetAt: true,
        members: { where: { role: 'OWNER' }, take: 1, select: { user: { select: { email: true } } } },
      },
      orderBy: { createdAt: 'desc' },
    });
    const PRESSING = { PAST_DUE: 0, QUOTA_PRESSURE: 1, CANCELLED: 2 } as const;
    const watchlist = workspaces.flatMap((w) => {
      // The count is reset when the workspace is next used, so one from an earlier month says nothing about this one.
      const used = w.periodResetAt < monthStart ? 0 : w.clipsUsedThisPeriod;
      const quotaPct = Math.round((used / Math.max(1, w.monthlyClipLimit)) * 100);
      const signal = w.subscriptionStatus === 'PAST_DUE' ? 'PAST_DUE' as const
        : quotaPct >= 80 ? 'QUOTA_PRESSURE' as const
          : w.subscriptionStatus === 'CANCELLED' ? 'CANCELLED' as const : null;
      return signal ? [{ workspaceId: w.id, workspaceName: w.name, ownerEmail: w.members[0]?.user.email ?? null, planTier: w.planTier, quotaPct, signal }] : [];
    }).sort((a, b) => PRESSING[a.signal] - PRESSING[b.signal] || b.quotaPct - a.quotaPct);
    return { success: true, data: { total: watchlist.length, watchlist: watchlist.slice(0, 20) } };
  });

  // 2. Change a workspace's plan by hand.
  app.patch('/api/v1/admin/workspaces/:workspaceId/plan', async (request, reply) => {
    const ctx = await requireSuperAdmin(prisma, request, reply);
    if (!ctx) return;
    const { workspaceId } = request.params as { workspaceId: string };
    const parsed = AdminOverridePlanSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ success: false, error: parsed.error.flatten() });
    }
    const planDef = SAAS_PLANS[parsed.data.planTier];
    // First start the current month, so extra clips from an earlier one are not carried into the new limit.
    const current = await ensureCurrentBillingPeriod(prisma, workspaceId);
    if (!current) return reply.status(404).send({ success: false, error: 'This workspace no longer exists.' });
    const wasWatching = await watchingAllowed(prisma, workspaceId);
    const updated = await prisma.workspace.update({
      where: { id: workspaceId },
      data: {
        planTier: planDef.id,
        monthlyClipLimit: planDef.monthlyClipLimit + current.bonusClips,
        subscriptionStatus: parsed.data.subscriptionStatus,
      },
    });
    if (planDef.watching && !wasWatching) await watchFromNow(prisma, workspaceId);
    await deps.logAudit(
      'ADMIN_WORKSPACE_PLAN_OVERRIDDEN',
      'Workspace',
      workspaceId,
      { planTier: planDef.id, subscriptionStatus: parsed.data.subscriptionStatus },
      workspaceId,
      ctx.userId,
    );
    // Recordings held back by the old plan's limits continue straight away.
    const resumed = await resumePlanHolds(prisma, workspaceId);
    return { success: true, data: { ...updated, resumedRecordings: resumed } };
  });

  // 3. Job dashboard: every piece of background work (analyses, renders, new versions, posts) in one list,
  // with retry and cancel that follow the app's own rules. Filters: ?kind=, ?state=, ?workspaceId=, ?q=, ?days=, ?page=.
  app.get('/api/v1/admin/jobs', async (request, reply) => {
    const ctx = await requireSuperAdmin(prisma, request, reply);
    if (!ctx) return;
    const query = request.query as { kind?: string; state?: string; workspaceId?: string; q?: string; days?: string; page?: string };
    const { kind, state } = query;
    if (kind && !(JOB_KINDS as readonly string[]).includes(kind)) return reply.status(400).send({ success: false, error: 'Choose a job type from the list.' });
    if (state && !(JOB_STATES as readonly string[]).includes(state)) return reply.status(400).send({ success: false, error: 'Choose a state from the list.' });
    const days = clampInt(query.days, 0, 0, 365);
    return { success: true, data: await listJobs(prisma, {
      kind: kind ? kind as JobKind : undefined, state: state ? state as JobState : undefined, workspaceId: query.workspaceId || undefined,
      q: query.q, days: days || undefined, page: clampInt(query.page, 1, 1, 10_000),
    }) };
  });

  // Queue health: depth and oldest wait per kind, running jobs, worker replicas, last-hour durations, advice.
  app.get('/api/v1/admin/queue', async (request, reply) => {
    const ctx = await requireSuperAdmin(prisma, request, reply);
    if (!ctx) return;
    return { success: true, data: await queueMetrics(prisma) };
  });

  // Analysis cost and speed over the last 30 days (docs/HIGHLIGHT_DISCOVERY_PLAN.md, D8): recording hours,
  // wall time per recording hour, model tokens and the discovery cascade's dollars where prices are configured.
  app.get('/api/v1/admin/analysis-costs', async (request, reply) => {
    const ctx = await requireSuperAdmin(prisma, request, reply);
    if (!ctx) return;
    const since = new Date(Date.now() - 30 * 86_400_000);
    const rows = await prisma.channelVideo.findMany({
      where: { analysisFinishedAt: { gte: since } }, select: { analysisCostJson: true }, take: 10_000,
    });
    const summary = summarizeAnalysisCosts(rows.map((r) => r.analysisCostJson));
    return { success: true, data: { since: since.toISOString(), ...summary } };
  });

  // Offline policy evaluation: the live ranking against no-exploration and rules-only, on logged decisions
  // and their measured outcomes (?stage=CHOOSE|PUBLISH, ?days=90, optional ?workspaceId=).
  app.get('/api/v1/admin/policy-eval', async (request, reply) => {
    const ctx = await requireSuperAdmin(prisma, request, reply);
    if (!ctx) return;
    const query = request.query as { stage?: string; days?: string; workspaceId?: string };
    const stage = query.stage === 'PUBLISH' ? 'PUBLISH' : 'CHOOSE';
    const days = Math.min(365, Math.max(1, Number(query.days) || 90));
    const since = new Date(Date.now() - days * 86_400_000);
    const data = await evaluatePolicies(prisma, { stage, since, ...(query.workspaceId ? { workspaceId: query.workspaceId } : {}) });
    return { success: true, data: { stage, since: since.toISOString(), ...data } };
  });

  // Learned ranking weights in shadow mode: how each scope's fit compares with the rules on held-out outcomes.
  app.get('/api/v1/admin/ranking-weights', async (request, reply) => {
    const ctx = await requireSuperAdmin(prisma, request, reply);
    if (!ctx) return;
    const rows = await prisma.rankingWeights.findMany({ orderBy: [{ scope: 'asc' }, { n: 'desc' }], take: 500 });
    return {
      success: true,
      data: rows.map((row) => ({
        scope: row.scope, scopeId: row.scopeId, platform: row.platform, workspaceId: row.workspaceId, n: row.n, k: row.k, z: row.z,
        passStreak: row.passStreak, holdout: JSON.parse(row.holdoutJson) as unknown, weights: JSON.parse(row.weightsJson) as unknown,
        policyVersion: row.policyVersion, fittedAt: row.fittedAt,
      })),
    };
  });

  app.post('/api/v1/admin/jobs/:kind/:id/:action', async (request, reply) => {
    const ctx = await requireSuperAdmin(prisma, request, reply);
    if (!ctx) return;
    const { kind, id, action } = request.params as { kind: string; id: string; action: string };
    if (!(JOB_KINDS as readonly string[]).includes(kind) || !(JOB_ACTIONS as readonly string[]).includes(action)) {
      return reply.status(404).send({ success: false, error: 'That job action does not exist.' });
    }
    const result = await runJobAction(prisma, kind as JobKind, id, action as JobAction, { executePublishPost: deps.executePublishPost, adminUserId: ctx.userId });
    if (!result.ok) return reply.status(result.status).send({ success: false, error: result.error });
    await deps.logAudit(AUDIT_OF[action as JobAction], kind, id, { detail: result.detail }, result.workspaceId, ctx.userId);
    return { success: true, data: { detail: result.detail } };
  });

  app.post('/api/v1/admin/publish-posts/:postId/retry', async (request, reply) => {
    const ctx = await requireSuperAdmin(prisma, request, reply);
    if (!ctx) return;
    const { postId } = request.params as { postId: string };
    const post = await prisma.publishPost.findUnique({ where: { id: postId } });
    if (!post) return reply.status(404).send({ success: false, error: 'Publish post not found' });
    if (await postingPaused(prisma)) return reply.status(409).send({ success: false, error: 'Posting is paused. Resume it on System health first.' });
    const result = await deps.executePublishPost(post.id, post.workspaceId, ctx.userId);
    return { success: true, data: result };
  });

  // 4. Security & Audit Center (AuditLogs, Active Sessions + Revoke, API Keys)
  app.get('/api/v1/admin/security', async (request, reply) => {
    const ctx = await requireSuperAdmin(prisma, request, reply);
    if (!ctx) return;
    const now = new Date();
    const [auditLogs, sessions, apiKeys] = await Promise.all([
      prisma.auditLog.findMany({
        include: { workspace: { select: { name: true } } },
        orderBy: { createdAt: 'desc' },
        take: 80,
      }),
      prisma.session.findMany({
        where: { expiresAt: { gt: now } },
        select: {
          id: true,
          ipAddress: true,
          userAgent: true,
          expiresAt: true,
          createdAt: true,
          user: { select: { id: true, email: true, name: true, systemRole: true } },
        },
        orderBy: { createdAt: 'desc' },
        take: 50,
      }),
      prisma.apiKey.findMany({
        select: {
          id: true,
          name: true,
          keyPrefix: true,
          lastUsedAt: true,
          revokedAt: true,
          createdAt: true,
          workspace: { select: { name: true } },
          user: { select: { email: true } },
        },
        orderBy: { createdAt: 'desc' },
        take: 50,
      }),
    ]);
    // True totals for the page's figures and bars; the lists above are capped.
    const ACTIVITY_DAYS = 14;
    const ACTIVITY_CAP = 50_000;
    const activitySince = new Date(Math.floor(now.getTime() / 86_400_000) * 86_400_000 - (ACTIVITY_DAYS - 1) * 86_400_000);
    const [signedIn, adminsSignedIn, keysInUse, keysTurnedOff, keysUsedLast30Days, recentActivity] = await Promise.all([
      prisma.session.count({ where: { expiresAt: { gt: now } } }),
      prisma.session.count({ where: { expiresAt: { gt: now }, user: { systemRole: 'SUPER_ADMIN' } } }),
      prisma.apiKey.count({ where: { revokedAt: null } }),
      prisma.apiKey.count({ where: { revokedAt: { not: null } } }),
      prisma.apiKey.count({ where: { revokedAt: null, lastUsedAt: { gte: new Date(now.getTime() - 30 * 86_400_000) } } }),
      prisma.auditLog.findMany({ where: { createdAt: { gte: activitySince } }, select: { createdAt: true }, take: ACTIVITY_CAP }),
    ]);
    const summary = {
      signedIn,
      adminsSignedIn,
      keysInUse,
      keysTurnedOff,
      keysUsedLast30Days,
      activityByDay: countPerDay(recentActivity.map((r) => r.createdAt), now, ACTIVITY_DAYS),
      activityCapped: recentActivity.length >= ACTIVITY_CAP,
    };
    return { success: true, data: { auditLogs, sessions, apiKeys, summary } };
  });

  app.post('/api/v1/admin/sessions/:sessionId/revoke', async (request, reply) => {
    const ctx = await requireSuperAdmin(prisma, request, reply);
    if (!ctx) return;
    const { sessionId } = request.params as { sessionId: string };
    const deleted = await prisma.session.deleteMany({ where: { id: sessionId } });
    if (deleted.count === 0) {
      return reply.status(404).send({ success: false, error: 'Session not found' });
    }
    await deps.logAudit('ADMIN_SESSION_REVOKED', 'Session', sessionId, {}, undefined, ctx.userId);
    return { success: true };
  });

  // 5. Support Ticket Triage
  app.get('/api/v1/admin/support', async (request, reply) => {
    const ctx = await requireSuperAdmin(prisma, request, reply);
    if (!ctx) return;
    const tickets = await prisma.supportTicket.findMany({
      include: {
        workspace: { select: { name: true, planTier: true } },
        user: { select: { name: true, email: true } },
      },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
    return { success: true, data: tickets };
  });

  app.patch('/api/v1/admin/support/:ticketId', async (request, reply) => {
    const ctx = await requireSuperAdmin(prisma, request, reply);
    if (!ctx) return;
    const { ticketId } = request.params as { ticketId: string };
    const parsed = AdminUpdateTicketSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ success: false, error: parsed.error.flatten() });
    }
    const updated = await prisma.supportTicket.update({
      where: { id: ticketId },
      data: { status: parsed.data.status },
    });
    await deps.logAudit(
      'ADMIN_SUPPORT_TICKET_UPDATED',
      'SupportTicket',
      ticketId,
      { status: parsed.data.status },
      updated.workspaceId,
      ctx.userId,
    );
    return { success: true, data: updated };
  });
}
