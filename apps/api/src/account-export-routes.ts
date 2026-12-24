import type { FastifyInstance } from 'fastify';
import type { PrismaClient } from '@prisma/client';
import { requireAuth } from './auth.js';
import { SharedRateLimiter } from './services/rate-limit.js';
import type { AuditFn } from './services/data-deletion.js';

/** Workspace roles whose holders get the workspace's own data in their export. */
const EXPORT_ROLES = ['OWNER', 'ADMIN'];

function parseJson(value: string | null | undefined): unknown {
  if (value === null || value === undefined) return value;
  try { return JSON.parse(value); } catch { return value; }
}

/**
 * Everything the service holds about one person (GDPR access and portability), as JSON: their profile,
 * sign-ins, memberships and, for each workspace they own or administer, its settings, creators, campaigns,
 * clips (details, not the media), posts and invoices, plus the audit entries about them. Built from explicit
 * field lists, so secrets (password hash, sign-in tokens, key hashes, two-factor data, encrypted social
 * tokens) never appear, also when new columns are added later.
 */
export async function buildAccountExport(prisma: PrismaClient, userId: string, now = new Date()) {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      id: true, email: true, name: true, systemRole: true, status: true, emailVerifiedAt: true, termsAcceptedAt: true,
      onboardingCompleted: true, onboardingStep: true, notificationPrefsJson: true, deletionScheduledAt: true, createdAt: true, updatedAt: true,
    },
  });
  if (!user) return null;
  const { notificationPrefsJson, termsAcceptedAt, ...profile } = user;
  const [memberships, sessions, apiKeys, supportTickets, notifications, auditEntries] = await Promise.all([
    prisma.workspaceMember.findMany({
      where: { userId }, select: { role: true, createdAt: true, workspace: { select: { id: true, name: true, slug: true } } },
    }),
    prisma.session.findMany({ where: { userId }, select: { createdAt: true, expiresAt: true, ipAddress: true, userAgent: true } }),
    prisma.apiKey.findMany({
      where: { userId }, select: { id: true, workspaceId: true, name: true, keyPrefix: true, lastUsedAt: true, revokedAt: true, createdAt: true },
    }),
    prisma.supportTicket.findMany({
      where: { userId }, select: { id: true, workspaceId: true, subject: true, message: true, priority: true, status: true, createdAt: true, updatedAt: true },
    }),
    prisma.notification.findMany({
      where: { userId }, orderBy: { createdAt: 'desc' }, take: 2_000,
      select: { id: true, workspaceId: true, kind: true, title: true, body: true, link: true, readAt: true, emailStatus: true, emailedAt: true, createdAt: true },
    }),
    prisma.auditLog.findMany({
      where: { OR: [{ userId }, { entityType: 'User', entityId: userId }] }, orderBy: { createdAt: 'desc' }, take: 5_000,
      select: { id: true, workspaceId: true, action: true, entityType: true, entityId: true, details: true, createdAt: true },
    }),
  ]);

  const workspaces = [];
  for (const membership of memberships.filter((m) => EXPORT_ROLES.includes(m.role))) {
    const workspaceId = membership.workspace.id;
    const [workspace, members, creators, socialAccounts, campaigns, clips, posts, invoices] = await Promise.all([
      prisma.workspace.findUnique({
        where: { id: workspaceId },
        select: {
          id: true, name: true, slug: true, planTier: true, subscriptionStatus: true, billingProviderMode: true, billingCustomerId: true,
          monthlyClipLimit: true, clipsUsedThisPeriod: true, analysisSecondsUsed: true, autoPublishEnabled: true, autoApproveAfterHours: true,
          periodResetAt: true, deletionScheduledAt: true, primaryPlatform: true, defaultEditingStyleId: true, createdAt: true, updatedAt: true,
        },
      }),
      prisma.workspaceMember.findMany({
        where: { workspaceId }, select: { role: true, createdAt: true, user: { select: { id: true, name: true, email: true } } },
      }),
      prisma.creatorAccount.findMany({
        where: { workspaceId },
        select: {
          id: true, handle: true, displayName: true, platform: true, channelUrl: true, avatarUrl: true, autoMonitorEnabled: true,
          watchNewRecordings: true, spokenLanguage: true, tagsJson: true, requiredTopicsJson: true, bannedKeywordsJson: true,
          disallowLogos: true, defaultLayout: true, clipLengthPreset: true, defaultCaptionStyle: true, enableSfx: true,
          editingStyleId: true, createdAt: true, updatedAt: true,
        },
      }),
      prisma.socialAccount.findMany({
        where: { workspaceId },
        select: {
          id: true, platform: true, accountName: true, accountHandle: true, visibility: true, autoPublishApproved: true, timezone: true,
          integrationMode: true, status: true, lastPublishedAt: true, isDefault: true, createdAt: true,
        },
      }),
      prisma.campaign.findMany({
        where: { workspaceId },
        select: {
          id: true, name: true, description: true, brand: true, objective: true, status: true, startsAt: true, endsAt: true,
          targetPlatformsJson: true, approvalPolicy: true, maxPostsPerDay: true, visualGuidelines: true, captionGuidelines: true,
          createdAt: true, updatedAt: true,
          rules: { select: { type: true, configJson: true, severity: true, enabled: true } },
        },
      }),
      prisma.clipJob.findMany({
        where: { workspaceId }, orderBy: { createdAt: 'asc' },
        select: {
          id: true, creatorId: true, sourceUrl: true, title: true, startSec: true, endSec: true, durationSec: true, transcript: true,
          layout: true, captionStyle: true, outputFormat: true, executionStatus: true, errorMessage: true, compliancePassed: true,
          complianceScore: true, approvalStatus: true, approvedAt: true, campaignStatus: true, currentVersion: true,
          archivedAt: true, completedAt: true, createdAt: true, updatedAt: true, outputMp4Path: true,
        },
      }),
      prisma.publishPost.findMany({
        where: { workspaceId }, orderBy: { createdAt: 'asc' },
        select: {
          id: true, clipJobId: true, socialAccountId: true, platform: true, captionText: true, status: true, executionMode: true,
          externalPostId: true, errorMessage: true, publishedAt: true, scheduledFor: true, clipVersion: true, createdAt: true, updatedAt: true,
        },
      }),
      prisma.subscriptionInvoice.findMany({
        where: { workspaceId }, orderBy: { createdAt: 'asc' },
        select: { id: true, planTier: true, amountCents: true, currency: true, status: true, providerMode: true, createdAt: true },
      }),
    ]);
    workspaces.push({
      role: membership.role,
      settings: workspace,
      members: members.map((m) => ({ role: m.role, since: m.createdAt, ...m.user })),
      creators: creators.map(({ tagsJson, requiredTopicsJson, bannedKeywordsJson, ...c }) => ({
        ...c, tags: parseJson(tagsJson), requiredTopics: parseJson(requiredTopicsJson), bannedKeywords: parseJson(bannedKeywordsJson),
      })),
      socialAccounts,
      campaigns: campaigns.map(({ targetPlatformsJson, rules, ...c }) => ({
        ...c, targetPlatforms: parseJson(targetPlatformsJson), rules: rules.map(({ configJson, ...r }) => ({ ...r, config: parseJson(configJson) })),
      })),
      // Details only; the videos themselves can be downloaded from each clip's page.
      clips: clips.map(({ outputMp4Path, ...c }) => ({ ...c, hasVideo: Boolean(outputMp4Path) })),
      posts,
      invoices,
    });
  }

  return {
    exportedAt: now.toISOString(),
    format: 'clip-network-account-export/1',
    // The epoch stands for "not accepted yet" (google-auth.ts).
    profile: { ...profile, termsAcceptedAt: termsAcceptedAt.getTime() ? termsAcceptedAt : null, notificationPreferences: parseJson(notificationPrefsJson) },
    memberships: memberships.map((m) => ({ role: m.role, since: m.createdAt, workspace: m.workspace })),
    sessions,
    apiKeys,
    supportTickets,
    notifications,
    auditEntries: auditEntries.map(({ details, ...entry }) => ({ ...entry, details: parseJson(details) })),
    workspaces,
  };
}

/** GET /api/v1/account/export: the signed-in person's data as a JSON download. */
export function registerAccountExportRoutes(app: FastifyInstance, prisma: PrismaClient, deps: { logAudit: AuditFn }) {
  // Big queries: a few per hour per person is plenty.
  const limiter = new SharedRateLimiter(prisma, 'account-export', 5, 60 * 60_000);
  app.get('/api/v1/account/export', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'CLIENT');
    if (!ctx) return;
    // A developer key belongs to one workspace's integrations, not to the person: sign in to export.
    if (ctx.authMethod !== 'SESSION') {
      return reply.status(403).send({ success: false, errorCode: 'FORBIDDEN', error: 'Sign in to download your data.' });
    }
    const rate = await limiter.check(`export:${ctx.userId}`);
    if (!rate.allowed) {
      return reply.header('Retry-After', String(rate.retryAfterSec)).status(429).send({
        success: false, errorCode: 'RATE_LIMITED',
        error: `You can download your data a few times an hour. Try again in ${Math.ceil(rate.retryAfterSec / 60)} minutes.`,
      });
    }
    const data = await buildAccountExport(prisma, ctx.userId);
    if (!data) return reply.status(404).send({ success: false, error: 'That account no longer exists.' });
    await deps.logAudit('ACCOUNT_DATA_EXPORTED', 'User', ctx.userId, { workspaces: data.workspaces.length }, ctx.workspaceId, ctx.userId);
    return reply
      .header('Content-Type', 'application/json; charset=utf-8')
      .header('Content-Disposition', `attachment; filename="clip-network-data-${data.exportedAt.slice(0, 10)}.json"`)
      .header('Cache-Control', 'no-store')
      .send(JSON.stringify(data, null, 2));
  });
}
