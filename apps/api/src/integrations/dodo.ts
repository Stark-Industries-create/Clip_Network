import { createHmac, timingSafeEqual } from 'node:crypto';
import { SAAS_PLANS, type PlanTier } from '@clip-network/shared';

/**
 * Dodo Payments (merchant of record): Dodo sells the subscription, collects and files sales tax and VAT, and pays
 * out. This module talks to the Dodo API with fetch (no SDK) and verifies its webhooks (Standard Webhooks).
 *
 * Settings (environment or Integrations in the admin, DODO_*):
 * - DODO_API_KEY: secret API key (`dodo_test_…` or `dodo_live_…`; older keys without a prefix also work).
 * - DODO_WEBHOOK_SECRET: the webhook endpoint's signing secret (`whsec_…`), set by "Create webhook".
 * - DODO_ENVIRONMENT: `test` or `live`; by default read from the API key (no prefix: live).
 * - DODO_PRODUCT_STARTER / _PRO / _ENTERPRISE: optional product IDs; otherwise created from the plans.
 * - DODO_PRODUCT_STARTER_YEARLY / _PRO_YEARLY / _ENTERPRISE_YEARLY: yearly product IDs (10 x the monthly price).
 *   They are never created automatically: a tier is offered yearly only when its yearly ID is set.
 */

const PAID_TIERS = ['STARTER', 'PRO', 'ENTERPRISE'] as const;
type PaidTier = typeof PAID_TIERS[number];
export type BillingInterval = 'month' | 'year';
const isPaidTier = (tier: string): tier is PaidTier => (PAID_TIERS as readonly string[]).includes(tier);

export const DODO_PRODUCT_ID = /^[A-Za-z0-9_-]{4,80}$/;
export const DODO_API_KEY = /^[\w.-]{20,300}$/;

export function dodoApiKey() {
  const key = process.env['DODO_API_KEY']?.trim();
  return key && DODO_API_KEY.test(key) && !key.startsWith('pdl_') ? key : null;
}

export function isDodoConfigured() {
  return Boolean(dodoApiKey());
}

export function dodoEnvironment(): 'test' | 'live' {
  const explicit = process.env['DODO_ENVIRONMENT']?.trim().toLowerCase();
  if (explicit === 'test' || explicit === 'live') return explicit;
  return dodoApiKey()?.startsWith('dodo_test_') ? 'test' : 'live';
}

function apiBase() {
  return dodoEnvironment() === 'test' ? 'https://test.dodopayments.com' : 'https://live.dodopayments.com';
}

export class DodoApiError extends Error {
  constructor(readonly status: number, readonly code: string | null, message: string) {
    super(message);
  }
}

type FetchImpl = typeof fetch;
let fetchImpl: FetchImpl = (...args) => fetch(...args);
/** For tests. */
export function setDodoFetch(impl: FetchImpl | null) {
  fetchImpl = impl ?? ((...args) => fetch(...args));
}

async function dodo<T>(method: 'GET' | 'POST' | 'PATCH', path: string, body?: unknown): Promise<T> {
  const key = dodoApiKey();
  if (!key) throw new DodoApiError(0, 'not_configured', 'Dodo Payments is not set up.');
  const response = await fetchImpl(`${apiBase()}${path}`, {
    method,
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(20_000),
  });
  const text = await response.text().catch(() => '');
  let json: unknown = {};
  try { json = text ? JSON.parse(text) : {}; } catch { json = {}; }
  if (!response.ok) {
    const err = json as { code?: string; message?: string; error?: string };
    throw new DodoApiError(response.status, err.code ?? null,
      (err.message ?? err.error ?? '').slice(0, 300) || `Dodo Payments answered ${response.status}.`);
  }
  return json as T;
}

/** Dodo lists answer `{ items: […] }`; some answer `{ data: […] }`. */
const listOf = <T>(value: unknown): T[] => {
  const v = value as { items?: T[]; data?: T[] } | T[] | null;
  if (Array.isArray(v)) return v;
  return v?.items ?? v?.data ?? [];
};

// ---------------------------------------------------------------------------------------------- products

interface DodoProduct {
  product_id: string;
  metadata?: Record<string, unknown> | null;
  price?: { price?: number } | number | null;
}

const lookupKey = (tier: PaidTier) => `clip_network_${tier.toLowerCase()}_monthly`;
const resolvedProducts = new Map<PaidTier, string>();
let resolvedFor = '';

function configuredProductId(tier: PaidTier) {
  const id = process.env[`DODO_PRODUCT_${tier}`]?.trim();
  return id && DODO_PRODUCT_ID.test(id) ? id : null;
}

function configuredYearlyProductId(tier: PaidTier) {
  const id = process.env[`DODO_PRODUCT_${tier}_YEARLY`]?.trim();
  return id && DODO_PRODUCT_ID.test(id) ? id : null;
}

/** Which paid tiers can be bought yearly: Dodo is set up and the tier's yearly product ID is configured. */
export function dodoYearlyAvailability(): Record<PaidTier, boolean> {
  const live = isDodoConfigured();
  return {
    STARTER: live && Boolean(configuredYearlyProductId('STARTER')),
    PRO: live && Boolean(configuredYearlyProductId('PRO')),
    ENTERPRISE: live && Boolean(configuredYearlyProductId('ENTERPRISE')),
  };
}

/** Monthly or yearly, for a product ID of one of the plans; null when the ID is not one of them. */
export function dodoProductInterval(productId: string | null | undefined): BillingInterval | null {
  if (!productId) return null;
  for (const tier of PAID_TIERS) {
    if (productId === configuredYearlyProductId(tier)) return 'year';
    if (productId === configuredProductId(tier) || productId === resolvedProducts.get(tier)) return 'month';
  }
  return null;
}

function productCache() {
  // A different key (another account or mode) has different products.
  const key = dodoApiKey() ?? '';
  if (key !== resolvedFor) {
    resolvedProducts.clear();
    resolvedFor = key;
  }
  return resolvedProducts;
}

const productCents = (product: DodoProduct) =>
  typeof product.price === 'number' ? product.price : product.price?.price ?? null;

/**
 * The Dodo product of a plan: the configured ID, else the monthly product this app created earlier (found by its
 * metadata and price), else a new subscription product made from the plan (tax category SaaS).
 */
export async function getDodoProductIdForPlan(planTier: PlanTier, interval: BillingInterval = 'month'): Promise<string | null> {
  if (!isPaidTier(planTier)) return null;
  const tier = planTier;
  // Yearly products come only from configuration.
  if (interval === 'year') return isDodoConfigured() ? configuredYearlyProductId(tier) : null;
  const configured = configuredProductId(tier);
  if (configured) return configured;
  if (!isDodoConfigured()) return null;
  const cache = productCache();
  const cached = cache.get(tier);
  if (cached) return cached;
  const plan = SAAS_PLANS[tier];
  const cents = Math.round(plan.priceMonthlyUsd * 100);
  let found: DodoProduct | undefined;
  for (let page = 0; page < 10 && !found; page += 1) {
    const items = listOf<DodoProduct>(await dodo('GET', `/products?recurring=true&archived=false&page_size=100&page_number=${page}`));
    found = items.find((p) => p.metadata?.['lookupKey'] === lookupKey(tier) && productCents(p) === cents);
    if (items.length < 100) break;
  }
  const product = found ?? await dodo<DodoProduct>('POST', '/products', {
    name: `Clip Network ${plan.name}`,
    description: `${plan.name} plan, billed monthly`,
    tax_category: 'saas',
    price: {
      type: 'recurring_price', price: cents, currency: 'USD',
      payment_frequency_interval: 'Month', payment_frequency_count: 1,
      // The term a subscription runs before it ends by itself; it renews monthly within it.
      subscription_period_interval: 'Year', subscription_period_count: 10,
    },
    metadata: { planTier: tier, lookupKey: lookupKey(tier) },
  });
  cache.set(tier, product.product_id);
  return product.product_id;
}

export async function ensureDodoPlanProducts() {
  const result: Record<string, string | null> = {};
  for (const tier of PAID_TIERS) result[tier] = await getDodoProductIdForPlan(tier);
  return result;
}

/** The plan of a Dodo product: configured monthly or yearly IDs, or created monthly ones. */
export function resolvePlanTierFromDodoProduct(productId: string | null | undefined): PlanTier | null {
  if (!productId) return null;
  for (const tier of PAID_TIERS) {
    if (productId === configuredProductId(tier) || productId === configuredYearlyProductId(tier)
      || productId === resolvedProducts.get(tier)) return tier;
  }
  return null;
}

// ----------------------------------------------------------------------------------- customers, checkout

/** The Dodo customer for this email: an existing one is reused. */
export async function ensureDodoCustomer(email: string, name: string) {
  const existing = listOf<{ customer_id: string; email?: string }>(
    await dodo('GET', `/customers?email=${encodeURIComponent(email)}&page_size=10`));
  const match = existing.find((c) => c.email?.toLowerCase() === email.toLowerCase());
  if (match) return match.customer_id;
  const created = await dodo<{ customer_id: string }>('POST', '/customers', { email, name: name.slice(0, 100) || email });
  return created.customer_id;
}

/**
 * A hosted checkout session for the plan. The browser goes to `checkoutUrl`; Dodo sends the customer back to the
 * billing page. The workspace is linked by customer (saved before checkout) and by metadata.
 */
export async function createDodoCheckout(params: {
  workspaceId: string; workspaceName: string; customerEmail: string; existingCustomerId?: string | null;
  planTier: PlanTier; publicAppUrl: string; interval?: BillingInterval;
}): Promise<{ sessionId: string; customerId: string; checkoutUrl: string } | null> {
  const interval = params.interval ?? 'month';
  const productId = await getDodoProductIdForPlan(params.planTier, interval);
  if (!productId) return null;
  const customerId = params.existingCustomerId || await ensureDodoCustomer(params.customerEmail, params.workspaceName);
  const session = await dodo<{ session_id: string; checkout_url: string | null }>('POST', '/checkouts', {
    product_cart: [{ product_id: productId, quantity: 1 }],
    customer: { customer_id: customerId },
    return_url: `${params.publicAppUrl}/settings/billing?paid=1`,
    cancel_url: `${params.publicAppUrl}/settings/billing`,
    metadata: { workspaceId: params.workspaceId, planTier: params.planTier, interval },
  });
  if (!session.checkout_url) throw new DodoApiError(502, null, 'Dodo Payments returned no checkout link.');
  return { sessionId: session.session_id, customerId, checkoutUrl: session.checkout_url };
}

/** Moves an existing subscription to another plan, charged pro rata now. Dodo then sends subscription.plan_changed. */
export async function changeDodoSubscriptionPlan(subscriptionId: string, planTier: PlanTier, interval: BillingInterval = 'month') {
  const productId = await getDodoProductIdForPlan(planTier, interval);
  if (!productId) return null;
  await dodo('POST', `/subscriptions/${encodeURIComponent(subscriptionId)}/change-plan`, {
    product_id: productId, quantity: 1, proration_billing_mode: 'prorated_immediately',
  });
  return { id: subscriptionId };
}

/** Dodo's customer portal (invoices, payment method, cancel) for this customer. */
export async function createDodoPortalSession(customerId: string, returnUrl?: string) {
  const query = returnUrl ? `?return_url=${encodeURIComponent(returnUrl)}` : '';
  const session = await dodo<{ link: string }>('POST', `/customers/${encodeURIComponent(customerId)}/customer-portal/session${query}`);
  return { portalUrl: session.link };
}

interface DodoSubscription {
  subscription_id: string;
  status: string;
  product_id?: string | null;
  next_billing_date?: string | null;
  cancel_at_next_billing_date?: boolean | null;
}

const ENDED = new Set(['cancelled', 'expired', 'failed']);

/** The product a subscription currently bills for, as Dodo reports it. */
export async function getDodoSubscriptionProductId(subscriptionId: string): Promise<string | null> {
  const current = await dodo<DodoSubscription>('GET', `/subscriptions/${encodeURIComponent(subscriptionId)}`);
  return current.product_id ?? null;
}

/**
 * Cancels at the end of the paid period (what the Terms promise): the plan stays until Dodo sends
 * subscription.cancelled. Returns when access ends.
 */
export async function scheduleDodoCancellation(subscriptionId: string): Promise<{ periodEnd: Date | null; alreadyEnded: boolean }> {
  const path = `/subscriptions/${encodeURIComponent(subscriptionId)}`;
  const current = await dodo<DodoSubscription>('GET', path);
  if (ENDED.has(current.status)) return { periodEnd: null, alreadyEnded: true };
  const updated = current.cancel_at_next_billing_date
    ? current
    : await dodo<DodoSubscription>('PATCH', path, { cancel_at_next_billing_date: true });
  const end = updated.next_billing_date ?? current.next_billing_date ?? null;
  return { periodEnd: end ? new Date(end) : null, alreadyEnded: false };
}

/** Ends the subscription now (workspace deletion). */
export async function cancelDodoSubscriptionNow(subscriptionId: string) {
  const path = `/subscriptions/${encodeURIComponent(subscriptionId)}`;
  const current = await dodo<DodoSubscription>('GET', path);
  if (ENDED.has(current.status)) return;
  await dodo('PATCH', path, { status: 'cancelled' });
}

/** The workspace links of one payment (a refund or dispute payload names only the payment). */
export async function getDodoPayment(paymentId: string) {
  return dodo<{ payment_id: string; subscription_id?: string | null; customer?: { customer_id?: string | null } | null; metadata?: Record<string, unknown> | null }>(
    'GET', `/payments/${encodeURIComponent(paymentId)}`);
}

// ------------------------------------------------------------------------------------- admin helpers

export const DODO_WEBHOOK_EVENTS = [
  'payment.succeeded', 'payment.failed',
  'subscription.active', 'subscription.renewed', 'subscription.plan_changed', 'subscription.updated',
  'subscription.on_hold', 'subscription.past_due', 'subscription.paused', 'subscription.unpaused',
  'subscription.cancelled', 'subscription.expired', 'subscription.failed',
  'refund.succeeded', 'dispute.lost',
];

/** Registers this server's webhook in Dodo and returns its signing secret. */
export async function createDodoWebhook(publicApiUrl: string) {
  const url = new URL('/api/v1/billing/webhook/dodo', publicApiUrl).href;
  const existing = listOf<{ id: string; url: string; disabled?: boolean }>(await dodo('GET', '/webhooks?limit=100'));
  for (const hook of existing) {
    // One endpoint per URL, so a payment is not delivered twice: an earlier one for this URL is switched off.
    if (hook.url === url && !hook.disabled) await dodo('PATCH', `/webhooks/${encodeURIComponent(hook.id)}`, { disabled: true });
  }
  const created = await dodo<{ id: string }>('POST', '/webhooks', {
    url, description: 'Clip Network subscriptions', filter_types: DODO_WEBHOOK_EVENTS,
  });
  const { secret } = await dodo<{ secret: string }>('GET', `/webhooks/${encodeURIComponent(created.id)}/secret`);
  return { url, secret, id: created.id };
}

/** Confirms the key works (reading one product needs only a valid key with read access). */
export async function checkDodoAccount() {
  await dodo('GET', '/products?page_size=1');
  return { environment: dodoEnvironment() };
}

// --------------------------------------------------------------------------------------------- webhooks

export interface DodoEvent {
  /** The `webhook-id` header: the same on every retry of one event. */
  event_id: string;
  type: string;
  /** When the event happened (payload `timestamp`). */
  timestamp: string;
  business_id?: string;
  data: Record<string, unknown> & { payload_type?: string };
}

/** Webhooks signed longer ago (or further ahead) than this are refused, so a captured request cannot be replayed. */
const SIGNATURE_TOLERANCE_SEC = 300;

function secretKey(secret: string) {
  return Buffer.from(secret.startsWith('whsec_') ? secret.slice(6) : secret, 'base64');
}

export interface DodoWebhookHeaders { id?: string | undefined; timestamp?: string | undefined; signature?: string | undefined }

/**
 * The event when `webhook-signature` (`v1,<base64>` entries, space separated) is an HMAC-SHA256 of
 * `id.timestamp.body` with the webhook secret (Standard Webhooks). Returns null without a secret; throws on a
 * missing, bad or stale signature. Pure apart from the clock.
 */
export function verifyDodoWebhook(rawBody: Buffer | string, headers: DodoWebhookHeaders, now = Date.now(),
  secret = process.env['DODO_WEBHOOK_SECRET']?.trim()): DodoEvent | null {
  if (!secret) return null;
  const { id, timestamp, signature } = headers;
  if (!id || !timestamp || !signature) throw new Error('Missing webhook signature headers');
  const ts = Number(timestamp);
  if (!Number.isInteger(ts) || Math.abs(now / 1000 - ts) > SIGNATURE_TOLERANCE_SEC) throw new Error('Stale webhook signature');
  const body = typeof rawBody === 'string' ? rawBody : rawBody.toString('utf8');
  const expected = createHmac('sha256', secretKey(secret)).update(`${id}.${ts}.${body}`).digest();
  // Several signatures may be sent while the secret rotates.
  const ok = signature.split(' ').some((entry) => {
    const [version, value] = entry.split(',', 2);
    if (version !== 'v1' || !value) return false;
    const given = Buffer.from(value, 'base64');
    return given.length === expected.length && timingSafeEqual(given, expected);
  });
  if (!ok) throw new Error('Bad webhook signature');
  const parsed = JSON.parse(body) as Omit<DodoEvent, 'event_id'>;
  if (!parsed?.type || !parsed.data || typeof parsed.data !== 'object') throw new Error('Not a Dodo Payments event');
  return { ...parsed, event_id: id };
}

/** Standard Webhooks headers for `body`, for tests. */
export function signDodoWebhook(body: string, secret: string, id: string, ts = Math.floor(Date.now() / 1000)) {
  const sig = createHmac('sha256', secretKey(secret)).update(`${id}.${ts}.${body}`).digest('base64');
  return { id, timestamp: String(ts), signature: `v1,${sig}` };
}
