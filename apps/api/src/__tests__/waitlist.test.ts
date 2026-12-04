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
    expect(list.json().data.counts).toEqual({ waiting: 2, approved: 0 });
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
    expect(csv.body.split('\n')[0]).toBe('"email","name","role","source","status","joined","approved"');
    expect(csv.body).toContain(`"'=HYPERLINK(""http://evil"")"`);
  });
});
