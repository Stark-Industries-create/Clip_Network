import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { prismaClientFor } from '../db.js';
import { buildServer } from '../server.js';
import { deviceLabel, emptySeries, netByCurrency } from '../admin-console-routes.js';
import { isGiven, isPaying, recurringUsd } from '../services/paying.js';
import {
  countryFromRequest, isNonPublicIp, lookupIpCountry, normalizeCountry, parseIpv6, parseRangeFile, resetGeoCache,
} from '../services/geo-country.js';

const DB_PATH = join(process.cwd(), 'data', 'test-admin-console.db');
const DB_URL = `file:${DB_PATH.replace(/\\/g, '/')}`;
const RANGE_PATH = join(process.cwd(), 'data', 'test-admin-console-ranges.csv');

const CONSOLE_ROUTES: Array<{ method: 'GET' | 'POST'; url: string }> = [
  { method: 'GET', url: '/api/v1/admin/console/overview' },
  { method: 'GET', url: '/api/v1/admin/console/globe' },
  { method: 'GET', url: '/api/v1/admin/console/users' },
  { method: 'GET', url: '/api/v1/admin/console/users/someone' },
  { method: 'POST', url: '/api/v1/admin/console/users/someone/sign-out' },
  { method: 'GET', url: '/api/v1/admin/console/workspaces' },
  { method: 'GET', url: '/api/v1/admin/console/workspaces/somewhere' },
  { method: 'GET', url: '/api/v1/admin/console/billing' },
  { method: 'GET', url: '/api/v1/admin/console/analytics' },
  { method: 'GET', url: '/api/v1/admin/console/kpis' },
  { method: 'GET', url: '/api/v1/admin/console/audit' },
  { method: 'GET', url: '/api/v1/admin/console/health' },
];

describe('Admin console API', () => {
  let prisma: PrismaClient;
  let app: ReturnType<typeof buildServer>;
  let admin: Record<string, string>;
  let adminId: string;
  let owner: Record<string, string>;
  let ownerId: string;
  let workspaceId: string;
  let secondId: string;
  let secondWorkspaceId: string;
  const savedEnv = { hops: process.env['TRUST_PROXY_HOPS'], file: process.env['GEO_IP_COUNTRY_FILE'] };

  const get = async (url: string) => {
    const res = await app.inject({ method: 'GET', url, headers: admin });
    expect(res.statusCode, res.body).toBe(200);
    return res.json().data;
  };

  async function register(name: string, email: string, workspaceName: string, headers: Record<string, string> = {}) {
    const res = await app.inject({ method: 'POST', url: '/api/v1/auth/register', headers, payload: {
      name, email, password: 'Password123', workspaceName, termsAccepted: true,
    } });
    expect(res.statusCode, res.body).toBe(201);
    return res.json().data as { token: string; user: { id: string }; workspace: { id: string } };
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

    // The owner signs up behind our proxy, which says the visitor is in Germany.
    process.env['TRUST_PROXY_HOPS'] = '1';
    const reg = await register('Console Owner', 'owner@console.test', 'Console Studio', { 'cf-ipcountry': 'de' });
    delete process.env['TRUST_PROXY_HOPS'];
    ownerId = reg.user.id;
    workspaceId = reg.workspace.id;
    owner = { authorization: `Bearer ${reg.token}`, 'x-workspace-id': workspaceId };
    await prisma.workspace.update({ where: { id: workspaceId }, data: { planTier: 'PRO', subscriptionStatus: 'ACTIVE' } });

    // Without a trusted proxy the same header is ignored.
    const second = await register('Second Person', 'second@console.test', 'Second Studio', { 'cf-ipcountry': 'US' });
    secondId = second.user.id;
    secondWorkspaceId = second.workspace.id;
    await prisma.workspace.update({ where: { id: secondWorkspaceId }, data: { planTier: 'STARTER', subscriptionStatus: 'PAST_DUE' } });

    const adminReg = await register('Support', 'support@console.test', 'Support');
    adminId = adminReg.user.id;
    await prisma.user.update({ where: { id: adminId }, data: { systemRole: 'SUPER_ADMIN', emailVerifiedAt: new Date() } });
    admin = { authorization: `Bearer ${adminReg.token}` };

    // Payments: one with a Creem billing country, one without (falls back to the owner's sign-up country),
    // one failed, one in another currency.
    await prisma.subscriptionInvoice.createMany({ data: [
      { workspaceId, externalEventId: 'evt_1', planTier: 'PRO', amountCents: 7900, currency: 'USD', status: 'PAID', providerMode: 'CREEM', country: 'FR' },
      { workspaceId, externalEventId: 'evt_2', planTier: 'PRO', amountCents: 7900, currency: 'USD', status: 'PAID', providerMode: 'CREEM' },
      { workspaceId: secondWorkspaceId, externalEventId: 'evt_3', planTier: 'STARTER', amountCents: 2900, currency: 'USD', status: 'FAILED', providerMode: 'CREEM' },
      { workspaceId: secondWorkspaceId, externalEventId: 'evt_4', planTier: 'STARTER', amountCents: 2500, currency: 'EUR', status: 'PAID', providerMode: 'CREEM', country: 'NL' },
    ] });
  });

  afterEach(() => {
    if (savedEnv.hops === undefined) delete process.env['TRUST_PROXY_HOPS']; else process.env['TRUST_PROXY_HOPS'] = savedEnv.hops;
    if (savedEnv.file === undefined) delete process.env['GEO_IP_COUNTRY_FILE']; else process.env['GEO_IP_COUNTRY_FILE'] = savedEnv.file;
    resetGeoCache();
  });

  afterAll(async () => {
    await app?.close();
    await prisma?.$disconnect();
    rmSync(DB_PATH, { force: true });
    rmSync(RANGE_PATH, { force: true });
  });

  it('is for company admins only: signed out gets 401, a customer gets 403', async () => {
    for (const route of CONSOLE_ROUTES) {
      const anonymous = await app.inject({ method: route.method, url: route.url });
      expect(anonymous.statusCode, route.url).toBe(401);
      const customer = await app.inject({ method: route.method, url: route.url, headers: owner });
      expect(customer.statusCode, route.url).toBe(403);
      expect(customer.json().errorCode).toBe('FORBIDDEN_ADMIN_ONLY');
    }
  });

  it('stores the country of a sign-up from a trusted proxy header, and never from an untrusted one', async () => {
    const stored = await prisma.user.findUniqueOrThrow({ where: { id: ownerId }, select: { signupCountry: true, sessions: { select: { country: true } } } });
    expect(stored.signupCountry).toBe('DE');
    expect(stored.sessions[0]?.country).toBe('DE');
    const spoofed = await prisma.user.findUniqueOrThrow({ where: { id: secondId }, select: { signupCountry: true } });
    expect(spoofed.signupCountry).toBeNull();
  });

  it('overview counts real rows: list-price MRR, revenue per currency, sign-ups, workspaces and failures', async () => {
    const data = await get('/api/v1/admin/console/overview?days=30');
    expect(data.range.days).toBe(30);
    expect(data.revenue.mrrUsd).toBe(0); // PRO without a subscription was given, and the past-due STARTER does not count
    expect(data.revenue.payingWorkspaces).toBe(0);
    expect(data.revenue.pastDueWorkspaces).toBe(1);
    expect(data.revenue.collected).toEqual([{ currency: 'USD', cents: 15_800 }, { currency: 'EUR', cents: 2500 }]);
    expect(data.revenue.failedPayments).toBe(1);
    expect(data.signups.current).toBe(3);
    expect(data.signups.previous).toBe(0);
    expect(data.workspaces.total).toBe(3);
    expect(data.activeUsers.last24h).toBe(3);
    expect(data.series).toHaveLength(31);
    expect(data.series.reduce((sum: number, p: { signups: number }) => sum + p.signups, 0)).toBe(3);
    expect(data.series.reduce((sum: number, p: { revenueCents: number }) => sum + p.revenueCents, 0)).toBe(15_800);
    expect(typeof data.queue.waiting).toBe('number');
    // An unknown range falls back to 30 days.
    expect((await get('/api/v1/admin/console/overview?days=13')).range.days).toBe(30);
  });

  it('globe aggregates by country, falls back to the owner country for payments, and carries no personal data', async () => {
    const data = await get('/api/v1/admin/console/globe?hours=24');
    expect(data.hours).toBe(24);
    const find = (code: string) => data.countries.find((c: { code: string }) => c.code === code);
    expect(find('DE')).toMatchObject({ signups: 1, payments: 1, revenueCents: 7900 }); // evt_2 had no country: owner signed up in DE
    expect(find('FR')).toMatchObject({ payments: 1, revenueCents: 7900 });
    expect(find('NL')).toMatchObject({ payments: 1, revenueCents: 0 }); // EUR is counted, not added to USD revenue
    expect(find('US')).toBeUndefined();
    // The first session of a new account is its sign-up, not a separate sign-in.
    expect(data.recent.filter((e: { kind: string }) => e.kind === 'signin')).toHaveLength(0);
    expect(data.coverage).toEqual({ events: 7, located: 4 });
    const body = JSON.stringify(data);
    expect(body).not.toContain('@console.test');
    expect(body).not.toContain('Console Owner');
    expect(body).not.toContain('127.0.0.1');
    expect(data.sources).toMatchObject({ proxyHeader: false, rangeFile: false });
  });

  it('people: searches name and email, filters, pages, and opens a detail view', async () => {
    const all = await get('/api/v1/admin/console/users');
    expect(all.total).toBe(3);
    expect(all.items[0]).toHaveProperty('lastSignInAt');
    expect(all.summary).toMatchObject({ everyone: 3, suspended: 0 });
    expect(all.summary.signupsByDay).toHaveLength(30);
    expect(all.summary.signupsByDay.at(-1).count).toBe(3);
    // The figures describe everyone, not the filtered list.
    expect((await get('/api/v1/admin/console/users?q=Second')).summary.everyone).toBe(3);
    expect((await get('/api/v1/admin/console/users?q=Second')).items.map((u: { id: string }) => u.id)).toEqual([secondId]);
    expect((await get('/api/v1/admin/console/users?q=OWNER%40console')).items.map((u: { id: string }) => u.id)).toEqual([ownerId]);
    expect((await get('/api/v1/admin/console/users?role=SUPER_ADMIN')).items.map((u: { id: string }) => u.id)).toEqual([adminId]);
    expect((await get('/api/v1/admin/console/users?verified=no')).total).toBe(2);
    expect(await get('/api/v1/admin/console/users?pageSize=5&page=2')).toMatchObject({ page: 2, pageSize: 5, items: [] });

    const detail = await get(`/api/v1/admin/console/users/${ownerId}`);
    expect(detail).toMatchObject({ email: 'owner@console.test', country: 'DE', twoFactor: false });
    expect(detail.workspaces[0]).toMatchObject({ id: workspaceId, role: 'OWNER', planTier: 'PRO' });
    expect(detail.sessions[0]).toMatchObject({ country: 'DE', device: expect.any(String) });
    expect(JSON.stringify(detail.sessions)).not.toContain('ipAddress');
    expect((await app.inject({ method: 'GET', url: '/api/v1/admin/console/users/missing', headers: admin })).statusCode).toBe(404);
  });

  it('signs a person out everywhere, records it, and refuses to sign out the admin themself', async () => {
    const before = await prisma.session.count({ where: { userId: secondId } });
    expect(before).toBeGreaterThan(0);
    const res = await app.inject({ method: 'POST', url: `/api/v1/admin/console/users/${secondId}/sign-out`, headers: admin });
    expect(res.statusCode).toBe(200);
    expect(res.json().data.sessionsEnded).toBe(before);
    expect(await prisma.session.count({ where: { userId: secondId } })).toBe(0);
    const audit = await prisma.auditLog.findFirst({ where: { action: 'ADMIN_USER_SIGNED_OUT', entityId: secondId } });
    expect(audit?.userId).toBe(adminId);
    expect((await app.inject({ method: 'POST', url: `/api/v1/admin/console/users/${adminId}/sign-out`, headers: admin })).statusCode).toBe(400);
    expect((await app.inject({ method: 'POST', url: '/api/v1/admin/console/users/missing/sign-out', headers: admin })).statusCode).toBe(404);
  });

  it('workspaces: search by owner email, plan and billing filters, detail without billing references', async () => {
    expect((await get('/api/v1/admin/console/workspaces')).total).toBe(3);
    expect((await get('/api/v1/admin/console/workspaces?q=second%40console.test')).items.map((w: { id: string }) => w.id)).toEqual([secondWorkspaceId]);
    expect((await get('/api/v1/admin/console/workspaces?q=console%20studio')).items.map((w: { id: string }) => w.id)).toEqual([workspaceId]);
    expect((await get('/api/v1/admin/console/workspaces?plan=PRO')).items.map((w: { id: string }) => w.id)).toEqual([workspaceId]);
    expect((await get('/api/v1/admin/console/workspaces?status=PAST_DUE')).items.map((w: { id: string }) => w.id)).toEqual([secondWorkspaceId]);

    // A paid plan without a subscription was given: it brings in nothing and has its own filter.
    expect(await get(`/api/v1/admin/console/workspaces/${workspaceId}`)).toMatchObject({ mrrUsd: 0, given: true });
    expect((await get('/api/v1/admin/console/workspaces?status=GIVEN')).items.map((w: { id: string }) => w.id)).toEqual([workspaceId]);
    expect((await get('/api/v1/admin/console/workspaces?status=ACTIVE')).items).toEqual([]);
    const before = await get('/api/v1/admin/console/billing');
    expect(before.summary).toMatchObject({ mrrUsd: 0, active: 0, given: 1 });
    expect(before.subscriptions.find((s: { id: string }) => s.id === workspaceId)).toMatchObject({ given: true, mrrUsd: 0 });
    expect((await get(`/api/v1/admin/console/users/${ownerId}`)).workspaces[0]).toMatchObject({ given: true });

    await prisma.workspace.update({ where: { id: workspaceId }, data: { billingCustomerId: 'ctm_secret', billingSubscriptionId: 'sub_secret' } });
    const detail = await get(`/api/v1/admin/console/workspaces/${workspaceId}`);
    expect(detail).toMatchObject({ id: workspaceId, mrrUsd: 99, hasBillingCustomer: true, hasBillingSubscription: true, given: false });
    expect(detail.members[0]).toMatchObject({ email: 'owner@console.test', role: 'OWNER' });
    expect(detail.invoices).toHaveLength(2);
    expect(JSON.stringify(detail)).not.toContain('ctm_secret');
    expect((await app.inject({ method: 'GET', url: '/api/v1/admin/console/workspaces/missing', headers: admin })).statusCode).toBe(404);
  });

  it('billing: subscriptions with problems, plan summary and payment pages with a status filter', async () => {
    const data = await get('/api/v1/admin/console/billing');
    expect(data.subscriptionTotal).toBe(2);
    expect(data.summary).toMatchObject({ mrrUsd: 99, active: 1, given: 0, pastDue: 1, paymentsConfigured: false });
    expect(data.summary.byPlan.find((p: { tier: string }) => p.tier === 'PRO')).toMatchObject({ active: 1, mrrUsd: 99 });
    expect(data.subscriptions.map((s: { id: string }) => s.id).sort()).toEqual([workspaceId, secondWorkspaceId].sort());
    expect(data.payments.total).toBe(4);
    const failed = await get('/api/v1/admin/console/billing?paymentStatus=FAILED');
    expect(failed.payments.items.map((p: { status: string }) => p.status)).toEqual(['FAILED']);
    expect((await get('/api/v1/admin/console/billing?status=PAST_DUE')).subscriptions.map((s: { id: string }) => s.id)).toEqual([secondWorkspaceId]);
  });

  it('analytics: one point per day, plan usage and sign-up countries', async () => {
    const data = await get('/api/v1/admin/console/analytics?days=7');
    expect(data.series).toHaveLength(8);
    expect(data.totals.signups).toBe(3);
    expect(data.totals.revenue).toEqual([{ currency: 'USD', cents: 15_800 }, { currency: 'EUR', cents: 2500 }]);
    expect(data.plans.find((p: { tier: string }) => p.tier === 'PRO')).toMatchObject({ workspaces: 1, active: 1, mrrUsd: 99 });
    expect(data.signupCountries).toEqual([{ code: 'DE', count: 1 }]);
    expect(data.revenueByPlan).toEqual([{ tier: 'PRO', cents: 15_800 }]);
  });

  it('key figures: billed revenue apart from granted plans, and no rate where nothing was measured', async () => {
    // The workspaces test above linked a subscription to the PRO workspace; the STARTER one is past due.
    const data = await get('/api/v1/admin/console/kpis?days=7');
    expect(data.range.days).toBe(7);
    expect(data.revenue).toMatchObject({ billedMrrUsd: 99, arrUsd: 1188, customers: 1, grantedPlans: 0, arpaUsd: 99, paidSharePct: 33.3, churnPct: 0, paymentSuccessPct: 75, failedPayments: 1 });
    expect(data.engagement).toMatchObject({ active7d: 0, active30d: 0, stickinessPct: null, totalWorkspaces: 3 });
    expect(data.engagement.series).toHaveLength(8);
    expect(data.activation).toMatchObject({ eligible: 0, pct: null });
    expect(data.service.clips).toMatchObject({ made: 0, failed: 0, successPct: null });
    expect(data.service.firstClip).toMatchObject({ median: null, samples: 0 });
    expect(data.service.recordings).toMatchObject({ waiting: 0, trend: 'CLEAR' });
    expect(JSON.stringify(data)).not.toContain('sub_secret');
  });

  it('audit log: filters by action and admin actions, searches, and pages with a cursor', async () => {
    const all = await get('/api/v1/admin/console/audit?take=10');
    expect(all.items.length).toBeGreaterThan(0);
    expect(all.actions.map((a: { action: string }) => a.action)).toContain('USER_REGISTERED');
    const registered = await get('/api/v1/admin/console/audit?action=USER_REGISTERED');
    expect(registered.items).toHaveLength(3);
    expect(registered.items[0].actor).toMatchObject({ email: expect.stringContaining('@console.test') });
    const adminOnly = await get('/api/v1/admin/console/audit?actor=admin');
    expect(adminOnly.items.length).toBeGreaterThan(0);
    expect(adminOnly.items.every((row: { action: string }) => row.action.startsWith('ADMIN_'))).toBe(true);
    expect((await get(`/api/v1/admin/console/audit?q=${secondId}`)).items.length).toBeGreaterThan(0);

    const everything = (await get('/api/v1/admin/console/audit?take=200')).items as Array<{ id: string }>;
    const page1 = await get('/api/v1/admin/console/audit?take=10');
    if (everything.length > 10) {
      expect(page1.nextCursor).toBe(page1.items.at(-1).id);
      const page2 = await get(`/api/v1/admin/console/audit?take=10&cursor=${page1.nextCursor}`);
      expect(page2.items[0].id).toBe(everything[10]!.id);
    } else {
      expect(page1.nextCursor).toBeNull();
    }
  });

  it('health: database, workers, failures and which services and location sources are on', async () => {
    const data = await get('/api/v1/admin/console/health');
    // The page reads this; without it the page does not load.
    expect(data.queue.paying).toMatchObject({ count: expect.any(Number) });
    expect(data.database.ok).toBe(true);
    expect(data.workers).toMatchObject({ online: 0, list: [] });
    expect(data.lastDay).toMatchObject({ failedClips: 0, failureRatePct: 0 });
    expect(data.services).toMatchObject({ payments: false });
    expect(data.location).toMatchObject({ proxyHeader: false, rangeFile: false, rangeCount: 0 });
    // Route timings: earlier requests in this file are counted by route template, never by raw URL, and the
    // health check does not count itself.
    const routes = data.http.routes as Array<{ route: string; count: number; p95Ms: number; p95Bytes: number }>;
    expect(routes.length).toBeGreaterThan(0);
    expect(routes.every((r) => !/[0-9a-f]{8}-[0-9a-f]{4}/.test(r.route))).toBe(true);
    expect(routes.some((r) => r.route.includes('/admin/console/health'))).toBe(false);
    expect(routes.some((r) => r.p95Bytes > 0)).toBe(true);
    expect(data.queue.stages).toBeDefined();
  });

  it('looks up a country in a local range file, for IPv4, IPv6 and decimal rows', () => {
    writeFileSync(RANGE_PATH, [
      '1.0.0.0,1.0.0.255,AU',
      '"16777472","16778239","CN","China"',
      '2001:200::,2001:200:ffff:ffff:ffff:ffff:ffff:ffff,JP',
      '8.8.8.0,8.8.8.255,ZZ',
    ].join('\n'));
    process.env['GEO_IP_COUNTRY_FILE'] = RANGE_PATH;
    expect(countryFromRequest({ ip: '1.0.0.7', headers: {} })).toBe('AU');
    expect(countryFromRequest({ ip: '1.0.1.9', headers: {} })).toBe('CN');
    expect(countryFromRequest({ ip: '::ffff:1.0.0.9', headers: {} })).toBe('AU');
    expect(countryFromRequest({ ip: '2001:200:1::5', headers: {} })).toBe('JP');
    expect(countryFromRequest({ ip: '8.8.8.8', headers: {} })).toBeNull(); // ZZ is not a country
    expect(countryFromRequest({ ip: '192.168.1.4', headers: {} })).toBeNull();
    // A header from the visitor is ignored without a trusted proxy, then used with one.
    expect(countryFromRequest({ ip: '1.0.0.7', headers: { 'cf-ipcountry': 'US' } })).toBe('AU');
    process.env['TRUST_PROXY_HOPS'] = '2';
    expect(countryFromRequest({ ip: '1.0.0.7', headers: { 'cf-ipcountry': 'US' } })).toBe('US');
    expect(countryFromRequest({ ip: '1.0.0.7', headers: { 'cf-ipcountry': 'XX' } })).toBe('AU');
  });

  it('geo helpers: codes, address parsing and private ranges', () => {
    expect(normalizeCountry(' gb ')).toBe('GB');
    expect(normalizeCountry('T1')).toBeNull();
    expect(normalizeCountry('USA')).toBeNull();
    expect(parseIpv6('::1')).toBe(1n);
    expect(parseIpv6('2001:db8::1')).toBe((0x20010db8n << 96n) | 1n);
    expect(parseIpv6('1::2::3')).toBeNull();
    for (const ip of ['10.1.2.3', '127.0.0.1', '172.20.0.1', '100.64.0.1', '::1', 'fd00::1', 'fe80::1', 'not-an-ip']) expect(isNonPublicIp(ip), ip).toBe(true);
    for (const ip of ['8.8.8.8', '2001:4860:4860::8888']) expect(isNonPublicIp(ip), ip).toBe(false);
    const table = parseRangeFile('5.0.0.0,5.0.0.10,SE\n');
    expect(lookupIpCountry('5.0.0.3', table)).toBe('SE');
    expect(lookupIpCountry('5.0.0.11', table)).toBeNull();
    expect(lookupIpCountry('5.0.0.3', null)).toBeNull();
  });

  it('pure helpers: recurring revenue, net revenue, series days, device labels', () => {
    const paying = { planTier: 'PRO', subscriptionStatus: 'ACTIVE', billingSubscriptionId: 'sub_1' };
    const given = { ...paying, billingSubscriptionId: null };
    expect(recurringUsd([paying, given, { ...paying, subscriptionStatus: 'CANCELLED' }, { ...given, planTier: 'FREE' }])).toBe(99);
    expect([isPaying(paying), isGiven(paying), isPaying(given), isGiven(given), isGiven({ ...given, planTier: 'FREE' })]).toEqual([true, false, false, true, false]);
    expect(netByCurrency([
      { status: 'PAID', amountCents: 1000, currency: 'USD' }, { status: 'REFUNDED', amountCents: 400, currency: 'USD' }, { status: 'FAILED', amountCents: 999, currency: 'USD' },
    ])).toEqual([{ currency: 'USD', cents: 600 }]);
    expect(emptySeries(new Date('2026-01-01T15:00:00Z'), new Date('2026-01-03T01:00:00Z'), () => ({ n: 0 })).map((p) => p.date))
      .toEqual(['2026-01-01', '2026-01-02', '2026-01-03']);
    expect(deviceLabel('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36')).toBe('Chrome on Windows');
    expect(deviceLabel(null)).toBe('Unknown device');
  });
});
