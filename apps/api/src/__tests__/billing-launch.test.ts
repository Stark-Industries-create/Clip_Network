import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdirSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { prismaClientFor } from '../db.js';
import { buildServer } from '../server.js';
import { applyBillingStanding, ensureCurrentBillingPeriod, PAST_DUE_GRACE_MS } from '../billing-period.js';
import { sendTransactionalEmail } from '../integrations/email.js';
import {
  createCreemWebhook, ensureCreemPlanProducts, resolvePlanTierFromCreemProduct, setCreemFetch, signCreemWebhook, verifyCreemWebhook,
} from '../integrations/creem.js';

/**
 * Billing through Creem. The Creem API is a fake that records each call; webhooks are real Creem-shaped
 * events signed with the webhook secret, so signature checking runs for real.
 */
const DB_PATH = join(process.cwd(), 'data', 'test-billing-launch.db');
const DB_URL = `file:${DB_PATH.replace(/\\/g, '/')}`;
const SECRET = 'whsec_creem-test-webhook-secret-0123456789';
const CREEM_ENV: Record<string, string> = {
  CREEM_API_KEY: 'creem_test_key0123456789', CREEM_WEBHOOK_SECRET: SECRET,
  CREEM_PRODUCT_STARTER: 'prod_starter', CREEM_PRODUCT_PRO: 'prod_pro', CREEM_PRODUCT_ENTERPRISE: 'prod_ent',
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
  if (method === 'POST' && path === '/customers') return ok({ id: 'cust_1', email: 'owner@billing.test' });
  if (method === 'POST' && path === '/checkouts') return ok({ id: 'ch_1', checkout_url: 'https://creem.io/test/checkout/ch_1' });
  if (method === 'POST' && path === '/customers/billing') return ok({ customer_portal_link: 'https://creem.io/test/my-orders/login/x' });
  const action = /^\/subscriptions\/(sub_\w+)\/(upgrade|cancel|resume)$/.exec(path);
  const id = action?.[1] ?? (method === 'GET' && path === '/subscriptions' ? url.searchParams.get('subscription_id') : null);
  if (id) {
    const current = subscriptions.get(id) ?? { status: 'active', product: 'prod_pro', current_period_end_date: '2026-12-31T00:00:00.000Z' };
    if (action?.[2] === 'upgrade') current.product = String(body?.['product_id']);
    if (action?.[2] === 'resume') current.status = 'active';
    if (action?.[2] === 'cancel') current.status = body?.['mode'] === 'immediate' ? 'canceled' : 'scheduled_cancel';
    subscriptions.set(id, current);
    return ok({ id, ...current, items: [{ product_id: current.product }] });
  }
  return new Response(JSON.stringify({ status: 404, error: 'Not Found', message: ['Unknown fake route'] }), { status: 404 });
}) as typeof fetch;

describe('Creem billing', () => {
  let prisma: PrismaClient;
  let app: ReturnType<typeof buildServer>;
  let owner: Record<string, string>;
  let userId: string;
  let workspaceId: string;
  const saved: Record<string, string | undefined> = {};

  /** Delivers a signed Creem event to the webhook. */
  async function creemEvent(eventId: string, eventType: string, object: Record<string, unknown>, signature?: string, at = new Date()) {
    const body = JSON.stringify({ id: eventId, eventType, created_at: at.getTime(), object });
    return app.inject({ method: 'POST', url: '/api/v1/billing/webhook/creem', headers: {
      'content-type': 'application/json', 'creem-signature': signature ?? signCreemWebhook(body, SECRET),
    }, payload: body });
  }
  async function delivered(eventId: string, eventType: string, object: Record<string, unknown>, at?: Date) {
    const res = await creemEvent(eventId, eventType, object, undefined, at);
    expect(res.statusCode).toBe(200);
    return res.json().data as Record<string, unknown>;
  }
  const workspace = () => prisma.workspace.findUniqueOrThrow({ where: { id: workspaceId } });
  const PRICES: Record<string, number> = { prod_starter: 2900, prod_pro: 9900, prod_ent: 29900 };
  const productObject = (id: string) => ({
    id, object: 'product', price: PRICES[id], currency: 'USD', billing_type: 'recurring', billing_period: 'every-month', status: 'active',
  });
  const PERIOD_END = '2026-12-31T00:00:00.000Z';
  /** A subscription as Creem sends it: `updated_at` is the time of this state. */
  const subscriptionData = (id: string, product: string, status = 'active', at = new Date()) => ({
    id, object: 'subscription', status, product: productObject(product), customer: { id: 'cust_1', object: 'customer', country: 'DE' },
    items: [{ object: 'subscription_item', product_id: product, units: 1 }], current_period_end_date: PERIOD_END,
    updated_at: at.toISOString(), metadata: { workspaceId, planTier: 'PRO' },
  });
  /** subscription.paid: the subscription with the transaction that was just paid. Its customer is null. */
  const paid = (transactionId: string, subscriptionId: string, amount = 9900) => ({
    ...subscriptionData(subscriptionId, 'prod_pro'), customer: null,
    last_transaction: { id: transactionId, object: 'transaction', amount, amount_paid: amount, currency: 'USD', tax_country: 'DE', status: 'paid' },
  });
  const refundData = (id: string, transactionId: string, subscriptionId: string, amount: number) => ({
    id, object: 'refund', status: 'succeeded', refund_amount: amount, refund_currency: 'USD', reason: 'requested_by_customer',
    transaction: { id: transactionId, object: 'transaction', amount: 9900, amount_paid: 9900, currency: 'USD', status: 'refunded' },
    subscription: { id: subscriptionId, object: 'subscription', product: 'prod_pro', customer: 'cust_1', status: 'active', metadata: { workspaceId } },
    customer: { id: 'cust_1', object: 'customer', country: 'DE' },
  });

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
      name: 'Billing Owner', email: 'owner@billing.test', password: 'Password123', workspaceName: 'Billing Studio', termsAccepted: true,
    } });
    owner = { authorization: `Bearer ${reg.json().data.token}` };
    userId = reg.json().data.user.id;
    workspaceId = reg.json().data.workspace.id;
  });

  afterAll(async () => {
    setCreemFetch(null);
    for (const [key, value] of Object.entries(saved)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
    await app?.close();
    await prisma?.$disconnect();
    rmSync(DB_PATH, { force: true });
  });

  it('opens a Creem checkout for the workspace, even before the owner has verified their email', async () => {
    expect((await prisma.user.findUniqueOrThrow({ where: { id: userId } })).emailVerifiedAt).toBeNull();
    const res = await app.inject({ method: 'POST', url: '/api/v1/billing/checkout', headers: owner, payload: { planTier: 'PRO' } });
    expect(res.statusCode).toBe(200);
    expect(res.json().data).toMatchObject({ billingMode: 'CREEM', checkoutUrl: 'https://creem.io/test/checkout/ch_1' });
    const session = calls.find((call) => call.method === 'POST' && call.path === '/checkouts')!;
    expect(session.body).toMatchObject({ customer: { id: 'cust_1' }, product_id: 'prod_pro', units: 1,
      metadata: { workspaceId, planTier: 'PRO' } });
    expect(String(session.body?.['success_url'])).toMatch(/\/settings\/billing\?paid=1$/);
    expect((await workspace()).billingCustomerId).toBe('cust_1');
    // Nothing is paid yet: the plan only changes when Creem confirms.
    expect((await workspace()).planTier).toBe('FREE');
  });

  it('refuses webhooks with a wrong or missing signature', async () => {
    const data = paid('tran_forged', 'sub_1');
    expect((await creemEvent('evt_forged', 'subscription.paid', data, 'ab'.repeat(32))).statusCode).toBe(401);
    expect((await creemEvent('evt_forged2', 'subscription.paid', data, 'short')).statusCode).toBe(401);
    const body = JSON.stringify({ id: 'evt_x', eventType: 'subscription.paid', created_at: Date.now(), object: data });
    expect(() => verifyCreemWebhook(body, undefined, SECRET)).toThrow(/Missing/);
    expect(() => verifyCreemWebhook(body, signCreemWebhook(body, 'whsec_another'), SECRET)).toThrow(/Bad/);
    expect(verifyCreemWebhook(body, signCreemWebhook(body, SECRET), SECRET)?.id).toBe('evt_x');
    expect(verifyCreemWebhook(body, signCreemWebhook(body, SECRET), '')).toBeNull();
    expect(await prisma.subscriptionInvoice.count()).toBe(0);
  });

  it('activates the plan from the first payment, records it once, and ignores the late subscription.active', async () => {
    await delivered('evt_pay_1', 'subscription.paid', paid('tran_1', 'sub_1'));
    expect(await workspace()).toMatchObject({ planTier: 'PRO', monthlyClipLimit: 500, subscriptionStatus: 'ACTIVE',
      billingSubscriptionId: 'sub_1', billingProviderMode: 'CREEM' });
    expect((await delivered('evt_pay_1', 'subscription.paid', paid('tran_1', 'sub_1'))).deduplicated).toBe(true);
    // Resending an event by hand from Creem's dashboard gives it a new ID: still the same payment.
    expect((await delivered('evt_pay_1_resent', 'subscription.paid', paid('tran_1', 'sub_1'))).deduplicated).toBe(true);
    await delivered('evt_active_1', 'subscription.active', subscriptionData('sub_1', 'prod_pro'));
    const invoices = await prisma.subscriptionInvoice.findMany({ where: { workspaceId } });
    expect(invoices).toHaveLength(1);
    expect(invoices[0]).toMatchObject({ status: 'PAID', amountCents: 9900, currency: 'USD', providerMode: 'CREEM', country: 'DE' });
  });

  it('resumes recordings a plan limit held back as soon as Creem confirms the plan', async () => {
    const creator = await prisma.creatorAccount.create({ data: {
      workspaceId, handle: 'held', displayName: 'Held', platform: 'TWITCH', channelUrl: 'https://www.twitch.tv/held', watchNewRecordings: false,
    } });
    const held = await prisma.channelVideo.create({ data: {
      workspaceId, creatorId: creator.id, externalVideoId: 'v-held', title: 'Held replay', videoUrl: 'https://www.twitch.tv/videos/1',
      durationSec: 3600, detectionStatus: 'SKIPPED', detectionSource: 'PASTED_REPLAY', planHold: 'CLIP_QUOTA',
      automationError: 'The monthly clip limit is used up.',
    } });
    await delivered('evt_update_resume', 'subscription.update', subscriptionData('sub_1', 'prod_pro'));
    expect(await prisma.channelVideo.findUniqueOrThrow({ where: { id: held.id } }))
      .toMatchObject({ detectionStatus: 'DETECTED', planHold: null, automationError: null });
    await prisma.channelVideo.delete({ where: { id: held.id } });
    await prisma.creatorAccount.delete({ where: { id: creator.id } });
  });

  it('ignores events that change nothing for a workspace', async () => {
    expect((await delivered('evt_checkout', 'checkout.completed', { id: 'ch_1', object: 'checkout', status: 'completed' })).ignored).toBe('checkout.completed');
    expect((await delivered('evt_expired', 'subscription.expired', subscriptionData('sub_1', 'prod_pro'))).ignored).toBe('subscription.expired');
    const stranger = { ...subscriptionData('sub_x', 'prod_pro'), metadata: {}, customer: { id: 'cust_unknown' } };
    expect((await delivered('evt_stranger', 'subscription.active', stranger)).ignored).toBe('no workspace');
    expect(await workspace()).toMatchObject({ subscriptionStatus: 'ACTIVE', billingSubscriptionId: 'sub_1' });
  });

  it('holds a workspace to Free limits only after 7 days past due, and restores it on payment', async () => {
    await delivered('evt_past_due_1', 'subscription.past_due', subscriptionData('sub_1', 'prod_pro', 'past_due'));
    // Creem gives up on the same period: one failed payment, not two.
    await delivered('evt_unpaid_1', 'subscription.unpaid', subscriptionData('sub_1', 'prod_pro', 'unpaid'));
    const failed = await prisma.subscriptionInvoice.findMany({ where: { workspaceId, status: 'FAILED' } });
    expect(failed).toEqual([expect.objectContaining({ externalEventId: `unpaid:sub_1:${PERIOD_END}`, amountCents: 9900 })]);
    let effective = await ensureCurrentBillingPeriod(prisma, workspaceId);
    expect(effective).toMatchObject({ subscriptionStatus: 'PAST_DUE', planTier: 'PRO', monthlyClipLimit: 500 });

    await prisma.subscriptionInvoice.updateMany({ where: { externalEventId: 'paid:tran_1' }, data: { createdAt: new Date(Date.now() - PAST_DUE_GRACE_MS - 3_600_000) } });
    await prisma.subscriptionInvoice.updateMany({ where: { externalEventId: `unpaid:sub_1:${PERIOD_END}` }, data: { createdAt: new Date(Date.now() - PAST_DUE_GRACE_MS - 60_000) } });
    effective = await ensureCurrentBillingPeriod(prisma, workspaceId);
    expect(effective).toMatchObject({ planTier: 'FREE', monthlyClipLimit: 10 });
    expect((await workspace()).planTier).toBe('PRO');

    await delivered('evt_pay_2', 'subscription.paid', paid('tran_2', 'sub_1'));
    effective = await ensureCurrentBillingPeriod(prisma, workspaceId);
    expect(effective).toMatchObject({ subscriptionStatus: 'ACTIVE', planTier: 'PRO', monthlyClipLimit: 500 });
  });

  it('marks a paused subscription past due and restores it when it is resumed', async () => {
    await delivered('evt_paused', 'subscription.paused', subscriptionData('sub_1', 'prod_pro', 'paused'));
    expect((await workspace()).subscriptionStatus).toBe('PAST_DUE');
    expect(await prisma.subscriptionInvoice.findUniqueOrThrow({ where: { externalEventId: `paused:sub_1:${PERIOD_END}` } }))
      .toMatchObject({ status: 'FAILED', amountCents: 0 });
    await delivered('evt_resumed', 'subscription.active', subscriptionData('sub_1', 'prod_pro'));
    expect((await workspace()).subscriptionStatus).toBe('ACTIVE');
  });

  it('applies billing standing without a failure date as paid, and cancelled as Free', () => {
    const paid = { planTier: 'PRO', subscriptionStatus: 'PAST_DUE', monthlyClipLimit: 500 };
    expect(applyBillingStanding(paid, null)).toMatchObject({ planTier: 'PRO', monthlyClipLimit: 500 });
    expect(applyBillingStanding({ ...paid, subscriptionStatus: 'CANCELLED' }, null)).toMatchObject({ planTier: 'FREE', monthlyClipLimit: 10 });
  });

  it('changes plan on the existing subscription instead of a second checkout', async () => {
    calls.length = 0;
    const same = await app.inject({ method: 'POST', url: '/api/v1/billing/checkout', headers: owner, payload: { planTier: 'PRO' } });
    expect(same.statusCode).toBe(409);
    const res = await app.inject({ method: 'POST', url: '/api/v1/billing/checkout', headers: owner, payload: { planTier: 'STARTER' } });
    expect(res.statusCode).toBe(200);
    expect(res.json().data.planChange).toBe(true);
    expect(calls.map((call) => `${call.method} ${call.path}`)).toEqual(['GET /subscriptions?subscription_id=sub_1', 'POST /subscriptions/sub_1/upgrade']);
    expect(calls[1]!.body).toEqual({ product_id: 'prod_starter', update_behavior: 'proration-charge-immediately' });
    expect((await workspace()).planTier).toBe('PRO');

    // A state an hour old changes nothing, even in an event resent just now; Creem's confirmation moves the plan.
    await delivered('evt_sub_old', 'subscription.update', subscriptionData('sub_old', 'prod_ent', 'active', new Date(Date.now() - 3_600_000)));
    expect((await workspace()).planTier).toBe('PRO');
    // The checkout's metadata still says Pro: the product decides.
    await delivered('evt_update_1', 'subscription.update', subscriptionData('sub_1', 'prod_starter'));
    expect(await workspace()).toMatchObject({ planTier: 'STARTER', monthlyClipLimit: 100, subscriptionStatus: 'ACTIVE' });

    // The refund that settles a smaller plan only records the money, however large it is.
    expect(await delivered('evt_refund_change', 'refund.created', refundData('ref_change', 'tran_2', 'sub_1', 9900)))
      .toMatchObject({ refunded: true, downgraded: false });
    expect(await workspace()).toMatchObject({ planTier: 'STARTER', billingSubscriptionId: 'sub_1' });
    await prisma.auditLog.deleteMany({ where: { workspaceId, action: 'BILLING_PLAN_CHANGE_REQUESTED' } });
  });

  it('opens the Creem customer portal', async () => {
    const res = await app.inject({ method: 'POST', url: '/api/v1/billing/portal', headers: owner });
    expect(res.statusCode).toBe(200);
    expect(res.json().data.portalUrl).toBe('https://creem.io/test/my-orders/login/x');
    expect(calls.at(-1)).toMatchObject({ path: '/customers/billing', body: { customer_id: 'cust_1' } });
  });

  it('cancels at the end of the paid period and downgrades on subscription.canceled', async () => {
    const cancel = await app.inject({ method: 'POST', url: '/api/v1/billing/cancel', headers: owner });
    expect(cancel.statusCode).toBe(200);
    expect(calls.at(-1)).toMatchObject({ method: 'POST', path: '/subscriptions/sub_1/cancel', body: { mode: 'scheduled', onExecute: 'cancel' } });
    expect(cancel.json().data).toMatchObject({ planTier: 'STARTER', cancelAtPeriodEnd: true, accessEndsAt: '2026-12-31T00:00:00.000Z' });
    expect(await workspace()).toMatchObject({ planTier: 'STARTER', subscriptionStatus: 'ACTIVE', billingSubscriptionId: 'sub_1' });

    // The scheduled cancellation itself keeps the plan.
    await delivered('evt_cancel_scheduled', 'subscription.scheduled_cancel', subscriptionData('sub_1', 'prod_starter', 'scheduled_cancel'));
    expect((await workspace()).planTier).toBe('STARTER');

    await delivered('evt_canceled_1', 'subscription.canceled', subscriptionData('sub_1', 'prod_starter', 'canceled'));
    expect(await workspace()).toMatchObject({ planTier: 'FREE', monthlyClipLimit: 10, subscriptionStatus: 'CANCELLED', billingSubscriptionId: null });
    // A redelivered cancellation is harmless.
    expect((await delivered('evt_canceled_1', 'subscription.canceled', subscriptionData('sub_1', 'prod_starter', 'canceled'))).deduplicated).toBe(true);
  });

  it('records a partial refund without touching the plan', async () => {
    await delivered('evt_pay_partial', 'subscription.paid', paid('tran_partial', 'sub_partial'));
    const result = await delivered('evt_refund_partial', 'refund.created', refundData('ref_partial', 'tran_partial', 'sub_partial', 1500));
    expect(result).toMatchObject({ refunded: true, downgraded: false });
    expect(await workspace()).toMatchObject({ planTier: 'PRO', billingSubscriptionId: 'sub_partial' });
    expect(await prisma.subscriptionInvoice.findUniqueOrThrow({ where: { externalEventId: 'refund:ref_partial' } }))
      .toMatchObject({ status: 'REFUNDED', amountCents: 1500 });
  });

  it('moves a fully refunded workspace to Free and cancels its Creem subscription, once', async () => {
    await delivered('evt_pay_refund', 'subscription.paid', paid('tran_refund', 'sub_refund'));
    expect(await workspace()).toMatchObject({ planTier: 'PRO', billingSubscriptionId: 'sub_refund' });
    const refund = refundData('ref_1', 'tran_refund', 'sub_refund', 9900);
    expect((await delivered('evt_refund_failed', 'refund.created', { ...refund, status: 'failed' })).ignored).toMatch(/did not go through/);
    const result = await delivered('evt_refund_1', 'refund.created', refund);
    expect(result).toMatchObject({ refunded: true, downgraded: true });
    expect(await workspace()).toMatchObject({ planTier: 'FREE', subscriptionStatus: 'CANCELLED', billingSubscriptionId: null });
    expect(calls.at(-1)).toMatchObject({ path: '/subscriptions/sub_refund/cancel', body: { mode: 'immediate' } });
    expect(subscriptions.get('sub_refund')?.status).toBe('canceled');
    expect(await prisma.subscriptionInvoice.findUniqueOrThrow({ where: { externalEventId: 'refund:ref_1' } }))
      .toMatchObject({ status: 'REFUNDED', amountCents: 9900, currency: 'USD' });
    expect((await delivered('evt_refund_1_resent', 'refund.created', refund)).deduplicated).toBe(true);
    expect(await prisma.subscriptionInvoice.count({ where: { externalEventId: 'refund:ref_1' } })).toBe(1);
  });

  it('treats a dispute like a full refund', async () => {
    await delivered('evt_pay_dispute', 'subscription.paid', paid('tran_dispute', 'sub_dispute'));
    const { refund_amount: amount, refund_currency: currency, ...rest } = refundData('disp_1', 'tran_dispute', 'sub_dispute', 9900);
    const result = await delivered('evt_dispute', 'dispute.created', { ...rest, object: 'dispute', amount, currency });
    expect(result).toMatchObject({ refunded: true, downgraded: true });
    expect(await workspace()).toMatchObject({ planTier: 'FREE', billingSubscriptionId: null });
    expect(subscriptions.get('sub_dispute')?.status).toBe('canceled');
  });

  it('keeps no link to a customer of an earlier payment provider', async () => {
    await prisma.workspace.update({ where: { id: workspaceId }, data: { billingCustomerId: 'ctm_old' } });
    const portal = await app.inject({ method: 'POST', url: '/api/v1/billing/portal', headers: owner });
    expect(portal.json().errorCode).toBe('BILLING_PORTAL_UNAVAILABLE');
    expect((await app.inject({ method: 'POST', url: '/api/v1/billing/checkout', headers: owner, payload: { planTier: 'PRO' } })).statusCode).toBe(200);
    expect((await workspace()).billingCustomerId).toBe('cust_1');
  });
});

describe('Creem products without configured IDs', () => {
  const saved: Record<string, string | undefined> = {};
  const names = ['CREEM_API_KEY', 'CREEM_PRODUCT_STARTER', 'CREEM_PRODUCT_PRO', 'CREEM_PRODUCT_ENTERPRISE'];
  beforeEach(() => { for (const name of names) { saved[name] = process.env[name]; delete process.env[name]; } });
  afterEach(() => {
    setCreemFetch(null);
    for (const name of names) { if (saved[name] === undefined) delete process.env[name]; else process.env[name] = saved[name]; }
  });
  const product = (id: string, price: number, extra: Record<string, unknown> = {}) => ({
    id, name: id, price, currency: 'USD', billing_type: 'recurring', billing_period: 'every-month', status: 'active', ...extra,
  });

  it('uses the store\'s own products at the plan prices, adds only what is missing, and reads live from the key', async () => {
    process.env['CREEM_API_KEY'] = 'creem_live0123456789';
    const created: Record<string, unknown>[] = [];
    const pages = [
      [product('prod_yearly', 2900, { billing_period: 'every-year' }), product('prod_once', 9900, { billing_type: 'onetime' }), product('prod_s', 2900)],
      [product('prod_eur', 29900, { currency: 'EUR' }), product('prod_p', 9900)],
    ];
    setCreemFetch((async (input: string, init?: RequestInit) => {
      const url = new URL(input);
      expect(url.origin).toBe('https://api.creem.io');
      if (init?.method === 'POST') {
        created.push(JSON.parse(String(init.body)));
        return new Response(JSON.stringify({ id: 'prod_new' }), { status: 200 });
      }
      return new Response(JSON.stringify({ items: pages[Number(url.searchParams.get('page_number')) - 1], pagination: { total_pages: 2 } }), { status: 200 });
    }) as typeof fetch);
    expect(await ensureCreemPlanProducts()).toEqual({ STARTER: 'prod_s', PRO: 'prod_p', ENTERPRISE: 'prod_new' });
    expect(created).toEqual([expect.objectContaining({ price: 29900, currency: 'USD', billing_type: 'recurring', billing_period: 'every-month', tax_category: 'saas' })]);
    expect(resolvePlanTierFromCreemProduct('prod_p')).toBe('PRO');
    // An event carries the whole product: its price names the plan even for an ID not seen before.
    expect(resolvePlanTierFromCreemProduct(product('prod_other', 29900))).toBe('ENTERPRISE');
    expect(resolvePlanTierFromCreemProduct(product('prod_other', 1234))).toBeNull();
  });

  it('replaces its own webhook for the address and returns the new signing secret', async () => {
    process.env['CREEM_API_KEY'] = 'creem_live0123456789';
    const seen: string[] = [];
    setCreemFetch((async (input: string, init?: RequestInit) => {
      const path = new URL(input).pathname;
      seen.push(`${init?.method} ${path}`);
      if (init?.method === 'POST') return new Response(JSON.stringify({ id: 'wh_new', secret: 'whsec_new_secret' }), { status: 200 });
      return new Response(JSON.stringify({ items: [
        { id: 'wh_old', url: 'https://app.example.test/api/v1/billing/webhook/creem', status: 'enabled' },
        { id: 'wh_other', url: 'https://other.example.test/hook', status: 'enabled' },
      ] }), { status: 200 });
    }) as typeof fetch);
    expect(await createCreemWebhook('https://app.example.test')).toMatchObject({ secret: 'whsec_new_secret' });
    expect(seen).toEqual(['GET /v1/webhooks', 'POST /v1/webhooks', 'PATCH /v1/webhooks/wh_old']);
  });
});

describe('Transactional email without a Resend key', () => {
  const env = { ...process.env };
  afterEach(() => { process.env = { ...env }; vi.restoreAllMocks(); });

  it('reports a failure in production instead of pretending the mail went out', async () => {
    delete process.env['RESEND_API_KEY'];
    process.env['NODE_ENV'] = 'production';
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const result = await sendTransactionalEmail({ to: 'someone@example.test', kind: 'VERIFY_EMAIL', actionUrl: 'https://app.example.test/v' });
    expect(result).toEqual({ delivered: false, mode: 'SANDBOX_LOG' });
    expect(error).toHaveBeenCalledWith(expect.stringMatching(/VERIFY_EMAIL.*no Resend API key/));
  });

  it('keeps the sandbox log behaviour in development', async () => {
    delete process.env['RESEND_API_KEY'];
    process.env['NODE_ENV'] = 'development';
    expect(await sendTransactionalEmail({ to: 'someone@example.test', kind: 'VERIFY_EMAIL' }))
      .toEqual({ delivered: true, mode: 'SANDBOX_LOG' });
  });

  it('passes on why Resend refused, without retrying', async () => {
    process.env['RESEND_API_KEY'] = 're_test_key_123';
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(
      JSON.stringify({ statusCode: 403, message: 'The example.test domain is not verified.' }), { status: 403 }));
    expect(await sendTransactionalEmail({ to: 'someone@example.test', kind: 'ACTIVITY', headline: 'Test' }))
      .toEqual({ delivered: false, mode: 'RESEND_LIVE', error: 'The example.test domain is not verified.' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
