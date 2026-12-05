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
import { setPaddleFetch, signPaddleWebhook, verifyPaddleWebhook } from '../integrations/paddle.js';

/**
 * Billing through Paddle. The Paddle API is a fake that records each call; webhooks are real Paddle-shaped events
 * signed with the webhook secret, so signature checking runs for real.
 */
const DB_PATH = join(process.cwd(), 'data', 'test-billing-launch.db');
const DB_URL = `file:${DB_PATH.replace(/\\/g, '/')}`;
const SECRET = 'pdl_ntfset_test_secret_0123456789';
const PADDLE_ENV = {
  PADDLE_API_KEY: 'pdl_sdbx_apikey_test0123456789', PADDLE_CLIENT_TOKEN: 'test_clienttoken0123456789',
  PADDLE_WEBHOOK_SECRET: SECRET, PADDLE_PRICE_STARTER: 'pri_starter', PADDLE_PRICE_PRO: 'pri_pro', PADDLE_PRICE_ENTERPRISE: 'pri_ent',
};

interface Call { method: string; path: string; body: Record<string, unknown> | null }
const calls: Call[] = [];
const subscriptions = new Map<string, { status: string; scheduled_change: unknown; current_billing_period: { ends_at: string } }>();

/** The parts of the Paddle API the app uses, answering like Paddle does. */
const fakePaddle = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = new URL(String(input));
  expect(url.origin).toBe('https://sandbox-api.paddle.com');
  const method = init?.method ?? 'GET';
  const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : null;
  calls.push({ method, path: url.pathname + url.search, body });
  const ok = (data: unknown) => new Response(JSON.stringify({ data }), { status: 200 });
  if (method === 'GET' && url.pathname === '/customers') return ok([]);
  if (method === 'POST' && url.pathname === '/customers') return ok({ id: 'ctm_1' });
  if (method === 'POST' && url.pathname === '/transactions') return ok({ id: 'txn_checkout_1', checkout: { url: 'https://app.example.test/settings/billing?_ptxn=txn_checkout_1' } });
  const sub = /^\/subscriptions\/(sub_\w+)(\/cancel)?$/.exec(url.pathname);
  if (sub) {
    const current = subscriptions.get(sub[1]!) ?? { status: 'active', scheduled_change: null, current_billing_period: { ends_at: '2026-12-31T00:00:00.000Z' } };
    if (sub[2]) current.scheduled_change = { action: 'cancel', effective_at: current.current_billing_period.ends_at };
    subscriptions.set(sub[1]!, current);
    return ok({ id: sub[1], ...current });
  }
  if (method === 'POST' && /^\/customers\/ctm_\w+\/portal-sessions$/.test(url.pathname)) {
    return ok({ urls: { general: { overview: 'https://sandbox-customer-portal.paddle.com/cpl_1' } } });
  }
  return new Response(JSON.stringify({ error: { code: 'not_found', detail: 'Unknown fake route' } }), { status: 404 });
}) as typeof fetch;

describe('Paddle billing', () => {
  let prisma: PrismaClient;
  let app: ReturnType<typeof buildServer>;
  let owner: Record<string, string>;
  let userId: string;
  let workspaceId: string;
  const saved: Record<string, string | undefined> = {};

  /** Delivers a signed Paddle event to the webhook. */
  async function paddleEvent(eventId: string, type: string, data: Record<string, unknown>, signature?: string, occurredAt = new Date()) {
    const body = JSON.stringify({ event_id: eventId, event_type: type, occurred_at: occurredAt.toISOString(), notification_id: `ntf_${eventId}`, data });
    return app.inject({ method: 'POST', url: '/api/v1/billing/webhook/paddle',
      headers: { 'content-type': 'application/json', 'paddle-signature': signature ?? signPaddleWebhook(body, SECRET) }, payload: body });
  }
  async function delivered(eventId: string, type: string, data: Record<string, unknown>, occurredAt?: Date) {
    const res = await paddleEvent(eventId, type, data, undefined, occurredAt);
    expect(res.statusCode).toBe(200);
    return res.json().data as Record<string, unknown>;
  }
  const workspace = () => prisma.workspace.findUniqueOrThrow({ where: { id: workspaceId } });
  const subscriptionData = (id: string, price: string, status = 'active') => ({
    id, status, customer_id: 'ctm_1', custom_data: { workspaceId, planTier: 'PRO' }, items: [{ price: { id: price } }],
  });
  const transaction = (id: string, subscriptionId: string | null, total = '9900') => ({
    id, status: 'completed', customer_id: 'ctm_1', subscription_id: subscriptionId, currency_code: 'USD',
    custom_data: { workspaceId, planTier: 'PRO' }, items: [{ price: { id: 'pri_pro' } }], details: { totals: { grand_total: total } },
  });

  beforeAll(async () => {
    for (const [key, value] of Object.entries(PADDLE_ENV)) { saved[key] = process.env[key]; process.env[key] = value; }
    setPaddleFetch(fakePaddle);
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
    setPaddleFetch(null);
    for (const [key, value] of Object.entries(saved)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
    await app?.close();
    await prisma?.$disconnect();
    rmSync(DB_PATH, { force: true });
  });

  it('opens a Paddle transaction for the workspace, even before the owner has verified their email', async () => {
    expect((await prisma.user.findUniqueOrThrow({ where: { id: userId } })).emailVerifiedAt).toBeNull();
    const res = await app.inject({ method: 'POST', url: '/api/v1/billing/checkout', headers: owner, payload: { planTier: 'PRO' } });
    expect(res.statusCode).toBe(200);
    expect(res.json().data).toMatchObject({ billingMode: 'PADDLE', transactionId: 'txn_checkout_1',
      paddle: { clientToken: 'test_clienttoken0123456789', environment: 'sandbox' } });
    const txn = calls.find((call) => call.method === 'POST' && call.path === '/transactions')!;
    expect(txn.body).toMatchObject({ customer_id: 'ctm_1', items: [{ price_id: 'pri_pro', quantity: 1 }],
      custom_data: { workspaceId, planTier: 'PRO' } });
    expect((await workspace()).billingCustomerId).toBe('ctm_1');
    // Nothing is paid yet: the plan only changes when Paddle confirms.
    expect((await workspace()).planTier).toBe('FREE');
  });

  it('refuses webhooks with a wrong, missing or stale signature', async () => {
    const data = transaction('txn_forged', 'sub_1');
    expect((await paddleEvent('evt_forged', 'transaction.completed', data, 'ts=1;h1=00')).statusCode).toBe(401);
    const body = JSON.stringify({ event_id: 'evt_x', event_type: 'transaction.completed', data });
    expect(() => verifyPaddleWebhook(body, undefined, Date.now(), SECRET)).toThrow(/Missing/);
    expect(() => verifyPaddleWebhook(body, signPaddleWebhook(body, SECRET, Math.floor(Date.now() / 1000) - 3600), Date.now(), SECRET)).toThrow(/Stale/);
    expect(() => verifyPaddleWebhook(body, signPaddleWebhook(body, 'another_secret'), Date.now(), SECRET)).toThrow(/Bad/);
    expect(verifyPaddleWebhook(body, signPaddleWebhook(body, SECRET), Date.now(), SECRET)?.event_id).toBe('evt_x');
    expect(await prisma.subscriptionInvoice.count()).toBe(0);
  });

  it('activates the plan from the first payment, records it once, and ignores the late subscription.created', async () => {
    await delivered('evt_txn_1', 'transaction.completed', transaction('txn_1', 'sub_1'));
    expect(await workspace()).toMatchObject({ planTier: 'PRO', monthlyClipLimit: 500, subscriptionStatus: 'ACTIVE',
      billingSubscriptionId: 'sub_1', billingProviderMode: 'PADDLE' });
    expect((await delivered('evt_txn_1', 'transaction.completed', transaction('txn_1', 'sub_1'))).deduplicated).toBe(true);
    await delivered('evt_sub_created_1', 'subscription.created', subscriptionData('sub_1', 'pri_pro'));
    const invoices = await prisma.subscriptionInvoice.findMany({ where: { workspaceId } });
    expect(invoices).toHaveLength(1);
    expect(invoices[0]).toMatchObject({ status: 'PAID', amountCents: 9900, currency: 'USD', providerMode: 'PADDLE' });
  });

  it('resumes recordings a plan limit held back as soon as Paddle confirms the plan', async () => {
    const creator = await prisma.creatorAccount.create({ data: {
      workspaceId, handle: 'held', displayName: 'Held', platform: 'TWITCH', channelUrl: 'https://www.twitch.tv/held', watchNewRecordings: false,
    } });
    const held = await prisma.channelVideo.create({ data: {
      workspaceId, creatorId: creator.id, externalVideoId: 'v-held', title: 'Held replay', videoUrl: 'https://www.twitch.tv/videos/1',
      durationSec: 3600, detectionStatus: 'SKIPPED', detectionSource: 'PASTED_REPLAY', planHold: 'CLIP_QUOTA',
      automationError: 'The monthly clip limit is used up.',
    } });
    await delivered('evt_sub_updated_resume', 'subscription.updated', subscriptionData('sub_1', 'pri_pro'));
    expect(await prisma.channelVideo.findUniqueOrThrow({ where: { id: held.id } }))
      .toMatchObject({ detectionStatus: 'DETECTED', planHold: null, automationError: null });
    await prisma.channelVideo.delete({ where: { id: held.id } });
    await prisma.creatorAccount.delete({ where: { id: creator.id } });
  });

  it('ignores a declined card inside the checkout (no subscription yet)', async () => {
    const result = await delivered('evt_declined', 'transaction.payment_failed', transaction('txn_declined', null));
    expect(result.ignored).toMatch(/checkout/);
    expect((await workspace()).subscriptionStatus).toBe('ACTIVE');
  });

  it('holds a workspace to Free limits only after 7 days past due, and restores it on payment', async () => {
    await delivered('evt_failed_1', 'transaction.payment_failed', transaction('txn_renewal_1', 'sub_1'));
    let effective = await ensureCurrentBillingPeriod(prisma, workspaceId);
    expect(effective).toMatchObject({ subscriptionStatus: 'PAST_DUE', planTier: 'PRO', monthlyClipLimit: 500 });

    await prisma.subscriptionInvoice.updateMany({ where: { externalEventId: 'evt_txn_1' }, data: { createdAt: new Date(Date.now() - PAST_DUE_GRACE_MS - 3_600_000) } });
    await prisma.subscriptionInvoice.updateMany({ where: { externalEventId: 'evt_failed_1' }, data: { createdAt: new Date(Date.now() - PAST_DUE_GRACE_MS - 60_000) } });
    effective = await ensureCurrentBillingPeriod(prisma, workspaceId);
    expect(effective).toMatchObject({ planTier: 'FREE', monthlyClipLimit: 10 });
    expect((await workspace()).planTier).toBe('PRO');

    await delivered('evt_txn_2', 'transaction.completed', transaction('txn_renewal_1', 'sub_1'));
    effective = await ensureCurrentBillingPeriod(prisma, workspaceId);
    expect(effective).toMatchObject({ subscriptionStatus: 'ACTIVE', planTier: 'PRO', monthlyClipLimit: 500 });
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
    expect(calls).toEqual([expect.objectContaining({ method: 'PATCH', path: '/subscriptions/sub_1',
      body: { items: [{ price_id: 'pri_starter', quantity: 1 }], proration_billing_mode: 'prorated_immediately' } })]);
    expect((await workspace()).planTier).toBe('PRO');

    // A late event (an hour old) about another subscription changes nothing; Paddle's confirmation moves the plan.
    await delivered('evt_sub_old', 'subscription.updated', subscriptionData('sub_old', 'pri_ent'), new Date(Date.now() - 3_600_000));
    expect((await workspace()).planTier).toBe('PRO');
    await delivered('evt_sub_updated_1', 'subscription.updated', subscriptionData('sub_1', 'pri_starter'));
    expect(await workspace()).toMatchObject({ planTier: 'STARTER', monthlyClipLimit: 100, subscriptionStatus: 'ACTIVE' });
  });

  it('opens the Paddle customer portal', async () => {
    const res = await app.inject({ method: 'POST', url: '/api/v1/billing/portal', headers: owner });
    expect(res.statusCode).toBe(200);
    expect(res.json().data.portalUrl).toBe('https://sandbox-customer-portal.paddle.com/cpl_1');
    expect(calls.at(-1)).toMatchObject({ path: '/customers/ctm_1/portal-sessions', body: { subscription_ids: ['sub_1'] } });
  });

  it('cancels at the end of the paid period and downgrades on subscription.canceled', async () => {
    const cancel = await app.inject({ method: 'POST', url: '/api/v1/billing/cancel', headers: owner });
    expect(cancel.statusCode).toBe(200);
    expect(calls.at(-1)).toMatchObject({ method: 'POST', path: '/subscriptions/sub_1/cancel', body: { effective_from: 'next_billing_period' } });
    expect(cancel.json().data).toMatchObject({ planTier: 'STARTER', cancelAtPeriodEnd: true, accessEndsAt: '2026-12-31T00:00:00.000Z' });
    expect(await workspace()).toMatchObject({ planTier: 'STARTER', subscriptionStatus: 'ACTIVE', billingSubscriptionId: 'sub_1' });

    await delivered('evt_canceled_1', 'subscription.canceled', subscriptionData('sub_1', 'pri_starter', 'canceled'));
    expect(await workspace()).toMatchObject({ planTier: 'FREE', monthlyClipLimit: 10, subscriptionStatus: 'CANCELLED', billingSubscriptionId: null });
    // A redelivered cancellation is harmless.
    expect((await delivered('evt_canceled_1', 'subscription.canceled', subscriptionData('sub_1', 'pri_starter', 'canceled'))).deduplicated).toBe(true);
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
