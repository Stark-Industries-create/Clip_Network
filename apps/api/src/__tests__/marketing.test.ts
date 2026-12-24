import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdirSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { prismaClientFor } from '../db.js';
import { buildServer } from '../server.js';
import { audienceWhere, cleanPath, funnelOf, parseMessage } from '../marketing-routes.js';

const DB_PATH = join(process.cwd(), 'data', 'test-marketing.db');
const DB_URL = `file:${DB_PATH.replace(/\\/g, '/')}`;
const DAY = 86_400_000;

describe('In-app messages and the referral card', () => {
  let prisma: PrismaClient;
  let app: ReturnType<typeof buildServer>;
  let admin: Record<string, string>;
  let freeUser: Record<string, string>;
  let proUser: Record<string, string>;
  let freeWorkspace: string;

  async function register(name: string, email: string) {
    const res = await app.inject({ method: 'POST', url: '/api/v1/auth/register', payload: {
      name, email, password: 'Password123', workspaceName: `${name} studio`, termsAccepted: true,
    } });
    expect(res.statusCode, res.body).toBe(201);
    const data = res.json().data as { token: string; user: { id: string }; workspace: { id: string } };
    return { ...data, headers: { authorization: `Bearer ${data.token}`, 'x-workspace-id': data.workspace.id } };
  }

  const placements = async (headers: Record<string, string>) =>
    (await app.inject({ method: 'GET', url: '/api/v1/marketing/placements', headers })).json().data as {
      announcement: { id: string; message: string } | null; referralCardClosed: boolean;
    };
  const event = (headers: Record<string, string>, placement: string, action: string) =>
    app.inject({ method: 'POST', url: '/api/v1/marketing/events', headers, payload: { placement, action } });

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

    const free = await register('Free', 'free@marketing.test');
    freeUser = free.headers;
    freeWorkspace = free.workspace.id;
    const pro = await register('Pro', 'pro@marketing.test');
    proUser = pro.headers;
    await prisma.workspace.update({ where: { id: pro.workspace.id }, data: { planTier: 'PRO' } });
    const staff = await register('Staff', 'staff@marketing.test');
    await prisma.user.update({ where: { id: staff.user.id }, data: { systemRole: 'SUPER_ADMIN', emailVerifiedAt: new Date() } });
    admin = { authorization: `Bearer ${staff.token}` };
  });

  afterAll(async () => {
    await app?.close();
    await prisma?.$disconnect();
  });

  it('checks the message form', () => {
    expect(parseMessage({ message: ' ', audience: 'EVERYONE', goal: 'CLICK' })).toEqual({ ok: false, error: 'Write the message.' });
    expect(parseMessage({ message: 'Hi', actionLabel: 'Go', audience: 'EVERYONE', goal: 'CLICK' }).ok).toBe(false);
    const linkTo = (actionPath: string) => parseMessage({ message: 'Join us', actionLabel: 'Join now', actionPath, audience: 'EVERYONE', goal: 'CLICK' }).ok;
    expect(linkTo('https://discord.gg/example')).toBe(true);
    for (const link of ['http://discord.gg/example', 'javascript:alert(1)', '//discord.gg/example', 'https://', 'https://clipnetwork.io@other.test/', `https://a.test/${'x'.repeat(200)}`]) expect(linkTo(link)).toBe(false);
    expect(parseMessage({ message: 'Hi', audience: 'EVERYONE', goal: 'UPGRADE' }).ok).toBe(false);
    expect(parseMessage({ message: 'Hi', audience: 'SOMEONE', goal: 'CLICK' }).ok).toBe(false);
    expect(parseMessage({ message: 'x'.repeat(161), audience: 'EVERYONE', goal: 'CLICK' }).ok).toBe(false);
    expect(parseMessage({ message: 'Upgrade  now', actionLabel: 'See plans', actionPath: '/settings/billing', audience: 'FREE', goal: 'UPGRADE' }))
      .toEqual({ ok: true, value: { message: 'Upgrade now', actionLabel: 'See plans', actionPath: '/settings/billing', audience: 'FREE', goal: 'UPGRADE' } });
    expect(cleanPath('//evil.test')).toBeNull();
    expect(cleanPath('/a/../b')).toBeNull();
    expect(cleanPath('/clips?tab=ready')).toBe('/clips?tab=ready');
  });

  it('reaches one plan, any paid plan or everyone', () => {
    expect(parseMessage({ message: 'Hi', audience: 'PRO', goal: 'CLICK' }).ok).toBe(true);
    expect(audienceWhere('STARTER')).toEqual({ planTier: 'STARTER' });
    expect(audienceWhere('ENTERPRISE')).toEqual({ planTier: 'ENTERPRISE' });
    expect(audienceWhere('PAID')).toEqual({ planTier: { not: 'FREE' } });
    expect(audienceWhere('EVERYONE')).toEqual({});
  });

  it('counts a goal only when it comes after the message was seen and within the window', () => {
    const seenAt = new Date('2027-01-10T00:00:00Z');
    const rows = [
      { workspaceId: 'a', seenAt, clickedAt: seenAt, dismissedAt: null },
      { workspaceId: 'b', seenAt, clickedAt: null, dismissedAt: seenAt },
      { workspaceId: 'c', seenAt, clickedAt: null, dismissedAt: null },
    ];
    const times = new Map([
      ['a', [new Date(seenAt.getTime() + 2 * DAY)]],
      ['b', [new Date(seenAt.getTime() - DAY)]],
      ['c', [new Date(seenAt.getTime() + 20 * DAY)]],
    ]);
    expect(funnelOf(rows, 'UPGRADE', times)).toEqual({ seen: 3, clicked: 1, dismissed: 1, goalReached: 1 });
    expect(funnelOf(rows, 'CLICK', new Map()).goalReached).toBe(1);
  });

  it('shows a live message to its audience until each person closes it, and only staff can write one', async () => {
    const payload = { message: 'Free plan? Starter checks 40 hours of streams a month.', actionLabel: 'See plans', actionPath: '/settings/billing', audience: 'FREE', goal: 'UPGRADE' };
    expect((await app.inject({ method: 'POST', url: '/api/v1/admin/marketing/messages', headers: freeUser, payload })).statusCode).toBe(403);
    const created = await app.inject({ method: 'POST', url: '/api/v1/admin/marketing/messages', headers: admin, payload });
    expect(created.statusCode, created.body).toBe(201);
    const id = created.json().data.id as string;

    // A draft shows to no one.
    expect((await placements(freeUser)).announcement).toBeNull();
    const live = await app.inject({ method: 'PATCH', url: `/api/v1/admin/marketing/messages/${id}`, headers: admin, payload: { status: 'LIVE' } });
    expect(live.statusCode, live.body).toBe(200);
    // A live message keeps its words.
    expect((await app.inject({ method: 'PATCH', url: `/api/v1/admin/marketing/messages/${id}`, headers: admin, payload: { ...payload, message: 'Changed' } })).statusCode).toBe(409);

    expect((await placements(freeUser)).announcement?.message).toBe(payload.message);
    expect((await placements(proUser)).announcement).toBeNull();

    expect((await event(freeUser, `announcement:${id}`, 'SEEN')).statusCode).toBe(200);
    expect((await event(freeUser, `announcement:${id}`, 'SEEN')).statusCode).toBe(200);
    expect((await event(freeUser, `announcement:${id}`, 'CLICKED')).statusCode).toBe(200);
    // Clicked: done, on every device.
    expect((await placements(freeUser)).announcement).toBeNull();
    await prisma.conversionEvent.create({ data: { workspaceId: freeWorkspace, eventName: 'SUBSCRIPTION_ACTIVATED' } });
    expect((await event(freeUser, `announcement:${id}`, 'DISMISSED')).statusCode).toBe(200);
    expect((await placements(freeUser)).announcement).toBeNull();
    expect((await event(freeUser, 'announcement:nope', 'SEEN')).statusCode).toBe(404);
    expect((await event(freeUser, 'elsewhere', 'SEEN')).statusCode).toBe(400);

    const report = (await app.inject({ method: 'GET', url: '/api/v1/admin/marketing', headers: admin })).json().data;
    expect(report.messages[0].funnel).toEqual({ seen: 1, clicked: 1, dismissed: 1, goalReached: 1 });
    expect(report.reach.FREE).toBeGreaterThanOrEqual(1);

    const ended = await app.inject({ method: 'PATCH', url: `/api/v1/admin/marketing/messages/${id}`, headers: admin, payload: { status: 'ENDED' } });
    expect(ended.statusCode).toBe(200);
    expect((await app.inject({ method: 'DELETE', url: `/api/v1/admin/marketing/messages/${id}`, headers: admin })).statusCode).toBe(409);
  });

  it('remembers a closed referral card on the server and counts friends of the people who saw it', async () => {
    expect((await placements(proUser)).referralCardClosed).toBe(false);
    await event(proUser, 'referral-card', 'SEEN');
    await event(proUser, 'referral-card', 'CLICKED');
    // Copying the link keeps the card.
    expect((await placements(proUser)).referralCardClosed).toBe(false);
    await event(proUser, 'referral-card', 'DISMISSED');
    expect((await placements(proUser)).referralCardClosed).toBe(true);
    const proWorkspace = proUser['x-workspace-id']!;
    await prisma.workspace.update({ where: { id: freeWorkspace }, data: { referredByWorkspaceId: proWorkspace, referralRewardedAt: new Date() } });
    const card = (await app.inject({ method: 'GET', url: '/api/v1/admin/marketing', headers: admin })).json().data.referralCard;
    expect(card).toEqual({ seen: 1, shared: 1, dismissed: 1, friendsJoined: 1, friendsRewarded: 1 });
  });
});
