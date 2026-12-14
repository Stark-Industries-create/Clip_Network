import type { PrismaClient } from '@prisma/client';
import type { FastifyInstance } from 'fastify';
import { effectivePlan, OVERDUE_FREE_LIMITS_MESSAGE } from '../billing-period.js';
import { decryptSecret, encryptSecret } from '@clip-network/shared/crypto';
import { generateOpaqueToken, requireAuth, sha256Hex } from '../auth.js';
import { autopilotOn, linkNewAccount } from '../engines/distribution/default-routes.js';
import { directAuthUrl, directPlatform, encodeDirectCredential, exchangeDirectCode, getDirectConfig, isDirectProvider, type DirectAccount } from './direct-social.js';

const DIRECT_PROVIDERS = ['youtube', 'tiktok', 'instagram', 'facebook', 'x'] as const;
const PROVIDER_NAMES: Record<(typeof DIRECT_PROVIDERS)[number], string> = {
  youtube: 'YouTube', tiktok: 'TikTok', instagram: 'Instagram', facebook: 'Facebook', x: 'X',
};
const unavailable = (provider: (typeof DIRECT_PROVIDERS)[number]) =>
  `${PROVIDER_NAMES[provider]} isn\'t available yet. You can connect it later in Social Accounts.`;

/** Why a sign-in found nothing to post to, in terms of what the person has to fix on that platform. */
export const NO_POSTABLE_ACCOUNT: Record<(typeof DIRECT_PROVIDERS)[number], string> = {
  youtube: 'This Google account has no YouTube channel. Create a channel on YouTube, then connect again.',
  instagram: 'No Instagram business or creator account was found. Switch it to a business or creator account in the Instagram app, then connect again.',
  facebook: 'No Facebook Page you manage was found. Create a Page or ask to be made an admin of one, then connect again.',
  tiktok: 'No TikTok account was found for this sign-in. Check the account and connect again.',
  x: 'No X account was found for this sign-in. Check the account and connect again.',
};

export function registerDirectSocialRoutes(app: FastifyInstance, prisma: PrismaClient) {
  /** Which providers can be connected right now (their app credentials are configured). */
  app.get('/api/v1/social-accounts/providers', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'VIEWER');
    if (!ctx) return;
    return { success: true, data: DIRECT_PROVIDERS.map((id) => ({ id, platform: directPlatform(id), ready: Boolean(getDirectConfig(id)) })) };
  });

  app.post('/api/v1/social-accounts/direct/:provider/connect', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'MEMBER');
    if (!ctx) return;
    const { provider } = request.params as { provider?: string };
    if (!isDirectProvider(provider)) return reply.code(404).send({ success: false, error: 'That platform isn\'t supported.' });
    if (ctx.authMethod !== 'SESSION') return reply.code(403).send({ success: false, error: 'Sign in to connect a social account.' });
    const config = getDirectConfig(provider);
    if (!config) return reply.code(503).send({ success: false, error: unavailable(provider) });

    const state = generateOpaqueToken();
    const verifier = generateOpaqueToken(48);
    await prisma.$transaction([
      prisma.directSocialConnection.deleteMany({ where: { workspaceId: ctx.workspaceId, userId: ctx.userId, expiresAt: { lte: new Date() } } }),
      prisma.directSocialConnection.create({ data: {
        stateHash: sha256Hex(state), workspaceId: ctx.workspaceId, userId: ctx.userId, provider,
        verifier, expiresAt: new Date(Date.now() + 10 * 60_000),
      } }),
    ]);
    return { success: true, data: { url: directAuthUrl(provider, config, state, verifier) } };
  });

  app.post('/api/v1/social-accounts/direct/complete', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'MEMBER');
    if (!ctx) return;
    if (ctx.authMethod !== 'SESSION') return reply.code(403).send({ success: false, error: 'Sign in to connect a social account.' });
    const { state, code, accountId } = (request.body ?? {}) as Record<string, unknown>;
    if (typeof state !== 'string' || !/^[\w-]{43}$/.test(state)) {
      return reply.code(400).send({ success: false, error: 'This connection link is invalid. Start connecting the account again.' });
    }
    const pending = { stateHash: sha256Hex(state), workspaceId: ctx.workspaceId, userId: ctx.userId, expiresAt: { gt: new Date() } };
    const attempt = await prisma.directSocialConnection.findFirst({ where: pending });
    if (!attempt || !isDirectProvider(attempt.provider)) return reply.code(409).send({ success: false, error: 'This connection link expired. Start connecting the account again.' });
    const provider = attempt.provider;
    const config = getDirectConfig(provider);
    if (!config) return reply.code(503).send({ success: false, error: unavailable(provider) });
    let accounts: DirectAccount[];
    try {
      if (attempt.choices) {
        accounts = JSON.parse(decryptSecret(attempt.choices)) as DirectAccount[];
      } else {
        if (typeof code !== 'string' || !code || code.length > 2048 || !attempt.verifier) {
          return reply.code(400).send({ success: false, error: 'The platform did not finish connecting. Start connecting the account again.' });
        }
        const claim = await prisma.directSocialConnection.updateMany({
          where: { ...pending, verifier: attempt.verifier }, data: { verifier: '' },
        });
        if (!claim.count) return reply.code(409).send({ success: false, error: 'This account is already being connected. Wait a moment and refresh.' });
        accounts = (await exchangeDirectCode(provider, config, code, attempt.verifier))
          .filter(({ credential, handle }) => /^[\w.-]{1,200}$/.test(credential.id) &&
            credential.id !== 'undefined' && credential.id !== 'null' && typeof handle === 'string' && Boolean(handle));
        if (!accounts.length) return reply.code(422).send({ success: false, error: NO_POSTABLE_ACCOUNT[provider] });
        await prisma.directSocialConnection.update({ where: { stateHash: pending.stateHash }, data: { choices: encryptSecret(JSON.stringify(accounts)) } });
      }
    } catch {
      return reply.code(502).send({ success: false, error: 'The platform could not confirm this connection. Start connecting the account again.' });
    }
    if (accounts.length > 1 && accountId === undefined) {
      return { success: true, data: { choices: accounts.map(({ credential, name, handle, avatarUrl }) => ({ id: credential.id, name, handle, avatarUrl: avatarUrl ?? null })) } };
    }
    const selected = accountId === undefined ? accounts[0] : accounts.find((account) => account.credential.id === accountId);
    if (!selected) return reply.code(400).send({ success: false, error: 'Choose one of the accounts shown.' });
    const platform = directPlatform(provider);
    const handle = selected.handle.slice(0, 200);
    const saved = await prisma.$transaction(async (tx) => {
      // Serialize quota checks among direct authorizations in this workspace.
      const workspace = await tx.workspace.update({ where: { id: ctx.workspaceId }, data: { updatedAt: new Date() } });
      const used = await tx.directSocialConnection.deleteMany({ where: { ...pending, expiresAt: { gt: new Date() } } });
      if (!used.count) return 'expired';
      const effective = await effectivePlan(tx, workspace);
      const limit = effective.plan.maxSocialAccounts;
      const where = { workspaceId: ctx.workspaceId, platform, accountHandle: handle };
      const existing = await tx.socialAccount.findFirst({
        where: { workspaceId: ctx.workspaceId, platform, directAccountId: selected.credential.id },
      }) ?? await tx.socialAccount.findFirst({ where: { ...where, directAccountId: null } });
      const data = {
        accountName: (selected.name || handle).slice(0, 100), directAccountId: selected.credential.id,
        avatarUrl: selected.avatarUrl ?? null,
        integrationMode: 'LIVE_OAUTH', encryptedToken: encodeDirectCredential(selected.credential),
      };
      const select = { id: true, accountName: true, accountHandle: true, avatarUrl: true, integrationMode: true } as const;
      // Signing in again keeps the account's own choice about posting on its own.
      if (existing) return { account: await tx.socialAccount.update({ where: { id: existing.id }, data, select }), created: false };
      if (await tx.socialAccount.count({ where: { workspaceId: ctx.workspaceId } }) >= limit) return effective.restricted ? 'overdue' : 'limit';
      // A new account follows Autopilot: when the workspace posts on its own, so does this account.
      return { account: await tx.socialAccount.create({ data: { ...where, ...data, autoPublishApproved: autopilotOn(workspace) }, select }), created: true };
    });
    if (saved === 'expired') return reply.code(409).send({ success: false, error: 'This connection link expired. Start connecting the account again.' });
    if (saved === 'limit') return reply.code(402).send({ success: false, error: 'You have connected as many accounts as your plan allows. Upgrade, or disconnect an account you no longer use.' });
    if (saved === 'overdue') return reply.code(402).send({ success: false, error: OVERDUE_FREE_LIMITS_MESSAGE });
    // With one creator in the workspace there is only one sensible posting rule: make it.
    const linked = saved.created ? await linkNewAccount(prisma, ctx.workspaceId, saved.account.id) : 0;
    return { success: true, data: { ...saved.account, postingRulesAdded: linked } };
  });
}
