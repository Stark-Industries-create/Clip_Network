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
  dodoProductInterval, dodoYearlyAvailability, resolvePlanTierFromDodoProduct, setDodoFetch, signDodoWebhook,
} from '../integrations/dodo.js';

/**
 * Yearly billing and the cancel dialog's reason. Only Pro has a yearly product here, so Starter and Enterprise
 * stay monthly. The Dodo API is a fake that records each call and remembers which product a subscription bills.
 */
const DB_PATH = join(process.cwd(), 'data', 'test-billing-yearly-cancel.db');
const DB_URL = `file:${DB_PATH.replace(/\\/g, '/')}`;
const SECRET = `whsec_${Buffer.from('dodo-yearly-test-secret-0123456789').toString('base64')}`;
const DODO_ENV: Record<string, string> = {
  DODO_API_KEY: 'dodo_test_key0123456789.secret', DODO_WEBHOOK_SECRET: SECRET,
  DODO_PRODUCT_STARTER: 'pdt_starter', DODO_PRODUCT_PRO: 'pdt_pro', DODO_PRODUCT_ENTERPRISE: 'pdt_ent',
  DODO_PRODUCT_PRO_YEARLY: 'pdt_pro_year', DODO_PRODUCT_STARTER_YEARLY: '', DODO_PRODUCT_ENTERPRISE_YEARLY: '',
};

interface Call { method: string; path: string; body: Record<string, unknown> | null }
const calls: Call[] = [];
const subscriptions = new Map<string, { status: string; product_id: string; cancel_at_next_billing_date: boolean; next_billing_date: string }>();

const fakeDodo = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = new URL(String(input));
  const method = init?.method ?? 'GET';
  const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : null;
  calls.push({ method, path: url.pathname + url.search, body });
  const ok = (data: unknown) => new Response(JSON.stringify(data), { status: 200 });
  if (method === 'GET' && url.pathname === '/customers') return ok({ items: [] });
  if (method === 'POST' && url.pathname === '/customers') return ok({ customer_id: 'cus_y', email: 'owner@yearly.test' });
  if (method === 'POST' && url.pathname === '/checkouts') {
    return ok({ session_id: 'cks_y', checkout_url: 'https://test.checkout.dodopayments.com/session/cks_y' });
  }
  const sub = /^\/subscriptions\/(sub_\w+)(\/change-plan)?$/.exec(url.pathname);
  if (sub) {
    const current = subscriptions.get(sub[1]!) ?? {
      status: 'active', product_id: 'pdt_pro_year', cancel_at_next_billing_date: false, next_billing_date: '2027-12-01T00:00:00.000Z',
    };
    if (method === 'PATCH' && body?.['cancel_at_next_billing_date'] === true) current.cancel_at_next_billing_date = true;
    subscriptions.set(sub[1]!, current);
    return ok({ subscription_id: sub[1], ...current });
  }
  return new Response(JSON.stringify({ code: 'NOT_FOUND', message: 'Unknown fake route' }), { status: 404 });
}) as typeof fetch;

describe('yearly product IDs', () => {
  const saved: Record<string, string | undefined> = {};
  beforeAll(() => { for (const [k, v] of Object.entries(DODO_ENV)) { saved[k] = process.env[k]; process.env[k] = v; } });
  afterAll(() => { for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } });

  it('maps monthly and yearly products back to their tier and interval', () => {
    expect(resolvePlanTierFromDodoProduct('pdt_pro_year')).toBe('PRO');
    expect(resolvePlanTierFromDodoProduct('pdt_pro')).toBe('PRO');
    expect(resolvePlanTierFromDodoProduct('pdt_unknown')).toBeNull();
    expect(dodoProductInterval('pdt_pro_year')).toBe('year');
    expect(dodoProductInterval('pdt_starter')).toBe('month');
    expect(dodoProductInterval('pdt_unknown')).toBeNull();
    expect(dodoYearlyAvailability()).toEqual({ STARTER: false, PRO: true, ENTERPRISE: false });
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
    for (const [key, value] of Object.entries(DODO_ENV)) { saved[key] = process.env[key]; process.env[key] = value; }
    setDodoFetch(fakeDodo);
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
    setDodoFetch(null);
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
    expect(session.body).toMatchObject({ product_cart: [{ product_id: 'pdt_pro_year', quantity: 1 }],
      metadata: { workspaceId, planTier: 'PRO', interval: 'year' } });
  });

  it('activates Pro from a yearly payment and switches between yearly and monthly on the same subscription', async () => {
    const body = JSON.stringify({ business_id: 'bus_1', type: 'payment.succeeded', timestamp: new Date().toISOString(), data: {
      payload_type: 'Payment', payment_id: 'pay_y1', status: 'succeeded', customer: { customer_id: 'cus_y' }, subscription_id: 'sub_y1',
      currency: 'USD', metadata: { workspaceId }, product_cart: [{ product_id: 'pdt_pro_year', quantity: 1 }], total_amount: 99000,
    } });
    const signed = signDodoWebhook(body, SECRET, 'msg_pay_y1');
    const hook = await app.inject({ method: 'POST', url: '/api/v1/billing/webhook/dodo', headers: {
      'content-type': 'application/json', 'webhook-id': signed.id, 'webhook-timestamp': signed.timestamp, 'webhook-signature': signed.signature,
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
    expect(calls.at(-1)).toMatchObject({ method: 'POST', path: '/subscriptions/sub_y1/change-plan', body: { product_id: 'pdt_pro' } });

    // Starter has no yearly product: a yearly switch to it is refused, a monthly one goes through.
    expect((await checkout({ planTier: 'STARTER', interval: 'year' })).json().errorCode).toBe('BILLING_PRODUCT_NOT_CONFIGURED');
  });

  it('validates the cancel body and records the reason with the plan', async () => {
    const bad = await app.inject({ method: 'POST', url: '/api/v1/billing/cancel', headers: owner, payload: { reason: 'BORED' } });
    expect(bad.statusCode).toBe(400);
    const long = await app.inject({ method: 'POST', url: '/api/v1/billing/cancel', headers: owner, payload: { note: 'x'.repeat(501) } });
    expect(long.statusCode).toBe(400);
    expect(subscriptions.get('sub_y1')?.cancel_at_next_billing_date).toBe(false);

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
