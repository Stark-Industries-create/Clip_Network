import type { FastifyInstance } from 'fastify';
import type { Prisma, PrismaClient } from '@prisma/client';
import {
  AnalyticsQuerySchema,
  CalendarQuerySchema,
  CreateRouteRuleRequestSchema,
  UpdatePublishPostRequestSchema,
  PostClipRequestSchema,
  PreviewCaptionsRequestSchema,
  CreateSocialAccountRequestSchema,
  ToggleAutoPublishRequestSchema,
  evaluateClipCompliance,
} from '@clip-network/shared';
import { encryptSecret } from '@clip-network/shared/crypto';
import { captionTemplateError } from '@clip-network/shared';
import { requireAuth, requirePermission } from '../../auth.js';
import { automationRefusal, effectivePlan, planLimitError } from '../../billing-period.js';
import { changePlatformSchedule, ensureRoutePosts, refreshAccount, schedulingPlatform, UNCONFIRMED_MESSAGE } from './publish-clip.js';
import { fetchDirectProfile, readDirectCredential } from '../../integrations/direct-social.js';
import { createPresignedS3Url, getS3StorageConfig } from '../../integrations/storage.js';
import { signedThumbnail } from '../editing/video-clip-view.js';
import { isTrialReelGraduation, VISIBILITIES } from '../../integrations/direct-video.js';
import { refreshStaleMetrics } from './post-metrics.js';
import { analyticsCsv, buildAnalytics } from './analytics.js';
import { REVOKE_HELP, revokeStoredToken } from '../../integrations/token-revoke.js';
import { SOCIAL_PLATFORM_NAMES, validatePostForPlatform } from '../../integrations/publishing.js';
import { getPipelineOutcomes, getPipelineStatus } from './pipeline.js';
import { clipDestinations, pipelineSpeed } from './destinations.js';
import { repeatPosts } from './repeat-posts.js';
import { campaignHashtagsForClip } from '../campaign/service.js';
import { clipTrends, creatorTrends, isHashtag, postCaption } from '../trends/index.js';
import { SAFE_SOCIAL_ACCOUNT, scheduleProblem, type ExecutePublishPost, type LogAudit } from '../shared.js';

/**
 * Distribution engine routes: linked social accounts, creator -> account posting rules, the publish
 * queue, pipeline status and post analytics. OAuth connect flows live in `integrations/direct-social-routes.ts`.
 */
type Deps = {
  logAudit: LogAudit;
  executePublishPost: ExecutePublishPost;
};

/** Tries that may have reached the platform although nothing confirmed it: the post could be live. */
const MAYBE_LIVE = { OR: [{ outcome: 'UNCONFIRMED' }, { finishedAt: null }] } satisfies Prisma.PublishAttemptWhereInput;

/**
 * A post someone cancelled that certainly never reached the platform: the clip can be posted to that account again.
 * One that may be live is not, so the account never gets the clip twice.
 */
const calledOff = (post: { status: string; externalPostId: string | null; attempts: unknown[] }) =>
  post.status === 'CANCELLED' && !post.externalPostId && !post.attempts.length;

/** What posting a clip to picked accounts needs to know about it. */
const CLIP_TO_POST = {
  id: true, title: true, creatorId: true, archivedAt: true, compliancePassed: true, approvalStatus: true,
  executionStatus: true, durationSec: true, transcript: true, createdAt: true, highlight: { select: { category: true } },
  creator: {
    select: {
      tagsJson: true, displayName: true, handle: true, bannedKeywordsJson: true, requiredTopicsJson: true, disallowLogos: true,
      routes: { select: { socialAccountId: true, captionTemplate: true, hashtagsJson: true } },
    },
  },
  publishPosts: { select: { id: true, socialAccountId: true, captionText: true, status: true, externalPostId: true,
    attempts: { where: MAYBE_LIVE, select: { id: true }, take: 1 } } },
} satisfies Prisma.ClipJobSelect;
type ClipToPost = Prisma.ClipJobGetPayload<{ select: typeof CLIP_TO_POST }>;

/** Rows in the order their IDs were asked for, so the same accounts always get the same captions. */
function inOrder<T extends { id: string }>(ids: readonly string[], rows: readonly T[]): T[] {
  return [...rows].sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id));
}

/** Hashtags one posting rule may add to its account's posts. */
const MAX_RULE_HASHTAGS = 10;

export function registerDistributionRoutes(app: FastifyInstance, prisma: PrismaClient, deps: Deps) {
  const { logAudit, executePublishPost } = deps;

  /**
   * A new or re-enabled route also receives the creator's clips from the last 14 days. Clips a person
   * already approved are published to it now; the rest follow the normal approval or auto-post rules.
   */
  async function routeRecentClips(creatorId: string, socialAccountId: string, workspaceId: string, userId?: string) {
    const created = await ensureRoutePosts(prisma, workspaceId, { creatorId, socialAccountId, sinceDays: 14 });
    if (!created.length) return 0;
    const approved = await prisma.publishPost.findMany({
      where: { id: { in: created }, clipJob: { approvalStatus: 'APPROVED', executionStatus: 'COMPLETED' } }, select: { id: true },
    });
    for (const post of approved) await executePublishPost(post.id, workspaceId, userId);
    return created.length;
  }

  // ============================================================================
  // Tenant-Scoped Linked Social Accounts (AES-256-GCM Encrypted Vault)
  // ============================================================================

  app.get('/api/v1/social-accounts', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'VIEWER');
    if (!ctx) return;
    const accounts = await prisma.socialAccount.findMany({
      where: { workspaceId: ctx.workspaceId },
      include: { routes: { include: { creator: true } } },
      orderBy: { createdAt: 'desc' },
    });
    return {
      success: true,
      data: accounts.map(({ encryptedToken, ...safe }) => ({
        ...safe,
        hasEncryptedToken: Boolean(encryptedToken),
      })),
    };
  });

  app.post('/api/v1/social-accounts', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'MEMBER');
    if (!ctx) return;
    const parsed = CreateSocialAccountRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ success: false, error: parsed.error.flatten() });
    }
    const workspace = await prisma.workspace.findUnique({ where: { id: ctx.workspaceId } });
    const effective = await effectivePlan(prisma, workspace);
    const { plan } = effective;
    const currentCount = await prisma.socialAccount.count({ where: { workspaceId: ctx.workspaceId } });
    if (currentCount >= plan.maxSocialAccounts) {
      return reply.status(402).send({
        success: false,
        errorCode: 'PLAN_LIMIT_REACHED',
        error: planLimitError(effective, `Your ${plan.name} plan allows up to ${plan.maxSocialAccounts} linked social accounts.`),
      });
    }

    const d = parsed.data;
    // Live accounts are linked with the Connect button (direct sign-in on the platform). This route only adds
    // simulated destinations for trying the product, so it never accepts a token.
    if (d.accessToken) {
      return reply.status(400).send({ success: false, error: 'Use the Connect button to link this account.' });
    }
    const encryptedToken = null;
    const integrationMode = 'SANDBOX_SIMULATED';

    const created = await prisma.socialAccount.create({
      data: {
        workspaceId: ctx.workspaceId,
        platform: d.platform,
        accountName: d.accountName,
        accountHandle: d.accountHandle,
        encryptedToken,
        autoPublishApproved: d.autoPublishApproved,
        timezone: d.timezone,
        integrationMode,
      },
    });

    await logAudit(
      'SOCIAL_ACCOUNT_LINKED',
      'SocialAccount',
      created.id,
      {
        platform: created.platform,
        accountHandle: created.accountHandle,
        autoPublishApproved: created.autoPublishApproved,
        integrationMode,
      },
      ctx.workspaceId,
      ctx.userId,
    );

    const { encryptedToken: _omitted, ...safe } = created;
    return reply.status(201).send({
      success: true,
      data: { ...safe, hasEncryptedToken: Boolean(_omitted) },
    });
  });

  /** Who can see this account's uploads, where the platform supports it (YouTube). */
  app.patch('/api/v1/social-accounts/:id/visibility', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'MEMBER');
    if (!ctx) return;
    const { id } = request.params as { id: string };
    const { visibility } = (request.body ?? {}) as { visibility?: unknown };
    if (typeof visibility !== 'string' || !(VISIBILITIES as readonly string[]).includes(visibility)) {
      return reply.status(400).send({ success: false, error: 'Choose public, unlisted or private.' });
    }
    const updated = await prisma.socialAccount.updateMany({ where: { id, workspaceId: ctx.workspaceId }, data: { visibility } });
    if (!updated.count) return reply.status(404).send({ success: false, error: 'That social account is no longer connected.' });
    await logAudit('SOCIAL_ACCOUNT_VISIBILITY_CHANGED', 'SocialAccount', id, { visibility }, ctx.workspaceId, ctx.userId);
    return { success: true, data: { id, visibility } };
  });

  /** Instagram: post Reels as trial reels (shown to non-followers first), and how they reach followers; null for normal Reels. */
  app.patch('/api/v1/social-accounts/:id/trial-reels', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'MEMBER');
    if (!ctx) return;
    const { id } = request.params as { id: string };
    const { trialReels } = (request.body ?? {}) as { trialReels?: unknown };
    if (trialReels !== null && !isTrialReelGraduation(trialReels)) {
      return reply.status(400).send({ success: false, error: 'Choose how trial reels reach followers, or turn them off.' });
    }
    const updated = await prisma.socialAccount.updateMany({
      where: { id, workspaceId: ctx.workspaceId, platform: 'INSTAGRAM_REELS' }, data: { trialReels },
    });
    if (!updated.count) return reply.status(404).send({ success: false, error: 'That Instagram account is no longer connected.' });
    await logAudit('SOCIAL_ACCOUNT_TRIAL_REELS_CHANGED', 'SocialAccount', id, { trialReels }, ctx.workspaceId, ctx.userId);
    return { success: true, data: { id, trialReels } };
  });

  app.patch('/api/v1/social-accounts/:id/auto-publish', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'MEMBER');
    if (!ctx) return;
    const { id } = request.params as { id: string };
    const parsed = ToggleAutoPublishRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ success: false, error: parsed.error.flatten() });
    }
    const existing = await prisma.socialAccount.findFirst({
      where: { id, workspaceId: ctx.workspaceId },
    });
    if (!existing) {
      return reply.status(404).send({ success: false, error: 'That social account is no longer connected.' });
    }
    const updated = await prisma.socialAccount.update({
      where: { id: existing.id },
      data: { autoPublishApproved: parsed.data.autoPublishApproved },
    });
    await logAudit(
      'AUTO_PUBLISH_POLICY_UPDATED',
      'SocialAccount',
      updated.id,
      { autoPublishApproved: updated.autoPublishApproved },
      ctx.workspaceId,
      ctx.userId,
    );
    const { encryptedToken: _omitted, ...safe } = updated;
    return { success: true, data: safe };
  });

  app.delete('/api/v1/social-accounts/:id', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'MEMBER');
    if (!ctx) return;
    const { id } = request.params as { id: string };
    const existing = await prisma.socialAccount.findFirst({
      where: { id, workspaceId: ctx.workspaceId },
    });
    if (!existing) {
      return reply.status(404).send({ success: false, error: 'That social account is no longer connected.' });
    }
    // Withdraw the platform sign-in too, where the platform allows it; the stored token is deleted either way.
    const revoked = await revokeStoredToken(existing.encryptedToken);
    await prisma.socialAccount.delete({ where: { id: existing.id } });
    await logAudit('SOCIAL_ACCOUNT_DISCONNECTED', 'SocialAccount', existing.id,
      { accountHandle: existing.accountHandle, signIn: revoked.outcome }, ctx.workspaceId, ctx.userId);
    const help = revoked.outcome === 'NOT_SUPPORTED' && revoked.provider ? REVOKE_HELP[revoked.provider] ?? null
      : revoked.outcome === 'FAILED' ? 'We could not reach the platform to withdraw access. You can remove Clip Network in the app settings of that account.' : null;
    return { success: true, data: { signIn: revoked.outcome, help } };
  });

  // Re-reads a connected account's name, handle and photo and checks its sign-in still works.
  app.post('/api/v1/social-accounts/:id/refresh', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'MEMBER');
    if (!ctx) return;
    const { id } = request.params as { id: string };
    const account = await prisma.socialAccount.findFirst({ where: { id, workspaceId: ctx.workspaceId } });
    if (!account) return reply.status(404).send({ success: false, error: 'That social account is no longer connected.' });
    const credential = account.encryptedToken ? readDirectCredential(account.encryptedToken) : null;
    if (!credential || !account.encryptedToken) {
      return reply.status(409).send({ success: false, error: 'This account is linked through a publishing partner. Update it there.' });
    }
    try {
      const refreshed = await refreshAccount(prisma, account.id, account.encryptedToken, credential);
      const profile = await fetchDirectProfile(refreshed);
      const updated = await prisma.socialAccount.update({
        where: { id: account.id },
        data: {
          accountName: profile.name, avatarUrl: profile.avatarUrl ?? account.avatarUrl, status: 'CONNECTED', lastCheckedAt: new Date(),
          // The handle is part of a unique key; keep the old one if another linked account already uses the new one.
          ...(profile.handle !== account.accountHandle && !await prisma.socialAccount.findFirst({
            where: { workspaceId: ctx.workspaceId, platform: account.platform, accountHandle: profile.handle }, select: { id: true },
          }) ? { accountHandle: profile.handle } : {}),
        },
        ...SAFE_SOCIAL_ACCOUNT,
      });
      await logAudit('SOCIAL_ACCOUNT_REFRESHED', 'SocialAccount', account.id, { accountHandle: updated.accountHandle }, ctx.workspaceId, ctx.userId);
      return { success: true, data: updated };
    } catch (error) {
      console.warn('Social account refresh failed', account.id, error instanceof Error ? error.message.slice(0, 200) : 'UnknownError');
      await prisma.socialAccount.update({ where: { id: account.id }, data: { status: 'NEEDS_RECONNECT', lastCheckedAt: new Date() } });
      return reply.status(409).send({ success: false, error: 'The platform did not accept this account\'s sign-in. Reconnect it from Social Accounts.' });
    }
  });

  // One preferred account per platform: new posting rules start with it.
  app.patch('/api/v1/social-accounts/:id/default', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'MEMBER');
    if (!ctx) return;
    const { id } = request.params as { id: string };
    const { isDefault } = (request.body ?? {}) as { isDefault?: unknown };
    if (typeof isDefault !== 'boolean') return reply.status(400).send({ success: false, error: 'Choose whether this is the default account.' });
    const account = await prisma.socialAccount.findFirst({ where: { id, workspaceId: ctx.workspaceId } });
    if (!account) return reply.status(404).send({ success: false, error: 'That social account is no longer connected.' });
    await prisma.$transaction([
      ...(isDefault ? [prisma.socialAccount.updateMany({
        where: { workspaceId: ctx.workspaceId, platform: account.platform, id: { not: account.id } }, data: { isDefault: false },
      })] : []),
      prisma.socialAccount.update({ where: { id: account.id }, data: { isDefault } }),
    ]);
    await logAudit('SOCIAL_ACCOUNT_DEFAULT_CHANGED', 'SocialAccount', account.id, { isDefault }, ctx.workspaceId, ctx.userId);
    return { success: true, data: { id: account.id, isDefault } };
  });

  // ============================================================================
  // Tenant-Scoped Creator -> Social Account Routing Rules
  // ============================================================================

  app.get('/api/v1/routes', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'VIEWER');
    if (!ctx) return;
    const routes = await prisma.creatorRouteRule.findMany({
      where: { workspaceId: ctx.workspaceId },
      include: { creator: true, socialAccount: SAFE_SOCIAL_ACCOUNT },
      orderBy: { createdAt: 'desc' },
    });
    return {
      success: true,
      data: routes.map((r) => ({
        ...r,
        hashtags: JSON.parse(r.hashtagsJson) as string[],
      })),
    };
  });

  app.post('/api/v1/routes', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'MEMBER');
    if (!ctx) return;
    const parsed = CreateRouteRuleRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      // A bad caption template gets its own sentence (the web app shows a string error as is).
      const templateIssue = parsed.error.issues.find((issue) => issue.path[0] === 'captionTemplate' && issue.code === 'custom');
      return reply.status(400).send({ success: false, error: templateIssue ? templateIssue.message : parsed.error.flatten() });
    }
    const d = parsed.data;
    const [creator, account] = await Promise.all([
      prisma.creatorAccount.findFirst({ where: { id: d.creatorId, workspaceId: ctx.workspaceId, removedAt: null } }),
      prisma.socialAccount.findFirst({ where: { id: d.socialAccountId, workspaceId: ctx.workspaceId } }),
    ]);
    if (!creator || !account) {
      return reply.status(404).send({
        success: false,
        error: 'That creator or social account no longer exists in this workspace.',
      });
    }

    const created = await prisma.creatorRouteRule.create({
      data: {
        workspaceId: ctx.workspaceId,
        creatorId: d.creatorId,
        socialAccountId: d.socialAccountId,
        minComplianceScore: d.minComplianceScore,
        captionTemplate: d.captionTemplate,
        hashtagsJson: JSON.stringify(d.hashtags),
        enabled: d.enabled,
      },
      include: { creator: true, socialAccount: SAFE_SOCIAL_ACCOUNT },
    });
    await logAudit(
      'CREATOR_ROUTE_LINKED',
      'CreatorRouteRule',
      created.id,
      { creatorId: d.creatorId, socialAccountId: d.socialAccountId },
      ctx.workspaceId,
      ctx.userId,
    );
    const backfilled = d.enabled ? await routeRecentClips(d.creatorId, d.socialAccountId, ctx.workspaceId, ctx.userId) : 0;
    return reply.status(201).send({
      success: true,
      data: { ...created, hashtags: d.hashtags, backfilledPosts: backfilled },
    });
  });

  app.patch('/api/v1/routes/:id', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'MEMBER');
    if (!ctx) return;
    const { id } = request.params as { id: string };
    const existing = await prisma.creatorRouteRule.findFirst({
      where: { id, workspaceId: ctx.workspaceId },
    });
    if (!existing) {
      return reply.status(404).send({ success: false, error: 'That posting rule no longer exists.' });
    }
    const body = (request.body ?? {}) as { enabled?: boolean; minComplianceScore?: number; hashtags?: unknown; captionTemplate?: unknown };
    if (body.captionTemplate !== undefined) {
      const template = body.captionTemplate;
      if (typeof template !== 'string' || !template.trim() || template.length > 500) {
        return reply.status(400).send({ success: false, error: 'Write the caption template in up to 500 characters.' });
      }
      const issue = captionTemplateError(template);
      if (issue) return reply.status(400).send({ success: false, error: issue });
    }
    let hashtags: string[] | undefined;
    if (body.hashtags !== undefined) {
      const given = Array.isArray(body.hashtags) ? body.hashtags : [null];
      if (given.length > MAX_RULE_HASHTAGS || !given.every((tag): tag is string => typeof tag === 'string' && isHashtag(tag))) {
        return reply.status(400).send({ success: false, error: `Use up to ${MAX_RULE_HASHTAGS} hashtags of letters, numbers or underscores.` });
      }
      hashtags = given.filter((tag, i) => given.findIndex((other) => other.toLowerCase() === tag.toLowerCase()) === i);
    }
    const updated = await prisma.creatorRouteRule.update({
      where: { id: existing.id },
      data: {
        ...(typeof body.enabled === 'boolean' ? { enabled: body.enabled } : {}),
        ...(typeof body.minComplianceScore === 'number' ? { minComplianceScore: body.minComplianceScore } : {}),
        ...(hashtags ? { hashtagsJson: JSON.stringify(hashtags) } : {}),
        ...(typeof body.captionTemplate === 'string' ? { captionTemplate: body.captionTemplate.trim() } : {}),
      },
      include: { creator: true, socialAccount: SAFE_SOCIAL_ACCOUNT },
    });
    const backfilled = body.enabled === true && !existing.enabled
      ? await routeRecentClips(updated.creatorId, updated.socialAccountId, ctx.workspaceId, ctx.userId) : 0;
    return { success: true, data: { ...updated, hashtags: JSON.parse(updated.hashtagsJson) as string[], backfilledPosts: backfilled } };
  });

  app.delete('/api/v1/routes/:id', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'MEMBER');
    if (!ctx) return;
    const { id } = request.params as { id: string };
    const existing = await prisma.creatorRouteRule.findFirst({
      where: { id, workspaceId: ctx.workspaceId },
    });
    if (!existing) {
      return reply.status(404).send({ success: false, error: 'That posting rule no longer exists.' });
    }
    await prisma.creatorRouteRule.delete({ where: { id: existing.id } });
    return { success: true };
  });

  // ============================================================================
  // Tenant-Scoped Publish Queue
  // ============================================================================

  /** Newest posts the calendar's list view shows. */
  const PUBLISH_LIST_LIMIT = 300;

  app.get('/api/v1/publish-queue', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'VIEWER');
    if (!ctx) return;
    // Home asks only for posts still on their way and ones that did not go out, with just what it shows.
    if ((request.query as { open?: string }).open === '1') {
      const now = new Date();
      const rows = await prisma.publishPost.findMany({
        where: {
          workspaceId: ctx.workspaceId,
          OR: [{ status: { in: ['SCHEDULED', 'PUBLISHING', 'FAILED'] } }, { status: 'SUBMITTED', scheduledFor: { gt: now } }],
        },
        select: {
          id: true, platform: true, status: true, scheduledFor: true, errorMessage: true, directProvider: true, externalPostId: true,
          socialAccount: { select: { accountHandle: true } },
          clipJob: { select: { id: true, title: true, durationSec: true, thumbnailKey: true, executionStatus: true } },
        },
        orderBy: [{ scheduledFor: 'asc' }, { createdAt: 'asc' }], take: 500,
      });
      return {
        success: true,
        data: rows.flatMap(({ directProvider, externalPostId, socialAccount, clipJob: { thumbnailKey, ...clip }, ...post }) => {
          const held = schedulingPlatform({ ...post, directProvider, externalPostId }, now);
          // Sent to the platform with a time nobody holds it to: it is out of our hands, not waiting.
          if (post.status === 'SUBMITTED' && !held) return [];
          return [{
            ...post, status: held ? 'SCHEDULED' : post.status, accountHandle: socialAccount.accountHandle,
            // The same address for half an hour, so a page that keeps asking does not load the picture again.
            clip: { ...clip, thumbnailUrl: signedThumbnail(thumbnailKey) },
          }];
        }),
      };
    }
    // The calendar's list view polls this every few seconds: it gets the newest posts with only the clip fields it
    // reads, not every post ever made with each clip's transcript, render script and logs. Without view=list the
    // answer keeps its older, fuller shape for API-key callers.
    if ((request.query as { view?: string }).view === 'list') {
      const rows = await prisma.publishPost.findMany({
        where: { workspaceId: ctx.workspaceId },
        include: {
          clipJob: { select: { id: true, title: true, executionStatus: true, approvalStatus: true, updatedAt: true } },
          socialAccount: SAFE_SOCIAL_ACCOUNT,
        },
        orderBy: { createdAt: 'desc' },
        take: PUBLISH_LIST_LIMIT,
      });
      return { success: true, data: rows };
    }
    const posts = await prisma.publishPost.findMany({
      where: { workspaceId: ctx.workspaceId },
      include: { clipJob: { include: { creator: true } }, socialAccount: SAFE_SOCIAL_ACCOUNT },
      orderBy: { createdAt: 'desc' },
    });
    return { success: true, data: posts };
  });

  app.post('/api/v1/publish-queue/:postId/publish', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'MEMBER');
    if (!ctx) return;
    const { postId } = request.params as { postId: string };
    const body = (request.body ?? {}) as { sendTikTokDraft?: boolean };
    const res = await executePublishPost(postId, ctx.workspaceId, ctx.userId, ctx.authMethod === 'SESSION' && body.sendTikTokDraft === true);
    if (!res) return reply.status(404).send({ success: false, error: 'That post no longer exists.' });
    if (!['SUBMITTED', 'PUBLISHED_LIVE', 'PUBLISHED_SANDBOX'].includes(res.status)) {
      return reply.status(409).send({ success: false, error: res.errorMessage ?? 'Post is not eligible for publishing.' });
    }
    return { success: true, data: res };
  });

  /** Statuses a person can still change: the post has not reached the platform. */
  const EDITABLE = ['AWAITING_APPROVAL', 'SCHEDULED', 'FAILED', 'BLOCKED'];

  // Change a post's caption or posting time before it goes out.
  app.patch('/api/v1/publish-queue/:postId', async (request, reply) => {
    const ctx = await requirePermission(prisma, request, reply, 'post.schedule');
    if (!ctx) return;
    const { postId } = request.params as { postId: string };
    const parsed = UpdatePublishPostRequestSchema.safeParse(request.body);
    if (!parsed.success) return reply.status(400).send({ success: false, error: parsed.error.flatten() });
    const post = await prisma.publishPost.findFirst({ where: { id: postId, workspaceId: ctx.workspaceId }, include: { clipJob: true } });
    if (!post) return reply.status(404).send({ success: false, error: 'That post no longer exists.' });
    // Already on YouTube or Facebook, waiting to go live: only its time can change, and the platform changes it.
    const heldBy = schedulingPlatform(post);
    if (heldBy) {
      if (parsed.data.captionText !== undefined) {
        return reply.status(409).send({ success: false, error: heldBy === 'YouTube'
          ? 'This Short is already on YouTube. Change its title and description in YouTube Studio.'
          : 'This Reel is already on Facebook. Change its description in Meta Business Suite.' });
      }
      if (parsed.data.scheduledFor === undefined) return { success: true, data: post };
      if (parsed.data.scheduledFor === null) {
        return reply.status(409).send({ success: false, error: `This post is already on ${heldBy} waiting to go live. Pick a new time or cancel it.` });
      }
      const at = new Date(parsed.data.scheduledFor);
      const problem = scheduleProblem(at) ?? await changePlatformSchedule(prisma, post.id, ctx.workspaceId, at);
      if (problem) return reply.status(409).send({ success: false, error: problem });
      await logAudit('POST_UPDATED', 'PublishPost', post.id, { scheduledFor: parsed.data.scheduledFor, heldBy }, ctx.workspaceId, ctx.userId);
      return { success: true, data: await prisma.publishPost.findUniqueOrThrow({ where: { id: post.id } }) };
    }
    if (!EDITABLE.includes(post.status) || post.externalPostId) {
      return reply.status(409).send({ success: false, error: 'This post already went out, so it can no longer be changed.' });
    }
    const data: Prisma.PublishPostUpdateInput = {};
    if (parsed.data.captionText !== undefined) {
      const validation = validatePostForPlatform({ platform: post.platform, durationSec: post.clipJob.durationSec, captionText: parsed.data.captionText });
      if (!validation.valid) return reply.status(400).send({ success: false, error: validation.errors.join(' ') });
      data.captionText = parsed.data.captionText;
    }
    if (parsed.data.scheduledFor !== undefined) {
      const at = parsed.data.scheduledFor === null ? null : new Date(parsed.data.scheduledFor);
      if (at) {
        const problem = scheduleProblem(at);
        if (problem) return reply.status(400).send({ success: false, error: problem });
        // A post that already has a time can be moved on any plan; giving one its first time is part of Starter.
        const refusal = post.scheduledFor ? null : await automationRefusal(prisma, ctx.workspaceId, 'SCHEDULE');
        if (refusal) return reply.status(402).send(refusal);
      }
      const approved = post.clipJob.approvalStatus === 'APPROVED';
      data.scheduledFor = at;
      // A person picking a time starts the retry count again.
      data.publishAttempts = 0;
      if (post.status !== 'BLOCKED') {
        // An approved clip waits for the time; one still in review keeps the time for when it is approved.
        data.status = at && approved ? 'SCHEDULED' : 'AWAITING_APPROVAL';
        data.errorMessage = null;
      }
    }
    const updated = await prisma.publishPost.updateMany({
      where: { id: post.id, status: post.status, externalPostId: null }, data: data as Prisma.PublishPostUpdateManyMutationInput,
    });
    if (!updated.count) return reply.status(409).send({ success: false, error: 'This post changed meanwhile. Reload and try again.' });
    await logAudit('POST_UPDATED', 'PublishPost', post.id, {
      ...(data.captionText !== undefined ? { caption: true } : {}),
      ...(parsed.data.scheduledFor !== undefined ? { scheduledFor: parsed.data.scheduledFor } : {}),
    }, ctx.workspaceId, ctx.userId);
    return { success: true, data: await prisma.publishPost.findUniqueOrThrow({ where: { id: post.id } }) };
  });

  /**
   * The caption for each picked account the clip does not post to yet: the words given for it, or its own title and
   * hashtags as automatic posts get them (its posting rule's layout and hashtags when it has one). Cached trends
   * only; a request never waits for a lookup.
   */
  async function captionsForAccounts(workspaceId: string, clip: ClipToPost, accounts: readonly { id: string; platform: string }[],
    given: ReadonlyMap<string, string>) {
    const captions = new Map(given);
    const already = new Set(clip.publishPosts.filter((post) => !calledOff(post)).map((post) => post.socialAccountId));
    const open = accounts.filter((account) => !already.has(account.id) && !given.has(account.id));
    if (!open.length) return captions;
    const trends = clipTrends(await creatorTrends(prisma, clip.creator, { wait: false }),
      { transcript: clip.transcript, title: clip.title }, clip.creator);
    const campaignTags = await campaignHashtagsForClip(prisma, workspaceId, clip.creatorId, clip.createdAt);
    // The creator's brand rules hold for words nobody typed.
    const onBrand = (caption: string) => evaluateClipCompliance({
      transcript: clip.transcript, caption, disallowLogos: clip.creator.disallowLogos, hasAddedLogos: false,
      requiredTopics: JSON.parse(clip.creator.requiredTopicsJson) as string[], bannedKeywords: JSON.parse(clip.creator.bannedKeywordsJson) as string[],
    }).passed;
    const otherCaptions = [...clip.publishPosts.map((post) => post.captionText), ...given.values()];
    for (const account of open) {
      const rule = clip.creator.routes.find((route) => route.socialAccountId === account.id);
      const tags = [...new Set([...JSON.parse(clip.creator.tagsJson) as string[], ...JSON.parse(rule?.hashtagsJson ?? '[]') as string[]]
        .map((tag) => (tag.startsWith('#') ? tag : `#${tag.replace(/\s+/g, '')}`)).concat(campaignTags))];
      const { captionText } = postCaption({
        template: rule?.captionTemplate ?? '{hook} {tags}', title: clip.title, tags, platform: account.platform, clipId: clip.id, trends, transcript: clip.transcript,
        otherCaptions, creatorName: clip.creator.displayName, category: clip.highlight?.category,
        accept: (caption) => onBrand(caption)
          && validatePostForPlatform({ platform: account.platform, durationSec: clip.durationSec, captionText: caption }).valid,
      });
      captions.set(account.id, captionText);
      otherCaptions.push(captionText);
    }
    return captions;
  }

  // The captions picked accounts would get, for a person to read and change before posting. Saves and posts nothing.
  app.post('/api/v1/clips/:clipId/posts/preview', async (request, reply) => {
    const ctx = await requirePermission(prisma, request, reply, 'post.schedule');
    if (!ctx) return;
    const { clipId } = request.params as { clipId: string };
    const parsed = PreviewCaptionsRequestSchema.safeParse(request.body);
    if (!parsed.success) return reply.status(400).send({ success: false, error: parsed.error.issues[0]?.message ?? 'Pick at least one account.' });
    const clip = await prisma.clipJob.findFirst({ where: { id: clipId, workspaceId: ctx.workspaceId }, select: CLIP_TO_POST });
    if (!clip) return reply.status(404).send({ success: false, error: 'That clip no longer exists.' });
    const ids = [...new Set(parsed.data.socialAccountIds)];
    const accounts = inOrder(ids, await prisma.socialAccount.findMany({
      where: { workspaceId: ctx.workspaceId, id: { in: ids } }, select: { id: true, platform: true },
    }));
    return { success: true, data: { captions: Object.fromEntries(await captionsForAccounts(ctx.workspaceId, clip, accounts, new Map())) } };
  });

  /**
   * Post one clip to accounts a person picks, without a posting rule: the direct "post this clip there"
   * path. An approved clip goes out now (or waits for its time); a clip still in review gets its posts
   * ready and they go out when it is approved. Optionally the creator's future clips follow (a rule per
   * account, added without back-filling older clips).
   */
  app.post('/api/v1/clips/:clipId/posts', async (request, reply) => {
    const ctx = await requirePermission(prisma, request, reply, 'post.schedule');
    if (!ctx) return;
    const { clipId } = request.params as { clipId: string };
    const parsed = PostClipRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ success: false, error: parsed.error.issues[0]?.message ?? 'Check the accounts, caption and time.' });
    }
    const d = parsed.data;
    const clip = await prisma.clipJob.findFirst({
      where: { id: clipId, workspaceId: ctx.workspaceId },
      select: CLIP_TO_POST,
    });
    if (!clip) return reply.status(404).send({ success: false, error: 'That clip no longer exists.' });
    if (clip.archivedAt) return reply.status(409).send({ success: false, error: 'Restore this clip from the archive before posting it.' });
    if (['FAILED', 'CANCELLED', 'TIMED_OUT'].includes(clip.executionStatus)) {
      return reply.status(409).send({ success: false, error: 'This clip could not be made, so there is nothing to post.' });
    }
    if (!clip.compliancePassed || ['REJECTED', 'DISQUALIFIED'].includes(clip.approvalStatus)) {
      return reply.status(409).send({ success: false, error: 'Only clips that pass your brand rules and were not rejected can be posted.' });
    }
    const at = d.scheduledFor ? new Date(d.scheduledFor) : null;
    if (at) {
      const problem = scheduleProblem(at);
      if (problem) return reply.status(400).send({ success: false, error: problem });
      const refusal = await automationRefusal(prisma, ctx.workspaceId, 'SCHEDULE');
      if (refusal) return reply.status(402).send(refusal);
    }
    const ids = [...new Set(d.socialAccountIds)];
    const accounts = inOrder(ids, await prisma.socialAccount.findMany({
      where: { workspaceId: ctx.workspaceId, id: { in: ids } },
      select: { id: true, platform: true, accountHandle: true, status: true, integrationMode: true },
    }));
    if (accounts.length !== ids.length) {
      return reply.status(404).send({ success: false, error: 'One of those accounts is no longer connected to this workspace.' });
    }
    const signedOut = accounts.find((a) => a.status !== 'CONNECTED');
    if (signedOut) return reply.status(409).send({ success: false, error: `Sign in to ${signedOut.accountHandle} again before posting to it.` });

    const already = new Set(clip.publishPosts.filter((post) => !calledOff(post)).map((post) => post.socialAccountId));
    const given = new Map<string, string>();
    for (const account of accounts) {
      const words = d.captions?.[account.id] ?? d.captionText;
      if (words) given.set(account.id, words);
    }
    const captions = await captionsForAccounts(ctx.workspaceId, clip, accounts, given);
    for (const account of accounts) {
      const captionText = captions.get(account.id);
      // Already posting there, so nothing new is made for it.
      if (captionText === undefined) continue;
      const check = validatePostForPlatform({ platform: account.platform, durationSec: clip.durationSec, captionText });
      if (!check.valid) {
        const name = (SOCIAL_PLATFORM_NAMES as Record<string, string>)[account.platform] ?? account.platform;
        return reply.status(400).send({ success: false, error: `${name} (${account.accountHandle}): ${check.errors.join(' ')}` });
      }
    }

    let approved = clip.approvalStatus === 'APPROVED' && clip.executionStatus === 'COMPLETED';
    const created: string[] = [];
    let skipped = 0;
    for (const account of accounts) {
      const captionText = captions.get(account.id);
      if (already.has(account.id) || captionText === undefined) { skipped += 1; continue; }
      const cancelled = clip.publishPosts.find((post) => post.socialAccountId === account.id && calledOff(post));
      if (cancelled) await prisma.publishPost.deleteMany({ where: { id: cancelled.id, status: 'CANCELLED', externalPostId: null, attempts: { none: MAYBE_LIVE } } });
      try {
        const post = await prisma.publishPost.create({
          data: {
            workspaceId: ctx.workspaceId, clipJobId: clip.id, socialAccountId: account.id, platform: account.platform,
            idempotencyKey: `clip-${clip.id}-acct-${account.id}`, captionText, scheduledFor: at,
            status: approved && at ? 'SCHEDULED' : 'AWAITING_APPROVAL', executionMode: account.integrationMode,
          },
          select: { id: true },
        });
        created.push(post.id);
      } catch (error) {
        // Another request added the same post first.
        if ((error as { code?: string }).code !== 'P2002') throw error;
        skipped += 1;
      }
    }

    if (!approved && created.length) {
      // Approved while these posts were being made: that approval did not see them, so they follow it here.
      const now = await prisma.clipJob.findUnique({ where: { id: clip.id }, select: { approvalStatus: true, executionStatus: true } });
      approved = now?.approvalStatus === 'APPROVED' && now.executionStatus === 'COMPLETED';
      if (approved && at) {
        await prisma.publishPost.updateMany({
          where: { id: { in: created }, status: 'AWAITING_APPROVAL', externalPostId: null }, data: { status: 'SCHEDULED' },
        });
      }
    }

    let published = 0;
    if (approved && !at) {
      for (const id of created) {
        const result = await executePublishPost(id, ctx.workspaceId, ctx.userId);
        if (result && ['SUBMITTED', 'PUBLISHED_LIVE', 'PUBLISHED_SANDBOX'].includes(result.status)) published += 1;
      }
    }

    let routed = 0;
    if (d.alsoRouteFuture) {
      for (const account of accounts) {
        const rule = await prisma.creatorRouteRule.findFirst({ where: { creatorId: clip.creatorId, socialAccountId: account.id } });
        if (!rule) {
          await prisma.creatorRouteRule.create({ data: { workspaceId: ctx.workspaceId, creatorId: clip.creatorId, socialAccountId: account.id } });
          routed += 1;
        } else if (!rule.enabled) {
          await prisma.creatorRouteRule.update({ where: { id: rule.id }, data: { enabled: true } });
          routed += 1;
        }
      }
    }

    await logAudit('CLIP_POSTS_ADDED', 'ClipJob', clip.id, {
      accounts: created.length, skipped, scheduledFor: at?.toISOString() ?? null, routed,
    }, ctx.workspaceId, ctx.userId);
    return reply.status(201).send({
      success: true,
      data: { created: created.length, skipped, published, routed, waitingForApproval: !approved, scheduledFor: at?.toISOString() ?? null },
    });
  });

  app.post('/api/v1/publish-queue/:postId/cancel', async (request, reply) => {
    const ctx = await requirePermission(prisma, request, reply, 'post.schedule');
    if (!ctx) return;
    const { postId } = request.params as { postId: string };
    const existing = await prisma.publishPost.findFirst({ where: { id: postId, workspaceId: ctx.workspaceId } });
    const heldBy = existing ? schedulingPlatform(existing) : null;
    if (heldBy) {
      const problem = await changePlatformSchedule(prisma, postId, ctx.workspaceId, null);
      if (problem) return reply.status(409).send({ success: false, error: problem });
      await logAudit('POST_CANCELLED', 'PublishPost', postId, { heldBy, outcome: heldBy === 'YouTube' ? 'kept private' : 'removed' }, ctx.workspaceId, ctx.userId);
      return { success: true, data: await prisma.publishPost.findUniqueOrThrow({ where: { id: postId } }) };
    }
    // Cancelled already (a second click): that is what was asked for.
    if (existing?.status === 'CANCELLED') return { success: true, data: existing };
    const cancelled = await prisma.publishPost.updateMany({
      where: { id: postId, workspaceId: ctx.workspaceId, status: { in: EDITABLE }, externalPostId: null },
      // A post that may be live keeps saying so.
      data: { status: 'CANCELLED', errorMessage: existing?.errorMessage === UNCONFIRMED_MESSAGE ? UNCONFIRMED_MESSAGE : null },
    });
    if (!cancelled.count) {
      const exists = await prisma.publishPost.findFirst({ where: { id: postId, workspaceId: ctx.workspaceId }, select: { id: true } });
      return exists
        ? reply.status(409).send({ success: false, error: 'This post already went out, so it can no longer be cancelled.' })
        : reply.status(404).send({ success: false, error: 'That post no longer exists.' });
    }
    await logAudit('POST_CANCELLED', 'PublishPost', postId, {}, ctx.workspaceId, ctx.userId);
    return { success: true, data: await prisma.publishPost.findUniqueOrThrow({ where: { id: postId } }) };
  });

  // Posts placed on a calendar: when they went out, or when they are set to go out.
  app.get('/api/v1/calendar', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'VIEWER');
    if (!ctx) return;
    const parsed = CalendarQuerySchema.safeParse(request.query);
    if (!parsed.success) return reply.status(400).send({ success: false, error: parsed.error.flatten() });
    const from = new Date(parsed.data.from);
    const to = new Date(parsed.data.to);
    let creatorIds: string[] | undefined;
    if (parsed.data.campaignId) {
      const campaign = await prisma.campaign.findFirst({
        where: { id: parsed.data.campaignId, workspaceId: ctx.workspaceId }, select: { creators: { select: { creatorId: true } } },
      });
      if (!campaign) return reply.status(404).send({ success: false, error: 'That campaign no longer exists.' });
      creatorIds = campaign.creators.map((c) => c.creatorId);
    }
    const posts = await prisma.publishPost.findMany({
      where: {
        workspaceId: ctx.workspaceId,
        ...(parsed.data.accountId ? { socialAccountId: parsed.data.accountId } : {}),
        ...(creatorIds ? { clipJob: { creatorId: { in: creatorIds } } } : {}),
        status: { not: 'CANCELLED' },
        OR: [
          { publishedAt: { gte: from, lt: to } },
          { publishedAt: null, scheduledFor: { gte: from, lt: to } },
        ],
      },
      include: {
        clipJob: { select: { id: true, title: true, durationSec: true, thumbnailKey: true, outputFormat: true, approvalStatus: true, creator: { select: { displayName: true } } } },
        socialAccount: { select: { id: true, platform: true, accountName: true, accountHandle: true, avatarUrl: true } },
      },
      orderBy: [{ scheduledFor: 'asc' }, { publishedAt: 'asc' }],
      take: 1000,
    });
    const storage = getS3StorageConfig(true);
    return {
      success: true,
      data: posts.map((p) => ({
        id: p.id, status: p.status, platform: p.platform, captionText: p.captionText, errorMessage: p.errorMessage,
        at: (p.publishedAt ?? p.scheduledFor)!.toISOString(), scheduledFor: p.scheduledFor, publishedAt: p.publishedAt,
        // A post waiting on YouTube or Facebook can still be moved (the platform moves it) or cancelled.
        editable: (EDITABLE.includes(p.status) && !p.externalPostId) || Boolean(schedulingPlatform(p)),
        onYouTube: schedulingPlatform(p) === 'YouTube',
        heldBy: schedulingPlatform(p),
        clip: {
          id: p.clipJob.id, title: p.clipJob.title, durationSec: p.clipJob.durationSec, approvalStatus: p.clipJob.approvalStatus,
          creatorName: p.clipJob.creator.displayName, outputFormat: p.clipJob.outputFormat,
          thumbnailUrl: storage && p.clipJob.thumbnailKey
            ? createPresignedS3Url({ config: storage, method: 'GET', objectKey: p.clipJob.thumbnailKey, expiresSec: 3600 }) : null,
        },
        account: p.socialAccount,
      })),
    };
  });

  // ============================================================================
  // Pipeline Status & Post Analytics
  // ============================================================================

  /** What the clipping engine is doing right now, from "found on the channel" to "ready for review". */
  app.get('/api/v1/pipeline/status', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'VIEWER');
    if (!ctx) return;
    return { success: true, data: await getPipelineStatus(prisma, ctx.workspaceId) };
  });

  /** How fast each step went over the last 30 days: recording found to first clip, ready to approved, approved to posted. */
  app.get('/api/v1/pipeline/speed', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'VIEWER');
    if (!ctx) return;
    return { success: true, data: await pipelineSpeed(prisma, ctx.workspaceId) };
  });

  /** For each clip (`ids`, up to 50): every account it posts to, whether it can post there and why not. */
  app.get('/api/v1/clips/destinations', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'VIEWER');
    if (!ctx) return;
    const { ids } = request.query as { ids?: string };
    const clipIds = (ids ?? '').split(',').map((id) => id.trim()).filter((id) => /^[\w-]{1,64}$/.test(id));
    return { success: true, data: clipIds.length ? await clipDestinations(prisma, ctx.workspaceId, clipIds) : [] };
  });

  /** For each clip (`ids`, up to 50): accounts that already have it, or the same moment, or will get it. */
  app.get('/api/v1/clips/repeats', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'VIEWER');
    if (!ctx) return;
    const { ids } = request.query as { ids?: string };
    const clipIds = (ids ?? '').split(',').map((id) => id.trim()).filter((id) => /^[\w-]{1,64}$/.test(id));
    return { success: true, data: clipIds.length ? Object.fromEntries(await repeatPosts(prisma, ctx.workspaceId, clipIds)) : {} };
  });

  /** Outcome of recordings that just finished: clips ready for review, or why none were made. */
  app.get('/api/v1/pipeline/outcomes', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'VIEWER');
    if (!ctx) return;
    const { ids } = request.query as { ids?: string };
    const videoIds = (ids ?? '').split(',').map((id) => id.trim()).filter((id) => /^[\w-]{1,64}$/.test(id));
    return { success: true, data: videoIds.length ? await getPipelineOutcomes(prisma, ctx.workspaceId, videoIds) : [] };
  });

  // Dashboard refresh: only posts not checked in the last six hours are fetched from their platforms.
  // Real posts only ever show platform numbers; sandbox posts keep simulated demo data.
  app.post('/api/v1/analytics/sync-metrics', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'MEMBER');
    if (!ctx) return;
    const result = await refreshStaleMetrics(prisma, ctx.workspaceId);
    return { success: true, data: { syncedCount: result.refreshed, outcomes: result.outcomes } };
  });

  // Filters come from the query string: from/to (UTC days), platform, campaignId, creatorId, accountId.
  const analyticsQuery = (request: { query: unknown }) => {
    const raw = Object.fromEntries(Object.entries((request.query ?? {}) as Record<string, string>).filter(([, value]) => value !== ''));
    return AnalyticsQuerySchema.safeParse(raw);
  };
  const badFilter = (error: { issues: { message: string }[] }) =>
    ({ success: false, error: error.issues[0]?.message ?? 'Check the filters and try again.' });

  app.get('/api/v1/analytics', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'VIEWER');
    if (!ctx) return;
    const query = analyticsQuery(request);
    if (!query.success) return reply.status(400).send(badFilter(query.error));
    return { success: true, data: await buildAnalytics(prisma, ctx.workspaceId, query.data) };
  });

  app.get('/api/v1/analytics/export', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'VIEWER');
    if (!ctx) return;
    const query = analyticsQuery(request);
    if (!query.success) return reply.status(400).send(badFilter(query.error));
    const csv = await analyticsCsv(prisma, ctx.workspaceId, query.data);
    const stamp = new Date().toISOString().slice(0, 10);
    return reply
      .header('Content-Type', 'text/csv; charset=utf-8')
      .header('Content-Disposition', `attachment; filename="clip-network-analytics-${stamp}.csv"`)
      .send(csv);
  });
}
