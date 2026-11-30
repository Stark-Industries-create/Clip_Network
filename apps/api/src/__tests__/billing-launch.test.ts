import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdirSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { buildServer } from '../server.js';
import { applyBillingStanding, ensureCurrentBillingPeriod, PAST_DUE_GRACE_MS } from '../billing-period.js';
import { sendTransactionalEmail } from '../integrations/email.js';
import {
  constructVerifiedStripeEvent,
  createStripeCheckoutSession,
  scheduleStripeSubscriptionCancellation,
} from '../integrations/stripe.js';

// Stripe itself is replaced: these tests check what the API does with Stripe's answers and webhooks.
vi.mock('../integrations/stripe.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../integrations/stripe.js')>(),
  isStripeLiveConfigured: () => true,
  createStripeCheckoutSession: vi.fn(),
  constructVerifiedStripeEvent: vi.fn(),
  scheduleStripeSubscriptionCancellation: vi.fn(),
}));
const checkout = vi.mocked(createStripeCheckoutSession);
const verifiedEvent = vi.mocked(constructVerifiedStripeEvent);
const scheduleCancel = vi.mocked(scheduleStripeSubscriptionCancellation);

const DB_PATH = join(process.cwd(), 'data', 'test-billing-launch.db');
const DB_URL = `file:${DB_PATH.replace(/\\/g, '/')}`;

describe('Billing launch rules', () => {
  let prisma: PrismaClient;
  let app: ReturnType<typeof buildServer>;
  let owner: Record<string, string>;
  let userId: string;
  let workspaceId: string;

  /** Delivers `event` to the Stripe webhook as if its signature checked out. */
  async function stripeEvent(id: string, type: string, object: Record<string, unknown>) {
    verifiedEvent.mockReturnValueOnce({ id, type, data: { object } } as never);
    const res = await app.inject({ method: 'POST', url: '/api/v1/billing/webhook/stripe', headers: { 'stripe-signature': 't=1,v1=x' }, payload: {} });
    expect(res.statusCode).toBe(200);
    return res.json();
  }

  beforeAll(async () => {
    rmSync(DB_PATH, { force: true });
    const prismaCli = createRequire(import.meta.url).resolve('prisma/build/index.js');
    const schema = fileURLToPath(new URL('../../prisma/schema.prisma', import.meta.url));
    const sql = execFileSync(process.execPath, [prismaCli, 'migrate', 'diff', '--from-empty', '--to-schema-datamodel', schema, '--script'],
      { encoding: 'utf8', env: { ...process.env, DATABASE_URL: DB_URL } });
    mkdirSync(dirname(DB_PATH), { recursive: true });
    const database = new DatabaseSync(DB_PATH);
    try { database.exec(sql); } finally { database.close(); }
    prisma = new PrismaClient({ datasources: { db: { url: DB_URL } } });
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
    await app?.close();
    await prisma?.$disconnect();
    rmSync(DB_PATH, { force: true });
  });

  it('refuses Stripe checkout until the email address is verified', async () => {
    const blocked = await app.inject({ method: 'POST', url: '/api/v1/billing/checkout', headers: owner, payload: { planTier: 'PRO' } });
    expect(blocked.statusCode).toBe(403);
    expect(blocked.json().errorCode).toBe('EMAIL_NOT_VERIFIED');
    expect(blocked.json().error).toMatch(/verify your email/i);
    expect(checkout).not.toHaveBeenCalled();

    await prisma.user.update({ where: { id: userId }, data: { emailVerifiedAt: new Date() } });
    checkout.mockResolvedValueOnce({ checkoutUrl: 'https://checkout.stripe.test/s/1', sessionId: 'cs_1', customerId: 'cus_1' });
    const allowed = await app.inject({ method: 'POST', url: '/api/v1/billing/checkout', headers: owner, payload: { planTier: 'PRO' } });
    expect(allowed.statusCode).toBe(200);
    expect(allowed.json().data.checkoutUrl).toBe('https://checkout.stripe.test/s/1');
  });

  it('records the first payment once, from invoice.paid only', async () => {
    await stripeEvent('evt_checkout_1', 'checkout.session.completed', {
      metadata: { workspaceId, planTier: 'PRO' }, customer: 'cus_1', subscription: 'sub_1', amount_total: 9900,
    });
    let ws = await prisma.workspace.findUniqueOrThrow({ where: { id: workspaceId } });
    expect(ws).toMatchObject({ planTier: 'PRO', subscriptionStatus: 'ACTIVE', stripeSubscriptionId: 'sub_1' });
    expect(await prisma.subscriptionInvoice.count({ where: { workspaceId } })).toBe(0);

    await stripeEvent('evt_invoice_1', 'invoice.paid', { customer: 'cus_1', amount_paid: 9900 });
    const again = await stripeEvent('evt_invoice_1', 'invoice.paid', { customer: 'cus_1', amount_paid: 9900 });
    expect(again.data.deduplicated).toBe(true);
    const invoices = await prisma.subscriptionInvoice.findMany({ where: { workspaceId } });
    expect(invoices).toHaveLength(1);
    expect(invoices[0]).toMatchObject({ status: 'PAID', amountCents: 9900 });
    ws = await prisma.workspace.findUniqueOrThrow({ where: { id: workspaceId } });
    expect(ws.planTier).toBe('PRO');
  });

  it('holds a workspace to Free limits only after 7 days past due', async () => {
    await stripeEvent('evt_failed_1', 'invoice.payment_failed', { customer: 'cus_1', amount_due: 9900 });
    let effective = await ensureCurrentBillingPeriod(prisma, workspaceId);
    expect(effective).toMatchObject({ subscriptionStatus: 'PAST_DUE', planTier: 'PRO', monthlyClipLimit: 500 });

    // Backdate the last payment and the failure after it past the grace period.
    await prisma.subscriptionInvoice.updateMany({
      where: { externalEventId: 'evt_invoice_1' }, data: { createdAt: new Date(Date.now() - PAST_DUE_GRACE_MS - 3_600_000) },
    });
    await prisma.subscriptionInvoice.updateMany({
      where: { externalEventId: 'evt_failed_1' }, data: { createdAt: new Date(Date.now() - PAST_DUE_GRACE_MS - 60_000) },
    });
    effective = await ensureCurrentBillingPeriod(prisma, workspaceId);
    expect(effective).toMatchObject({ planTier: 'FREE', monthlyClipLimit: 10 });
    // The stored plan is untouched, so a recovered payment restores the paid limits.
    expect((await prisma.workspace.findUniqueOrThrow({ where: { id: workspaceId } })).planTier).toBe('PRO');

    await stripeEvent('evt_invoice_2', 'invoice.paid', { customer: 'cus_1', amount_paid: 9900 });
    effective = await ensureCurrentBillingPeriod(prisma, workspaceId);
    expect(effective).toMatchObject({ subscriptionStatus: 'ACTIVE', planTier: 'PRO', monthlyClipLimit: 500 });
  });

  it('applies billing standing without a failure date as paid, and cancelled as Free', () => {
    const paid = { planTier: 'PRO', subscriptionStatus: 'PAST_DUE', monthlyClipLimit: 500 };
    expect(applyBillingStanding(paid, null)).toMatchObject({ planTier: 'PRO', monthlyClipLimit: 500 });
    expect(applyBillingStanding(paid, new Date())).toMatchObject({ planTier: 'PRO' });
    expect(applyBillingStanding({ ...paid, subscriptionStatus: 'CANCELLED' }, null)).toMatchObject({ planTier: 'FREE', monthlyClipLimit: 10 });
  });

  it('cancels a Stripe plan at the end of the paid period and downgrades on subscription.deleted', async () => {
    const periodEnd = new Date('2026-12-31T00:00:00.000Z');
    scheduleCancel.mockResolvedValueOnce({ periodEnd, alreadyEnded: false });
    const cancel = await app.inject({ method: 'POST', url: '/api/v1/billing/cancel', headers: owner });
    expect(cancel.statusCode).toBe(200);
    expect(scheduleCancel).toHaveBeenCalledWith('sub_1');
    expect(cancel.json().data).toMatchObject({ planTier: 'PRO', cancelAtPeriodEnd: true, accessEndsAt: periodEnd.toISOString() });
    let ws = await prisma.workspace.findUniqueOrThrow({ where: { id: workspaceId } });
    expect(ws).toMatchObject({ planTier: 'PRO', subscriptionStatus: 'ACTIVE', stripeSubscriptionId: 'sub_1' });

    await stripeEvent('evt_deleted_1', 'customer.subscription.deleted', { id: 'sub_1', metadata: { workspaceId } });
    ws = await prisma.workspace.findUniqueOrThrow({ where: { id: workspaceId } });
    expect(ws).toMatchObject({ planTier: 'FREE', monthlyClipLimit: 10, subscriptionStatus: 'CANCELLED', stripeSubscriptionId: null });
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
});
