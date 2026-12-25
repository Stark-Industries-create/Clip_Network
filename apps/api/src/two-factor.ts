import type { FastifyInstance, FastifyReply } from 'fastify';
import type { PrismaClient } from '@prisma/client';
import { decryptSecret, encryptSecret } from '@clip-network/shared/crypto';
import { adminTwoFactorRequired, generateOpaqueToken, requireAuth, sha256Hex } from './auth.js';
import { rememberAccount } from './services/signup-checks.js';
import { exposeTokenInBody, setSessionCookie } from './session-cookie.js';
import { SharedRateLimiter } from './services/rate-limit.js';
import { countryFromRequest } from './services/geo-country.js';
import { cancelAccountDeletion, ensureOwnWorkspace, type AuditFn } from './services/data-deletion.js';
import {
  generateRecoveryCodes,
  generateTotpSecret,
  normalizeRecoveryCode,
  otpauthUrl,
  verifyTotp,
} from './totp.js';

/** How long the code step of a sign-in may take after the password (or Google) step. */
const CHALLENGE_TTL_MS = 5 * 60_000;

interface LoginChallenge {
  p: '2fa-login';
  uid: string;
  exp: number;
  /** Server-side session length once the code is accepted. */
  ttl: number;
  /** Cookie outlives the browser session ("keep me signed in"). */
  persistent: boolean;
  method: 'PASSWORD' | 'GOOGLE';
}

/**
 * A short-lived, encrypted (AES-GCM, so also tamper-proof) ticket that says the first sign-in step
 * passed. It is not a session: only /auth/2fa/login exchanges it, together with a valid code.
 */
export function createLoginChallenge(
  userId: string,
  options: { ttlMs: number; persistent: boolean; method: LoginChallenge['method'] },
): string {
  const challenge: LoginChallenge = {
    p: '2fa-login', uid: userId, exp: Date.now() + CHALLENGE_TTL_MS,
    ttl: options.ttlMs, persistent: options.persistent, method: options.method,
  };
  return encryptSecret(JSON.stringify(challenge));
}

function readLoginChallenge(token: unknown): LoginChallenge | null {
  if (typeof token !== 'string' || token.length > 2048) return null;
  try {
    const parsed = JSON.parse(decryptSecret(token)) as LoginChallenge;
    if (parsed.p !== '2fa-login' || typeof parsed.uid !== 'string' || !(parsed.exp > Date.now())) return null;
    return parsed;
  } catch {
    return null;
  }
}

function recoveryHashes(json: string | null): string[] {
  try {
    const parsed = JSON.parse(json ?? '[]') as unknown;
    return Array.isArray(parsed) ? parsed.filter((h): h is string => typeof h === 'string') : [];
  } catch {
    return [];
  }
}

interface TotpUser {
  id: string;
  totpSecretEncrypted: string | null;
  totpLastUsedStep: number | null;
  totpRecoveryCodesJson: string | null;
}

/**
 * Accepts a current authenticator code (each code works once) or an unused recovery code (removed
 * once used). Returns which kind matched, or null.
 */
export async function consumeSecondFactor(prisma: PrismaClient, user: TotpUser, code: unknown): Promise<'totp' | 'recovery' | null> {
  if (typeof code !== 'string' || !user.totpSecretEncrypted || code.length > 64) return null;
  const digits = code.replace(/\s+/g, '');
  if (/^\d{6}$/.test(digits)) {
    let secret: string;
    try {
      secret = decryptSecret(user.totpSecretEncrypted);
    } catch {
      return null;
    }
    const step = verifyTotp(secret, digits, Date.now(), { afterStep: user.totpLastUsedStep });
    if (step === null) return null;
    // Conditional write: two requests racing with the same code cannot both succeed.
    const claimed = await prisma.user.updateMany({
      where: { id: user.id, OR: [{ totpLastUsedStep: null }, { totpLastUsedStep: { lt: step } }] },
      data: { totpLastUsedStep: step },
    });
    return claimed.count ? 'totp' : null;
  }
  const hashes = recoveryHashes(user.totpRecoveryCodesJson);
  const hash = sha256Hex(normalizeRecoveryCode(code));
  if (!hashes.includes(hash)) return null;
  const claimed = await prisma.user.updateMany({
    where: { id: user.id, totpRecoveryCodesJson: user.totpRecoveryCodesJson },
    data: { totpRecoveryCodesJson: JSON.stringify(hashes.filter((h) => h !== hash)) },
  });
  return claimed.count ? 'recovery' : null;
}

export function registerTwoFactorRoutes(app: FastifyInstance, prisma: PrismaClient, deps: { logAudit: AuditFn }) {
  // Six digits are guessable with enough tries: few attempts per account, shared across API processes.
  const codeLimiter = new SharedRateLimiter(prisma, '2fa', 10, 15 * 60_000);

  async function limited(reply: FastifyReply, key: string) {
    const rate = await codeLimiter.check(key);
    if (rate.allowed) return false;
    void reply.status(429).send({ success: false, errorCode: 'RATE_LIMITED', error: `Too many code attempts. Retry in ${rate.retryAfterSec}s.` });
    return true;
  }

  const wrongCode = (reply: FastifyReply) => reply.status(400).send({
    success: false, errorCode: 'INVALID_2FA_CODE', error: 'That code is not right. Enter the current code from your authenticator app.',
  });

  app.get('/api/v1/auth/2fa/status', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'CLIENT');
    if (!ctx) return;
    const user = await prisma.user.findUnique({ where: { id: ctx.userId } });
    if (!user) return reply.status(404).send({ success: false, error: 'This account no longer exists.' });
    return {
      success: true,
      data: {
        enabled: Boolean(user.totpEnabledAt),
        enabledAt: user.totpEnabledAt,
        pending: Boolean(user.totpSecretEncrypted && !user.totpEnabledAt),
        recoveryCodesLeft: user.totpEnabledAt ? recoveryHashes(user.totpRecoveryCodesJson).length : 0,
        requiredForAdmin: user.systemRole === 'SUPER_ADMIN' && adminTwoFactorRequired(),
      },
    };
  });

  app.post('/api/v1/auth/2fa/setup', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'CLIENT');
    if (!ctx) return;
    if (ctx.authMethod !== 'SESSION') {
      return reply.status(403).send({ success: false, errorCode: 'SESSION_REQUIRED', error: 'Sign in to change two-step sign-in.' });
    }
    if (await limited(reply, `setup:${ctx.userId}`)) return;
    const user = await prisma.user.findUnique({ where: { id: ctx.userId } });
    if (!user) return reply.status(404).send({ success: false, error: 'This account no longer exists.' });
    if (user.totpEnabledAt) {
      return reply.status(409).send({ success: false, errorCode: 'TWO_FACTOR_ALREADY_ENABLED', error: 'Two-step sign-in is already on.' });
    }
    const secret = generateTotpSecret();
    await prisma.user.update({
      where: { id: user.id },
      data: { totpSecretEncrypted: encryptSecret(secret), totpLastUsedStep: null, totpRecoveryCodesJson: null },
    });
    return { success: true, data: { secret, otpauthUrl: otpauthUrl(secret, user.email) } };
  });

  app.post('/api/v1/auth/2fa/confirm', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'CLIENT');
    if (!ctx) return;
    if (ctx.authMethod !== 'SESSION') {
      return reply.status(403).send({ success: false, errorCode: 'SESSION_REQUIRED', error: 'Sign in to change two-step sign-in.' });
    }
    if (await limited(reply, `user:${ctx.userId}`)) return;
    const user = await prisma.user.findUnique({ where: { id: ctx.userId } });
    if (!user) return reply.status(404).send({ success: false, error: 'This account no longer exists.' });
    if (user.totpEnabledAt) {
      return reply.status(409).send({ success: false, errorCode: 'TWO_FACTOR_ALREADY_ENABLED', error: 'Two-step sign-in is already on.' });
    }
    if (!user.totpSecretEncrypted) {
      return reply.status(400).send({ success: false, errorCode: 'TWO_FACTOR_NOT_STARTED', error: 'Start two-step sign-in setup first.' });
    }
    const code = (request.body as { code?: unknown } | undefined)?.code;
    if (typeof code !== 'string' || !/^\d{6}$/.test(code.replace(/\s+/g, ''))) return wrongCode(reply);
    if (!await consumeSecondFactor(prisma, { ...user, totpRecoveryCodesJson: null }, code)) return wrongCode(reply);
    const recoveryCodes = generateRecoveryCodes();
    await prisma.$transaction([
      prisma.user.update({
        where: { id: user.id },
        data: {
          totpEnabledAt: new Date(),
          totpRecoveryCodesJson: JSON.stringify(recoveryCodes.map((c) => sha256Hex(normalizeRecoveryCode(c)))),
        },
      }),
      // Sessions that signed in without a code end now; this one just proved it has the authenticator.
      prisma.session.deleteMany({ where: { userId: user.id, ...(ctx.sessionId ? { id: { not: ctx.sessionId } } : {}) } }),
    ]);
    await deps.logAudit('TWO_FACTOR_ENABLED', 'User', user.id, {}, ctx.workspaceId, user.id);
    return { success: true, data: { enabled: true, recoveryCodes } };
  });

  app.post('/api/v1/auth/2fa/disable', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'CLIENT');
    if (!ctx) return;
    if (ctx.authMethod !== 'SESSION') {
      return reply.status(403).send({ success: false, errorCode: 'SESSION_REQUIRED', error: 'Sign in to change two-step sign-in.' });
    }
    if (await limited(reply, `user:${ctx.userId}`)) return;
    const user = await prisma.user.findUnique({ where: { id: ctx.userId } });
    if (!user) return reply.status(404).send({ success: false, error: 'This account no longer exists.' });
    if (!user.totpEnabledAt) {
      // Cancels a setup that was started but never confirmed.
      await prisma.user.update({ where: { id: user.id }, data: { totpSecretEncrypted: null, totpLastUsedStep: null, totpRecoveryCodesJson: null } });
      return { success: true, data: { enabled: false } };
    }
    const code = (request.body as { code?: unknown } | undefined)?.code;
    if (!await consumeSecondFactor(prisma, user, code)) return wrongCode(reply);
    await prisma.user.update({
      where: { id: user.id },
      data: { totpSecretEncrypted: null, totpEnabledAt: null, totpLastUsedStep: null, totpRecoveryCodesJson: null },
    });
    await deps.logAudit('TWO_FACTOR_DISABLED', 'User', user.id, {}, ctx.workspaceId, user.id);
    return { success: true, data: { enabled: false } };
  });

  /** Second sign-in step: exchanges the challenge from /auth/login or Google plus a code for a session. */
  app.post('/api/v1/auth/2fa/login', async (request, reply) => {
    const body = (request.body ?? {}) as { challengeToken?: unknown; code?: unknown };
    const challenge = readLoginChallenge(body.challengeToken);
    if (!challenge) {
      return reply.status(401).send({ success: false, errorCode: 'TWO_FACTOR_CHALLENGE_EXPIRED', error: 'This sign-in expired. Sign in again.' });
    }
    if (await limited(reply, `user:${challenge.uid}`)) return;
    const user = await prisma.user.findUnique({
      where: { id: challenge.uid },
      include: { memberships: { include: { workspace: true }, orderBy: { createdAt: 'asc' } } },
    });
    if (!user || !user.totpEnabledAt) {
      return reply.status(401).send({ success: false, errorCode: 'TWO_FACTOR_CHALLENGE_EXPIRED', error: 'This sign-in expired. Sign in again.' });
    }
    if (user.status !== 'ACTIVE') {
      return reply.status(403).send({ success: false, errorCode: 'ACCOUNT_SUSPENDED', error: 'This account has been suspended. Contact support to recover access.' });
    }
    const used = await consumeSecondFactor(prisma, user, body.code);
    if (!used) return wrongCode(reply);

    const deletionCancelled = await cancelAccountDeletion(prisma, user.id);
    if (deletionCancelled) await deps.logAudit('ACCOUNT_DELETION_CANCELLED', 'User', user.id, { by: 'sign-in' }, undefined, user.id);
    const sessionToken = generateOpaqueToken(32);
    await prisma.session.create({
      data: {
        userId: user.id,
        tokenHash: sha256Hex(sessionToken),
        expiresAt: new Date(Date.now() + challenge.ttl),
        ipAddress: request.ip,
        userAgent: request.headers['user-agent'] ?? null,
        country: countryFromRequest(request),
      },
    });
    setSessionCookie(reply, sessionToken, challenge.persistent ? challenge.ttl : null);
    rememberAccount(reply, user.id);
    const freshWorkspace = await ensureOwnWorkspace(prisma, user, deps.logAudit);
    const workspace = freshWorkspace ?? user.memberships[0]?.workspace ?? null;
    await deps.logAudit('USER_LOGGED_IN', 'User', user.id, { method: challenge.method, twoFactor: used }, workspace?.id, user.id);
    return {
      success: true,
      data: {
        ...(exposeTokenInBody(request) ? { token: sessionToken } : {}),
        accountDeletionCancelled: deletionCancelled,
        recoveryCodeUsed: used === 'recovery',
        user: {
          id: user.id,
          email: user.email,
          name: user.name,
          systemRole: user.systemRole,
          emailVerified: Boolean(user.emailVerifiedAt),
          onboardingCompleted: user.onboardingCompleted,
          onboardingStep: user.onboardingStep,
        },
        workspace,
        newWorkspaceCreated: Boolean(freshWorkspace),
      },
    };
  });
}
