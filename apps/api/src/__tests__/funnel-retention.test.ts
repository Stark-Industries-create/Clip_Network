import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdirSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { prismaClientFor } from '../db.js';
import { buildServer } from '../server.js';
import { ensureCurrentBillingPeriod } from '../billing-period.js';
import { REFERRAL_BONUS, runReferralRewards } from '../services/referrals.js';
import { digestMessage, nextNudge, runLifecycleEmails, weekKey } from '../services/lifecycle-emails.js';

const DB_PATH = join(process.cwd(), 'data', 'test-funnel-retention.db');
const DB_URL = `file:${DB_PATH.replace(/\\/g, '/')}`;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

type SendArgs = [{ to: string; headline: string }];

describe('lifecycle email rules', () => {
  const base = { recordings: 0, clipsReady: 0, watchedChannels: 0, autopilot: false, automation: true };
  it('nudges only while the step is still not done', () => {
    expect(nextNudge({ ...base, ageMs: 30 * 60_000 })).toBeNull();
    expect(nextNudge({ ...base, ageMs: 2 * HOUR })).toBe('nudge-replay');
    expect(nextNudge({ ...base, ageMs: 2 * HOUR, recordings: 1 })).toBeNull();
    expect(nextNudge({ ...base, ageMs: 3 * DAY, recordings: 1, clipsReady: 2 })).toBe('nudge-autoclip');
    expect(nextNudge({ ...base, ageMs: 6 * DAY, recordings: 1, clipsReady: 2, watchedChannels: 1 })).toBe('nudge-autopilot');
    expect(nextNudge({ ...base, ageMs: 6 * DAY, recordings: 1, clipsReady: 2, watchedChannels: 1, autopilot: true })).toBeNull();
    expect(nextNudge({ ...base, ageMs: 20 * DAY })).toBeNull();
    // A plan without automation is never told to switch on what it does not have.
    expect(nextNudge({ ...base, automation: false, ageMs: 3 * DAY, recordings: 1, clipsReady: 2 })).toBe('nudge-starter');
    expect(nextNudge({ ...base, automation: false, ageMs: 6 * DAY, recordings: 1, clipsReady: 2, watchedChannels: 1 })).toBe('nudge-starter');
    expect(nextNudge({ ...base, automation: false, ageMs: 3 * DAY, recordings: 1 })).toBeNull();
  });

  it('writes the weekly summary only for a week with activity', () => {
    expect(digestMessage({ made: 0, approved: 0, posted: 0, waiting: 3, clipsUsed: 4, clipLimit: 10 })).toBeNull();
    expect(digestMessage({ made: 1, approved: 2, posted: 3, waiting: 1, clipsUsed: 4, clipLimit: 10 }))
      .toBe('Last week: 1 clip made, 2 approved, 3 posts published. 1 clip is waiting for your review. 4 of 10 clips used this month.');
    expect(weekKey(new Date('2026-12-16T12:00:00Z'))).toBe('2026-12-14');
    expect(weekKey(new Date('2026-12-14T00:30:00Z'))).toBe('2026-12-14');
  });
});

describe('referrals and lifecycle emails', () => {
  let prisma: PrismaClient;
  let app: ReturnType<typeof buildServer>;
  let referrer: { token: string; workspaceId: string };

  const register = (email: string, cookie?: string) => app.inject({
    method: 'POST', url: '/api/v1/auth/register', headers: cookie ? { cookie } : {},
    payload: { name: email.split('@')[0], email, password: 'Password123', workspaceName: 'Studio', termsAccepted: true },
  });

  beforeAll(async () => {
    vi.stubEnv('PUBLIC_APP_URL', 'https://app.example.test');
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
    const first = await register('inviter@funnel.test');
    referrer = { token: first.json().data.token, workspaceId: first.json().data.workspace.id };
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    await app?.close();
    await prisma?.$disconnect();
    rmSync(DB_PATH, { force: true });
  });

  it('gives a workspace an invite link and links sign-ups that used it', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/referrals', headers: { authorization: `Bearer ${referrer.token}` } });
    expect(res.statusCode).toBe(200);
    const { code, link, joined } = res.json().data;
    expect(code).toMatch(/^[A-Z2-9]{8}$/);
    expect(link).toContain(`?ref=${code}`);
    expect(joined).toBe(0);

    const cookie = `cn_src=${encodeURIComponent(JSON.stringify({ p: '/', i: code }))}`;
    const invited = await register('invited@funnel.test', cookie);
    expect(invited.statusCode).toBe(201);
    const ws = await prisma.workspace.findUniqueOrThrow({ where: { id: invited.json().data.workspace.id } });
    expect(ws.referredByWorkspaceId).toBe(referrer.workspaceId);
  });

  it('rewards both workspaces once, after the first finished clip, and takes it back at the month reset', async () => {
    const invited = await prisma.workspace.findFirstOrThrow({ where: { referredByWorkspaceId: referrer.workspaceId } });
    expect((await runReferralRewards(prisma)).rewarded).toBe(0);

    const creator = await prisma.creatorAccount.create({ data: {
      workspaceId: invited.id, handle: 'invited', displayName: 'Invited', platform: 'TWITCH', channelUrl: 'https://www.twitch.tv/invited',
    } });
    await prisma.clipJob.create({ data: {
      workspaceId: invited.id, creatorId: creator.id, sourceUrl: 'https://www.twitch.tv/videos/1', title: 'First clip',
      startSec: 0, endSec: 20, durationSec: 20, transcript: 'Hi.', layout: 'CENTER_CROP_9_16', captionStyle: 'HIGH_ENERGY',
      executionStatus: 'COMPLETED', assScript: '', compliancePassed: true, complianceScore: 100, complianceReportJson: '{}',
    } });
    const before = await prisma.workspace.findUniqueOrThrow({ where: { id: referrer.workspaceId } });
    expect((await runReferralRewards(prisma)).rewarded).toBe(1);
    expect((await runReferralRewards(prisma)).rewarded).toBe(0);

    const after = await prisma.workspace.findUniqueOrThrow({ where: { id: referrer.workspaceId } });
    expect(after.monthlyClipLimit).toBe(before.monthlyClipLimit + REFERRAL_BONUS);
    expect(after.bonusClips).toBe(REFERRAL_BONUS);
    const invitedAfter = await prisma.workspace.findUniqueOrThrow({ where: { id: invited.id } });
    expect(invitedAfter.bonusClips).toBe(REFERRAL_BONUS);
    expect(invitedAfter.referralRewardedAt).not.toBeNull();

    // A new month: the extra clips go, the plan's own limit stays.
    await prisma.workspace.update({ where: { id: referrer.workspaceId }, data: { periodResetAt: new Date('2020-01-01T00:00:00Z') } });
    await ensureCurrentBillingPeriod(prisma, referrer.workspaceId);
    const reset = await prisma.workspace.findUniqueOrThrow({ where: { id: referrer.workspaceId } });
    expect(reset.monthlyClipLimit).toBe(before.monthlyClipLimit);
    expect(reset.bonusClips).toBe(0);
  });

  it('sends each lifecycle email once, only to verified owners who want tips', async () => {
    const quiet = await register('quiet@funnel.test');
    const userId = quiet.json().data.user.id;
    await prisma.user.update({ where: { id: userId }, data: { emailVerifiedAt: new Date(), createdAt: new Date(Date.now() - 3 * HOUR) } });
    const send = vi.fn(async (..._args: SendArgs) => ({ delivered: true }));
    const to = (email: string) => send.mock.calls.filter((call) => call[0].to === email);
    const now = new Date();

    const result = await runLifecycleEmails(prisma, now, send as never);
    expect(result.nudges).toBeGreaterThanOrEqual(1);
    expect(to('quiet@funnel.test')).toHaveLength(1);
    expect(to('quiet@funnel.test')[0]![0].headline).toBe('Your first clip is one link away');

    send.mockClear();
    await runLifecycleEmails(prisma, now, send as never);
    expect(to('quiet@funnel.test')).toHaveLength(0);

    // Tips turned off: nothing at all.
    const off = await register('notips@funnel.test');
    await prisma.user.update({ where: { id: off.json().data.user.id }, data: {
      emailVerifiedAt: new Date(), createdAt: new Date(Date.now() - 3 * HOUR), notificationPrefsJson: JSON.stringify({ tips: false }),
    } });
    send.mockClear();
    await runLifecycleEmails(prisma, now, send as never);
    expect(to('notips@funnel.test')).toHaveLength(0);
  });

  it('writes once to someone whose checkout ended without a plan, and to nobody else', async () => {
    const send = vi.fn(async (..._args: SendArgs) => ({ delivered: true }));
    const sent = (email: string) => send.mock.calls.map((call) => call[0] as unknown as { to: string; headline: string; actionUrl: string; replyTo?: string })
      .filter((mail) => mail.to === email && mail.headline.includes('has not started yet'));
    const buyer = async (email: string, hoursAgo: number, planTier = 'STARTER') => {
      const { user, workspace } = (await register(email)).json().data;
      await prisma.user.update({ where: { id: user.id }, data: { emailVerifiedAt: new Date() } });
      await prisma.conversionEvent.create({ data: { workspaceId: workspace.id, eventName: 'CHECKOUT_STARTED',
        metadataJson: JSON.stringify({ planTier }), createdAt: new Date(Date.now() - hoursAgo * HOUR) } });
      return { userId: user.id as string, workspaceId: workspace.id as string };
    };
    const started = await buyer('started@funnel.test', 3, 'PRO');
    await buyer('justnow@funnel.test', 0.5);
    await buyer('lastweek@funnel.test', 30);
    // Opened it again a few minutes ago: still at it.
    const trying = await buyer('trying@funnel.test', 3);
    await prisma.conversionEvent.create({ data: { workspaceId: trying.workspaceId, eventName: 'CHECKOUT_STARTED', metadataJson: '{"planTier":"STARTER"}' } });
    const paid = await buyer('paid@funnel.test', 3);
    await prisma.workspace.update({ where: { id: paid.workspaceId }, data: { planTier: 'STARTER' } });
    const refunded = await buyer('refunded@funnel.test', 3);
    await prisma.conversionEvent.create({ data: { workspaceId: refunded.workspaceId, eventName: 'SUBSCRIPTION_ACTIVATED', createdAt: new Date(Date.now() - 2 * HOUR) } });
    const quiet = await buyer('checkout-notips@funnel.test', 3);
    await prisma.user.update({ where: { id: quiet.userId }, data: { notificationPrefsJson: JSON.stringify({ tips: false }) } });

    expect((await runLifecycleEmails(prisma, new Date(), send as never)).checkouts).toBe(1);
    expect(sent('started@funnel.test')).toMatchObject([{ headline: 'Your Pro plan has not started yet', replyTo: 'support@clipnetwork.io' }]);
    expect(sent('started@funnel.test')[0]!.actionUrl).toContain('/settings/billing?checkout=pro&again=1');
    for (const email of ['justnow', 'lastweek', 'trying', 'paid', 'refunded', 'checkout-notips']) expect(sent(`${email}@funnel.test`), email).toHaveLength(0);

    // Another try the same day does not bring a second email.
    await prisma.conversionEvent.create({ data: { workspaceId: started.workspaceId, eventName: 'CHECKOUT_STARTED', metadataJson: '{"planTier":"PRO"}', createdAt: new Date(Date.now() - 2 * HOUR) } });
    expect((await runLifecycleEmails(prisma, new Date(), send as never)).checkouts).toBe(0);
  });
});
