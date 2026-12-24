import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdirSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { CheckoutPlanRequestSchema, CancelSubscriptionRequestSchema, SAAS_PLANS } from '@clip-network/shared';
import { prismaClientFor } from '../db.js';
import { buildServer } from '../server.js';
import {
  creemProductInterval, creemYearlyAvailability, resolvePlanTierFromCreemProduct, setCreemFetch, signCreemWebhook,
} from '../integrations/creem.js';

/**
 * Yearly billing and the cancel dialog's reason. Only Pro has a yearly product here, so Starter and Enterprise
 * stay monthly. The Creem API is a fake that records each call and remembers which product a subscription bills.
 */
const DB_PATH = join(process.cwd(), 'data', 'test-billing-yearly-cancel.db');
const DB_URL = `file:${DB_PATH.replace(/\\/g, '/')}`;
const SECRET = 'whsec_creem-yearly-test-secret-0123456789';
const CREEM_ENV: Record<string, string> = {
  CREEM_API_KEY: 'creem_test_key0123456789', CREEM_WEBHOOK_SECRET: SECRET,
  CREEM_PRODUCT_STARTER: 'prod_starter', CREEM_PRODUCT_PRO: 'prod_pro', CREEM_PRODUCT_ENTERPRISE: 'prod_ent',
  CREEM_PRODUCT_PRO_YEARLY: 'prod_pro_year', CREEM_PRODUCT_STARTER_YEARLY: '', CREEM_PRODUCT_ENTERPRISE_YEARLY: '',
};

interface Call { method: string; path: string; body: Record<string, unknown> | null }
const calls: Call[] = [];
const subscriptions = new Map<string, { status: string; product: string; current_period_end_date: string }>();

/** The parts of the Creem API the app uses, answering like Creem does. */
const fakeCreem = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = new URL(String(input));
  expect(url.origin).toBe('https://test-api.creem.io');
  expect(new Headers(init?.headers).get('x-api-key')).toBe(CREEM_ENV['CREEM_API_KEY']);
  const method = init?.method ?? 'GET';
  const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : null;
  const path = url.pathname.replace(/^\/v1/, '');
  calls.push({ method, path: path + url.search, body });
  const ok = (data: unknown) => new Response(JSON.stringify(data), { status: 200 });
  if (method === 'GET' && path === '/customers/list') return ok({ items: [], pagination: { total_pages: 0 } });
  if (method === 'POST' && path === '/customers') return ok({ id: 'cust_y', email: 'owner@yearly.test' });
  if (method === 'POST' && path === '/checkouts') return ok({ id: 'ch_y', checkout_url: 'https://creem.io/test/checkout/ch_y' });
  if (method === 'POST' && path === '/customers/billing') return ok({ customer_portal_link: 'https://creem.io/test/my-orders/login/x' });
  const action = /^\/subscriptions\/(sub_\w+)\/(upgrade|cancel|resume)$/.exec(path);
  const id = action?.[1] ?? (method === 'GET' && path === '/subscriptions' ? url.searchParams.get('subscription_id') : null);
  if (id) {
    const current = subscriptions.get(id) ?? { status: 'active', product: 'prod_pro_year', current_period_end_date: '2027-12-01T00:00:00.000Z' };
    if (action?.[2] === 'upgrade') current.product = String(body?.['product_id']);
    if (action?.[2] === 'resume') current.status = 'active';
    if (action?.[2] === 'cancel') current.status = body?.['mode'] === 'immediate' ? 'canceled' : 'scheduled_cancel';
    subscriptions.set(id, current);
    return ok({ id, ...current, items: [{ product_id: current.product }] });
  }
  return new Response(JSON.stringify({ status: 404, error: 'Not Found', message: ['Unknown fake route'] }), { status: 404 });
}) as typeof fetch;

describe('yearly product IDs', () => {
  const saved: Record<string, string | undefined> = {};
  beforeAll(() => { for (const [k, v] of Object.entries(CREEM_ENV)) { saved[k] = process.env[k]; process.env[k] = v; } });
  afterAll(() => { for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } });

  it('maps monthly and yearly products back to their tier and interval', () => {
    expect(resolvePlanTierFromCreemProduct('prod_pro_year')).toBe('PRO');
    expect(resolvePlanTierFromCreemProduct('prod_pro')).toBe('PRO');
    expect(resolvePlanTierFromCreemProduct('prod_unknown')).toBeNull();
    expect(creemProductInterval('prod_pro_year')).toBe('year');
    expect(creemProductInterval('prod_starter')).toBe('month');
    expect(creemProductInterval('prod_unknown')).toBeNull();
    expect(creemYearlyAvailability()).toEqual({ STARTER: false, PRO: true, ENTERPRISE: false });
  });

  it('prices a year at ten months', () => {
    for (const plan of Object.values(SAAS_PLANS)) expect(plan.priceYearlyUsd).toBe(plan.priceMonthlyUsd * 10);
  });

  it('validates the checkout interval and the cancel reason', () => {
    expect(CheckoutPlanRequestSchema.parse({ planTier: 'PRO' }).interval).toBe('month');
    expect(CheckoutPlanRequestSchema.safeParse({ planTier: 'PRO', interval: 'week' }).success).toBe(false);
    expect(CancelSubscriptionRequestSchema.safeParse({}).success).toBe(true);
    expect(CancelSubscriptionRequestSchema.safeParse({ reason: 'BORED' }).success).toBe(false);
    expect(CancelSubscriptionRequestSchema.safeParse({ note: 'x'.repeat(501) }).success).toBe(false);
  });
});

describe('yearly checkout and cancel reasons', () => {
  let prisma: PrismaClient;
  let app: ReturnType<typeof buildServer>;
  let owner: Record<string, string>;
  let workspaceId: string;
  const saved: Record<string, string | undefined> = {};
  const workspace = () => prisma.workspace.findUniqueOrThrow({ where: { id: workspaceId } });
  const checkout = (payload: Record<string, unknown>) =>
    app.inject({ method: 'POST', url: '/api/v1/billing/checkout', headers: owner, payload });

  beforeAll(async () => {
    for (const [key, value] of Object.entries(CREEM_ENV)) { saved[key] = process.env[key]; process.env[key] = value; }
    setCreemFetch(fakeCreem);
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
      name: 'Yearly Owner', email: 'owner@yearly.test', password: 'Password123', workspaceName: 'Yearly Studio', termsAccepted: true,
    } });
    owner = { authorization: `Bearer ${reg.json().data.token}` };
    workspaceId = reg.json().data.workspace.id;
  });

  afterAll(async () => {
    setCreemFetch(null);
    for (const [key, value] of Object.entries(saved)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
    await app?.close();
    await prisma?.$disconnect();
    rmSync(DB_PATH, { force: true });
  });

  it('tells the billing page which tiers are yearly and what this period produced', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/billing/subscription', headers: owner });
    expect(res.statusCode).toBe(200);
    expect(res.json().data).toMatchObject({
      yearlyAvailable: { STARTER: false, PRO: true, ENTERPRISE: false },
      currentInterval: null,
      periodUsage: { clipsMade: 0, clipsPosted: 0, views: null },
    });
  });

  it('refuses an unknown interval and a yearly tier without a yearly product', async () => {
    expect((await checkout({ planTier: 'PRO', interval: 'week' })).statusCode).toBe(400);
    calls.length = 0;
    const starter = await checkout({ planTier: 'STARTER', interval: 'year' });
    expect(starter.statusCode).toBe(503);
    expect(starter.json().errorCode).toBe('BILLING_PRODUCT_NOT_CONFIGURED');
    // Answered before any customer or checkout was created.
    expect(calls).toEqual([]);
  });

  it('opens a yearly checkout with the yearly product', async () => {
    calls.length = 0;
    const res = await checkout({ planTier: 'PRO', interval: 'year' });
    expect(res.statusCode).toBe(200);
    const session = calls.find((call) => call.method === 'POST' && call.path === '/checkouts')!;
    expect(session.body).toMatchObject({ product_id: 'prod_pro_year',
      metadata: { workspaceId, planTier: 'PRO', interval: 'year' } });
  });

  it('activates Pro from a yearly payment and switches between yearly and monthly on the same subscription', async () => {
    const body = JSON.stringify({ id: 'evt_y1', eventType: 'subscription.paid', created_at: Date.now(), object: {
      id: 'sub_y1', object: 'subscription', status: 'active', product: 'prod_pro_year', customer: null, metadata: { workspaceId },
      updated_at: new Date().toISOString(), last_transaction: { id: 'tran_y1', amount: 99000, amount_paid: 99000, currency: 'USD' },
    } });
    const hook = await app.inject({ method: 'POST', url: '/api/v1/billing/webhook/creem', headers: {
      'content-type': 'application/json', 'creem-signature': signCreemWebhook(body, SECRET),
    }, payload: body });
    expect(hook.statusCode).toBe(200);
    expect(await workspace()).toMatchObject({ planTier: 'PRO', billingSubscriptionId: 'sub_y1' });

    const status = await app.inject({ method: 'GET', url: '/api/v1/billing/subscription', headers: owner });
    expect(status.json().data.currentInterval).toBe('year');

    expect((await checkout({ planTier: 'PRO', interval: 'year' })).statusCode).toBe(409);
    calls.length = 0;
    const toMonthly = await checkout({ planTier: 'PRO', interval: 'month' });
    expect(toMonthly.statusCode).toBe(200);
    expect(toMonthly.json().data.planChange).toBe(true);
    expect(calls.at(-1)).toMatchObject({ method: 'POST', path: '/subscriptions/sub_y1/upgrade', body: { product_id: 'prod_pro' } });

    // Starter has no yearly product: a yearly switch to it is refused, a monthly one goes through.
    expect((await checkout({ planTier: 'STARTER', interval: 'year' })).json().errorCode).toBe('BILLING_PRODUCT_NOT_CONFIGURED');
  });

  it('validates the cancel body and records the reason with the plan', async () => {
    const bad = await app.inject({ method: 'POST', url: '/api/v1/billing/cancel', headers: owner, payload: { reason: 'BORED' } });
    expect(bad.statusCode).toBe(400);
    const long = await app.inject({ method: 'POST', url: '/api/v1/billing/cancel', headers: owner, payload: { note: 'x'.repeat(501) } });
    expect(long.statusCode).toBe(400);
    expect(subscriptions.get('sub_y1')?.status).toBe('active');

    const res = await app.inject({ method: 'POST', url: '/api/v1/billing/cancel', headers: owner,
      payload: { reason: 'TOO_EXPENSIVE', note: '  Budget cut this quarter.  ' } });
    expect(res.statusCode).toBe(200);
    expect(res.json().data).toMatchObject({ cancelAtPeriodEnd: true, accessEndsAt: '2027-12-01T00:00:00.000Z' });
    const events = await prisma.conversionEvent.findMany({ where: { workspaceId, eventName: 'SUBSCRIPTION_CANCEL_REQUESTED' } });
    expect(events).toHaveLength(1);
    expect(JSON.parse(events[0]!.metadataJson)).toEqual({ reason: 'TOO_EXPENSIVE', note: 'Budget cut this quarter.', planTier: 'PRO' });
  });

  it('still cancels without a body', async () => {
    const res = await app.inject({ method: 'POST', url: '/api/v1/billing/cancel', headers: owner });
    expect(res.statusCode).toBe(200);
    const events = await prisma.conversionEvent.findMany({ where: { workspaceId, eventName: 'SUBSCRIPTION_CANCEL_REQUESTED' }, orderBy: { createdAt: 'asc' } });
    expect(JSON.parse(events.at(-1)!.metadataJson)).toEqual({ reason: null, note: null, planTier: 'PRO' });
  });
});
