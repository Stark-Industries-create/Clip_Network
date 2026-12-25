import { signupAllowed, WAITLIST_CLOSED_MESSAGE } from '../waitlist-routes.js';
import { rememberAccount, repeatAccountRefusal, signupRefusal } from '../services/signup-checks.js';
import { signupAttribution } from '../services/signup-attribution.js';
import { linkReferral } from '../services/referrals.js';
import { countryFromRequest } from '../services/geo-country.js';
import { createHash } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import type { FastifyInstance } from 'fastify';
import { SAAS_PLANS } from '@clip-network/shared';
import { isCreemConfigured } from './creem.js';
import { generateOpaqueToken, hashPassword, sha256Hex } from '../auth.js';
import { cancelAccountDeletion, ensureOwnWorkspace } from '../services/data-deletion.js';
import { exposeTokenInBody, readCookie, setFlowCookie, setSessionCookie } from '../session-cookie.js';
import { createLoginChallenge } from '../two-factor.js';

type Deps = {
  logAudit: (action: string, entityType: string, entityId: string, details: unknown, workspaceId?: string, userId?: string) => Promise<void>;
  trackConversion: (eventName: string, workspaceId?: string, metadata?: unknown) => Promise<void>;
  slugifyWorkspace: (name: string) => string;
  allowRequest: (key: string) => Promise<boolean>;
};

const PROVIDER = 'google-login';

/**
 * Google sign-in for users (OpenID Connect, authorization code with PKCE). Uses GOOGLE_CLIENT_ID and
 * GOOGLE_CLIENT_SECRET, or the YouTube OAuth client when those are unset: one Google client can serve
 * both as long as both redirect URIs are registered on it.
 */
export function getGoogleLoginConfig() {
  const clientId = (process.env['GOOGLE_CLIENT_ID'] || process.env['YOUTUBE_CLIENT_ID'])?.trim();
  const secret = (process.env['GOOGLE_CLIENT_SECRET'] || process.env['YOUTUBE_CLIENT_SECRET'])?.trim();
  if (!clientId || !secret) return null;
  try {
    const app = new URL(process.env['PUBLIC_APP_URL'] || '');
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(app.hostname);
    if (app.username || app.password || (app.protocol !== 'https:' && !(local && app.protocol === 'http:'))) return null;
    return { clientId, secret, redirectUri: new URL('/auth/google', app.origin).href };
  } catch {
    return null;
  }
}

type GoogleProfile = { sub: string; email?: string; email_verified?: boolean; name?: string; picture?: string };

async function exchange(config: NonNullable<ReturnType<typeof getGoogleLoginConfig>>, code: string, verifier: string): Promise<GoogleProfile> {
  const token = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15_000),
    body: new URLSearchParams({
      client_id: config.clientId, client_secret: config.secret, code, code_verifier: verifier,
      grant_type: 'authorization_code', redirect_uri: config.redirectUri,
    }),
  });
  const tokens = token.ok ? await token.json() as { access_token?: string } : null;
  if (!tokens?.access_token) throw new Error('Google did not issue a token');
  const info = await fetch('https://openidconnect.googleapis.com/v1/userinfo', {
    headers: { Authorization: `Bearer ${tokens.access_token}` }, redirect: 'error', signal: AbortSignal.timeout(15_000),
  });
  if (!info.ok) throw new Error('Google profile unavailable');
  return await info.json() as GoogleProfile;
}

const GOOGLE_FLOW_COOKIE = 'cn_google_flow';
const boundStateHash = (state: string, browserNonce: string) => sha256Hex(`${state}.${browserNonce}`);

export function registerGoogleAuthRoutes(app: FastifyInstance, prisma: PrismaClient, deps: Deps) {
  app.get('/api/v1/auth/google/status', async () => ({ success: true, data: { enabled: Boolean(getGoogleLoginConfig()) } }));

  app.post('/api/v1/auth/google/start', async (request, reply) => {
    if (!(await deps.allowRequest(`google-start:${request.ip}`))) return reply.code(429).send({ success: false, error: 'Too many attempts. Wait a minute.' });
    const config = getGoogleLoginConfig();
    if (!config) return reply.code(503).send({ success: false, error: 'Google sign-in is not set up yet.' });
    const state = generateOpaqueToken();
    const verifier = generateOpaqueToken(48);
    // The state is only usable together with this browser's flow cookie (no login CSRF).
    const browserNonce = generateOpaqueToken();
    setFlowCookie(reply, GOOGLE_FLOW_COOKIE, browserNonce, 10 * 60);
    await prisma.directSocialConnection.deleteMany({ where: { provider: PROVIDER, expiresAt: { lte: new Date() } } });
    // Signed-out attempts have no workspace or user yet; the state row alone binds the callback.
    await prisma.directSocialConnection.create({ data: {
      stateHash: boundStateHash(state, browserNonce), workspaceId: '', userId: '', provider: PROVIDER, verifier,
      expiresAt: new Date(Date.now() + 10 * 60_000),
    } });
    const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
    url.search = new URLSearchParams({
      client_id: config.clientId, redirect_uri: config.redirectUri, response_type: 'code', scope: 'openid email profile',
      state, prompt: 'select_account',
      code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256',
    }).toString();
    return { success: true, data: { url: url.href } };
  });

  app.post('/api/v1/auth/google/complete', async (request, reply) => {
    if (!(await deps.allowRequest(`google-complete:${request.ip}`))) return reply.code(429).send({ success: false, error: 'Too many attempts. Wait a minute.' });
    const config = getGoogleLoginConfig();
    if (!config) return reply.code(503).send({ success: false, error: 'Google sign-in is not set up yet.' });
    const { state, code } = (request.body ?? {}) as { state?: unknown; code?: unknown };
    if (typeof state !== 'string' || !/^[\w-]{43}$/.test(state) || typeof code !== 'string' || !code || code.length > 2048) {
      return reply.code(400).send({ success: false, error: 'Invalid Google sign-in response.' });
    }
    // Single use: the row is deleted before Google is contacted.
    const browserNonce = readCookie(request, GOOGLE_FLOW_COOKIE);
    if (!browserNonce) return reply.code(409).send({ success: false, error: 'This sign-in link expired. Try again.' });
    setFlowCookie(reply, GOOGLE_FLOW_COOKIE, '', 0);
    const pending = await prisma.directSocialConnection.findFirst({ where: { stateHash: boundStateHash(state, browserNonce), provider: PROVIDER, expiresAt: { gt: new Date() } } });
    const claimed = pending ? await prisma.directSocialConnection.deleteMany({ where: { stateHash: pending.stateHash } }) : null;
    if (!pending || !claimed?.count) return reply.code(409).send({ success: false, error: 'This sign-in link expired. Try again.' });

    let profile: GoogleProfile;
    try {
      profile = await exchange(config, code, pending.verifier);
    } catch {
      return reply.code(502).send({ success: false, error: 'Google could not confirm the sign-in. Try again.' });
    }
    const email = profile.email?.trim().toLowerCase();
    if (!email || profile.email_verified !== true) {
      return reply.code(403).send({ success: false, error: 'Your Google account email is not verified.' });
    }

    const sessionToken = generateOpaqueToken(32);
    const sessionTtlMs = 30 * 24 * 60 * 60 * 1000;
    const sessionData = {
      tokenHash: sha256Hex(sessionToken), expiresAt: new Date(Date.now() + sessionTtlMs),
      ipAddress: request.ip, userAgent: request.headers['user-agent'] ?? null, country: countryFromRequest(request),
    };
    const withWorkspaces = { memberships: { include: { workspace: true }, orderBy: { createdAt: 'asc' as const } } };
    const existing = await prisma.user.findUnique({ where: { email }, include: withWorkspaces });
    if (existing) {
      if (existing.status !== 'ACTIVE') return reply.code(403).send({ success: false, error: 'This account has been suspended. Contact support.' });
      // Google has verified this address, so an unverified password account becomes verified too.
      // Whoever registered it unverified may not own the mailbox: discard their password and sessions
      // so a pre-registered account cannot be used to watch the real owner's account.
      const user = existing.emailVerifiedAt ? existing : (await prisma.$transaction([
        prisma.session.deleteMany({ where: { userId: existing.id } }),
        prisma.user.update({
          where: { id: existing.id },
          // Their two-step sign-in goes too, or it would lock the real owner out; the owner accepts the terms anew.
          data: {
            termsAcceptedAt: new Date(0),
            emailVerifiedAt: new Date(), emailVerificationToken: null, passwordHash: hashPassword(generateOpaqueToken(32)),
            totpSecretEncrypted: null, totpEnabledAt: null, totpLastUsedStep: null, totpRecoveryCodesJson: null,
          },
          include: withWorkspaces,
        }),
      ]))[1];
      // Two-step sign-in: Google stands in for the password; a code is still needed (/auth/2fa/login).
      if (user.totpEnabledAt) {
        return { success: true, data: { twoFactorRequired: true,
          challengeToken: createLoginChallenge(user.id, { ttlMs: sessionTtlMs, persistent: true, method: 'GOOGLE' }) } };
      }
      await prisma.session.create({ data: { userId: user.id, ...sessionData } });
      setSessionCookie(reply, sessionToken, sessionTtlMs);
      rememberAccount(reply, user.id);
      // Signing in again during the grace period keeps an account that was going to be deleted.
      const accountDeletionCancelled = await cancelAccountDeletion(prisma, user.id);
      if (accountDeletionCancelled) await deps.logAudit('ACCOUNT_DELETION_CANCELLED', 'User', user.id, { by: 'sign-in' }, undefined, user.id);
      const freshWorkspace = await ensureOwnWorkspace(prisma, user, deps.logAudit);
      const workspace = freshWorkspace ?? user.memberships[0]?.workspace ?? null;
      await deps.logAudit('USER_LOGGED_IN', 'User', user.id, { method: 'GOOGLE' }, workspace?.id, user.id);
      return { success: true, data: { ...(exposeTokenInBody(request) ? { token: sessionToken } : {}), created: false, accountDeletionCancelled, newWorkspaceCreated: Boolean(freshWorkspace), user: {
        id: user.id, email: user.email, name: user.name, systemRole: user.systemRole, emailVerified: true,
        onboardingCompleted: user.onboardingCompleted, onboardingStep: user.onboardingStep,
      }, workspace } };
    }

    if (!(await signupAllowed(prisma, email))) {
      return reply.status(403).send({ success: false, errorCode: 'WAITLIST_ONLY', error: WAITLIST_CLOSED_MESSAGE });
    }
    const refused = await signupRefusal(prisma, email, { google: true }) ?? await repeatAccountRefusal(prisma, request, email);
    if (refused) return reply.status(refused.status).send({ success: false, errorCode: refused.errorCode, error: refused.error });
    const name = (profile.name?.trim() || email.split('@')[0] || 'Creator').slice(0, 100);
    const workspaceName = `${name.split(' ')[0]}'s Studio`;
    const free = SAAS_PLANS.FREE;
    const attribution = await signupAttribution(prisma, email, request.headers.cookie);
    const result = await prisma.$transaction(async (tx) => {
      const user = await tx.user.create({ data: {
        // No password is set; a random hash keeps password login closed until the user sets one by reset.
        email, name, passwordHash: hashPassword(generateOpaqueToken(32)), systemRole: 'USER',
        // Not accepted yet (the column cannot be empty): the app shows the terms box before anything else.
        emailVerifiedAt: new Date(), termsAcceptedAt: new Date(0), onboardingCompleted: false, onboardingStep: 1,
        signupCountry: sessionData.country, ...attribution,
      } });
      const workspace = await tx.workspace.create({ data: {
        name: workspaceName, slug: deps.slugifyWorkspace(workspaceName), planTier: free.id, monthlyClipLimit: free.monthlyClipLimit,
        subscriptionStatus: 'ACTIVE', billingProviderMode: isCreemConfigured() ? 'CREEM' : 'SANDBOX_WEBHOOK', clipMode: 'MOMENTS',
      } });
      await tx.workspaceMember.create({ data: { workspaceId: workspace.id, userId: user.id, role: 'OWNER' } });
      await tx.session.create({ data: { userId: user.id, ...sessionData } });
      return { user, workspace };
    });
    await deps.logAudit('USER_REGISTERED', 'User', result.user.id, { method: 'GOOGLE', workspaceId: result.workspace.id }, result.workspace.id, result.user.id);
    await linkReferral(prisma, result.workspace.id, attribution.signupInvite).catch(() => undefined);
    await deps.trackConversion('REGISTER_COMPLETED', result.workspace.id, { method: 'GOOGLE' });
    setSessionCookie(reply, sessionToken, sessionTtlMs);
    rememberAccount(reply, result.user.id);
    return reply.code(201).send({ success: true, data: { ...(exposeTokenInBody(request) ? { token: sessionToken } : {}), created: true, user: {
      id: result.user.id, email: result.user.email, name: result.user.name, systemRole: result.user.systemRole, emailVerified: true,
      onboardingCompleted: false, onboardingStep: 1,
    }, workspace: result.workspace } });
  });
}
