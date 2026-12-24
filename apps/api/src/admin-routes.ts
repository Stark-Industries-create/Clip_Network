import type { FastifyInstance } from 'fastify';
import { automationAllowed, watchFromNow } from './billing-period.js';
import type { PrismaClient } from '@prisma/client';
import {
  AdminOverridePlanSchema,
  AdminUpdateTicketSchema,
  SAAS_PLANS,
  type PlanTier,
} from '@clip-network/shared';
import { requireSuperAdmin } from './auth.js';
import { retentionReport } from './services/retention-metrics.js';
import { creemEnvironment, isCreemConfigured } from './integrations/creem.js';
import { isLiveEmailConfigured } from './integrations/email.js';
import { getS3StorageConfig } from './integrations/storage.js';
import { configuredDirectProviders, directPublishingConfigured } from './integrations/direct-social.js';
import { resumePlanHolds } from './engines/distribution/pipeline.js';
import { JOB_KINDS, JOB_STATES, listJobs, runJobAction, type JobKind, type JobState } from './services/admin-jobs.js';
import { queueMetrics } from './services/queue-metrics.js';
import { summarizeAnalysisCosts } from './engines/discovery/cascade.js';
import { evaluatePolicies } from './services/policy-eval.js';
import { postingPaused } from './services/posting-pause.js';
import { countPerDay } from './admin-globe.js';

const ESTIMATED_COGS_PER_CLIP_USD = 0.013;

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

  // 1. Master Platform Overview & BI Snapshot
  app.get('/api/v1/admin/control-center', async (request, reply) => {
    const ctx = await requireSuperAdmin(prisma, request, reply);
    if (!ctx) return;

    const now = new Date();
    const [
      users,
      workspaces,
      activeSessionsCount,
      clips,
      posts,
      invoices,
      tickets,
      monitoredCreators,
      detectedVideosCount,
      latestSnapshots,
      funnelRaw,
    ] = await Promise.all([
      prisma.user.findMany({
        select: { status: true, emailVerifiedAt: true, onboardingCompleted: true },
      }),
      prisma.workspace.findMany({
        include: {
          members: { where: { role: 'OWNER' }, include: { user: { select: { email: true, name: true } } } },
          _count: { select: { clips: true, creators: true, socialAccounts: true, publishPosts: true } },
        },
        orderBy: { createdAt: 'desc' },
      }),
      prisma.session.count({ where: { expiresAt: { gt: now } } }),
      prisma.clipJob.findMany({
        select: {
          executionStatus: true,
          compliancePassed: true,
          approvalStatus: true,
          durationMs: true,
        },
      }),
      prisma.publishPost.findMany({
        select: { status: true, executionMode: true },
      }),
      prisma.subscriptionInvoice.findMany({
        orderBy: { createdAt: 'desc' },
        include: { workspace: { select: { name: true, slug: true } } },
        take: 100,
      }),
      prisma.supportTicket.findMany({
        select: { status: true, priority: true },
      }),
      prisma.creatorAccount.findMany({
        where: { autoMonitorEnabled: true },
        select: { lastPolledAt: true },
      }),
      prisma.channelVideo.count(),
      prisma.postMetricSnapshot.findMany({
        select: { views: true, likes: true, shares: true, sourceMode: true },
      }),
      prisma.conversionEvent.groupBy({
        by: ['eventName'],
        _count: { eventName: true },
      }),
    ]);

    const totalUsers = users.length;
    const activeUsers = users.filter((u) => u.status === 'ACTIVE').length;
    const suspendedUsers = users.filter((u) => u.status === 'SUSPENDED').length;
    const verifiedUsers = users.filter((u) => Boolean(u.emailVerifiedAt)).length;

    const totalWorkspaces = workspaces.length;
    const payingWorkspaces = workspaces.filter(
      (w) => w.planTier !== 'FREE' && w.subscriptionStatus === 'ACTIVE',
    ).length;
    const pastDueWorkspaces = workspaces.filter((w) => w.subscriptionStatus === 'PAST_DUE').length;

    const mrrUsd = workspaces.reduce((sum, w) => {
      if (w.subscriptionStatus !== 'ACTIVE') return sum;
      const plan = SAAS_PLANS[(w.planTier as PlanTier) ?? 'FREE'];
      return sum + (plan?.priceMonthlyUsd ?? 0);
    }, 0);

    const collectedRevenueUsd =
      Math.round(
        invoices
          .filter((inv) => inv.status === 'PAID')
          .reduce((sum, inv) => sum + inv.amountCents, 0),
      ) / 100;

    // Plan Distribution & Unit Economics
    const planEconomics = (Object.keys(SAAS_PLANS) as PlanTier[]).map((tier) => {
      const planDef = SAAS_PLANS[tier];
      const tierWs = workspaces.filter((w) => w.planTier === tier);
      const activeTierWs = tierWs.filter((w) => w.subscriptionStatus === 'ACTIVE');
      const tierMrr = activeTierWs.length * planDef.priceMonthlyUsd;
      const clipsUsed = tierWs.reduce((s, w) => s + w.clipsUsedThisPeriod, 0);
      const estCogsUsd = Math.round(clipsUsed * ESTIMATED_COGS_PER_CLIP_USD * 100) / 100;
      const grossProfitUsd = Math.round((tierMrr - estCogsUsd) * 100) / 100;
      return {
        tier,
        name: planDef.name,
        workspaces: tierWs.length,
        activeWorkspaces: activeTierWs.length,
        mrrUsd: tierMrr,
        clipsUsed,
        estCogsUsd,
        grossProfitUsd,
      };
    });

    // Pipeline Health
    const totalClips = clips.length;
    const completedClips = clips.filter((c) => c.executionStatus === 'COMPLETED').length;
    const failedClips = clips.filter((c) => c.executionStatus === 'FAILED').length;
    const pendingApprovalClips = clips.filter((c) => c.approvalStatus === 'AWAITING_APPROVAL').length;
    const compliancePassRatePct =
      totalClips > 0
        ? Math.round((clips.filter((c) => c.compliancePassed).length / totalClips) * 100)
        : 0;
    const avgClipDurationMs =
      totalClips > 0
        ? Math.round(clips.reduce((s, c) => s + c.durationMs, 0) / totalClips)
        : 0;

    const totalPosts = posts.length;
    const publishedLivePosts = posts.filter((p) => p.status === 'PUBLISHED_LIVE').length;
    const publishedSandboxPosts = posts.filter((p) => p.status === 'PUBLISHED_SANDBOX').length;
    const failedPosts = posts.filter((p) => p.status === 'FAILED').length;
    const blockedPosts = posts.filter((p) => p.status === 'BLOCKED').length;

    const totalTrackedViews = latestSnapshots.reduce((s, x) => s + x.views, 0);
    const estStorageMb = Math.round(totalClips * 24 * 10) / 10; // ~24MB/rendered vertical short estimate when media stored

    // Churn Risk & Upgrade Pressure Watchlist
    const watchlist = workspaces
      .map((w) => {
        const quotaPct = Math.round((w.clipsUsedThisPeriod / Math.max(1, w.monthlyClipLimit)) * 100);
        let signal: 'PAST_DUE' | 'CANCELLED' | 'QUOTA_PRESSURE' | null = null;
        if (w.subscriptionStatus === 'PAST_DUE') signal = 'PAST_DUE';
        else if (w.subscriptionStatus === 'CANCELLED') signal = 'CANCELLED';
        else if (quotaPct >= 80) signal = 'QUOTA_PRESSURE';
        return signal
          ? {
              workspaceId: w.id,
              workspaceName: w.name,
              ownerEmail: w.members[0]?.user.email ?? '—',
              planTier: w.planTier,
              subscriptionStatus: w.subscriptionStatus,
              quotaPct,
              clipsUsed: w.clipsUsedThisPeriod,
              monthlyLimit: w.monthlyClipLimit,
              signal,
            }
          : null;
      })
      .filter((x): x is NonNullable<typeof x> => Boolean(x));

    const lastPollTimestamp = monitoredCreators
      .map((c) => c.lastPolledAt?.getTime() ?? 0)
      .reduce((max, t) => Math.max(max, t), 0);

    return {
      success: true,
      data: {
        kpis: {
          totalUsers,
          activeUsers,
          suspendedUsers,
          verifiedUsers,
          totalWorkspaces,
          payingWorkspaces,
          pastDueWorkspaces,
          mrrUsd,
          collectedRevenueUsd,
          activeSessionsCount,
          openTickets: tickets.filter((t) => t.status === 'OPEN').length,
          highPriorityOpenTickets: tickets.filter((t) => t.status === 'OPEN' && t.priority === 'HIGH').length,
          monitoredCreatorsCount: monitoredCreators.length,
          detectedVideosCount,
          totalClips,
          completedClips,
          failedClips,
          pendingApprovalClips,
          compliancePassRatePct,
          avgClipDurationMs,
          totalPosts,
          publishedLivePosts,
          publishedSandboxPosts,
          failedPosts,
          blockedPosts,
          totalTrackedViews,
          estStorageMb,
        },
        planEconomics,
        watchlist,
        invoices: invoices.slice(0, 25),
        funnel: funnelRaw.map((f) => ({ eventName: f.eventName, count: f._count.eventName })),
        integrations: [
          { name: 'Database', mode: 'CONNECTED', live: true, detail: 'Prisma ORM operational' },
          {
            name: 'Creem',
            mode: isCreemConfigured() ? `CREEM_${creemEnvironment().toUpperCase()}` : 'NOT_CONFIGURED',
            live: isCreemConfigured() && creemEnvironment() === 'live',
            detail: isCreemConfigured()
              ? `Creem connected (${creemEnvironment()} mode)`
              : 'Add a Creem key in Integrations',
          },
          {
            name: 'Resend Email',
            mode: isLiveEmailConfigured() ? 'RESEND_LIVE' : 'SANDBOX_LOG',
            live: isLiveEmailConfigured(),
            detail: isLiveEmailConfigured()
              ? 'Resend REST API configured'
              : 'Token-redacted sandbox logging',
          },
          {
            name: 'Social Publishing',
            mode: directPublishingConfigured() ? 'LIVE_OAUTH' : 'SANDBOX_SIMULATED',
            live: directPublishingConfigured(),
            detail: directPublishingConfigured()
              ? `Direct sign-in configured: ${configuredDirectProviders().join(', ')}`
              : 'No platform sign-in app configured; posts are simulated',
          },
          {
            name: 'S3 Object Storage',
            mode: getS3StorageConfig() ? 'S3_LIVE' : 'LOCAL_SANDBOX',
            live: Boolean(getS3StorageConfig()),
            detail: getS3StorageConfig()
              ? `Bucket: ${getS3StorageConfig()?.bucket}`
              : 'SigV4 ready; awaiting S3_* env vars',
          },
          {
            name: 'Channel Monitor Worker',
            mode: lastPollTimestamp > 0 ? 'POLLING_ACTIVE' : 'IDLE',
            live: lastPollTimestamp > 0,
            detail:
              lastPollTimestamp > 0
                ? `Last poll: ${new Date(lastPollTimestamp).toISOString()}`
                : 'No channel polls recorded yet',
          },
        ],
      },
    };
  });

  // 2. Tenant Workspaces Directory & Manual Plan Override
  app.get('/api/v1/admin/workspaces', async (request, reply) => {
    const ctx = await requireSuperAdmin(prisma, request, reply);
    if (!ctx) return;
    const workspaces = await prisma.workspace.findMany({
      include: {
        members: { where: { role: 'OWNER' }, include: { user: { select: { email: true, name: true } } } },
        _count: { select: { members: true, creators: true, socialAccounts: true, clips: true, publishPosts: true } },
      },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
    return {
      success: true,
      data: workspaces.map((w) => ({
        id: w.id,
        name: w.name,
        slug: w.slug,
        planTier: w.planTier,
        subscriptionStatus: w.subscriptionStatus,
        billingProviderMode: w.billingProviderMode,
        clipsUsedThisPeriod: w.clipsUsedThisPeriod,
        monthlyClipLimit: w.monthlyClipLimit,
        ownerEmail: w.members[0]?.user.email ?? '—',
        ownerName: w.members[0]?.user.name ?? '—',
        counts: w._count,
        createdAt: w.createdAt,
      })),
    };
  });

  app.patch('/api/v1/admin/workspaces/:workspaceId/plan', async (request, reply) => {
    const ctx = await requireSuperAdmin(prisma, request, reply);
    if (!ctx) return;
    const { workspaceId } = request.params as { workspaceId: string };
    const parsed = AdminOverridePlanSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ success: false, error: parsed.error.flatten() });
    }
    const planDef = SAAS_PLANS[parsed.data.planTier];
    const hadAutomation = await automationAllowed(prisma, workspaceId);
    const updated = await prisma.workspace.update({
      where: { id: workspaceId },
      data: {
        planTier: planDef.id,
        monthlyClipLimit: planDef.monthlyClipLimit,
        subscriptionStatus: parsed.data.subscriptionStatus,
      },
    });
    if (planDef.automation && !hadAutomation) await watchFromNow(prisma, workspaceId);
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
  // with retry and cancel that follow the app's own rules. Filters: ?kind= and ?state=.
  app.get('/api/v1/admin/jobs', async (request, reply) => {
    const ctx = await requireSuperAdmin(prisma, request, reply);
    if (!ctx) return;
    const { kind, state } = request.query as { kind?: string; state?: string };
    if (kind && !(JOB_KINDS as readonly string[]).includes(kind)) return reply.status(400).send({ success: false, error: 'Choose a job type from the list.' });
    if (state && !(JOB_STATES as readonly string[]).includes(state)) return reply.status(400).send({ success: false, error: 'Choose a state from the list.' });
    return { success: true, data: await listJobs(prisma, { ...(kind ? { kind: kind as JobKind } : {}), ...(state ? { state: state as JobState } : {}) }) };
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
    if (!(JOB_KINDS as readonly string[]).includes(kind) || (action !== 'retry' && action !== 'cancel')) {
      return reply.status(404).send({ success: false, error: 'That job action does not exist.' });
    }
    const result = await runJobAction(prisma, kind as JobKind, id, action, { executePublishPost: deps.executePublishPost, adminUserId: ctx.userId });
    if (!result.ok) return reply.status(result.status).send({ success: false, error: result.error });
    await deps.logAudit(action === 'retry' ? 'ADMIN_JOB_RETRIED' : 'ADMIN_JOB_CANCELLED', kind, id, { detail: result.detail }, result.workspaceId, ctx.userId);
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
