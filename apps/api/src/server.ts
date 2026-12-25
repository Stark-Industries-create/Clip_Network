import { randomUUID } from 'node:crypto';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import cors from '@fastify/cors';
import { PrismaClient } from '@prisma/client';
import {
  AcceptInviteRequestSchema,
  AdminUpdateUserStatusSchema,
  BillingWebhookPayloadSchema,
  CancelSubscriptionRequestSchema,
  ChangePasswordRequestSchema,
  CheckoutPlanRequestSchema,
  CompleteOnboardingRequestSchema,
  CreateApiKeyRequestSchema,
  CreateSupportTicketRequestSchema,
  ForgotPasswordRequestSchema,
  InviteMemberRequestSchema,
  LoginRequestSchema,
  NotificationPreferencesSchema,
  AcceptTermsRequestSchema,
  hasAcceptedTerms,
  TERMS_UPDATED_AT,
  RegisterRequestSchema,
  ResetPasswordRequestSchema,
  planFor,
  SAAS_PLANS,
  UpdateMemberRoleRequestSchema,
  SetClientCampaignsRequestSchema,
  UpdateProfileRequestSchema,
  VerifyEmailRequestSchema,
  type PlanTier,
} from '@clip-network/shared';
import { SFX_PRESETS } from '@clip-network/clip-engine';
import {
  computeWebhookSignature,
  generateOpaqueToken,
  hashPassword,
  requireAuth,
  resolveAuthContext,
  requireSuperAdmin,
  sha256Hex,
  hasBillingWebhookSecret,
  verifyPasswordAsync,
  verifyWebhookSignature,
} from './auth.js';
import {
  changeCreemSubscriptionPlan,
  createCreemCheckout,
  createCreemPortalSession,
  creemProductInterval,
  creemYearlyAvailability,
  getCreemProductIdForPlan,
  getCreemSubscriptionProductId,
  isCreemConfigured,
  isCreemCustomerId,
  scheduleCreemCancellation,
  verifyCreemWebhook,
} from './integrations/creem.js';
import { handleCreemEvent } from './services/creem-billing.js';
import { signupAttribution } from './services/signup-attribution.js';
import { linkReferral, referralSummary } from './services/referrals.js';
import { isLiveEmailConfigured, sendTransactionalEmail } from './integrations/email.js';
import { publishClipPost } from './engines/distribution/publish-clip.js';
import { getS3StorageConfig } from './integrations/storage.js';
import { rememberAccount, repeatAccountRefusal, signupRefusal } from './services/signup-checks.js';
import { automationRefusal, effectivePlan, ensureCurrentBillingPeriod, getUtcBillingMonthStart, planLimitError, withEffectiveLimits } from './billing-period.js';

import { registerDirectSocialRoutes } from './integrations/direct-social-routes.js';
import { directPublishingConfigured } from './integrations/direct-social.js';
import { registerChatActivityRoutes } from './services/chat-activity.js';
import { ChatAggregator, kickPublicKeySource, registerChatConnectorRoutes, startChatFlush } from './services/chat-connectors.js';
import { registerGoogleAuthRoutes } from './integrations/google-auth.js';
import { registerCampaignRoutes } from './engines/campaign/routes.js';
import { permissionsFor } from './permissions.js';
import { registerEditingRoutes } from './engines/editing/routes.js';
import { registerReplayRoutes } from './engines/editing/replays.js';
import { registerDemoProjectRoutes } from './engines/editing/demo-projects.js';
import { onboardingVariant } from './services/retention-metrics.js';
import type { RecordingInfo, RecordingLink } from './engines/editing/recording-sources.js';
import { registerNotificationRoutes } from './notification-routes.js';
import { registerDeletionRoutes } from './deletion-routes.js';
import { registerAccountExportRoutes } from './account-export-routes.js';
import { registerClientErrorRoutes } from './client-error-routes.js';
import { registerWaitlistRoutes, signupAllowed, WAITLIST_CLOSED_MESSAGE } from './waitlist-routes.js';
import { registerPublicMomentRoutes } from './public-moments-routes.js';
import { registerPublicStepRoutes } from './public-steps-routes.js';
import { registerShareRoutes } from './share-routes.js';
import { reportError } from './services/error-monitor.js';
import { cancelAccountDeletion, ensureOwnWorkspace } from './services/data-deletion.js';
import { registerCostlyRouteLimits, SharedRateLimiter } from './services/rate-limit.js';
import { registerEditingStyleRoutes } from './engines/editing/style-routes.js';
import { registerMediaRoutes } from './engines/editing/media-routes.js';
import { registerEditorRoutes } from './engines/editing/editor-routes.js';
import { registerDistributionRoutes } from './engines/distribution/routes.js';
import { runCampaignEngine } from './engines/campaign/service.js';
import { registerSuperAdminControlCenterRoutes } from './admin-routes.js';
import { refreshPlatformSettings } from './platform-settings.js';
import { registerAdminIntegrationRoutes } from './admin-integrations.js';
import { registerAdminConsoleRoutes } from './admin-console-routes.js';
import { registerAdminEmailRoutes } from './admin-email-routes.js';
import { registerEmailLinkRoutes } from './services/email-links.js';
import { registerMarketingRoutes } from './marketing-routes.js';
import { registerCaptionOptionRoutes } from './engines/trends/caption-routes.js';
import { countryFromRequest } from './services/geo-country.js';
import { autoApproveClips, resumePlanHolds } from './engines/distribution/pipeline.js';
import { postingPaused } from './services/posting-pause.js';
import { recordRoute, routeKey } from './services/route-stats.js';
import { clearSessionCookie, exposeTokenInBody, registerCookieCsrfGuard, setSessionCookie } from './session-cookie.js';
import { createLoginChallenge, registerTwoFactorRoutes } from './two-factor.js';

function slugifyWorkspace(name: string): string {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 36);
  return `${base || 'workspace'}-${randomUUID().slice(0, 6)}`;
}

export function buildServer(prisma: PrismaClient, options: {
  /** Looks a pasted replay up on its platform; tests replace it so they never reach the network. */
  lookupRecording?: (link: RecordingLink) => Promise<RecordingInfo | null>;
} = {}): FastifyInstance {
  const isProd = process.env['NODE_ENV'] === 'production';
  // Raw invite/reset/verification tokens are returned in responses only for local development and
  // tests. Any other NODE_ENV (unset, staging, typo) fails closed.
  const exposeDevTokens = process.env['NODE_ENV'] === 'development' || process.env['NODE_ENV'] === 'test';
  // Browsers may call the API only from the app's own origin, the public site's (its waitlist form, when the
  // site is on its own domain) and localhost while developing.
  const allowedOrigins = new Set([
    process.env['PUBLIC_APP_URL']?.trim(),
    process.env['PUBLIC_SITE_URL']?.trim(),
    ...(process.env['CORS_ALLOWED_ORIGINS'] ?? '').split(','),
    ...(isProd ? [] : ['http://localhost:3100', 'http://127.0.0.1:3100', 'http://localhost:3000']),
  ].map(origin => origin?.trim().replace(/\/$/, '')).filter(Boolean));
  // Behind proxies (Caddy then nginx in production) every request would otherwise appear to come
  // from the proxy, so per-IP limits like sign-in throttling would be shared by all users.
  // TRUST_PROXY_HOPS is how many proxies sit in front of the API; client X-Forwarded-For beyond them is ignored.
  const trustedHops = Number(process.env['TRUST_PROXY_HOPS'] ?? 0);
  const app = Fastify({
    ...(Number.isSafeInteger(trustedHops) && trustedHops > 0
      ? { trustProxy: (_address: string, hop: number) => hop < trustedHops } : {}),
    logger: isProd
      ? {
          level: process.env['LOG_LEVEL'] ?? 'info',
          redact: [
            'req.headers.authorization',
            'req.headers["x-api-key"]',
            'req.headers["x-source-connector-token"]',
            'req.headers.cookie',
            '*.password',
            '*.token',
          ],
        }
      : false,
  });

  // Never leak stack traces, Prisma internals, or secrets in HTTP 500 responses
  app.setErrorHandler((err, request, reply) => {
    const statusCode =
      typeof (err as { statusCode?: number }).statusCode === 'number'
        ? (err as { statusCode: number }).statusCode
        : 500;
    const msg = err instanceof Error ? err.message : 'Unknown error';
    if (statusCode >= 500) {
      app.log.error({ err: msg }, 'Unhandled internal server error');
      const workspace = request.headers['x-workspace-id'];
      void reportError(err, 'api', {
        where: `${request.method} ${request.routeOptions.url ?? 'unknown route'}`,
        workspaceId: typeof workspace === 'string' ? workspace.slice(0, 64) : null,
      });
      return reply.status(500).send({
        success: false,
        errorCode: 'INTERNAL_SERVER_ERROR',
        error: 'Something went wrong on our side. Try again, or contact support if it keeps happening.',
      });
    }
    // Non-500 errors that reach here come from Fastify itself (FST_ERR_* body, content-type, size
    // and validation errors); route handlers reply with their own messages. Log the detail, show plain English.
    app.log.warn({ err: msg, code: (err as { code?: string }).code, statusCode }, 'Request rejected');
    return reply.status(statusCode).send({
      success: false,
      errorCode: 'REQUEST_ERROR',
      error: statusCode === 413
        ? 'That file or request is too large.'
        : 'Something in the request was invalid. Refresh the page and try again.',
    });
  });
  void app.register(cors, {
    // Requests without an Origin (server-to-server, curl, webhooks) are not affected by CORS.
    origin: (origin, callback) => callback(null, !origin || allowedOrigins.has(origin.replace(/\/$/, ''))),
    allowedHeaders: [
      'Content-Type',
      'Authorization',
      'X-Api-Key',
      'X-Workspace-Id',
      'x-billing-signature',
    ],
    // @fastify/cors 11 allows only GET, HEAD and POST by default; the web app also sends PUT, PATCH and DELETE.
    methods: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    // Lets the web player label the caption track with the creator's spoken language.
    exposedHeaders: ['X-Caption-Language'],
    // The browser session is an httpOnly cookie, sent only to the allowed origins above.
    credentials: true,
  });
  // Cookie-authenticated writes must come from the app's own origin (CSRF).
  registerCookieCsrfGuard(app, allowedOrigins);

  // Preserve exact raw bytes for billing webhook signature verification while parsing JSON normally
  app.addContentTypeParser(
    'application/json',
    { parseAs: 'buffer' },
    (req, body: Buffer, done) => {
      (req as { rawBody?: Buffer }).rawBody = body;
      if (!body || body.length === 0) {
        done(null, {});
        return;
      }
      try {
        done(null, JSON.parse(body.toString('utf8')));
      } catch (err) {
        // Malformed JSON is the client's mistake: answer 400, not 500.
        (err as Error & { statusCode?: number }).statusCode = 400;
        done(err as Error, undefined);
      }
    },
  );

  // Shared by every API process through the database, so limits hold behind a load balancer and across restarts.
  const authRateLimiter = new SharedRateLimiter(prisma, 'auth', 30, 60_000);
  // Per-account limits stop credential stuffing from rotating IPs and email-bombing one address.
  const accountRateLimiter = new SharedRateLimiter(prisma, 'account', 20, 15 * 60_000);
  const loginEmailCeiling = new SharedRateLimiter(prisma, 'login-email', 100, 15 * 60_000);
  const emailSendLimiter = new SharedRateLimiter(prisma, 'email-send', 5, 15 * 60_000);
  registerCostlyRouteLimits(app, prisma);

  /** Sends 429 and returns true when any key is over its limit. */
  async function rateLimited(reply: FastifyReply, checks: [SharedRateLimiter, string][]) {
    for (const [limiter, key] of checks) {
      const rate = await limiter.check(key);
      if (!rate.allowed) {
        void reply.status(429).send({ success: false, errorCode: 'RATE_LIMITED', error: `Too many requests. Retry in ${rate.retryAfterSec}s.` });
        return true;
      }
    }
    return false;
  }

  async function trackConversion(eventName: string, workspaceId?: string, metadata: unknown = {}) {
    await prisma.conversionEvent
      .create({
        data: {
          workspaceId: workspaceId ?? null,
          eventName,
          metadataJson: JSON.stringify(metadata),
        },
      })
      .catch(() => {});
  }

  // Pick up integration credentials a super admin saved, including from another API instance.
  app.addHook('onRequest', async () => { await refreshPlatformSettings(prisma); });

  // How long each route takes and how big its answers are (admin System health). Keyed by the route template,
  // so IDs never become keys. CORS preflights and the health check itself are left out.
  app.addHook('onResponse', async (request, reply) => {
    if (request.method === 'OPTIONS') return;
    const template = request.routeOptions.url;
    if (template === '/api/v1/admin/console/health' || template === '/api/health' || template === '/api/readyz') return;
    recordRoute(routeKey(request.method, template, reply.statusCode), reply.elapsedTime,
      Number(reply.getHeader('content-length')) || 0, reply.statusCode);
  });

  app.addHook('onSend', async (request, reply, payload) => {
    // A plan limit hit (every limit answers 402): a LIMIT_REACHED funnel event, at most once a day per workspace.
    if (reply.statusCode === 402) void recordLimitReached(request, payload);
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('X-Frame-Options', 'DENY');
    reply.header('Referrer-Policy', 'strict-origin-when-cross-origin');
    return payload;
  });

  async function recordLimitReached(request: FastifyRequest, payload: unknown) {
    try {
      const ctx = await resolveAuthContext(prisma, request);
      if (!ctx?.workspaceId) return;
      const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
      const recent = await prisma.conversionEvent.findFirst({
        where: { workspaceId: ctx.workspaceId, eventName: 'LIMIT_REACHED', createdAt: { gte: since } }, select: { id: true },
      });
      if (recent) return;
      let code: string | null = null;
      if (typeof payload === 'string') {
        try { code = (JSON.parse(payload) as { errorCode?: string }).errorCode ?? null; } catch { /* not JSON */ }
      }
      await trackConversion('LIMIT_REACHED', ctx.workspaceId, { errorCode: code, path: request.routeOptions?.url ?? null });
    } catch (error) {
      request.log.warn({ err: error }, 'Recording a plan limit hit failed');
    }
  }

  async function logAudit(
    action: string,
    entityType: string,
    entityId: string,
    details: unknown,
    workspaceId?: string,
    userId?: string,
  ) {
    await prisma.auditLog.create({
      data: {
        workspaceId: workspaceId ?? null,
        userId: userId ?? null,
        action,
        entityType,
        entityId,
        details: JSON.stringify(details),
      },
    });
  }

  async function executePublishPost(postId: string, workspaceId: string, userId?: string, sendTikTokDraft = false) {
    const result = await publishClipPost(prisma, postId, workspaceId, sendTikTokDraft);
    if (!result?.dispatched || !['PUBLISHED_LIVE', 'PUBLISHED_SANDBOX'].includes(result.post.status)) return result?.post ?? null;
    const { post: updated } = result;
    const post = await prisma.publishPost.findUniqueOrThrow({
      where: { id: updated.id }, include: { clipJob: true, socialAccount: true },
    });
    const { executionMode, externalPostId } = updated;
    // Seed simulated telemetry for sandbox posts.
    if (updated.status === 'PUBLISHED_SANDBOX') {
      const seed = post.id.split('').reduce((acc, ch) => acc + ch.charCodeAt(0), 0);
      const baseViews = 1200 + (seed % 4800) + post.clipJob.complianceScore * 25;
      const baseLikes = Math.round(baseViews * (0.06 + ((seed % 5) * 0.01)));
      const baseComments = Math.round(baseLikes * 0.09);
      const baseShares = Math.round(baseLikes * 0.16);
      await prisma.postMetricSnapshot.create({
        data: {
          workspaceId,
          publishPostId: updated.id,
          views: baseViews,
          likes: baseLikes,
          comments: baseComments,
          shares: baseShares,
          watchTimeAvgSec: Math.round(Math.min(post.clipJob.durationSec, 11 + (seed % 14)) * 10) / 10,
          completionRatePct: Math.min(96, 52 + (seed % 34)),
          sourceMode: 'SANDBOX_SIMULATED',
        },
      });
    }

    await logAudit(
      'PUBLISH_POST_EXECUTED',
      'PublishPost',
      updated.id,
      {
        platform: updated.platform,
        executionMode,
        externalPostId,
        accountHandle: post.socialAccount.accountHandle,
      },
      workspaceId,
      userId,
    );

    return updated;
  }

  // ============================================================================
  // 0. Health & Public Catalog
  // ============================================================================

  app.get('/api/livez', async () => ({ success: true }));
  app.get('/api/readyz', async (_request, reply) => {
    try {
      await prisma.directSocialConnection.findFirst({ select: { stateHash: true } });
      return { success: true };
    } catch {
      return reply.code(503).send({ success: false, error: 'Clip Network is temporarily unavailable. Try again shortly.' });
    }
  });

  app.get('/api/health', async () => {
    await prisma.$queryRaw`SELECT 1`;
    return {
      success: true,
      service: '@clip-network/api',
      version: '2.1.0-commercial',
      database: 'connected',
      billingMode: isCreemConfigured() ? 'CREEM' : isProd ? 'DISABLED' : 'SANDBOX_WEBHOOK',
      publishingMode: directPublishingConfigured() ? 'LIVE_OAUTH' : 'SANDBOX_SIMULATED',
      emailMode: isLiveEmailConfigured() ? 'RESEND_LIVE' : 'SANDBOX_LOG',
      storageMode: getS3StorageConfig() ? 'S3_LIVE' : 'LOCAL_SANDBOX',
      sfxPresets: Object.values(SFX_PRESETS).map((p) => p.id),
    };
  });

  app.get('/api/v1/billing/plans', async () => ({
    success: true,
    data: Object.values(SAAS_PLANS),
  }));

  // ============================================================================
  // 1. Authentication, Registration, Email Verification, Password & Onboarding
  // ============================================================================

  app.post('/api/v1/auth/register', async (request, reply) => {
    const rate = await authRateLimiter.check(`register:${request.ip}`);
    if (!rate.allowed) {
      return reply.status(429).send({
        success: false,
        errorCode: 'RATE_LIMITED',
        error: `Too many requests. Retry in ${rate.retryAfterSec}s.`,
      });
    }

    const parsed = RegisterRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({
        success: false,
        errorCode: 'VALIDATION_ERROR',
        error: parsed.error.flatten(),
      });
    }

    const d = parsed.data;
    const normalizedEmail = d.email.toLowerCase();
    const existing = await prisma.user.findUnique({ where: { email: normalizedEmail } });
    if (existing) {
      return reply.status(409).send({
        success: false,
        errorCode: 'EMAIL_ALREADY_EXISTS',
        error: 'An account with this email already exists.',
      });
    }
    if (!(await signupAllowed(prisma, normalizedEmail))) {
      return reply.status(403).send({ success: false, errorCode: 'WAITLIST_ONLY', error: WAITLIST_CLOSED_MESSAGE });
    }
    const refused = await signupRefusal(prisma, normalizedEmail) ?? await repeatAccountRefusal(prisma, request, normalizedEmail);
    if (refused) return reply.status(refused.status).send({ success: false, errorCode: refused.errorCode, error: refused.error });

    const verificationToken = generateOpaqueToken(24);
    const sessionToken = generateOpaqueToken(32);
    const workspaceName = d.workspaceName?.trim() || `${d.name.split(' ')[0]}'s Studio`;
    const freePlan = SAAS_PLANS.FREE;
    const attribution = await signupAttribution(prisma, normalizedEmail, request.headers.cookie);

    const result = await prisma.$transaction(async (tx) => {
      const user = await tx.user.create({
        data: {
          email: normalizedEmail,
          name: d.name,
          passwordHash: hashPassword(d.password),
          systemRole: 'USER',
          emailVerificationToken: sha256Hex(verificationToken),
          termsAcceptedAt: new Date(),
          onboardingCompleted: false,
          onboardingStep: 1,
          signupCountry: countryFromRequest(request),
          ...attribution,
        },
      });

      const workspace = await tx.workspace.create({
        data: {
          name: workspaceName,
          slug: slugifyWorkspace(workspaceName),
          planTier: freePlan.id,
          monthlyClipLimit: freePlan.monthlyClipLimit,
          subscriptionStatus: 'ACTIVE',
          billingProviderMode: isCreemConfigured() ? 'CREEM' : 'SANDBOX_WEBHOOK',
          // New workspaces pick which moments become clips; Autopilot is an opt-in in Settings.
          clipMode: 'MOMENTS',
        },
      });

      await tx.workspaceMember.create({
        data: {
          workspaceId: workspace.id,
          userId: user.id,
          role: 'OWNER',
        },
      });

      const session = await tx.session.create({
        data: {
          userId: user.id,
          tokenHash: sha256Hex(sessionToken),
          expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
          ipAddress: request.ip,
          userAgent: request.headers['user-agent'] ?? null,
          country: countryFromRequest(request),
        },
      });

      return { user, workspace, session };
    });

    await logAudit(
      'USER_REGISTERED',
      'User',
      result.user.id,
      { email: result.user.email, workspaceId: result.workspace.id },
      result.workspace.id,
      result.user.id,
    );

    const publicAppUrl = process.env['PUBLIC_APP_URL']?.trim() || 'http://localhost:3100';
    void sendTransactionalEmail({
      to: result.user.email,
      kind: 'VERIFY_EMAIL',
      recipientName: result.user.name,
      actionUrl: `${publicAppUrl}/verify-email?token=${encodeURIComponent(verificationToken)}`,
    });
    await linkReferral(prisma, result.workspace.id, attribution.signupInvite).catch(() => undefined);
    await trackConversion('REGISTER_COMPLETED', result.workspace.id);
    setSessionCookie(reply, sessionToken, 7 * 24 * 60 * 60 * 1000);
    rememberAccount(reply, result.user.id);

    return reply.status(201).send({
      success: true,
      data: {
        // Browsers get the httpOnly cookie only; API clients (no Origin) also get the token.
        ...(exposeTokenInBody(request) ? { token: sessionToken } : {}),
        user: {
          id: result.user.id,
          email: result.user.email,
          name: result.user.name,
          systemRole: result.user.systemRole,
          emailVerified: false,
          onboardingCompleted: result.user.onboardingCompleted,
          onboardingStep: result.user.onboardingStep,
        },
        workspace: result.workspace,
        ...(exposeDevTokens ? { devVerificationToken: verificationToken } : {}),
      },
    });
  });

  app.post('/api/v1/auth/verify-email', async (request, reply) => {
    if (await rateLimited(reply, [[authRateLimiter, `verify:${request.ip}`]])) return;
    const parsed = VerifyEmailRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ success: false, error: parsed.error.flatten() });
    }
    const tokenHash = sha256Hex(parsed.data.token);
    const user = await prisma.user.findFirst({
      where: { emailVerificationToken: tokenHash },
    });
    if (!user) {
      return reply.status(400).send({
        success: false,
        errorCode: 'INVALID_VERIFICATION_TOKEN',
        error: 'This verification link is invalid or was already used.',
      });
    }
    await prisma.user.update({
      where: { id: user.id },
      data: {
        emailVerifiedAt: new Date(),
        emailVerificationToken: null,
      },
    });
    return { success: true, data: { emailVerified: true } };
  });

  app.post('/api/v1/auth/login', async (request, reply) => {
    const rate = await authRateLimiter.check(`login:${request.ip}`);
    if (!rate.allowed) {
      return reply.status(429).send({
        success: false,
        errorCode: 'RATE_LIMITED',
        error: `Too many login attempts. Retry in ${rate.retryAfterSec}s.`,
      });
    }

    const parsed = LoginRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ success: false, error: parsed.error.flatten() });
    }

    const d = parsed.data;
    // Keyed on email + IP so a third party cannot lock the owner out by spamming bad logins;
    // the looser email-only ceiling still stops stuffing spread over many IPs.
    const loginEmail = d.email.toLowerCase();
    if (await rateLimited(reply, [
      [accountRateLimiter, `login:${loginEmail}:${request.ip}`],
      [loginEmailCeiling, `login:${loginEmail}`],
    ])) return;
    const user = await prisma.user.findUnique({
      where: { email: d.email.toLowerCase() },
      include: {
        memberships: {
          include: { workspace: true },
          orderBy: { createdAt: 'asc' },
        },
      },
    });

    // Always runs scrypt (off the event loop), so unknown emails take as long as known ones.
    if (!await verifyPasswordAsync(d.password, user?.passwordHash) || !user) {
      return reply.status(401).send({
        success: false,
        errorCode: 'INVALID_CREDENTIALS',
        error: 'Invalid email or password.',
      });
    }

    if (user.status !== 'ACTIVE') {
      return reply.status(403).send({
        success: false,
        errorCode: 'ACCOUNT_SUSPENDED',
        error: 'This account has been suspended. Contact support to recover access.',
      });
    }

    const ttlMs = (d.rememberMe ? 30 : 1) * 24 * 60 * 60 * 1000;
    // Two-step sign-in: the password alone starts no session; /auth/2fa/login finishes with a code.
    if (user.totpEnabledAt) {
      return {
        success: true,
        data: {
          twoFactorRequired: true,
          challengeToken: createLoginChallenge(user.id, { ttlMs, persistent: d.rememberMe, method: 'PASSWORD' }),
        },
      };
    }

    // Signing in again during the grace period keeps an account that was going to be deleted.
    const deletionCancelled = await cancelAccountDeletion(prisma, user.id);
    if (deletionCancelled) await logAudit('ACCOUNT_DELETION_CANCELLED', 'User', user.id, { by: 'sign-in' }, undefined, user.id);
    const sessionToken = generateOpaqueToken(32);
    // "Keep me signed in" off: a browser-session cookie; on: a cookie that lasts as long as the session.
    setSessionCookie(reply, sessionToken, d.rememberMe ? ttlMs : null);
    rememberAccount(reply, user.id);
    await prisma.session.create({
      data: {
        userId: user.id,
        tokenHash: sha256Hex(sessionToken),
        expiresAt: new Date(Date.now() + ttlMs),
        ipAddress: request.ip,
        userAgent: request.headers['user-agent'] ?? null,
        country: countryFromRequest(request),
      },
    });

    // Nobody is left without a workspace: one whose only workspace was deleted gets a fresh empty one.
    const freshWorkspace = await ensureOwnWorkspace(prisma, user, logAudit);
    const primaryWorkspace = freshWorkspace ?? user.memberships[0]?.workspace ?? null;
    await logAudit(
      'USER_LOGGED_IN',
      'User',
      user.id,
      { rememberMe: d.rememberMe },
      primaryWorkspace?.id,
      user.id,
    );

    return {
      success: true,
      data: {
        ...(exposeTokenInBody(request) ? { token: sessionToken } : {}),
        accountDeletionCancelled: deletionCancelled,
        user: {
          id: user.id,
          email: user.email,
          name: user.name,
          systemRole: user.systemRole,
          emailVerified: Boolean(user.emailVerifiedAt),
          onboardingCompleted: user.onboardingCompleted,
          onboardingStep: user.onboardingStep,
        },
        workspace: primaryWorkspace,
        newWorkspaceCreated: Boolean(freshWorkspace),
      },
    };
  });

  app.post('/api/v1/auth/logout', async (request, reply) => {
    // The cookie goes whether or not the session is still valid.
    clearSessionCookie(reply);
    const ctx = await requireAuth(prisma, request, reply, 'CLIENT');
    if (!ctx) return;
    if (ctx.sessionId) {
      await prisma.session.deleteMany({ where: { id: ctx.sessionId } });
    }
    await logAudit('USER_LOGGED_OUT', 'User', ctx.userId, {}, ctx.workspaceId, ctx.userId);
    return { success: true };
  });

  // One-time move for browsers that kept the session token in localStorage before sessions became
  // httpOnly cookies: the old token is swapped for a new session in the cookie and stops working.
  app.post('/api/v1/auth/session-cookie', async (request, reply) => {
    if (await rateLimited(reply, [[authRateLimiter, `session-cookie:${request.ip}`]])) return;
    const authHeader = request.headers.authorization;
    if (typeof authHeader !== 'string' || !authHeader.startsWith('Bearer ')) {
      return reply.status(400).send({ success: false, errorCode: 'BEARER_REQUIRED', error: 'Nothing to move.' });
    }
    const ctx = await requireAuth(prisma, request, reply, 'CLIENT');
    if (!ctx) return;
    const old = ctx.sessionId ? await prisma.session.findUnique({ where: { id: ctx.sessionId } }) : null;
    if (!old) return reply.status(401).send({ success: false, errorCode: 'UNAUTHORIZED', error: 'Your session expired. Sign in again.' });
    const sessionToken = generateOpaqueToken(32);
    await prisma.$transaction([
      prisma.session.create({
        data: {
          userId: old.userId,
          tokenHash: sha256Hex(sessionToken),
          expiresAt: old.expiresAt,
          ipAddress: request.ip,
          userAgent: request.headers['user-agent'] ?? null,
          country: countryFromRequest(request),
        },
      }),
      prisma.session.delete({ where: { id: old.id } }),
    ]);
    setSessionCookie(reply, sessionToken, old.expiresAt.getTime() - Date.now());
    return { success: true };
  });

  app.get('/api/v1/auth/me', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'CLIENT');
    if (!ctx) return;
    const workspace = await prisma.workspace.findUnique({
      where: { id: ctx.workspaceId },
    });
    const user = await prisma.user.findUnique({ where: { id: ctx.userId } });
    if (!workspace || !user) {
      return reply.status(404).send({ success: false, error: 'This account no longer exists.' });
    }
    return {
      success: true,
      data: {
        user: {
          id: user.id,
          email: user.email,
          name: user.name,
          systemRole: user.systemRole,
          status: user.status,
          termsAccepted: hasAcceptedTerms(user.termsAcceptedAt),
          emailVerified: Boolean(user.emailVerifiedAt),
          onboardingCompleted: user.onboardingCompleted,
          onboardingStep: user.onboardingStep,
        },
        // Limits as they apply now: a lapsed paid plan shows its Free limits, not the paid ones it no longer gets.
        // A client sees the agency's name only, never its plan or limits.
        workspace: ctx.workspaceRole === 'CLIENT'
          ? { id: workspace.id, name: workspace.name }
          : await withEffectiveLimits(prisma, workspace),
        workspaceRole: ctx.workspaceRole,
        permissions: permissionsFor(ctx.workspaceRole),
        plan: ctx.workspaceRole === 'CLIENT' ? null : planFor(workspace),
        // Every workspace this person belongs to, so the app can open the one they were invited to.
        workspaces: (await prisma.workspaceMember.findMany({
          where: { userId: ctx.userId },
          orderBy: { createdAt: 'asc' },
          select: { role: true, workspace: { select: { id: true, name: true } } },
        })).map((m) => ({ id: m.workspace.id, name: m.workspace.name, role: m.role })),
      },
    };
  });

  // The app asks for this once after sign-in: from new Google accounts, and from everyone when the terms change.
  app.post('/api/v1/auth/accept-terms', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'CLIENT');
    if (!ctx) return;
    // Only the person can accept, not a script holding their API key.
    if (ctx.authMethod !== 'SESSION') return reply.status(403).send({ success: false, error: 'Sign in to accept the terms.' });
    if (!AcceptTermsRequestSchema.safeParse(request.body).success) {
      return reply.status(400).send({ success: false, error: 'You must accept the Terms of Service and Privacy Policy.' });
    }
    await prisma.user.update({ where: { id: ctx.userId }, data: { termsAcceptedAt: new Date() } });
    await logAudit('TERMS_ACCEPTED', 'User', ctx.userId, { termsUpdatedAt: TERMS_UPDATED_AT }, ctx.workspaceId, ctx.userId);
    return { success: true, data: { termsAccepted: true } };
  });

  app.post('/api/v1/auth/forgot-password', async (request, reply) => {
    if (await rateLimited(reply, [[authRateLimiter, `forgot:${request.ip}`]])) return;
    const parsed = ForgotPasswordRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ success: false, error: parsed.error.flatten() });
    }
    if (await rateLimited(reply, [[emailSendLimiter, `forgot:${parsed.data.email.toLowerCase()}`]])) return;
    const user = await prisma.user.findUnique({
      where: { email: parsed.data.email.toLowerCase() },
    });
    let devResetToken: string | undefined;
    if (user) {
      const rawToken = generateOpaqueToken(24);
      await prisma.user.update({
        where: { id: user.id },
        data: {
          passwordResetToken: sha256Hex(rawToken),
          passwordResetExpiresAt: new Date(Date.now() + 60 * 60 * 1000),
        },
      });
      if (exposeDevTokens) devResetToken = rawToken;
      const publicAppUrl = process.env['PUBLIC_APP_URL']?.trim() || 'http://localhost:3100';
      void sendTransactionalEmail({
        to: user.email,
        kind: 'PASSWORD_RESET',
        recipientName: user.name,
        actionUrl: `${publicAppUrl}/reset-password?token=${encodeURIComponent(rawToken)}`,
      });
    }
    return {
      success: true,
      data: {
        message: 'If that email exists, a password reset link has been dispatched.',
        ...(devResetToken ? { devResetToken } : {}),
      },
    };
  });

  app.post('/api/v1/auth/reset-password', async (request, reply) => {
    if (await rateLimited(reply, [[authRateLimiter, `reset:${request.ip}`]])) return;
    const parsed = ResetPasswordRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ success: false, error: parsed.error.flatten() });
    }
    const tokenHash = sha256Hex(parsed.data.token);
    const user = await prisma.user.findFirst({
      where: {
        passwordResetToken: tokenHash,
        passwordResetExpiresAt: { gt: new Date() },
      },
    });
    if (!user) {
      return reply.status(400).send({
        success: false,
        errorCode: 'INVALID_RESET_TOKEN',
        error: 'This reset link is invalid or has expired.',
      });
    }
    // Claim the token atomically so two requests with the same link cannot both succeed.
    const claimed = await prisma.$transaction(async (tx) => {
      const updated = await tx.user.updateMany({
        where: { id: user.id, passwordResetToken: tokenHash, passwordResetExpiresAt: { gt: new Date() } },
        data: {
          passwordHash: hashPassword(parsed.data.newPassword),
          passwordResetToken: null,
          passwordResetExpiresAt: null,
        },
      });
      if (updated.count !== 1) return false;
      await tx.session.deleteMany({ where: { userId: user.id } });
      return true;
    });
    if (!claimed) {
      return reply.status(400).send({
        success: false,
        errorCode: 'INVALID_RESET_TOKEN',
        error: 'This reset link is invalid or has expired.',
      });
    }
    await logAudit('PASSWORD_RESET', 'User', user.id, {}, undefined, user.id);
    return { success: true, data: { reset: true } };
  });

  app.post('/api/v1/auth/change-password', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'CLIENT');
    if (!ctx) return;
    const parsed = ChangePasswordRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ success: false, error: parsed.error.flatten() });
    }
    if (await rateLimited(reply, [[accountRateLimiter, `change-password:${ctx.userId}`]])) return;
    const user = await prisma.user.findUnique({ where: { id: ctx.userId } });
    if (!user || !await verifyPasswordAsync(parsed.data.currentPassword, user.passwordHash)) {
      return reply.status(400).send({
        success: false,
        errorCode: 'INVALID_CURRENT_PASSWORD',
        error: 'Current password is incorrect.',
      });
    }
    // Sign out every other session so a stolen token stops working once the password changes.
    await prisma.$transaction([
      prisma.user.update({
        where: { id: user.id },
        data: { passwordHash: hashPassword(parsed.data.newPassword) },
      }),
      prisma.session.deleteMany({
        where: { userId: user.id, ...(ctx.sessionId ? { id: { not: ctx.sessionId } } : {}) },
      }),
    ]);
    await logAudit('PASSWORD_CHANGED', 'User', user.id, {}, ctx.workspaceId, user.id);
    return { success: true };
  });

  app.patch('/api/v1/account/profile', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'CLIENT');
    if (!ctx) return;
    const parsed = UpdateProfileRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ success: false, error: parsed.error.flatten() });
    }
    if (parsed.data.name) {
      await prisma.user.update({
        where: { id: ctx.userId },
        data: { name: parsed.data.name },
      });
    }
    if (parsed.data.workspaceName && (ctx.workspaceRole === 'OWNER' || ctx.workspaceRole === 'ADMIN')) {
      await prisma.workspace.update({
        where: { id: ctx.workspaceId },
        data: { name: parsed.data.workspaceName },
      });
    }
    return { success: true };
  });

  /** Which first run this workspace sees (the onboarding experiment); recorded once, when first asked. */
  app.get('/api/v1/onboarding/variant', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'VIEWER');
    if (!ctx) return;
    const variant = onboardingVariant(ctx.workspaceId);
    const assigned = await prisma.conversionEvent.findFirst({
      where: { workspaceId: ctx.workspaceId, eventName: 'ONBOARDING_ASSIGNED' }, select: { metadataJson: true },
    });
    if (!assigned) {
      await trackConversion('ONBOARDING_ASSIGNED', ctx.workspaceId, { variant });
      return { success: true, data: { variant } };
    }
    // The first assignment sticks, even if the experiment setting changes later.
    let kept: unknown = variant;
    try { kept = (JSON.parse(assigned.metadataJson) as { variant?: unknown }).variant ?? variant; } catch { /* keep current */ }
    return { success: true, data: { variant: kept === 'channel' ? 'channel' : 'replay' } };
  });

  app.post('/api/v1/onboarding/complete', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'MEMBER');
    if (!ctx) return;
    const parsed = CompleteOnboardingRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ success: false, error: parsed.error.flatten() });
    }
    const d = parsed.data;
    const [user, workspace] = await prisma.$transaction([
      prisma.user.update({
        where: { id: ctx.userId },
        data: { onboardingCompleted: true, onboardingStep: 3 },
      }),
      prisma.workspace.update({
        where: { id: ctx.workspaceId },
        data: {
          name: d.workspaceName,
          primaryPlatform: d.primaryPlatform,
        },
      }),
    ]);
    await logAudit(
      'ONBOARDING_COMPLETED',
      'Workspace',
      workspace.id,
      { workspaceName: d.workspaceName, primaryPlatform: d.primaryPlatform, requestedPlan: d.selectedPlan },
      workspace.id,
      user.id,
    );
    return {
      success: true,
      data: {
        onboardingCompleted: true,
        workspace,
        checkoutRequired: d.selectedPlan !== 'FREE' && workspace.planTier !== d.selectedPlan,
      },
    };
  });

  // ============================================================================
  // 2. Dashboard Summary (Tenant-Scoped Metrics & Health)
  // ============================================================================

  app.get('/api/v1/dashboard/summary', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'VIEWER');
    if (!ctx) return;

    const [storedWorkspace, clips, creatorsCount, accountsCount, postsCount, recentAudit] =
      await Promise.all([
        prisma.workspace.findUnique({ where: { id: ctx.workspaceId } }),
        prisma.clipJob.findMany({
          where: { workspaceId: ctx.workspaceId },
          select: { executionStatus: true, approvalStatus: true, compliancePassed: true, durationMs: true },
        }),
        prisma.creatorAccount.count({ where: { workspaceId: ctx.workspaceId, removedAt: null } }),
        prisma.socialAccount.count({ where: { workspaceId: ctx.workspaceId } }),
        prisma.publishPost.count({ where: { workspaceId: ctx.workspaceId } }),
        prisma.auditLog.findMany({
          where: { workspaceId: ctx.workspaceId },
          orderBy: { createdAt: 'desc' },
          take: 10,
        }),
      ]);

    if (!storedWorkspace) {
      return reply.status(404).send({ success: false, error: 'This workspace no longer exists.' });
    }
    const workspace = await withEffectiveLimits(prisma, storedWorkspace);

    const totalExecutions = clips.length;
    const completedExecutions = clips.filter((c) => c.executionStatus === 'COMPLETED').length;
    const failedExecutions = clips.filter((c) => c.executionStatus === 'FAILED').length;
    const cancelledExecutions = clips.filter((c) => c.executionStatus === 'CANCELLED').length;
    const compliantClips = clips.filter((c) => c.compliancePassed).length;
    const remainingQuota = Math.max(0, workspace.monthlyClipLimit - workspace.clipsUsedThisPeriod);

    return {
      success: true,
      data: {
        workspace,
        plan: planFor(workspace),
        metrics: {
          totalExecutions,
          completedExecutions,
          failedExecutions,
          cancelledExecutions,
          compliantClips,
          creatorsCount,
          accountsCount,
          postsCount,
          clipsUsedThisPeriod: workspace.clipsUsedThisPeriod,
          monthlyClipLimit: workspace.monthlyClipLimit,
          remainingQuota,
        },
        recentActivity: recentAudit,
      },
    };
  });

  // ============================================================================
  // 3-7. Engine Routes (Editing, Campaign, Distribution) & Social/Google Sign-In Integrations
  // ============================================================================

  registerDirectSocialRoutes(app, prisma);
  // Live chat counts from a chat connector, a highlight signal (closed unless CHAT_INGEST_SECRET is set).
  registerChatActivityRoutes(app, prisma);
  // Twitch EventSub and Kick chat webhooks: per-message counts, written every few seconds (chat-connectors.ts).
  const chatAggregator = new ChatAggregator();
  registerChatConnectorRoutes(app, chatAggregator, kickPublicKeySource());
  const stopChatFlush = startChatFlush(prisma, chatAggregator);
  app.addHook('onClose', async () => { await stopChatFlush(); });
  // Campaign engine: the worker evaluates clips on its own loop; the API nudges it after a change so
  // results show up within a second instead of at the next worker tick.
  let engineKick: NodeJS.Timeout | undefined;
  const kickCampaignEngine = () => {
    if (engineKick || process.env['NODE_ENV'] === 'test') return;
    engineKick = setTimeout(() => {
      engineKick = undefined;
      void runCampaignEngine(prisma).catch((error) => app.log.warn({ err: error instanceof Error ? error.message : String(error) }, 'Campaign engine pass failed'));
    }, 250);
    engineKick.unref();
  };
  registerCampaignRoutes(app, prisma, { logAudit, kickEngine: kickCampaignEngine });
  registerGoogleAuthRoutes(app, prisma, {
    logAudit, trackConversion, slugifyWorkspace,
    allowRequest: async (key) => (await authRateLimiter.check(key)).allowed,
  });
  registerTwoFactorRoutes(app, prisma, { logAudit });
  // Editing engine: creators, channel monitor, clips (apps/api/src/engines/editing/routes.ts).
  registerEditingRoutes(app, prisma, { logAudit, trackConversion, executePublishPost, kickCampaignEngine });
  registerDemoProjectRoutes(app, prisma, { logAudit });
  registerReplayRoutes(app, prisma, { logAudit, trackConversion, ...(options.lookupRecording ? { lookup: options.lookupRecording } : {}) });
  registerNotificationRoutes(app, prisma);
  registerDeletionRoutes(app, prisma, { logAudit });
  registerAccountExportRoutes(app, prisma, { logAudit });
  registerClientErrorRoutes(app);
  registerWaitlistRoutes(app, prisma, logAudit);

  // The workspace's invite link and how many people it brought (services/referrals.ts).
  app.get('/api/v1/referrals', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'CLIENT');
    if (!ctx) return;
    return { success: true, data: await referralSummary(prisma, ctx.workspaceId) };
  });
  registerShareRoutes(app, prisma, { logAudit });
  registerPublicMomentRoutes(app, prisma);
  registerPublicStepRoutes(app, prisma);
  registerEditingStyleRoutes(app, prisma, { logAudit });
  registerMediaRoutes(app, prisma, { logAudit });
  registerEditorRoutes(app, prisma, { logAudit });
  // Distribution engine: social accounts, posting rules, publish queue, pipeline status, analytics
  // (apps/api/src/engines/distribution/routes.ts).
  registerDistributionRoutes(app, prisma, { logAudit, executePublishPost });
  registerCaptionOptionRoutes(app, prisma, { logAudit });

  // ============================================================================
  // 8. Subscription & Billing (Server-Verified HMAC Webhooks — Never Trust Frontend)
  // ============================================================================

  app.get('/api/v1/billing/subscription', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'VIEWER');
    if (!ctx) return;
    const [workspace, invoices] = await Promise.all([
      prisma.workspace.findUnique({ where: { id: ctx.workspaceId } }),
      prisma.subscriptionInvoice.findMany({
        where: { workspaceId: ctx.workspaceId },
        orderBy: { createdAt: 'desc' },
      }),
    ]);
    if (!workspace) {
      return reply.status(404).send({ success: false, error: 'This workspace no longer exists.' });
    }
    const yearlyAvailable = creemYearlyAvailability();
    const tier = (workspace.planTier as PlanTier) ?? 'FREE';
    // Whether the current subscription bills monthly or yearly is only asked of Creem when a yearly
    // product exists for its tier; without one it can only be monthly.
    let currentInterval: 'month' | 'year' | null = null;
    if (workspace.billingSubscriptionId && tier !== 'FREE') {
      currentInterval = 'month';
      if (yearlyAvailable[tier]) {
        try {
          currentInterval = creemProductInterval(await getCreemSubscriptionProductId(workspace.billingSubscriptionId)) ?? 'month';
        } catch (error) {
          request.log.warn({ err: error }, 'Could not read the Creem subscription interval');
          currentInterval = null;
        }
      }
    }
    return {
      success: true,
      data: {
        workspace,
        currentPlan: planFor(workspace),
        plans: Object.values(SAAS_PLANS),
        invoices,
        yearlyAvailable,
        currentInterval,
        periodUsage: await billingPeriodUsage(workspace.id, workspace.periodResetAt),
        /** Whether a clip of theirs has ever finished: until then upgrade links show the plans, not the checkout. */
        hasFinishedClip: Boolean(await prisma.clipJob.findFirst({ where: { workspaceId: workspace.id, executionStatus: 'COMPLETED' }, select: { id: true } })),
      },
    };
  });

  /**
   * What the workspace got from Clip Network since the current billing period began: clips finished, clips
   * posted to a platform, and the views those posts have (latest live snapshot per post; null when none has
   * been measured).
   */
  async function billingPeriodUsage(workspaceId: string, periodStart: Date) {
    const postedStatuses = ['SUBMITTED', 'PUBLISHED_LIVE'];
    const [clipsMade, posts] = await Promise.all([
      prisma.clipJob.count({ where: { workspaceId, executionStatus: 'COMPLETED', createdAt: { gte: periodStart } } }),
      prisma.publishPost.findMany({
        where: { workspaceId, status: { in: postedStatuses }, publishedAt: { gte: periodStart } },
        select: { id: true },
      }),
    ]);
    let views: number | null = null;
    if (posts.length) {
      const snapshots = await prisma.postMetricSnapshot.findMany({
        where: { workspaceId, publishPostId: { in: posts.map((p) => p.id) }, sourceMode: 'LIVE_PLATFORM_API' },
        orderBy: { capturedAt: 'desc' },
        select: { publishPostId: true, views: true },
      });
      const latest = new Map<string, number>();
      for (const snap of snapshots) if (!latest.has(snap.publishPostId)) latest.set(snap.publishPostId, snap.views);
      if (latest.size) views = [...latest.values()].reduce((sum, v) => sum + v, 0);
    }
    return { periodStart: periodStart.toISOString(), clipsMade, clipsPosted: posts.length, views };
  }

  app.post('/api/v1/billing/checkout', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'ADMIN');
    if (!ctx) return;
    const parsed = CheckoutPlanRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ success: false, error: parsed.error.flatten() });
    }
    const targetPlan = SAAS_PLANS[parsed.data.planTier];
    const interval = targetPlan.id === 'FREE' ? 'month' : parsed.data.interval;
    const hasCreem = isCreemConfigured();
    const notConfigured = () => reply.status(503).send({
      success: false,
      errorCode: 'BILLING_PRODUCT_NOT_CONFIGURED',
      error: interval === 'year' ? `${targetPlan.name} isn't available yearly yet. Pick monthly or contact support.` : 'This plan isn\'t available yet. Contact support.',
    });
    const publicAppUrl = process.env['PUBLIC_APP_URL']?.trim() || 'http://localhost:3100';

    if (hasCreem && targetPlan.id !== 'FREE') {
      // No email check here: a customer ready to pay is never turned away.
      const workspace = await prisma.workspace.findUnique({ where: { id: ctx.workspaceId } });
      if (!workspace) {
        return reply.status(404).send({ success: false, error: 'This workspace no longer exists.' });
      }
      // A workspace with a subscription changes plan on that subscription (settled pro rata by Creem):
      // a second checkout would start a second subscription and leave the first one billing.
      if (workspace.billingSubscriptionId && workspace.subscriptionStatus !== 'CANCELLED') {
        try {
          if (workspace.planTier === targetPlan.id) {
            // The same tier is a change only when it moves between monthly and yearly billing, which needs a
            // yearly product for the tier; Creem says which product the subscription bills for now.
            const tierHasYearly = creemYearlyAvailability()[targetPlan.id as 'STARTER' | 'PRO' | 'ENTERPRISE'];
            if (interval === 'year' && !tierHasYearly) return notConfigured();
            const targetProduct = tierHasYearly ? await getCreemProductIdForPlan(targetPlan.id, interval) : null;
            const sameProduct = !targetProduct
              || targetProduct === await getCreemSubscriptionProductId(workspace.billingSubscriptionId);
            if (sameProduct) {
              const billed = interval === 'year' ? ', billed yearly' : '';
              return reply.status(409).send({ success: false, errorCode: 'SAME_PLAN', error: `You're already on ${targetPlan.name}${billed}.` });
            }
          }
          if (!(await getCreemProductIdForPlan(targetPlan.id, interval))) return notConfigured();
          // Written before Creem is asked: a smaller plan refunds the difference at once, and this row is how the
          // refund webhook tells that refund from one that ends the subscription.
          await logAudit('BILLING_PLAN_CHANGE_REQUESTED', 'Workspace', ctx.workspaceId,
            { from: workspace.planTier, to: targetPlan.id, interval }, ctx.workspaceId, ctx.userId);
          await changeCreemSubscriptionPlan(workspace.billingSubscriptionId, targetPlan.id, interval);
        } catch (error) {
          request.log.error({ err: error }, 'Creem plan change failed');
          return reply.status(502).send({ success: false, error: 'Could not change the plan. Try again in a minute.' });
        }
        // The plan itself changes when Creem confirms it (subscription.update).
        return { success: true, data: { billingMode: 'CREEM', plan: targetPlan, planChange: true,
          message: `Changing to ${targetPlan.name}. The price difference for the rest of this period is ${
            targetPlan.priceMonthlyUsd > SAAS_PLANS[workspace.planTier as PlanTier].priceMonthlyUsd ? 'charged' : 'settled'} now.` } };
      }
      // Yearly is offered only for tiers with a configured yearly product: answer before creating a customer.
      if (interval === 'year' && !(await getCreemProductIdForPlan(targetPlan.id, 'year'))) return notConfigured();
      let checkout: Awaited<ReturnType<typeof createCreemCheckout>>;
      try {
        checkout = await createCreemCheckout({
          workspaceId: workspace.id,
          workspaceName: workspace.name,
          customerEmail: ctx.email,
          existingCustomerId: workspace.billingCustomerId,
          planTier: targetPlan.id,
          publicAppUrl,
          interval,
        });
      } catch (error) {
        request.log.error({ err: error }, 'Creem checkout failed');
        return reply.status(502).send({ success: false, error: 'Could not start checkout. Try again in a minute.' });
      }
      if (!checkout) return notConfigured();
      if (workspace.billingCustomerId !== checkout.customerId) {
        await prisma.workspace.update({ where: { id: workspace.id }, data: { billingCustomerId: checkout.customerId } });
      }
      await logAudit(
        'BILLING_CHECKOUT_INITIATED',
        'Workspace',
        ctx.workspaceId,
        { targetPlan: targetPlan.id, interval, billingMode: 'CREEM', checkoutSessionId: checkout.sessionId },
        ctx.workspaceId,
        ctx.userId,
      );
      await trackConversion('CHECKOUT_STARTED', ctx.workspaceId, { planTier: targetPlan.id, from: workspace.planTier, interval });
      // The browser goes to Creem's hosted checkout; the plan changes when the webhook confirms the payment.
      return {
        success: true,
        data: {
          billingMode: 'CREEM',
          plan: targetPlan,
          checkoutUrl: checkout.checkoutUrl,
          message: 'Opening checkout.',
        },
      };
    }

    if (isProd || !hasBillingWebhookSecret()) return reply.code(503).send({ success: false, errorCode: 'BILLING_NOT_CONFIGURED', error: 'Payments aren\'t available yet. Contact support.' });

    // Build a deterministic webhook payload for sandbox testing (never mutates plan directly without signed webhook!)
    const webhookPayload = {
      eventId: `evt_${randomUUID().slice(0, 12)}`,
      eventType: 'checkout.session.completed' as const,
      workspaceId: ctx.workspaceId,
      planTier: targetPlan.id,
      amountCents: (interval === 'year' ? targetPlan.priceYearlyUsd : targetPlan.priceMonthlyUsd) * 100,
    };

    const rawBody = JSON.stringify(webhookPayload);
    const devSignature = !isProd && !hasCreem ? computeWebhookSignature(rawBody) : undefined;

    await logAudit(
      'BILLING_CHECKOUT_INITIATED',
      'Workspace',
      ctx.workspaceId,
      { targetPlan: targetPlan.id, billingMode: 'SANDBOX_WEBHOOK' },
      ctx.workspaceId,
      ctx.userId,
    );

    return {
      success: true,
      data: {
        billingMode: 'SANDBOX_WEBHOOK',
        plan: targetPlan,
        message:
          'Sandbox billing mode active. Plan activates only after server-verified HMAC webhook confirmation.',
        ...(!isProd && !hasCreem
          ? { sandboxWebhookPayload: webhookPayload, sandboxWebhookSignature: devSignature }
          : {}),
      },
    };
  });

  app.post('/api/v1/billing/portal', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'ADMIN');
    if (!ctx) return;
    const workspace = await prisma.workspace.findUnique({ where: { id: ctx.workspaceId } });
    if (!workspace || !isCreemCustomerId(workspace.billingCustomerId) || !isCreemConfigured()) {
      return reply.status(400).send({
        success: false,
        errorCode: 'BILLING_PORTAL_UNAVAILABLE',
        error: 'The billing portal opens once you have a paid plan.',
      });
    }
    try {
      return { success: true, data: await createCreemPortalSession(workspace.billingCustomerId) };
    } catch (error) {
      request.log.error({ err: error }, 'Creem portal failed');
      return reply.status(503).send({ success: false, error: 'Could not open billing right now. Try again in a minute.' });
    }
  });

  app.post('/api/v1/billing/webhook/creem', async (request, reply) => {
    const signature = request.headers['creem-signature'];
    const rawBody = (request as { rawBody?: Buffer }).rawBody ?? Buffer.from(JSON.stringify(request.body ?? {}));
    let event;
    try {
      event = verifyCreemWebhook(rawBody, typeof signature === 'string' ? signature : undefined);
    } catch {
      return reply.status(401).send({ success: false, errorCode: 'INVALID_WEBHOOK_SIGNATURE', error: 'Creem webhook signature verification failed.' });
    }
    if (!event) {
      return reply.status(503).send({ success: false, errorCode: 'CREEM_NOT_CONFIGURED', error: 'The Creem webhook secret is not configured.' });
    }
    const publicAppUrl = process.env['PUBLIC_APP_URL']?.trim() || 'http://localhost:3100';
    const result = await handleCreemEvent(prisma, event, { sendEmail: sendTransactionalEmail, publicAppUrl });
    if ('cancelFailed' in result) {
      request.log.error({ workspaceId: result.workspaceId, error: result.cancelFailed },
        'Refunded workspace moved to Free, but cancelling its Creem subscription failed: cancel it in the Creem dashboard');
    }
    // A payment or plan change may make room for recordings a limit held back: queue them now, not on the next tick.
    if ('workspaceId' in result && result.workspaceId) {
      await resumePlanHolds(prisma, result.workspaceId)
        .catch((error: unknown) => request.log.error({ err: error }, 'Resuming plan holds after a Creem event failed'));
    }
    return { success: true, data: { eventId: event.id, type: event.eventType, ...result } };
  });

  app.post('/api/v1/billing/webhook', async (request, reply) => {
    // Sandbox-only webhook: off in production and whenever no signing secret is configured.
    if (isProd || !hasBillingWebhookSecret()) return reply.code(404).send({ success: false, error: 'Not found.' });
    const signatureHeader =
      typeof request.headers['x-billing-signature'] === 'string'
        ? request.headers['x-billing-signature']
        : undefined;

    const rawBody = JSON.stringify(request.body ?? {});
    if (!verifyWebhookSignature(rawBody, signatureHeader)) {
      return reply.status(401).send({
        success: false,
        errorCode: 'INVALID_WEBHOOK_SIGNATURE',
        error: 'Webhook signature verification failed.',
      });
    }

    const parsed = BillingWebhookPayloadSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ success: false, error: parsed.error.flatten() });
    }

    const evt = parsed.data;
    const workspace = await prisma.workspace.findUnique({ where: { id: evt.workspaceId } });
    if (!workspace) {
      return reply.status(404).send({ success: false, error: 'This workspace no longer exists.' });
    }

    // Idempotent webhook event handling
    const existingInvoice = await prisma.subscriptionInvoice.findUnique({
      where: { externalEventId: evt.eventId },
    });
    if (existingInvoice) {
      return { success: true, data: { deduplicated: true, workspace } };
    }

    if (evt.eventType === 'checkout.session.completed' || evt.eventType === 'invoice.paid') {
      const nextTier: PlanTier = evt.planTier ?? (workspace.planTier as PlanTier) ?? 'STARTER';
      const planDef = SAAS_PLANS[nextTier];
      const [updatedWorkspace, invoice] = await prisma.$transaction([
        prisma.workspace.update({
          where: { id: workspace.id },
          data: {
            planTier: planDef.id,
            monthlyClipLimit: planDef.monthlyClipLimit,
            subscriptionStatus: 'ACTIVE',
          },
        }),
        prisma.subscriptionInvoice.create({
          data: {
            workspaceId: workspace.id,
            externalEventId: evt.eventId,
            planTier: planDef.id,
            amountCents: evt.amountCents || planDef.priceMonthlyUsd * 100,
            status: 'PAID',
            providerMode: workspace.billingProviderMode,
          },
        }),
      ]);
      await logAudit(
        'SUBSCRIPTION_ACTIVATED',
        'Workspace',
        workspace.id,
        { planTier: planDef.id, eventId: evt.eventId, amountCents: invoice.amountCents },
        workspace.id,
      );
      return { success: true, data: { workspace: updatedWorkspace, invoice } };
    }

    if (evt.eventType === 'invoice.payment_failed') {
      const [updatedWorkspace, invoice] = await prisma.$transaction([
        prisma.workspace.update({
          where: { id: workspace.id },
          data: { subscriptionStatus: 'PAST_DUE' },
        }),
        prisma.subscriptionInvoice.create({
          data: {
            workspaceId: workspace.id,
            externalEventId: evt.eventId,
            planTier: workspace.planTier,
            amountCents: evt.amountCents,
            status: 'FAILED',
            providerMode: workspace.billingProviderMode,
          },
        }),
      ]);
      return { success: true, data: { workspace: updatedWorkspace, invoice } };
    }

    // customer.subscription.deleted
    const freePlan = SAAS_PLANS.FREE;
    const updatedWorkspace = await prisma.workspace.update({
      where: { id: workspace.id },
      data: {
        planTier: freePlan.id,
        monthlyClipLimit: freePlan.monthlyClipLimit,
        subscriptionStatus: 'CANCELLED',
      },
    });
    return { success: true, data: { workspace: updatedWorkspace } };
  });

  app.post('/api/v1/billing/cancel', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'ADMIN');
    if (!ctx) return;
    // The reason and note are optional; a request without a body still cancels.
    const parsed = CancelSubscriptionRequestSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.status(400).send({ success: false, errorCode: 'VALIDATION_ERROR', error: parsed.error.flatten() });
    }
    const currentWs = await prisma.workspace.findUnique({ where: { id: ctx.workspaceId } });
    const recordCancelRequest = () => trackConversion('SUBSCRIPTION_CANCEL_REQUESTED', ctx.workspaceId, {
      reason: parsed.data.reason ?? null, note: parsed.data.note || null, planTier: currentWs?.planTier ?? null,
    });
    if (currentWs?.billingSubscriptionId) {
      // Paid plans end with the paid period, as the Terms say: the plan stays until Creem's
      // subscription.canceled webhook moves the workspace to Free.
      let scheduled: Awaited<ReturnType<typeof scheduleCreemCancellation>>;
      try {
        scheduled = await scheduleCreemCancellation(currentWs.billingSubscriptionId);
      } catch {
        return reply.status(502).send({ success: false, error: 'We could not confirm the cancellation. Please try again.' });
      }
      if (!scheduled.alreadyEnded) {
        const accessEndsAt = scheduled.periodEnd?.toISOString() ?? null;
        await logAudit('SUBSCRIPTION_CANCELLED', 'Workspace', ctx.workspaceId,
          { cancelAtPeriodEnd: true, accessEndsAt }, ctx.workspaceId, ctx.userId);
        await recordCancelRequest();
        return { success: true, data: { ...currentWs, cancelAtPeriodEnd: true, accessEndsAt } };
      }
    }
    const freePlan = SAAS_PLANS.FREE;
    const updated = await prisma.workspace.update({
      where: { id: ctx.workspaceId },
      data: {
        planTier: freePlan.id,
        monthlyClipLimit: freePlan.monthlyClipLimit,
        subscriptionStatus: 'CANCELLED',
        billingSubscriptionId: null,
      },
    });
    await logAudit('SUBSCRIPTION_CANCELLED', 'Workspace', ctx.workspaceId, {}, ctx.workspaceId, ctx.userId);
    await recordCancelRequest();
    return { success: true, data: { ...updated, cancelAtPeriodEnd: false, accessEndsAt: null } };
  });

  // ============================================================================
  // 9. API Keys & Support Tickets (Tenant-Scoped)
  // ============================================================================

  app.get('/api/v1/api-keys', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'VIEWER');
    if (!ctx) return;
    const keys = await prisma.apiKey.findMany({
      where: { workspaceId: ctx.workspaceId },
      select: {
        id: true,
        name: true,
        keyPrefix: true,
        lastUsedAt: true,
        revokedAt: true,
        createdAt: true,
      },
      orderBy: { createdAt: 'desc' },
    });
    return { success: true, data: keys };
  });

  app.post('/api/v1/api-keys', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'ADMIN');
    if (!ctx) return;
    // A leaked key must not be able to mint more keys.
    if (ctx.authMethod !== 'SESSION') {
      return reply.status(403).send({ success: false, error: 'API keys cannot create API keys.' });
    }
    const parsed = CreateApiKeyRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ success: false, error: parsed.error.flatten() });
    }
    const workspace = await prisma.workspace.findUnique({ where: { id: ctx.workspaceId } });
    const effective = await effectivePlan(prisma, workspace);
    const { plan } = effective;
    const activeCount = await prisma.apiKey.count({
      where: { workspaceId: ctx.workspaceId, revokedAt: null },
    });
    if (activeCount >= plan.apiKeysAllowed) {
      return reply.status(402).send({
        success: false,
        errorCode: 'PLAN_LIMIT_REACHED',
        error: planLimitError(effective, `Your ${plan.name} plan allows up to ${plan.apiKeysAllowed} active API key(s).`),
      });
    }

    const rawKey = `cn_live_${generateOpaqueToken(24)}`;
    const keyPrefix = rawKey.slice(0, 14);
    const created = await prisma.apiKey.create({
      data: {
        workspaceId: ctx.workspaceId,
        userId: ctx.userId,
        name: parsed.data.name,
        keyPrefix,
        keyHash: sha256Hex(rawKey),
      },
    });
    await logAudit('API_KEY_CREATED', 'ApiKey', created.id, { name: created.name }, ctx.workspaceId, ctx.userId);
    return reply.status(201).send({
      success: true,
      data: {
        id: created.id,
        name: created.name,
        keyPrefix: created.keyPrefix,
        rawKey, // Shown once!
        createdAt: created.createdAt,
      },
    });
  });

  app.post('/api/v1/api-keys/:id/revoke', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'ADMIN');
    if (!ctx) return;
    const { id } = request.params as { id: string };
    const existing = await prisma.apiKey.findFirst({
      where: { id, workspaceId: ctx.workspaceId },
    });
    if (!existing) {
      return reply.status(404).send({ success: false, error: 'That API key no longer exists.' });
    }
    await prisma.apiKey.update({
      where: { id: existing.id },
      data: { revokedAt: new Date() },
    });
    await logAudit('API_KEY_REVOKED', 'ApiKey', existing.id, {}, ctx.workspaceId, ctx.userId);
    return { success: true };
  });

  app.get('/api/v1/support/tickets', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'VIEWER');
    if (!ctx) return;
    const tickets = await prisma.supportTicket.findMany({
      where: { workspaceId: ctx.workspaceId },
      orderBy: { createdAt: 'desc' },
    });
    return { success: true, data: tickets };
  });

  app.post('/api/v1/support/tickets', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'VIEWER');
    if (!ctx) return;
    const parsed = CreateSupportTicketRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ success: false, error: parsed.error.flatten() });
    }
    const created = await prisma.supportTicket.create({
      data: {
        workspaceId: ctx.workspaceId,
        userId: ctx.userId,
        subject: parsed.data.subject,
        message: parsed.data.message,
        priority: parsed.data.priority,
      },
    });
    await logAudit('SUPPORT_TICKET_OPENED', 'SupportTicket', created.id, { subject: created.subject }, ctx.workspaceId, ctx.userId);
    return reply.status(201).send({ success: true, data: created });
  });

  // ============================================================================
  // 10. Super-Admin Dashboard (SUPER_ADMIN only -> 403 for normal users)
  // ============================================================================

  app.get('/api/v1/admin/overview', async (request, reply) => {
    const ctx = await requireSuperAdmin(prisma, request, reply);
    if (!ctx) return;

    const [users, workspaces, clipsCount, invoices, tickets] = await Promise.all([
      prisma.user.findMany({
        select: {
          id: true,
          email: true,
          name: true,
          systemRole: true,
          status: true,
          emailVerifiedAt: true,
          onboardingCompleted: true,
          createdAt: true,
        },
        orderBy: { createdAt: 'desc' },
        take: 50,
      }),
      prisma.workspace.findMany({
        include: { _count: { select: { clips: true, creators: true, members: true } } },
        orderBy: { createdAt: 'desc' },
        take: 50,
      }),
      prisma.clipJob.count(),
      prisma.subscriptionInvoice.findMany({
        where: { status: 'PAID' },
        select: { amountCents: true },
      }),
      prisma.supportTicket.findMany({
        orderBy: { createdAt: 'desc' },
        take: 20,
      }),
    ]);

    const totalRevenueCents = invoices.reduce((acc, inv) => acc + inv.amountCents, 0);

    return {
      success: true,
      data: {
        totals: {
          users: users.length,
          workspaces: workspaces.length,
          clipsExecuted: clipsCount,
          totalRevenueUsd: Math.round(totalRevenueCents) / 100,
          openTickets: tickets.filter((t) => t.status === 'OPEN').length,
        },
        users,
        workspaces,
        tickets,
      },
    };
  });

  app.patch('/api/v1/admin/users/:userId/status', async (request, reply) => {
    const ctx = await requireSuperAdmin(prisma, request, reply);
    if (!ctx) return;
    const { userId } = request.params as { userId: string };
    const parsed = AdminUpdateUserStatusSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ success: false, error: parsed.error.flatten() });
    }
    const updated = await prisma.user.update({
      where: { id: userId },
      data: { status: parsed.data.status },
      select: { id: true, email: true, status: true },
    });
    if (parsed.data.status === 'SUSPENDED') {
      await prisma.session.deleteMany({ where: { userId } });
    }
    await logAudit('ADMIN_USER_STATUS_CHANGED', 'User', userId, { status: parsed.data.status }, undefined, ctx.userId);
    return { success: true, data: updated };
  });

  // ============================================================================
  // 11. Email Verification Resend
  // ============================================================================

  app.post('/api/v1/auth/resend-verification', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'CLIENT');
    if (!ctx) return;
    if (ctx.emailVerified) {
      return { success: true, data: { emailVerified: true, message: 'Email is already verified.' } };
    }
    if (await rateLimited(reply, [[emailSendLimiter, `resend-verification:${ctx.userId}`]])) return;
    const rawToken = generateOpaqueToken(24);
    await prisma.user.update({
      where: { id: ctx.userId },
      data: { emailVerificationToken: sha256Hex(rawToken) },
    });
    // The new link has to reach the person: issuing it without an email left "resend" doing nothing in production.
    const publicAppUrl = process.env['PUBLIC_APP_URL']?.trim() || 'http://localhost:3100';
    void sendTransactionalEmail({
      to: ctx.email,
      kind: 'VERIFY_EMAIL',
      recipientName: ctx.name,
      actionUrl: `${publicAppUrl}/verify-email?token=${encodeURIComponent(rawToken)}`,
    });
    return {
      success: true,
      data: {
        message: 'A new verification link is on its way.',
        ...(exposeDevTokens ? { devVerificationToken: rawToken } : {}),
      },
    };
  });

  // ============================================================================
  // 12. Workspace Automation Settings & Members
  // ============================================================================

  // Automation settings and usage: recorded hours analyzed this period against the plan, and the
  // workspace's own auto-publish opt-in (each destination must also allow automatic posting).
  async function automationSettings(workspaceId: string) {
    const workspace = await ensureCurrentBillingPeriod(prisma, workspaceId);
    if (!workspace) return null;
    const plan = planFor(workspace);
    const [accounts, autoPostingAccounts] = await Promise.all([
      prisma.socialAccount.count({ where: { workspaceId, integrationMode: 'LIVE_OAUTH' } }),
      prisma.socialAccount.count({ where: { workspaceId, integrationMode: 'LIVE_OAUTH', autoPublishApproved: true } }),
    ]);
    return {
      autoPublishEnabled: workspace.autoPublishEnabled,
      autoApproveAfterHours: workspace.autoApproveAfterHours,
      maxPostsPerDay: workspace.maxPostsPerDay,
      clipMode: workspace.clipMode === 'AUTOPILOT' ? 'AUTOPILOT' as const : 'MOMENTS' as const,
      connectedAccounts: accounts,
      autoPostingAccounts,
      autoPublishGloballyDisabled: process.env['AUTO_PUBLISH_DISABLED'] === 'true',
      // Staff paused all posting for a moment (a deploy or an incident); posts wait and go out on resume.
      postingPaused: await postingPaused(prisma),
      analysisHoursUsed: Math.round(workspace.analysisSecondsUsed / 36) / 100,
      monthlyAnalysisHours: plan.monthlyAnalysisHours,
      maxRecordingHours: plan.maxRecordingHours,
      workerConcurrency: plan.workerConcurrency,
      automation: plan.automation,
    };
  }

  app.get('/api/v1/workspace/automation', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'VIEWER');
    if (!ctx) return;
    const settings = await automationSettings(ctx.workspaceId);
    if (!settings) return reply.status(404).send({ success: false, error: 'This workspace no longer exists.' });
    return { success: true, data: settings };
  });

  app.patch('/api/v1/workspace/automation', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'ADMIN');
    if (!ctx) return;
    const body = (request.body ?? {}) as { autoPublishEnabled?: unknown; autoApproveAfterHours?: unknown; postToAllAccounts?: unknown; clipMode?: unknown; maxPostsPerDay?: unknown };
    const pace = body.maxPostsPerDay;
    if (pace !== undefined && pace !== null && !(Number.isInteger(pace) && (pace as number) >= 1 && (pace as number) <= 50)) {
      return reply.status(400).send({ success: false, error: 'Post 1 to 50 clips a day to each platform, or turn the limit off.' });
    }
    const hours = body.autoApproveAfterHours;
    if (body.autoPublishEnabled !== undefined && typeof body.autoPublishEnabled !== 'boolean') {
      return reply.status(400).send({ success: false, error: 'Choose on or off.' });
    }
    if (hours !== undefined && hours !== null && !(Number.isInteger(hours) && (hours as number) >= 0 && (hours as number) <= 168)) {
      return reply.status(400).send({ success: false, error: 'Auto-approve after 0 to 168 hours, or turn it off.' });
    }
    if (body.clipMode !== undefined && body.clipMode !== 'MOMENTS' && body.clipMode !== 'AUTOPILOT') {
      return reply.status(400).send({ success: false, error: 'Choose moments or Autopilot.' });
    }
    if (body.autoPublishEnabled === undefined && hours === undefined && body.postToAllAccounts !== true && body.clipMode === undefined && pace === undefined) {
      return reply.status(400).send({ success: false, error: 'Nothing to change.' });
    }
    // Turning Autopilot on needs a plan with automation; turning it off never does.
    if (body.autoPublishEnabled === true || typeof hours === 'number' || body.clipMode === 'AUTOPILOT') {
      const refusal = await automationRefusal(prisma, ctx.workspaceId, 'AUTOPILOT');
      if (refusal) return reply.status(402).send(refusal);
    }
    const updated = await prisma.workspace.update({ where: { id: ctx.workspaceId }, data: {
      ...(typeof body.autoPublishEnabled === 'boolean' ? { autoPublishEnabled: body.autoPublishEnabled } : {}),
      ...(hours !== undefined ? { autoApproveAfterHours: hours as number | null } : {}),
      ...(body.clipMode === 'MOMENTS' || body.clipMode === 'AUTOPILOT' ? { clipMode: body.clipMode } : {}),
      ...(pace !== undefined ? { maxPostsPerDay: pace as number | null } : {}),
    } });
    // Autopilot clips and posts everything by itself; with it off, a person picks which moments become clips.
    if (body.clipMode === undefined && (body.autoPublishEnabled !== undefined || hours !== undefined)) {
      const autopilot = updated.autoPublishEnabled && updated.autoApproveAfterHours !== null;
      await prisma.workspace.update({ where: { id: ctx.workspaceId }, data: { clipMode: autopilot ? 'AUTOPILOT' : 'MOMENTS' } });
    }
    // Autopilot posts everywhere the user is signed in, unless they later exclude an account.
    if (body.postToAllAccounts === true) {
      await prisma.socialAccount.updateMany({ where: { workspaceId: ctx.workspaceId, integrationMode: 'LIVE_OAUTH' }, data: { autoPublishApproved: true } });
    }
    await logAudit('WORKSPACE_AUTO_PUBLISH_CHANGED', 'Workspace', ctx.workspaceId,
      { autoPublishEnabled: body.autoPublishEnabled, autoApproveAfterHours: hours, maxPostsPerDay: pace, postToAllAccounts: body.postToAllAccounts === true, clipMode: body.clipMode },
      ctx.workspaceId, ctx.userId);
    // Turning autopilot on approves anything already waiting longer than the chosen time.
    if (hours !== undefined && hours !== null) await autoApproveClips(prisma, ctx.workspaceId);
    return { success: true, data: await automationSettings(ctx.workspaceId) };
  });

  function parseCampaignIds(json: string): string[] {
    try {
      const value: unknown = JSON.parse(json);
      return Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string') : [];
    } catch {
      return [];
    }
  }

  /** The given campaign ids, checked to be campaigns of this workspace; another workspace's id is refused. */
  async function campaignsInWorkspace(
    workspaceId: string, ids: string[], options: { dropMissing?: boolean } = {},
  ): Promise<{ ok: true; ids: string[] } | { ok: false; error: string }> {
    const unique = [...new Set(ids)];
    if (!unique.length) return { ok: true, ids: [] };
    const found = await prisma.campaign.findMany({ where: { workspaceId, id: { in: unique } }, select: { id: true } });
    if (found.length !== unique.length && !options.dropMissing) {
      return { ok: false, error: 'One of those campaigns is not in this workspace. Reload the page and pick again.' };
    }
    const known = new Set(found.map((c) => c.id));
    return { ok: true, ids: unique.filter((id) => known.has(id)) };
  }

  app.get('/api/v1/workspace/members', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'VIEWER');
    if (!ctx) return;
    const members = await prisma.workspaceMember.findMany({
      where: { workspaceId: ctx.workspaceId },
      include: {
        user: { select: { id: true, name: true, email: true, status: true, emailVerifiedAt: true } },
        clientCampaigns: { select: { campaignId: true } },
      },
      orderBy: { createdAt: 'asc' },
    });
    return {
      success: true,
      data: members.map((m) => ({
        id: m.id,
        role: m.role,
        joinedAt: m.createdAt,
        ...(m.role === 'CLIENT' ? { campaignIds: m.clientCampaigns.map((c) => c.campaignId) } : {}),
        user: {
          ...m.user,
          emailVerified: Boolean(m.user.emailVerifiedAt),
        },
      })),
    };
  });

  app.get('/api/v1/workspace/invites', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'ADMIN');
    if (!ctx) return;
    const invites = await prisma.workspaceInvite.findMany({
      where: { workspaceId: ctx.workspaceId, acceptedAt: null },
      select: { id: true, email: true, role: true, expiresAt: true, createdAt: true },
      orderBy: { createdAt: 'desc' },
    });
    return { success: true, data: invites };
  });

  app.post('/api/v1/workspace/members/invite', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'ADMIN');
    if (!ctx) return;
    if (ctx.authMethod !== 'SESSION') {
      return reply.status(403).send({ success: false, error: 'API keys cannot manage workspace members.' });
    }
    const parsed = InviteMemberRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ success: false, error: parsed.error.flatten() });
    }
    // Only the OWNER grants ADMIN, so one admin cannot quietly add more admins and take over.
    if (parsed.data.role === 'ADMIN' && ctx.workspaceRole !== 'OWNER') {
      return reply.status(403).send({ success: false, error: 'Only the workspace owner can invite admins.' });
    }
    const workspace = await prisma.workspace.findUnique({ where: { id: ctx.workspaceId } });
    if (!workspace) return reply.status(404).send({ success: false, error: 'This workspace no longer exists.' });
    let campaignIds: string[] = [];
    if (parsed.data.role === 'CLIENT') {
      const checked = await campaignsInWorkspace(ctx.workspaceId, parsed.data.campaignIds ?? []);
      if (!checked.ok) return reply.status(400).send({ success: false, error: checked.error });
      campaignIds = checked.ids;
    }

    const normalizedEmail = parsed.data.email.toLowerCase();
    const rawToken = generateOpaqueToken(24);
    const invite = await prisma.workspaceInvite.create({
      data: {
        workspaceId: ctx.workspaceId,
        email: normalizedEmail,
        role: parsed.data.role,
        campaignIdsJson: JSON.stringify(campaignIds),
        tokenHash: sha256Hex(rawToken),
        invitedById: ctx.userId,
        expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
      },
    });

    const publicAppUrl = process.env['PUBLIC_APP_URL']?.trim() || 'http://localhost:3100';
    void sendTransactionalEmail({
      to: normalizedEmail,
      kind: 'WORKSPACE_INVITE',
      workspaceName: workspace.name,
      actionUrl: `${publicAppUrl}/settings/team?invite=${encodeURIComponent(rawToken)}`,
    });

    await logAudit(
      'WORKSPACE_MEMBER_INVITED',
      'WorkspaceInvite',
      invite.id,
      { email: normalizedEmail, role: parsed.data.role },
      ctx.workspaceId,
      ctx.userId,
    );

    return reply.status(201).send({
      success: true,
      data: {
        id: invite.id,
        email: invite.email,
        role: invite.role,
        expiresAt: invite.expiresAt,
        ...(exposeDevTokens ? { devInviteToken: rawToken } : {}),
      },
    });
  });

  app.post('/api/v1/workspace/invites/accept', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'CLIENT');
    if (!ctx) return;
    const parsed = AcceptInviteRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ success: false, error: parsed.error.flatten() });
    }

    const tokenHash = sha256Hex(parsed.data.token);
    const invite = await prisma.workspaceInvite.findFirst({
      where: {
        tokenHash,
        acceptedAt: null,
        expiresAt: { gt: new Date() },
      },
    });
    if (!invite) {
      return reply.status(400).send({
        success: false,
        errorCode: 'INVALID_INVITE_TOKEN',
        error: 'This invitation link is invalid or has expired.',
      });
    }
    if (invite.email.toLowerCase() !== ctx.email.toLowerCase()) {
      return reply.status(403).send({
        success: false,
        errorCode: 'INVITE_EMAIL_MISMATCH',
        error: 'This invitation belongs to a different email address.',
      });
    }
    // The email match only proves ownership once the address is verified.
    if (!ctx.emailVerified) {
      return reply.status(403).send({
        success: false,
        errorCode: 'EMAIL_NOT_VERIFIED',
        error: 'Verify your email address before accepting this invitation.',
      });
    }

    const alreadyMember = await prisma.workspaceMember.findUnique({
      where: { workspaceId_userId: { workspaceId: invite.workspaceId, userId: ctx.userId } },
      select: { id: true },
    });
    // A new client gets the campaigns named on the invite that still exist in the workspace.
    const clientCampaignIds = !alreadyMember && invite.role === 'CLIENT'
      ? await campaignsInWorkspace(invite.workspaceId, parseCampaignIds(invite.campaignIdsJson), { dropMissing: true })
      : null;
    // One transaction: the invite is used up only together with the membership and the client's campaigns.
    const membership = await prisma.$transaction(async (tx) => {
      const member = await tx.workspaceMember.upsert({
        where: {
          workspaceId_userId: { workspaceId: invite.workspaceId, userId: ctx.userId },
        },
        // An existing member keeps their role: an old invite must never change it (or demote an OWNER).
        update: {},
        create: {
          workspaceId: invite.workspaceId,
          userId: ctx.userId,
          role: invite.role,
        },
      });
      await tx.workspaceInvite.update({
        where: { id: invite.id },
        data: { acceptedAt: new Date() },
      });
      if (member.role === 'CLIENT' && clientCampaignIds?.ok && clientCampaignIds.ids.length) {
        await tx.clientCampaignAccess.createMany({
          data: clientCampaignIds.ids.map((campaignId) => ({ memberId: member.id, campaignId })),
        });
      }
      return member;
    });

    await logAudit(
      'WORKSPACE_INVITE_ACCEPTED',
      'WorkspaceMember',
      membership.id,
      { role: membership.role },
      invite.workspaceId,
      ctx.userId,
    );

    return { success: true, data: membership };
  });

  app.patch('/api/v1/workspace/members/:memberId/role', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'OWNER');
    if (!ctx) return;
    if (ctx.authMethod !== 'SESSION') {
      return reply.status(403).send({ success: false, error: 'API keys cannot manage workspace members.' });
    }
    const { memberId } = request.params as { memberId: string };
    const parsed = UpdateMemberRoleRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ success: false, error: parsed.error.flatten() });
    }
    const existing = await prisma.workspaceMember.findFirst({
      where: { id: memberId, workspaceId: ctx.workspaceId },
    });
    if (!existing) return reply.status(404).send({ success: false, error: 'That person is no longer in this workspace.' });
    if (existing.role === 'OWNER') {
      return reply.status(400).send({ success: false, error: 'The workspace owner can\'t be changed or removed.' });
    }
    const updated = await prisma.workspaceMember.update({
      where: { id: existing.id },
      data: { role: parsed.data.role },
    });
    // Campaign access belongs to the CLIENT role: leaving it, or coming back to it later, starts from none.
    if (existing.role !== updated.role && (existing.role === 'CLIENT' || updated.role === 'CLIENT')) {
      await prisma.clientCampaignAccess.deleteMany({ where: { memberId: existing.id } });
    }
    await logAudit(
      'WORKSPACE_MEMBER_ROLE_UPDATED',
      'WorkspaceMember',
      updated.id,
      { role: updated.role },
      ctx.workspaceId,
      ctx.userId,
    );
    return { success: true, data: updated };
  });

  // The campaigns a client may see and approve. The list replaces the one the client had.
  app.put('/api/v1/workspace/members/:memberId/campaigns', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'ADMIN');
    if (!ctx) return;
    if (ctx.authMethod !== 'SESSION') {
      return reply.status(403).send({ success: false, error: 'API keys cannot manage workspace members.' });
    }
    const { memberId } = request.params as { memberId: string };
    const parsed = SetClientCampaignsRequestSchema.safeParse(request.body);
    if (!parsed.success) return reply.status(400).send({ success: false, error: parsed.error.flatten() });
    const member = await prisma.workspaceMember.findFirst({ where: { id: memberId, workspaceId: ctx.workspaceId } });
    if (!member) return reply.status(404).send({ success: false, error: 'That person is no longer in this workspace.' });
    if (member.role !== 'CLIENT') {
      return reply.status(400).send({ success: false, error: 'Only clients have campaigns. Make this person a Client first.' });
    }
    const checked = await campaignsInWorkspace(ctx.workspaceId, parsed.data.campaignIds);
    if (!checked.ok) return reply.status(400).send({ success: false, error: checked.error });
    await prisma.$transaction([
      prisma.clientCampaignAccess.deleteMany({ where: { memberId: member.id } }),
      prisma.clientCampaignAccess.createMany({ data: checked.ids.map((campaignId) => ({ memberId: member.id, campaignId })) }),
    ]);
    await logAudit('WORKSPACE_CLIENT_CAMPAIGNS_UPDATED', 'WorkspaceMember', member.id, { campaignIds: checked.ids }, ctx.workspaceId, ctx.userId);
    return { success: true, data: { id: member.id, campaignIds: checked.ids } };
  });

  app.delete('/api/v1/workspace/members/:memberId', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'ADMIN');
    if (!ctx) return;
    const { memberId } = request.params as { memberId: string };
    const existing = await prisma.workspaceMember.findFirst({
      where: { id: memberId, workspaceId: ctx.workspaceId },
    });
    if (!existing) return reply.status(404).send({ success: false, error: 'That person is no longer in this workspace.' });
    if (existing.role === 'OWNER') {
      return reply.status(400).send({ success: false, error: 'The workspace owner can\'t be changed or removed.' });
    }
    if (ctx.authMethod !== 'SESSION') {
      return reply.status(403).send({ success: false, error: 'API keys cannot manage workspace members.' });
    }
    // Admins may remove members and viewers; removing another admin takes the owner.
    if (existing.role === 'ADMIN' && ctx.workspaceRole !== 'OWNER' && existing.userId !== ctx.userId) {
      return reply.status(403).send({ success: false, error: 'Only the workspace owner can remove admins.' });
    }
    await prisma.workspaceMember.delete({ where: { id: existing.id } });
    await logAudit(
      'WORKSPACE_MEMBER_REMOVED',
      'WorkspaceMember',
      existing.id,
      { removedUserId: existing.userId },
      ctx.workspaceId,
      ctx.userId,
    );
    return { success: true };
  });

  app.get('/api/v1/account/notifications', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'CLIENT');
    if (!ctx) return;
    const user = await prisma.user.findUnique({ where: { id: ctx.userId } });
    const parsed = NotificationPreferencesSchema.safeParse(
      user?.notificationPrefsJson ? JSON.parse(user.notificationPrefsJson) : {},
    );
    return {
      success: true,
      data: parsed.success
        ? parsed.data
        : { approvals: true, failures: true, billing: true, security: true },
    };
  });

  app.patch('/api/v1/account/notifications', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'CLIENT');
    if (!ctx) return;
    const parsed = NotificationPreferencesSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ success: false, error: parsed.error.flatten() });
    }
    await prisma.user.update({
      where: { id: ctx.userId },
      data: { notificationPrefsJson: JSON.stringify(parsed.data) },
    });
    return { success: true, data: parsed.data };
  });

  app.get('/api/v1/admin/funnel', async (request, reply) => {
    const ctx = await requireSuperAdmin(prisma, request, reply);
    if (!ctx) return;
    const events = await prisma.conversionEvent.groupBy({
      by: ['eventName'],
      _count: { eventName: true },
    });
    return {
      success: true,
      data: events.map((e) => ({ eventName: e.eventName, count: e._count.eventName })),
    };
  });

  registerSuperAdminControlCenterRoutes(app, prisma, {
    logAudit,
    executePublishPost,
  });
  registerAdminIntegrationRoutes(app, prisma, logAudit);
  registerAdminConsoleRoutes(app, prisma, { logAudit, executePublishPost });
  registerAdminEmailRoutes(app, prisma, { logAudit });
  registerEmailLinkRoutes(app, prisma);
  registerMarketingRoutes(app, prisma, { logAudit });

  return app;
}
