import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdirSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { prismaClientFor } from '../db.js';
import { SAAS_PLANS } from '@clip-network/shared';
import { buildServer } from '../server.js';
import { effectivePlan, effectivePlanFor, OVERDUE_FREE_LIMITS_MESSAGE, PAST_DUE_GRACE_MS, planLimitError } from '../billing-period.js';

const DB_PATH = join(process.cwd(), 'data', 'test-billing-standing.db');
const DB_URL = `file:${DB_PATH.replace(/\\/g, '/')}`;

describe('effectivePlanFor', () => {
  const now = new Date('2027-02-01T00:00:00Z');
  const signedUp = new Date('2026-11-01T00:00:00Z');
  const lapsedSince = new Date(now.getTime() - PAST_DUE_GRACE_MS - 60_000);
  const recentSince = new Date(now.getTime() - 60_000);

  it('keeps the paid plan while active, within the grace period, or with no failed payment on record', () => {
    expect(effectivePlanFor({ createdAt: signedUp, planTier: 'PRO', subscriptionStatus: 'ACTIVE' }, null, now)).toEqual({ plan: SAAS_PLANS.PRO, restricted: false });
    expect(effectivePlanFor({ createdAt: signedUp, planTier: 'PRO', subscriptionStatus: 'PAST_DUE' }, recentSince, now)).toEqual({ plan: SAAS_PLANS.PRO, restricted: false });
    expect(effectivePlanFor({ createdAt: signedUp, planTier: 'PRO', subscriptionStatus: 'PAST_DUE' }, null, now)).toEqual({ plan: SAAS_PLANS.PRO, restricted: false });
  });

  it('holds a paid plan to Free when past due beyond the grace period or cancelled', () => {
    expect(effectivePlanFor({ createdAt: signedUp, planTier: 'PRO', subscriptionStatus: 'PAST_DUE' }, lapsedSince, now)).toEqual({ plan: SAAS_PLANS.FREE, restricted: true });
    expect(effectivePlanFor({ createdAt: signedUp, planTier: 'ENTERPRISE', subscriptionStatus: 'CANCELLED' }, null, now)).toEqual({ plan: SAAS_PLANS.FREE, restricted: true });
    // A Free workspace is never "restricted": its own limits already apply.
    expect(effectivePlanFor({ createdAt: signedUp, planTier: 'FREE', subscriptionStatus: 'CANCELLED' }, null, now)).toEqual({ plan: SAAS_PLANS.FREE, restricted: false });
    // An unknown stored tier falls back to Free.
    expect(effectivePlanFor({ createdAt: signedUp, planTier: 'LEGACY', subscriptionStatus: 'ACTIVE' }, null, now).plan).toBe(SAAS_PLANS.FREE);
  });

  it('says the payment is overdue only when Free limits are in force', () => {
    expect(planLimitError({ plan: SAAS_PLANS.FREE, restricted: true }, 'plan message')).toBe(OVERDUE_FREE_LIMITS_MESSAGE);
    expect(planLimitError({ plan: SAAS_PLANS.PRO, restricted: false }, 'plan message')).toBe('plan message');
  });
});

describe('Past-due workspaces on Free caps', () => {
  let prisma: PrismaClient;
  let app: ReturnType<typeof buildServer>;
  let owner: Record<string, string>;
  let userId: string;
  let workspaceId: string;

  async function setStanding(subscriptionStatus: string, failedAgoMs: number | null) {
    await prisma.subscriptionInvoice.deleteMany({ where: { workspaceId } });
    await prisma.workspace.update({ where: { id: workspaceId }, data: { planTier: 'PRO', subscriptionStatus } });
    if (failedAgoMs !== null) {
      await prisma.subscriptionInvoice.create({ data: {
        workspaceId, externalEventId: `evt_failed_${Date.now()}_${Math.random()}`, planTier: 'PRO', amountCents: 9900,
        status: 'FAILED', createdAt: new Date(Date.now() - failedAgoMs),
      } });
    }
  }

  beforeAll(async () => {
    rmSync(DB_PATH, { force: true });
    const prismaCli = createRequire(import.meta.url).resolve('prisma/build/index.js');
    const schema = fileURLToPath(new URL('../../prisma/schema.prisma', import.meta.url));
    const sql = execFileSync(process.execPath, [prismaCli, 'migrate', 'diff', '--from-empty', '--to-schema', schema, '--script'],
      { encoding: 'utf8', env: { ...process.env, DATABASE_URL: DB_URL } });
    mkdirSync(dirname(DB_PATH), { recursive: true });
    const database = new DatabaseSync(DB_PATH);
    try { database.exec(sql); } finally { database.close(); }
    prisma = prismaClientFor(DB_URL);
    await prisma.$connect();
    app = buildServer(prisma);
    await app.ready();
    const reg = await app.inject({ method: 'POST', url: '/api/v1/auth/register', payload: {
      name: 'Standing Owner', email: 'owner@standing.test', password: 'Password123', workspaceName: 'Standing Studio', termsAccepted: true,
    } });
    owner = { authorization: `Bearer ${reg.json().data.token}` };
    userId = reg.json().data.user.id;
    workspaceId = reg.json().data.workspace.id;

    // More than Free allows, added while the plan was paid.
    for (const handle of ['one', 'two', 'three', 'four', 'five']) {
      await prisma.creatorAccount.create({ data: {
        workspaceId, handle, displayName: handle, platform: 'TWITCH', channelUrl: `https://www.twitch.tv/${handle}`,
      } });
      await prisma.socialAccount.create({ data: {
        workspaceId, platform: 'X', accountName: handle, accountHandle: `@${handle}`,
      } });
    }
    for (const n of [1, 2]) {
      await prisma.apiKey.create({ data: { workspaceId, userId, name: `Key ${n}`, keyPrefix: `cn_live_k${n}`, keyHash: `hash-${n}` } });
    }
  });

  afterAll(async () => {
    await app?.close();
    await prisma?.$disconnect();
    rmSync(DB_PATH, { force: true });
  });

  const newCreator = (handle: string) => app.inject({ method: 'POST', url: '/api/v1/creators', headers: owner, payload: {
    handle, displayName: `Creator ${handle}`, platform: 'TWITCH', channelUrl: `https://www.twitch.tv/${handle}`,
  } });
  const newSocialAccount = (handle: string) => app.inject({ method: 'POST', url: '/api/v1/social-accounts', headers: owner, payload: {
    platform: 'X', accountName: `Account ${handle}`, accountHandle: `@${handle}`,
  } });
  const newApiKey = () => app.inject({ method: 'POST', url: '/api/v1/api-keys', headers: owner, payload: { name: 'Another key' } });

  it('blocks new creators, social accounts and API keys past the grace period, and keeps existing ones', async () => {
    await setStanding('PAST_DUE', PAST_DUE_GRACE_MS + 60_000);

    for (const res of [await newCreator('sixth'), await newSocialAccount('fourth'), await newApiKey()]) {
      expect(res.statusCode).toBe(402);
      expect(res.json()).toMatchObject({ errorCode: 'PLAN_LIMIT_REACHED', error: OVERDUE_FREE_LIMITS_MESSAGE });
    }
    expect(await prisma.creatorAccount.count({ where: { workspaceId } })).toBe(5);
    expect(await prisma.socialAccount.count({ where: { workspaceId } })).toBe(5);
    expect(await prisma.apiKey.count({ where: { workspaceId, revokedAt: null } })).toBe(2);
  });

  it('holds a cancelled paid workspace to Free caps too', async () => {
    await setStanding('CANCELLED', null);
    const res = await newApiKey();
    expect(res.statusCode).toBe(402);
    expect(res.json().error).toBe(OVERDUE_FREE_LIMITS_MESSAGE);
  });

  it('keeps paid caps within the grace period', async () => {
    await setStanding('PAST_DUE', 60_000);
    const res = await newApiKey();
    expect(res.statusCode).toBe(201);
    expect(await prisma.apiKey.count({ where: { workspaceId, revokedAt: null } })).toBe(3);
  });

  it('runs a lapsed workspace at Free worker concurrency', async () => {
    await setStanding('PAST_DUE', PAST_DUE_GRACE_MS + 60_000);
    const lapsed = await prisma.workspace.findUniqueOrThrow({ where: { id: workspaceId } });
    expect((await effectivePlan(prisma, lapsed)).plan.workerConcurrency).toBe(SAAS_PLANS.FREE.workerConcurrency);
    await setStanding('ACTIVE', null);
    const paid = await prisma.workspace.findUniqueOrThrow({ where: { id: workspaceId } });
    expect((await effectivePlan(prisma, paid)).plan.workerConcurrency).toBe(SAAS_PLANS.PRO.workerConcurrency);
  });
});
