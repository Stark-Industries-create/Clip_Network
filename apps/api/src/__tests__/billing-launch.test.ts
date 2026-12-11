import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdirSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { prismaClientFor } from '../db.js';
import { buildServer } from '../server.js';
import { applyBillingStanding, ensureCurrentBillingPeriod, PAST_DUE_GRACE_MS } from '../billing-period.js';
import { sendTransactionalEmail } from '../integrations/email.js';
import { setDodoFetch, signDodoWebhook, verifyDodoWebhook } from '../integrations/dodo.js';

/**
 * Billing through Dodo Payments. The Dodo API is a fake that records each call; webhooks are real Dodo-shaped
 * events signed with the webhook secret (Standard Webhooks), so signature checking runs for real.
 */
const DB_PATH = join(process.cwd(), 'data', 'test-billing-launch.db');
const DB_URL = `file:${DB_PATH.replace(/\\/g, '/')}`;
const SECRET = `whsec_${Buffer.from('dodo-test-webhook-secret-0123456789').toString('base64')}`;
const DODO_ENV = {
  DODO_API_KEY: 'dodo_test_key0123456789.secret', DODO_WEBHOOK_SECRET: SECRET,
  DODO_PRODUCT_STARTER: 'pdt_starter', DODO_PRODUCT_PRO: 'pdt_pro', DODO_PRODUCT_ENTERPRISE: 'pdt_ent',
};

interface Call { method: string; path: string; body: Record<string, unknown> | null }
const calls: Call[] = [];
const subscriptions = new Map<string, { status: string; cancel_at_next_billing_date: boolean; next_billing_date: string }>();

/** The parts of the Dodo API the app uses, answering like Dodo does. */
const fakeDodo = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = new URL(String(input));
  expect(url.origin).toBe('https://test.dodopayments.com');
  const method = init?.method ?? 'GET';
  const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : null;
  calls.push({ method, path: url.pathname + url.search, body });
  const ok = (data: unknown) => new Response(JSON.stringify(data), { status: 200 });
  if (method === 'GET' && url.pathname === '/customers') return ok({ items: [] });
  if (method === 'POST' && url.pathname === '/customers') return ok({ customer_id: 'cus_1', email: 'owner@billing.test' });
  if (method === 'POST' && url.pathname === '/checkouts') {
    return ok({ session_id: 'cks_1', checkout_url: 'https://test.checkout.dodopayments.com/session/cks_1' });
  }
  const sub = /^\/subscriptions\/(sub_\w+)(\/change-plan)?$/.exec(url.pathname);
  if (sub) {
    const current = subscriptions.get(sub[1]!) ?? { status: 'active', cancel_at_next_billing_date: false, next_billing_date: '2026-12-31T00:00:00.000Z' };
    if (method === 'PATCH' && body?.['cancel_at_next_billing_date'] === true) current.cancel_at_next_billing_date = true;
    if (method === 'PATCH' && body?.['status'] === 'cancelled') current.status = 'cancelled';
    subscriptions.set(sub[1]!, current);
    return ok({ subscription_id: sub[1], ...current });
  }
  const paid = /^\/payments\/(pay_\w+)$/.exec(url.pathname);
  if (method === 'GET' && paid) return ok({ payment_id: paid[1], subscription_id: 'sub_refund', customer: { customer_id: 'cus_1' } });
  if (method === 'POST' && /^\/customers\/cus_\w+\/customer-portal\/session$/.test(url.pathname)) {
    return ok({ link: 'https://test.customer.dodopayments.com/portal/cus_1' });
  }
  return new Response(JSON.stringify({ code: 'NOT_FOUND', message: 'Unknown fake route' }), { status: 404 });
}) as typeof fetch;

describe('Dodo Payments billing', () => {
  let prisma: PrismaClient;
  let app: ReturnType<typeof buildServer>;
  let owner: Record<string, string>;
  let userId: string;
  let workspaceId: string;
  const saved: Record<string, string | undefined> = {};

  /** Delivers a signed Dodo event to the webhook. */
  async function dodoEvent(eventId: string, type: string, data: Record<string, unknown>, headers?: Record<string, string>, at = new Date()) {
    const body = JSON.stringify({ business_id: 'bus_1', type, timestamp: at.toISOString(), data });
    const signed = signDodoWebhook(body, SECRET, eventId);
    return app.inject({ method: 'POST', url: '/api/v1/billing/webhook/dodo', headers: {
      'content-type': 'application/json', 'webhook-id': signed.id, 'webhook-timestamp': signed.timestamp, 'webhook-signature': signed.signature,
      ...headers,
    }, payload: body });
  }
  async function delivered(eventId: string, type: string, data: Record<string, unknown>, at?: Date) {
    const res = await dodoEvent(eventId, type, data, undefined, at);
    expect(res.statusCode).toBe(200);
    return res.json().data as Record<string, unknown>;
  }
  const workspace = () => prisma.workspace.findUniqueOrThrow({ where: { id: workspaceId } });
  const subscriptionData = (id: string, product: string, status = 'active') => ({
    payload_type: 'Subscription', subscription_id: id, status, product_id: product, customer: { customer_id: 'cus_1' },
    metadata: { workspaceId, planTier: 'PRO' },
  });
  const payment = (id: string, subscriptionId: string | null, total = 9900, status = 'succeeded') => ({
    payload_type: 'Payment', payment_id: id, status, customer: { customer_id: 'cus_1' }, subscription_id: subscriptionId, currency: 'USD',
    metadata: { workspaceId, planTier: 'PRO' }, product_cart: [{ product_id: 'pdt_pro', quantity: 1 }], total_amount: total, billing: { country: 'DE' },
  });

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
      name: 'Billing Owner', email: 'owner@billing.test', password: 'Password123', workspaceName: 'Billing Studio', termsAccepted: true,
    } });
    owner = { authorization: `Bearer ${reg.json().data.token}` };
    userId = reg.json().data.user.id;
    workspaceId = reg.json().data.workspace.id;
  });

  afterAll(async () => {
    setDodoFetch(null);
    for (const [key, value] of Object.entries(saved)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
    await app?.close();
    await prisma?.$disconnect();
    rmSync(DB_PATH, { force: true });
  });

  it('opens a Dodo checkout for the workspace, even before the owner has verified their email', async () => {
    expect((await prisma.user.findUniqueOrThrow({ where: { id: userId } })).emailVerifiedAt).toBeNull();
    const res = await app.inject({ method: 'POST', url: '/api/v1/billing/checkout', headers: owner, payload: { planTier: 'PRO' } });
    expect(res.statusCode).toBe(200);
    expect(res.json().data).toMatchObject({ billingMode: 'DODO', checkoutUrl: 'https://test.checkout.dodopayments.com/session/cks_1' });
    const session = calls.find((call) => call.method === 'POST' && call.path === '/checkouts')!;
    expect(session.body).toMatchObject({ customer: { customer_id: 'cus_1' }, product_cart: [{ product_id: 'pdt_pro', quantity: 1 }],
      metadata: { workspaceId, planTier: 'PRO' } });
    expect(String(session.body?.['return_url'])).toMatch(/\/settings\/billing\?paid=1$/);
    expect((await workspace()).billingCustomerId).toBe('cus_1');
    // Nothing is paid yet: the plan only changes when Dodo confirms.
    expect((await workspace()).planTier).toBe('FREE');
  });

  it('refuses webhooks with a wrong, missing or stale signature', async () => {
    const data = payment('pay_forged', 'sub_1');
    expect((await dodoEvent('msg_forged', 'payment.succeeded', data, { 'webhook-signature': 'v1,AAAA' })).statusCode).toBe(401);
    expect((await dodoEvent('msg_forged2', 'payment.succeeded', data, { 'webhook-id': 'msg_other' })).statusCode).toBe(401);
    const body = JSON.stringify({ type: 'payment.succeeded', timestamp: new Date().toISOString(), data });
    expect(() => verifyDodoWebhook(body, {}, Date.now(), SECRET)).toThrow(/Missing/);
    expect(() => verifyDodoWebhook(body, signDodoWebhook(body, SECRET, 'msg_x', Math.floor(Date.now() / 1000) - 3600), Date.now(), SECRET)).toThrow(/Stale/);
    expect(() => verifyDodoWebhook(body, signDodoWebhook(body, `whsec_${Buffer.from('another').toString('base64')}`, 'msg_x'), Date.now(), SECRET)).toThrow(/Bad/);
    expect(verifyDodoWebhook(body, signDodoWebhook(body, SECRET, 'msg_x'), Date.now(), SECRET)?.event_id).toBe('msg_x');
    expect(await prisma.subscriptionInvoice.count()).toBe(0);
  });

  it('activates the plan from the first payment, records it once, and ignores the late subscription.active', async () => {
    await delivered('msg_pay_1', 'payment.succeeded', payment('pay_1', 'sub_1'));
    expect(await workspace()).toMatchObject({ planTier: 'PRO', monthlyClipLimit: 500, subscriptionStatus: 'ACTIVE',
      billingSubscriptionId: 'sub_1', billingProviderMode: 'DODO' });
    expect((await delivered('msg_pay_1', 'payment.succeeded', payment('pay_1', 'sub_1'))).deduplicated).toBe(true);
    await delivered('msg_sub_active_1', 'subscription.active', subscriptionData('sub_1', 'pdt_pro'));
    const invoices = await prisma.subscriptionInvoice.findMany({ where: { workspaceId } });
    expect(invoices).toHaveLength(1);
    expect(invoices[0]).toMatchObject({ status: 'PAID', amountCents: 9900, currency: 'USD', providerMode: 'DODO', country: 'DE' });
  });

  it('resumes recordings a plan limit held back as soon as Dodo confirms the plan', async () => {
    const creator = await prisma.creatorAccount.create({ data: {
      workspaceId, handle: 'held', displayName: 'Held', platform: 'TWITCH', channelUrl: 'https://www.twitch.tv/held', watchNewRecordings: false,
    } });
    const held = await prisma.channelVideo.create({ data: {
      workspaceId, creatorId: creator.id, externalVideoId: 'v-held', title: 'Held replay', videoUrl: 'https://www.twitch.tv/videos/1',
      durationSec: 3600, detectionStatus: 'SKIPPED', detectionSource: 'PASTED_REPLAY', planHold: 'CLIP_QUOTA',
      automationError: 'The monthly clip limit is used up.',
    } });
    await delivered('msg_sub_renewed_resume', 'subscription.renewed', subscriptionData('sub_1', 'pdt_pro'));
    expect(await prisma.channelVideo.findUniqueOrThrow({ where: { id: held.id } }))
      .toMatchObject({ detectionStatus: 'DETECTED', planHold: null, automationError: null });
    await prisma.channelVideo.delete({ where: { id: held.id } });
    await prisma.creatorAccount.delete({ where: { id: creator.id } });
  });

  it('ignores a declined card inside the checkout (no subscription yet) and a subscription that never started', async () => {
    const result = await delivered('msg_declined', 'payment.failed', payment('pay_declined', null, 9900, 'failed'));
    expect(result.ignored).toMatch(/checkout/);
    expect((await delivered('msg_sub_failed', 'subscription.failed', subscriptionData('sub_never', 'pdt_pro', 'failed'))).ignored).toMatch(/never/);
    expect(await workspace()).toMatchObject({ subscriptionStatus: 'ACTIVE', billingSubscriptionId: 'sub_1' });
  });

  it('holds a workspace to Free limits only after 7 days past due, and restores it on payment', async () => {
    await delivered('msg_failed_1', 'payment.failed', payment('pay_renewal_1', 'sub_1', 9900, 'failed'));
    let effective = await ensureCurrentBillingPeriod(prisma, workspaceId);
    expect(effective).toMatchObject({ subscriptionStatus: 'PAST_DUE', planTier: 'PRO', monthlyClipLimit: 500 });

    await prisma.subscriptionInvoice.updateMany({ where: { externalEventId: 'msg_pay_1' }, data: { createdAt: new Date(Date.now() - PAST_DUE_GRACE_MS - 3_600_000) } });
    await prisma.subscriptionInvoice.updateMany({ where: { externalEventId: 'msg_failed_1' }, data: { createdAt: new Date(Date.now() - PAST_DUE_GRACE_MS - 60_000) } });
    effective = await ensureCurrentBillingPeriod(prisma, workspaceId);
    expect(effective).toMatchObject({ planTier: 'FREE', monthlyClipLimit: 10 });
    expect((await workspace()).planTier).toBe('PRO');

    await delivered('msg_pay_2', 'payment.succeeded', payment('pay_renewal_2', 'sub_1'));
    effective = await ensureCurrentBillingPeriod(prisma, workspaceId);
    expect(effective).toMatchObject({ subscriptionStatus: 'ACTIVE', planTier: 'PRO', monthlyClipLimit: 500 });
  });

  it('marks the subscription past due when Dodo puts it on hold', async () => {
    await delivered('msg_on_hold', 'subscription.on_hold', subscriptionData('sub_1', 'pdt_pro', 'on_hold'));
    expect((await workspace()).subscriptionStatus).toBe('PAST_DUE');
    await delivered('msg_reactivated', 'subscription.active', subscriptionData('sub_1', 'pdt_pro'));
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
    expect(calls).toEqual([expect.objectContaining({ method: 'POST', path: '/subscriptions/sub_1/change-plan',
      body: { product_id: 'pdt_starter', quantity: 1, proration_billing_mode: 'prorated_immediately' } })]);
    expect((await workspace()).planTier).toBe('PRO');

    // A late event (an hour old) about another subscription changes nothing; Dodo's confirmation moves the plan.
    await delivered('msg_sub_old', 'subscription.updated', subscriptionData('sub_old', 'pdt_ent'), new Date(Date.now() - 3_600_000));
    expect((await workspace()).planTier).toBe('PRO');
    await delivered('msg_plan_changed_1', 'subscription.plan_changed', subscriptionData('sub_1', 'pdt_starter'));
    expect(await workspace()).toMatchObject({ planTier: 'STARTER', monthlyClipLimit: 100, subscriptionStatus: 'ACTIVE' });
  });

  it('opens the Dodo customer portal', async () => {
    const res = await app.inject({ method: 'POST', url: '/api/v1/billing/portal', headers: owner });
    expect(res.statusCode).toBe(200);
    expect(res.json().data.portalUrl).toBe('https://test.customer.dodopayments.com/portal/cus_1');
    expect(calls.at(-1)?.path).toMatch(/^\/customers\/cus_1\/customer-portal\/session\?return_url=/);
  });

  it('cancels at the end of the paid period and downgrades on subscription.cancelled', async () => {
    const cancel = await app.inject({ method: 'POST', url: '/api/v1/billing/cancel', headers: owner });
    expect(cancel.statusCode).toBe(200);
    expect(calls.at(-1)).toMatchObject({ method: 'PATCH', path: '/subscriptions/sub_1', body: { cancel_at_next_billing_date: true } });
    expect(cancel.json().data).toMatchObject({ planTier: 'STARTER', cancelAtPeriodEnd: true, accessEndsAt: '2026-12-31T00:00:00.000Z' });
    expect(await workspace()).toMatchObject({ planTier: 'STARTER', subscriptionStatus: 'ACTIVE', billingSubscriptionId: 'sub_1' });

    // The scheduled cancellation itself (status still active) keeps the plan.
    await delivered('msg_cancel_scheduled', 'subscription.updated', { ...subscriptionData('sub_1', 'pdt_starter'), cancel_at_next_billing_date: true });
    expect((await workspace()).planTier).toBe('STARTER');

    await delivered('msg_cancelled_1', 'subscription.cancelled', subscriptionData('sub_1', 'pdt_starter', 'cancelled'));
    expect(await workspace()).toMatchObject({ planTier: 'FREE', monthlyClipLimit: 10, subscriptionStatus: 'CANCELLED', billingSubscriptionId: null });
    // A redelivered cancellation is harmless.
    expect((await delivered('msg_cancelled_1', 'subscription.cancelled', subscriptionData('sub_1', 'pdt_starter', 'cancelled'))).deduplicated).toBe(true);
  });

  it('records a partial refund without touching the plan', async () => {
    await delivered('msg_pay_partial', 'payment.succeeded', payment('pay_partial', 'sub_partial'));
    const result = await delivered('msg_refund_partial', 'refund.succeeded', {
      payload_type: 'Refund', refund_id: 'ref_partial', payment_id: 'pay_partial', amount: 1500, currency: 'USD', is_partial: true,
      customer: { customer_id: 'cus_1' },
    });
    expect(result).toMatchObject({ refunded: true, downgraded: false });
    expect(await workspace()).toMatchObject({ planTier: 'PRO', billingSubscriptionId: 'sub_partial' });
    expect(await prisma.subscriptionInvoice.findUniqueOrThrow({ where: { externalEventId: 'msg_refund_partial' } }))
      .toMatchObject({ status: 'REFUNDED', amountCents: 1500 });
  });

  it('moves a fully refunded workspace to Free and cancels its Dodo subscription, once', async () => {
    await delivered('msg_pay_refund', 'payment.succeeded', payment('pay_refund', 'sub_refund'));
    expect(await workspace()).toMatchObject({ planTier: 'PRO', billingSubscriptionId: 'sub_refund' });
    // The refund names only the payment: the workspace is found through Dodo's payment record.
    const refund = { payload_type: 'Refund', refund_id: 'ref_1', payment_id: 'pay_refund', amount: 9900, currency: 'usd', is_partial: false };
    const result = await delivered('msg_refund_1', 'refund.succeeded', refund);
    expect(result).toMatchObject({ refunded: true, downgraded: true });
    expect(await workspace()).toMatchObject({ planTier: 'FREE', subscriptionStatus: 'CANCELLED', billingSubscriptionId: null });
    expect(subscriptions.get('sub_refund')?.status).toBe('cancelled');
    expect(await prisma.subscriptionInvoice.findUniqueOrThrow({ where: { externalEventId: 'msg_refund_1' } }))
      .toMatchObject({ status: 'REFUNDED', amountCents: 9900, currency: 'USD' });
    expect((await delivered('msg_refund_1', 'refund.succeeded', refund)).deduplicated).toBe(true);
    expect(await prisma.subscriptionInvoice.count({ where: { status: 'REFUNDED', externalEventId: 'msg_refund_1' } })).toBe(1);
  });

  it('treats a lost dispute like a full refund', async () => {
    await delivered('msg_pay_dispute', 'payment.succeeded', payment('pay_dispute', 'sub_dispute'));
    const result = await delivered('msg_dispute_lost', 'dispute.lost', {
      payload_type: 'Dispute', dispute_id: 'dsp_1', payment_id: 'pay_dispute', amount: 9900, currency: 'USD', customer: { customer_id: 'cus_1' },
    });
    expect(result).toMatchObject({ refunded: true, downgraded: true });
    expect(await workspace()).toMatchObject({ planTier: 'FREE', billingSubscriptionId: null });
    expect(subscriptions.get('sub_dispute')?.status).toBe('cancelled');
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
