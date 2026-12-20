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
import { signupAllowed } from '../waitlist-routes.js';

const DB_PATH = join(process.cwd(), 'data', 'test-waitlist.db');
const DB_URL = `file:${DB_PATH.replace(/\\/g, '/')}`;

describe('Private beta waitlist', () => {
  let prisma: PrismaClient;
  let app: ReturnType<typeof buildServer>;
  let admin: Record<string, string>;

  const register = (email: string) => app.inject({ method: 'POST', url: '/api/v1/auth/register', payload: {
    name: email.split('@')[0], email, password: 'Password123', workspaceName: 'Studio', termsAccepted: true,
  } });
  const join = (payload: Record<string, unknown>) => app.inject({ method: 'POST', url: '/api/v1/waitlist', payload });

  beforeAll(async () => {
    vi.stubEnv('WAITLIST_MODE', 'on');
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
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    await app?.close();
    await prisma?.$disconnect();
    rmSync(DB_PATH, { force: true });
  });

  it('lets the very first account in, so the owner can set up the install', async () => {
    const first = await register('owner@beta.test');
    expect(first.statusCode).toBe(201);
    await prisma.user.update({ where: { email: 'owner@beta.test' }, data: { systemRole: 'SUPER_ADMIN', emailVerifiedAt: new Date() } });
    admin = { authorization: `Bearer ${first.json().data.token}` };
  });

  it('reports the mode and closes sign-up to people who are not approved', async () => {
    const status = await app.inject({ method: 'GET', url: '/api/v1/waitlist/status' });
    expect(status.json().data.waitlistMode).toBe(true);
    const closed = await register('stranger@beta.test');
    expect(closed.statusCode).toBe(403);
    expect(closed.json().errorCode).toBe('WAITLIST_ONLY');
  });

  it('collects emails, answers the same for repeats, and drops honeypot bots', async () => {
    expect((await join({ email: 'Fan@Beta.test', name: 'Fan', role: 'CREATOR', source: 'register' })).statusCode).toBe(202);
    expect((await join({ email: 'fan@beta.test' })).statusCode).toBe(202);
    expect((await join({ email: 'bot@beta.test', website: 'http://spam.example' })).statusCode).toBe(202);
    expect((await join({ email: 'not-an-email' })).statusCode).toBe(400);
    expect((await join({ email: 'x@beta.test', role: 'HACKER' })).statusCode).toBe(400);
    const rows = await prisma.waitlistEntry.findMany();
    expect(rows.map((r) => r.email)).toEqual(['fan@beta.test']);
    expect(rows[0]).toMatchObject({ name: 'Fan', role: 'CREATOR', status: 'WAITING' });
  });

  it('keeps the admin list to super admins, and approval opens sign-up for that email', async () => {
    // Five joins per network per ten minutes; the earlier test used them up.
    expect((await join({ email: 'member@beta.test' })).statusCode).toBe(429);
    await prisma.waitlistEntry.create({ data: { email: 'member@beta.test' } });
    const signup = await register('member@beta.test');
    expect(signup.statusCode).toBe(403);

    const fanToken = { authorization: `Bearer ${(await prisma.session.findFirstOrThrow()).id}` };
    expect((await app.inject({ method: 'GET', url: '/api/v1/admin/waitlist' })).statusCode).toBe(401);
    expect((await app.inject({ method: 'GET', url: '/api/v1/admin/waitlist', headers: fanToken })).statusCode).not.toBe(200);

    const list = await app.inject({ method: 'GET', url: '/api/v1/admin/waitlist?status=WAITING', headers: admin });
    expect(list.statusCode).toBe(200);
    expect(list.json().data.counts).toEqual({ waiting: 2, approved: 0, confirmed: 0, fromUs: 0 });
    expect(list.json().data.entries.every((e: Record<string, unknown>) => !('accessToken' in e))).toBe(true);
    const member = list.json().data.entries.find((e: { email: string }) => e.email === 'member@beta.test');

    const approved = await app.inject({ method: 'PATCH', url: '/api/v1/admin/waitlist', headers: admin, payload: { ids: [member.id], status: 'APPROVED' } });
    expect(approved.statusCode).toBe(200);
    expect(approved.json().data.changed).toBe(1);
    expect((await prisma.auditLog.findFirst({ where: { action: 'WAITLIST_UPDATED' } }))).not.toBeNull();

    expect((await register('member@beta.test')).statusCode).toBe(201);
  });

  it('exports CSV with formula-looking cells defused', async () => {
    await prisma.waitlistEntry.create({ data: { email: 'csv@beta.test', name: '=HYPERLINK("http://evil")' } });
    const csv = await app.inject({ method: 'GET', url: '/api/v1/admin/waitlist/export', headers: admin });
    expect(csv.statusCode).toBe(200);
    expect(csv.headers['content-type']).toContain('text/csv');
    expect(csv.body.split('\n')[0]).toBe('"email","name","role","source","country","status","joined","confirmed","approved"');
    expect(csv.body).toContain(`"'=HYPERLINK(""http://evil"")"`);
  });

  it('records the country, emails a place-in-line link, and moves people up for confirmed referrals', async () => {
    vi.stubEnv('TRUST_PROXY_HOPS', '1');
    const from = (ip: string, payload: Record<string, unknown>) => app.inject({
      method: 'POST', url: '/api/v1/waitlist', payload, remoteAddress: ip, headers: { 'cf-ipcountry': 'US' },
    });
    expect((await from('203.0.113.10', { email: 'sharer@beta.test', source: '/twitch-clip-maker' })).statusCode).toBe(202);
    const sharer = await prisma.waitlistEntry.findUniqueOrThrow({ where: { email: 'sharer@beta.test' } });
    expect(sharer).toMatchObject({ country: 'US', source: '/twitch-clip-maker', confirmedAt: null });
    expect(sharer.referralCode).toMatch(/^[A-Z2-9]{8}$/);
    expect(sharer.accessToken).toMatch(/^[a-f0-9]{48}$/);

    const me = (token: string) => app.inject({ method: 'POST', url: '/api/v1/waitlist/me', payload: { token }, remoteAddress: '203.0.113.20' });
    expect((await me('f'.repeat(48))).statusCode).toBe(404);
    expect((await me('not-a-token')).statusCode).toBe(404);
    const before = (await me(sharer.accessToken!)).json().data;
    expect(before).toMatchObject({ status: 'WAITING', referralCode: sharer.referralCode, referrals: 0, jump: 5 });
    expect((await prisma.waitlistEntry.findUniqueOrThrow({ where: { id: sharer.id } })).confirmedAt).not.toBeNull();

    // Seven people join after the sharer, two of them with the sharer's link (one in lower case).
    for (let i = 0; i < 7; i += 1) {
      const ref = i === 0 ? sharer.referralCode! : i === 1 ? sharer.referralCode!.toLowerCase() : undefined;
      expect((await from(`198.51.100.${i + 1}`, { email: `friend${i}@beta.test`, ...(ref ? { ref } : {}) })).statusCode).toBe(202);
    }
    const friends = await prisma.waitlistEntry.findMany({ where: { referredById: sharer.id }, orderBy: { email: 'asc' } });
    expect(friends.map((f) => f.email)).toEqual(['friend0@beta.test', 'friend1@beta.test']);
    // An unknown code is ignored, and nobody can refer themselves after the fact by joining again.
    expect((await from('198.51.100.50', { email: 'friend8@beta.test', ref: 'ZZZZZZZZ' })).statusCode).toBe(202);
    expect((await prisma.waitlistEntry.findUniqueOrThrow({ where: { email: 'friend8@beta.test' } })).referredById).toBeNull();

    // Referrals count only once the friend confirms their email by opening their own link.
    expect((await me(sharer.accessToken!)).json().data.referrals).toBe(0);
    await me(friends[0]!.accessToken!);
    const after = (await me(sharer.accessToken!)).json().data;
    expect(after.referrals).toBe(1);
    expect(after.position).toBe(Math.max(1, before.position - 5));

    // Someone who joined after the sharer stays behind them.
    const later = (await me(friends[1]!.accessToken!)).json().data;
    expect(later.position).toBeGreaterThan(after.position);

    const list = await app.inject({ method: 'GET', url: '/api/v1/admin/waitlist', headers: admin });
    expect(list.json().data.counts.fromUs).toBe(9);
    expect(list.json().data.entries.find((e: { email: string }) => e.email === 'sharer@beta.test').referrals).toBe(2); // the second friend confirmed by opening their link above
  });

  it('stores where a new account came from: the first-page cookie, then the waitlist entry', async () => {
    // Straight into the table: the join route's per-address rate limit is spent by the tests above.
    const entry = await prisma.waitlistEntry.create({ data: { email: 'attributed@beta.test', source: '/guides/how-to-start-clipping-for-free#end' } });
    await app.inject({ method: 'PATCH', url: '/api/v1/admin/waitlist', headers: admin, payload: { ids: [entry.id], status: 'APPROVED' } });
    const cookie = `cn_src=${encodeURIComponent(JSON.stringify({ r: 'www.google.com', u: { source: 'newsletter' } }))}`;
    const created = await app.inject({ method: 'POST', url: '/api/v1/auth/register', headers: { cookie }, payload: {
      name: 'Attributed', email: 'attributed@beta.test', password: 'Password123', workspaceName: 'Studio', termsAccepted: true,
    } });
    expect(created.statusCode).toBe(201);
    const user = await prisma.user.findUniqueOrThrow({ where: { email: 'attributed@beta.test' } });
    // No page in the cookie, so the page the waitlist form was on, without its #hash.
    expect(user.signupSource).toBe('/guides/how-to-start-clipping-for-free');
    expect(user.signupReferrer).toBe('www.google.com');
    expect(JSON.parse(user.signupUtm!)).toEqual({ source: 'newsletter' });

    const list = await app.inject({ method: 'GET', url: '/api/v1/admin/waitlist?status=APPROVED', headers: admin });
    expect(list.json().data.entries.find((e: { email: string }) => e.email === 'attributed@beta.test').registered).toBe(true);
  });

  it('lists confirmed waiting people first in line first', async () => {
    const list = await app.inject({ method: 'GET', url: '/api/v1/admin/waitlist?status=CONFIRMED', headers: admin });
    const rows = list.json().data.entries as Array<{ status: string; confirmedAt: string | null; createdAt: string }>;
    expect(rows.length).toBe(list.json().data.counts.confirmed);
    expect(rows.every((e) => e.status === 'WAITING' && e.confirmedAt)).toBe(true);
    const times = rows.map((e) => new Date(e.createdAt).getTime());
    expect(times).toEqual([...times].sort((a, b) => a - b));
  });

  it('reminds approved people with no account once, three days after approval', async () => {
    const { runApprovalReminders } = await import('../services/approval-reminder.js');
    const now = new Date();
    const fourDaysAgo = new Date(now.getTime() - 4 * 24 * 3_600_000);
    await prisma.waitlistEntry.createMany({ data: [
      { email: 'quiet@beta.test', status: 'APPROVED', approvedAt: fourDaysAgo },
      { email: 'fresh@beta.test', status: 'APPROVED', approvedAt: now },
    ] });
    // Approved four days ago too, but already has an account: marked, never emailed.
    await prisma.waitlistEntry.update({ where: { email: 'attributed@beta.test' }, data: { approvedAt: fourDaysAgo } });
    const send = vi.fn(async () => ({ delivered: true }));
    const first = await runApprovalReminders(prisma, now, send as never);
    expect(send).toHaveBeenCalledTimes(1);
    expect((send.mock.calls[0] as unknown as [{ to: string }])[0].to).toBe('quiet@beta.test');
    expect(first.reminded).toBe(1);
    const again = await runApprovalReminders(prisma, now, send as never);
    expect(again.reminded).toBe(0);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('lets a super admin switch the waitlist off and back on from the Waitlist page', async () => {
    const mode = (on: unknown, headers?: Record<string, string>) =>
      app.inject({ method: 'PUT', url: '/api/v1/admin/waitlist/mode', payload: { on }, ...(headers ? { headers } : {}) });
    expect((await mode(false)).statusCode).toBe(401);
    expect((await mode('off', admin)).statusCode).toBe(400);
    const off = await mode(false, admin);
    expect(off.json().data.waitlistMode).toBe(false);
    expect((await app.inject({ method: 'GET', url: '/api/v1/waitlist/status' })).json().data.waitlistMode).toBe(false);
    expect(await signupAllowed(prisma, 'anyone@beta.test')).toBe(true);
    // Saved, so it holds after the settings are read again from the database.
    expect((await prisma.platformSetting.findUnique({ where: { key: 'WAITLIST_MODE' } }))).not.toBeNull();
    expect((await mode(true, admin)).json().data.waitlistMode).toBe(true);
    expect(await signupAllowed(prisma, 'anyone@beta.test')).toBe(false);
  });
});

