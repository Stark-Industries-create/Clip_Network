import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdirSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PrismaClient } from '@prisma/client';
import Fastify from 'fastify';
import { prismaClientFor } from '../db.js';
import { buildServer } from '../server.js';
import { EMAIL_TEMPLATES, maskEmail, registerAdminEmailRoutes } from '../admin-email-routes.js';

const DB_PATH = join(process.cwd(), 'data', 'test-admin-email.db');
const DB_URL = `file:${DB_PATH.replace(/\\/g, '/')}`;

const ROUTES: Array<{ method: 'GET' | 'POST'; url: string; payload?: Record<string, unknown> }> = [
  { method: 'GET', url: '/api/v1/admin/email' },
  { method: 'GET', url: '/api/v1/admin/email/templates/winback' },
  { method: 'POST', url: '/api/v1/admin/email/templates/winback/test' },
  { method: 'POST', url: '/api/v1/admin/email/broadcast/preview', payload: { audience: {} } },
  { method: 'POST', url: '/api/v1/admin/email/broadcast', payload: { audience: {}, message: { headline: 'Hello', message: 'A message long enough.' }, confirmCount: 1 } },
];

describe('Admin email API', () => {
  let prisma: PrismaClient;
  let app: ReturnType<typeof buildServer>;
  let admin: Record<string, string>;
  let owner: Record<string, string>;
  let adminId: string;
  const savedGap = process.env['EMAIL_BROADCAST_GAP_MS'];

  async function register(name: string, email: string, workspaceName: string) {
    const res = await app.inject({ method: 'POST', url: '/api/v1/auth/register', payload: {
      name, email, password: 'Password123', workspaceName, termsAccepted: true,
    } });
    expect(res.statusCode, res.body).toBe(201);
    return res.json().data as { token: string; user: { id: string }; workspace: { id: string } };
  }

  async function preview(audience: Record<string, unknown>, message?: Record<string, unknown>) {
    const res = await app.inject({
      method: 'POST', url: '/api/v1/admin/email/broadcast/preview', headers: admin, payload: { audience, ...(message ? { message } : {}) },
    });
    expect(res.statusCode, res.body).toBe(200);
    return res.json().data as {
      recipients: number; matched: number; excluded: { unverified: number; optedOut: number; registered: number };
      preview: { subject: string; html: string };
    };
  }

  async function waitForFinish(id: string) {
    for (let i = 0; i < 100; i += 1) {
      const row = await prisma.auditLog.findFirst({ where: { action: 'ADMIN_EMAIL_BROADCAST_FINISHED', entityId: id } });
      if (row) return JSON.parse(row.details) as { delivered: number; failed: number };
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw new Error('The broadcast did not finish.');
  }

  beforeAll(async () => {
    process.env['EMAIL_BROADCAST_GAP_MS'] = '0';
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

    // Accounts: a verified Pro owner with a clip, a verified Free owner who hit the limit, a verified owner who
    // turned tips off, and one who never verified.
    const pro = await register('Pro Owner', 'pro@email.test', 'Pro Studio');
    owner = { authorization: `Bearer ${pro.token}`, 'x-workspace-id': pro.workspace.id };
    await prisma.workspace.update({ where: { id: pro.workspace.id }, data: { planTier: 'PRO', subscriptionStatus: 'ACTIVE' } });
    const free = await register('Free Owner', 'free@email.test', 'Free Studio');
    const quiet = await register('Quiet Owner', 'quiet@email.test', 'Quiet Studio');
    await register('Unverified Owner', 'unverified@email.test', 'Unverified Studio');
    const verified = new Date();
    await prisma.user.updateMany({ where: { email: { in: ['pro@email.test', 'free@email.test', 'quiet@email.test'] } }, data: { emailVerifiedAt: verified } });
    await prisma.user.update({ where: { id: quiet.user.id }, data: { notificationPrefsJson: JSON.stringify({ tips: false }) } });
    await prisma.conversionEvent.create({ data: { workspaceId: free.workspace.id, eventName: 'LIMIT_REACHED' } });
    const creator = await prisma.creatorAccount.create({ data: {
      workspaceId: pro.workspace.id, handle: 'pro', displayName: 'Pro', platform: 'TWITCH', channelUrl: 'https://www.twitch.tv/pro',
    } });
    await prisma.clipJob.create({ data: {
      workspaceId: pro.workspace.id, creatorId: creator.id, sourceUrl: 'https://www.twitch.tv/videos/1', title: 'A clip',
      startSec: 100, endSec: 125, durationSec: 25, transcript: 'Hello.', layout: 'CENTER_CROP_9_16',
      captionStyle: 'HIGH_ENERGY', executionStatus: 'COMPLETED', assScript: '',
      compliancePassed: true, complianceScore: 100, complianceReportJson: '{}',
    } });

    const adminReg = await register('Support', 'support@email.test', 'Support');
    adminId = adminReg.user.id;
    await prisma.user.update({ where: { id: adminId }, data: { systemRole: 'SUPER_ADMIN', emailVerifiedAt: verified } });
    admin = { authorization: `Bearer ${adminReg.token}` };

    // Automatic email records: two nudges this week, one summary last month, waitlist people with referrals.
    const day = 86_400_000;
    await prisma.lifecycleEmail.createMany({ data: [
      { userId: pro.user.id, key: 'nudge-replay', sentAt: new Date(Date.now() - day) },
      { userId: free.user.id, key: 'nudge-replay', sentAt: new Date(Date.now() - 2 * day) },
      { userId: pro.user.id, key: 'digest:2026-11-23', sentAt: new Date(Date.now() - 20 * day) },
    ] });
    const sharer = await prisma.waitlistEntry.create({ data: {
      email: 'sharer@email.test', status: 'APPROVED', approvedAt: new Date(), confirmedAt: new Date(), referralCode: 'SHARE1',
    } });
    await prisma.waitlistEntry.createMany({ data: [
      { email: 'friend1@email.test', referredById: sharer.id, confirmedAt: new Date() },
      { email: 'friend2@email.test', referredById: sharer.id },
      // Approved but never confirmed their address: never broadcast to.
      { email: 'unconfirmed@email.test', status: 'APPROVED', approvedAt: new Date() },
      // Approved and already has an account.
      { email: 'pro@email.test', status: 'APPROVED', approvedAt: new Date(), confirmedAt: new Date() },
    ] });
  });

  afterAll(async () => {
    if (savedGap === undefined) delete process.env['EMAIL_BROADCAST_GAP_MS']; else process.env['EMAIL_BROADCAST_GAP_MS'] = savedGap;
    await app?.close();
    await prisma?.$disconnect();
    rmSync(DB_PATH, { force: true });
  });

  it('is for company admins only: signed out gets 401, a customer gets 403', async () => {
    for (const route of ROUTES) {
      const payload = route.payload ? { payload: route.payload } : {};
      const anonymous = await app.inject({ method: route.method, url: route.url, ...payload });
      expect(anonymous.statusCode, route.url).toBe(401);
      const customer = await app.inject({ method: route.method, url: route.url, headers: owner, ...payload });
      expect(customer.statusCode, route.url).toBe(403);
    }
  });

  it('reports sending status, automatic email counts, every template and referral stats', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/admin/email', headers: admin });
    expect(res.statusCode, res.body).toBe(200);
    const data = res.json().data;
    expect(typeof data.sending.apiKey).toBe('boolean');
    const auto = Object.fromEntries((data.automatic as Array<{ id: string; sent7: number; sent30: number }>).map((row) => [row.id, row]));
    expect(auto['nudge-replay']).toMatchObject({ sent7: 2, sent30: 2 });
    expect(auto['digest']).toMatchObject({ sent7: 0, sent30: 1 });
    expect(auto['winback']).toMatchObject({ sent7: 0, sent30: 0 });
    expect(auto['waitlist-joined']!.sent7).toBe(5);
    expect(auto['waitlist-approved']!.sent7).toBe(3);
    expect(Object.keys(auto)).toEqual(expect.arrayContaining(['nudge-autoclip', 'nudge-autopilot', 'approval-reminder']));
    expect(data.templates).toHaveLength(EMAIL_TEMPLATES.length);
    expect(data.marketing.referrals).toMatchObject({ sharers: 1, joined: 2, confirmed: 1 });
    // A sharer without a name shows as a masked address, never the whole one.
    expect(data.marketing.referrals.top[0]).toEqual({ label: 'sh•••@email.test', joined: 2, confirmed: 1 });
    expect(data.marketing.journey.waitlist.length).toBeGreaterThan(0);
  });

  it('puts counted site visits in the funnel, with only the accounts created since counting began', async () => {
    const site = async () => (await app.inject({ method: 'GET', url: '/api/v1/admin/email', headers: admin })).json().data.marketing.journey.site;
    expect(await site()).toBeNull();
    for (const step of ['SITE_VISITED', 'SITE_VISITED', 'LINK_PASTED']) {
      expect((await app.inject({ method: 'POST', url: '/api/v1/public/steps', payload: { step, page: '/' } })).statusCode).toBe(200);
    }
    expect((await site()).steps.map((row: { count: number }) => row.count)).toEqual([2, 1, 0, 0, 0]);
  });

  it('renders every template with the real words and sends a test only to the admin', async () => {
    for (const template of EMAIL_TEMPLATES) {
      const res = await app.inject({ method: 'GET', url: `/api/v1/admin/email/templates/${template.id}`, headers: admin });
      expect(res.statusCode, template.id).toBe(200);
      const data = res.json().data as { subject: string; html: string; text: string };
      expect(data.subject.length, template.id).toBeGreaterThan(3);
      expect(data.html, template.id).toContain('<!doctype html>');
      expect(data.text, template.id).toContain('Hi Support');
    }
    const missing = await app.inject({ method: 'GET', url: '/api/v1/admin/email/templates/nope', headers: admin });
    expect(missing.statusCode).toBe(404);

    const test = await app.inject({ method: 'POST', url: '/api/v1/admin/email/templates/nudge-autoclip/test', headers: admin });
    expect(test.statusCode, test.body).toBe(200);
    expect(test.json().data.to).toBe('support@email.test');
    const audit = await prisma.auditLog.findFirst({ where: { action: 'ADMIN_EMAIL_TEMPLATE_TEST', entityId: 'nudge-autoclip' } });
    expect(audit?.userId).toBe(adminId);
  });

  it('counts only verified people who kept tips on, and applies each filter', async () => {
    const everyone = await preview({});
    // Pro, Free and the admin; Quiet opted out; Unverified is left out.
    expect(everyone.recipients).toBe(3);
    expect(everyone.excluded).toMatchObject({ unverified: 1, optedOut: 1 });
    expect((await preview({ plan: 'PRO' })).recipients).toBe(1);
    expect((await preview({ hitLimit: true })).recipients).toBe(1);
    expect((await preview({ noClip: true })).recipients).toBe(2);
    expect((await preview({ from: '2000-01-01', to: '2000-01-02' })).recipients).toBe(0);

    const waitlist = await preview({ audience: 'waitlist' });
    // Only the confirmed sharer: the unconfirmed one and the one with an account are left out.
    expect(waitlist.recipients).toBe(1);
    expect(waitlist.excluded).toMatchObject({ unverified: 1, registered: 1 });

    const shown = await preview({}, { headline: 'News from the studio', message: 'Line one.\n\nLine <b>two</b>.' });
    expect(shown.preview.subject).toBe('News from the studio');
    expect(shown.preview.html).toContain('&lt;b&gt;two&lt;/b&gt;');

    const bad = await app.inject({ method: 'POST', url: '/api/v1/admin/email/broadcast/preview', headers: admin, payload: { audience: { from: '2026-12-10', to: '2026-12-01' } } });
    expect(bad.statusCode).toBe(400);
  });

  it('sends a broadcast only after the count is confirmed, logs it, and limits how often', async () => {
    const message = { headline: 'Auto-clip is here', message: 'Turn it on and every stream clips itself.', actionPath: '/creators' };
    const send = (payload: Record<string, unknown>) => app.inject({ method: 'POST', url: '/api/v1/admin/email/broadcast', headers: admin, payload });

    const stale = await send({ audience: { plan: 'PRO' }, message, confirmCount: 7 });
    expect(stale.statusCode).toBe(409);
    expect(stale.json().errorCode).toBe('AUDIENCE_CHANGED');
    const external = await send({ audience: { plan: 'PRO' }, message: { ...message, actionPath: '//evil.test' }, confirmCount: 1 });
    expect(external.statusCode).toBe(400);

    for (let i = 0; i < 3; i += 1) {
      const res = await send({ audience: { plan: 'PRO' }, message, confirmCount: 1 });
      expect(res.statusCode, res.body).toBe(202);
      const { id } = res.json().data as { id: string };
      expect(await waitForFinish(id)).toEqual({ delivered: 1, failed: 0 });
      const started = await prisma.auditLog.findFirstOrThrow({ where: { action: 'ADMIN_EMAIL_BROADCAST_STARTED', entityId: id } });
      expect(started.userId).toBe(adminId);
      // Account ids only: no address is written to the audit log.
      expect(started.details).not.toContain('@');
    }
    const fourth = await send({ audience: { plan: 'PRO' }, message, confirmCount: 1 });
    expect(fourth.statusCode).toBe(429);

    const overview = await app.inject({ method: 'GET', url: '/api/v1/admin/email', headers: admin });
    const broadcasts = overview.json().data.broadcasts as Array<{ headline: string; status: string; delivered: number }>;
    expect(broadcasts).toHaveLength(3);
    expect(broadcasts[0]).toMatchObject({ headline: 'Auto-clip is here', status: 'FINISHED', delivered: 1 });
  });

  it('writes to owners near their Free limit with their own numbers, and not twice in 30 days', async () => {
    const used = async (email: string, clipsUsedThisPeriod: number, data: Record<string, unknown> = {}) => {
      const user = await prisma.user.findUniqueOrThrow({ where: { email }, select: { id: true, memberships: { select: { workspaceId: true } } } });
      const workspaceId = user.memberships[0]!.workspaceId;
      await prisma.workspace.update({ where: { id: workspaceId }, data: { clipsUsedThisPeriod, monthlyClipLimit: 10, periodResetAt: new Date(), ...data } });
      await prisma.conversionEvent.create({ data: { workspaceId, eventName: 'CLIP_PREVIEW_PLAYED' } });
      return { userId: user.id, workspaceId };
    };
    const near = { nearLimit: true };
    const free = await used('free@email.test', 7);
    await used('quiet@email.test', 10); // turned tips off
    await used('unverified@email.test', 10);
    await used('pro@email.test', 10); // already pays
    expect((await preview(near)).recipients).toBe(0);
    await prisma.workspace.update({ where: { id: free.workspaceId }, data: { clipsUsedThisPeriod: 8 } });
    const shown = await preview(near, { headline: 'You have used {used} of {limit}', message: 'Try Starter on your next stream.' });
    expect(shown).toMatchObject({ recipients: 1, excluded: { unverified: 1, optedOut: 1, recent: 0 } });
    expect(shown.preview.subject).toBe('You have used 9 of 10');
    expect(shown.preview.html).toContain('href="mailto:support@clipnetwork.io"');

    // Last month's count says nothing about this month.
    await prisma.workspace.update({ where: { id: free.workspaceId }, data: { periodResetAt: new Date(Date.now() - 40 * 86_400_000) } });
    expect((await preview(near)).recipients).toBe(0);
    await prisma.workspace.update({ where: { id: free.workspaceId }, data: { periodResetAt: new Date() } });

    const sent: Array<Record<string, unknown>> = [];
    const mailer = Fastify();
    registerAdminEmailRoutes(mailer, prisma, { gapMs: 0, send: (async (p: Record<string, unknown>) => { sent.push(p); return { delivered: true, mode: 'SANDBOX_LOG' }; }) as never,
      logAudit: async (action, entityType, entityId, details, workspaceId, userId) => {
        await prisma.auditLog.create({ data: { action, entityType, entityId, details: JSON.stringify(details), ...(workspaceId ? { workspaceId } : {}), ...(userId ? { userId } : {}) } });
      } });
    await prisma.rateLimitBucket.deleteMany({});
    const ready = (await mailer.inject({ method: 'GET', url: '/api/v1/admin/email', headers: admin })).json().data.nearLimitEmail;
    const send = (audience: Record<string, unknown>) => mailer.inject({ method: 'POST', url: '/api/v1/admin/email/broadcast', headers: admin, payload: { audience, message: ready, confirmCount: 1 } });
    // The numbers exist only for this group.
    expect((await send({ plan: 'PRO' })).statusCode).toBe(400);
    const res = await send(near);
    expect(res.statusCode, res.body).toBe(202);
    await waitForFinish(res.json().data.id);
    await mailer.close();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ to: 'free@email.test', headline: 'You have used 8 of your 10 free clips', replyTo: 'support@clipnetwork.io', offer: { used: 8, limit: 10, planName: 'Starter', priceUsd: 29 } });
    expect(String(sent[0]!['message'])).not.toMatch(/[{}]/);
    expect(String(sent[0]!['actionUrl'])).toMatch(/\/settings\/billing\?checkout=starter$/);
    expect(await preview(near)).toMatchObject({ recipients: 0, excluded: { recent: 1 } });
  });

  it('masks addresses', () => {
    expect(maskEmail('jordan@example.com')).toBe('jo•••@example.com');
  });
});
