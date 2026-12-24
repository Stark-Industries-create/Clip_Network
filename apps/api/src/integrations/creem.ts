import { createHmac, timingSafeEqual } from 'node:crypto';
import { SAAS_PLANS, type PlanTier } from '@clip-network/shared';

/**
 * Creem (merchant of record): Creem sells the subscription, collects and files sales tax and VAT, and pays out.
 * This module talks to the Creem API with fetch (no SDK) and verifies its webhooks.
 *
 * Settings (environment or Integrations in the admin, CREEM_*):
 * - CREEM_API_KEY: secret API key (`creem_test_…` works against Creem's test mode, any other `creem_…` is live).
 * - CREEM_WEBHOOK_SECRET: the webhook endpoint's signing secret, set by "Connect payment notifications".
 * - CREEM_PRODUCT_STARTER / _PRO / _ENTERPRISE: optional product IDs; otherwise the store's active monthly product
 *   with the plan's price is used.
 * - CREEM_PRODUCT_STARTER_YEARLY / _PRO_YEARLY / _ENTERPRISE_YEARLY: yearly product IDs (10 x the monthly price).
 *   A tier is offered yearly only when its yearly ID is set.
 */

const PAID_TIERS = ['STARTER', 'PRO', 'ENTERPRISE'] as const;
type PaidTier = typeof PAID_TIERS[number];
export type BillingInterval = 'month' | 'year';
const isPaidTier = (tier: string): tier is PaidTier => (PAID_TIERS as readonly string[]).includes(tier);

export const CREEM_PRODUCT_ID = /^prod_[A-Za-z0-9_-]{2,80}$/;
export const CREEM_API_KEY = /^creem_[\w-]{10,300}$/;
export const CREEM_WEBHOOK_SECRET = /^[\w+/=-]{10,300}$/;

export function creemApiKey() {
  const key = process.env['CREEM_API_KEY']?.trim();
  return key && CREEM_API_KEY.test(key) ? key : null;
}

export function isCreemConfigured() {
  return Boolean(creemApiKey());
}

export function creemEnvironment(): 'test' | 'live' {
  return creemApiKey()?.startsWith('creem_test_') ? 'test' : 'live';
}

function apiBase() {
  return creemEnvironment() === 'test' ? 'https://test-api.creem.io/v1' : 'https://api.creem.io/v1';
}

export class CreemApiError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

type FetchImpl = typeof fetch;
let fetchImpl: FetchImpl = (...args) => fetch(...args);
/** For tests. */
export function setCreemFetch(impl: FetchImpl | null) {
  fetchImpl = impl ?? ((...args) => fetch(...args));
}

async function creem<T>(method: 'GET' | 'POST' | 'PATCH', path: string, body?: unknown): Promise<T> {
  const key = creemApiKey();
  if (!key) throw new CreemApiError(0, 'Creem is not set up.');
  const response = await fetchImpl(`${apiBase()}${path}`, {
    method,
    headers: { 'x-api-key': key, 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(20_000),
  });
  const text = await response.text().catch(() => '');
  let json: unknown = {};
  try { json = text ? JSON.parse(text) : {}; } catch { json = {}; }
  if (!response.ok) {
    const err = json as { message?: string | string[]; error?: string };
    const message = Array.isArray(err.message) ? err.message.join(' ') : err.message ?? err.error ?? '';
    throw new CreemApiError(response.status, String(message).slice(0, 300) || `Creem answered ${response.status}.`);
  }
  return json as T;
}

interface List<T> { items?: T[]; pagination?: { total_pages?: number } }

// ---------------------------------------------------------------------------------------------- products

export interface CreemProduct {
  id: string;
  price?: number;
  currency?: string;
  billing_type?: string;
  billing_period?: string;
  status?: string;
  external_id?: string | null;
}

const externalId = (tier: PaidTier) => `clip_network_${tier.toLowerCase()}_monthly`;
const priceCents = (tier: PaidTier, interval: BillingInterval) =>
  Math.round((interval === 'year' ? SAAS_PLANS[tier].priceYearlyUsd : SAAS_PLANS[tier].priceMonthlyUsd) * 100);

/** Whether a Creem product charges exactly what the plan costs (prices differ per plan and interval). */
const sellsPlan = (product: CreemProduct, tier: PaidTier, interval: BillingInterval) =>
  product.billing_type === 'recurring' && product.billing_period === (interval === 'year' ? 'every-year' : 'every-month')
  && product.currency?.toUpperCase() === 'USD' && product.price === priceCents(tier, interval);

const resolvedProducts = new Map<PaidTier, string>();
let resolvedFor = '';

function configuredProductId(tier: PaidTier, interval: BillingInterval) {
  const id = process.env[`CREEM_PRODUCT_${tier}${interval === 'year' ? '_YEARLY' : ''}`]?.trim();
  return id && CREEM_PRODUCT_ID.test(id) ? id : null;
}

/** Which paid tiers can be bought yearly: Creem is set up and the tier's yearly product ID is configured. */
export function creemYearlyAvailability(): Record<PaidTier, boolean> {
  const offered = (tier: PaidTier) => isCreemConfigured() && Boolean(configuredProductId(tier, 'year'));
  return { STARTER: offered('STARTER'), PRO: offered('PRO'), ENTERPRISE: offered('ENTERPRISE') };
}

/** Monthly or yearly, for a product ID of one of the plans; null when the ID is not one of them. */
export function creemProductInterval(productId: string | null | undefined): BillingInterval | null {
  if (!productId) return null;
  for (const tier of PAID_TIERS) {
    if (productId === configuredProductId(tier, 'year')) return 'year';
    if (productId === configuredProductId(tier, 'month') || productId === resolvedProducts.get(tier)) return 'month';
  }
  return null;
}

function productCache() {
  // A different key (another store or mode) has different products.
  const key = creemApiKey() ?? '';
  if (key !== resolvedFor) {
    resolvedProducts.clear();
    resolvedFor = key;
  }
  return resolvedProducts;
}

/** The store's active products, read page by page. */
async function listProducts() {
  const products: CreemProduct[] = [];
  for (let page = 1; page <= 20; page += 1) {
    const list = await creem<List<CreemProduct>>('GET', `/products/search?status=active&page_number=${page}&page_size=50`);
    products.push(...(list.items ?? []));
    if (!list.items?.length || page >= (list.pagination?.total_pages ?? 1)) break;
  }
  return products.filter((product) => !product.status || product.status === 'active');
}

/**
 * The Creem product of a plan: the configured ID, else the store's active monthly product at the plan's price
 * (one this app created first). Null when the store has none.
 */
export async function getCreemProductIdForPlan(planTier: PlanTier, interval: BillingInterval = 'month'): Promise<string | null> {
  if (!isPaidTier(planTier)) return null;
  const configured = configuredProductId(planTier, interval);
  // Yearly products come only from configuration.
  if (interval === 'year') return isCreemConfigured() ? configured : null;
  if (configured) return configured;
  if (!isCreemConfigured()) return null;
  const cache = productCache();
  if (!cache.has(planTier)) {
    const products = await listProducts();
    for (const tier of PAID_TIERS) {
      const matches = products.filter((product) => sellsPlan(product, tier, 'month'));
      const found = matches.find((product) => product.external_id === externalId(tier)) ?? matches[0];
      if (found) cache.set(tier, found.id);
    }
  }
  return cache.get(planTier) ?? null;
}

/** Every paid plan's monthly product, creating those the store does not have yet (Check connection in the admin). */
export async function ensureCreemPlanProducts() {
  const result: Record<string, string> = {};
  for (const tier of PAID_TIERS) {
    let id = await getCreemProductIdForPlan(tier);
    if (!id) {
      const plan = SAAS_PLANS[tier];
      const created = await creem<CreemProduct>('POST', '/products', {
        name: `Clip Network ${plan.name}`, description: `${plan.name} plan, billed monthly`,
        price: priceCents(tier, 'month'), currency: 'USD', billing_type: 'recurring', billing_period: 'every-month',
        tax_mode: 'exclusive', tax_category: 'saas', external_id: externalId(tier),
      });
      id = created.id;
      productCache().set(tier, id);
    }
    result[tier] = id;
  }
  return result;
}

/** The plan of a Creem product: by ID, or by its price when the event carries the whole product. */
export function resolvePlanTierFromCreemProduct(product: string | CreemProduct | null | undefined): PlanTier | null {
  if (!product) return null;
  const id = typeof product === 'string' ? product : product.id;
  for (const tier of PAID_TIERS) {
    if (id === configuredProductId(tier, 'month') || id === configuredProductId(tier, 'year') || id === resolvedProducts.get(tier)) return tier;
  }
  if (typeof product === 'string') return null;
  return PAID_TIERS.find((tier) => sellsPlan(product, tier, 'month') || sellsPlan(product, tier, 'year')) ?? null;
}

// ----------------------------------------------------------------------------------- customers, checkout

/** The Creem customer for this email: an existing one is reused. */
export async function ensureCreemCustomer(email: string, name: string) {
  const existing = await creem<List<{ id: string; email?: string }>>('GET', `/customers/list?email=${encodeURIComponent(email)}`);
  const match = existing.items?.find((customer) => customer.email?.toLowerCase() === email.toLowerCase());
  if (match) return match.id;
  const created = await creem<{ id: string }>('POST', '/customers', { email, name: name.slice(0, 100) || email });
  return created.id;
}

/** Creem's own customer IDs; a workspace may still hold an ID from an earlier payment provider. */
export const isCreemCustomerId = (id: string | null | undefined): id is string => Boolean(id?.startsWith('cust_'));

/**
 * A hosted checkout for the plan. The browser goes to `checkoutUrl`; after paying, Creem sends the customer back to
 * the billing page. The workspace is linked by customer (saved before checkout) and by metadata, which Creem copies
 * to the subscription.
 */
export async function createCreemCheckout(params: {
  workspaceId: string; workspaceName: string; customerEmail: string; existingCustomerId?: string | null;
  planTier: PlanTier; publicAppUrl: string; interval?: BillingInterval;
}): Promise<{ sessionId: string; customerId: string; checkoutUrl: string } | null> {
  const interval = params.interval ?? 'month';
  const productId = await getCreemProductIdForPlan(params.planTier, interval);
  if (!productId) return null;
  const customerId = isCreemCustomerId(params.existingCustomerId)
    ? params.existingCustomerId : await ensureCreemCustomer(params.customerEmail, params.workspaceName);
  const session = await creem<{ id: string; checkout_url?: string | null }>('POST', '/checkouts', {
    product_id: productId,
    units: 1,
    customer: { id: customerId },
    success_url: `${params.publicAppUrl}/settings/billing?paid=1`,
    metadata: { workspaceId: params.workspaceId, planTier: params.planTier, interval },
  });
  if (!session.checkout_url) throw new CreemApiError(502, 'Creem returned no checkout link.');
  return { sessionId: session.id, customerId, checkoutUrl: session.checkout_url };
}

/** Creem's customer portal (invoices, payment method, cancel). The link signs the customer in: make it on click. */
export async function createCreemPortalSession(customerId: string) {
  const session = await creem<{ customer_portal_link: string }>('POST', '/customers/billing', { customer_id: customerId });
  return { portalUrl: session.customer_portal_link };
}

// ----------------------------------------------------------------------------------------- subscriptions

export interface CreemSubscription {
  id: string;
  status?: string;
  product?: string | CreemProduct | null | undefined;
  items?: { product_id?: string | null }[] | null;
  current_period_end_date?: string | null;
}

const readSubscription = (subscriptionId: string) =>
  creem<CreemSubscription>('GET', `/subscriptions?subscription_id=${encodeURIComponent(subscriptionId)}`);
const subscriptionPath = (subscriptionId: string, action: string) => `/subscriptions/${encodeURIComponent(subscriptionId)}/${action}`;

/** The product a subscription bills for: its item, which is what Creem charges, else the subscription's product. */
export function creemBilledProductId(subscription: CreemSubscription): string | null {
  const product = typeof subscription.product === 'string' ? subscription.product : subscription.product?.id;
  return subscription.items?.[0]?.product_id ?? product ?? null;
}

/** The product a subscription currently bills for, as Creem reports it. */
export async function getCreemSubscriptionProductId(subscriptionId: string): Promise<string | null> {
  return creemBilledProductId(await readSubscription(subscriptionId));
}

/**
 * Moves an existing subscription to another plan now. An upgrade charges the difference for the rest of the period;
 * a downgrade refunds it. A subscription set to end is resumed first: choosing a plan means staying. Creem then
 * sends subscription.update.
 */
export async function changeCreemSubscriptionPlan(subscriptionId: string, planTier: PlanTier, interval: BillingInterval = 'month') {
  const productId = await getCreemProductIdForPlan(planTier, interval);
  if (!productId) return null;
  const current = await readSubscription(subscriptionId);
  if (current.status === 'scheduled_cancel') await creem('POST', subscriptionPath(subscriptionId, 'resume'));
  // A repeated request (the first answer timed out) must not be settled twice.
  if (creemBilledProductId(current) !== productId) {
    await creem('POST', subscriptionPath(subscriptionId, 'upgrade'), {
      product_id: productId, update_behavior: 'proration-charge-immediately',
    });
  }
  return { id: subscriptionId };
}

/**
 * Cancels at the end of the paid period (what the Terms promise): the plan stays until Creem sends
 * subscription.canceled. Returns when access ends.
 */
export async function scheduleCreemCancellation(subscriptionId: string): Promise<{ periodEnd: Date | null; alreadyEnded: boolean }> {
  const current = await readSubscription(subscriptionId);
  if (current.status === 'canceled') return { periodEnd: null, alreadyEnded: true };
  const updated = current.status === 'scheduled_cancel'
    ? current
    : await creem<CreemSubscription>('POST', subscriptionPath(subscriptionId, 'cancel'), { mode: 'scheduled', onExecute: 'cancel' });
  const end = updated.current_period_end_date ?? current.current_period_end_date ?? null;
  return { periodEnd: end ? new Date(end) : null, alreadyEnded: false };
}

/** Ends the subscription now (workspace deletion, full refund). */
export async function cancelCreemSubscriptionNow(subscriptionId: string) {
  const current = await readSubscription(subscriptionId);
  if (current.status === 'canceled') return;
  await creem('POST', subscriptionPath(subscriptionId, 'cancel'), { mode: 'immediate' });
}

// ------------------------------------------------------------------------------------- admin helpers

export const CREEM_WEBHOOK_EVENTS = [
  'subscription.active', 'subscription.paid', 'subscription.update', 'subscription.trialing',
  'subscription.past_due', 'subscription.unpaid', 'subscription.paused',
  'subscription.scheduled_cancel', 'subscription.canceled',
  'refund.created', 'dispute.created',
];

/** Registers this server's webhook in Creem and returns its signing secret. */
export async function createCreemWebhook(publicApiUrl: string) {
  const url = new URL('/api/v1/billing/webhook/creem', publicApiUrl).href;
  const existing = await creem<List<{ id: string; url: string; status?: string }>>('GET', '/webhooks');
  const created = await creem<{ id: string; secret?: string }>('POST', '/webhooks', {
    url, name: 'Clip Network subscriptions', events: CREEM_WEBHOOK_EVENTS,
  });
  const secret = created.secret
    ?? (await creem<{ secret: string }>('GET', `/webhooks/${encodeURIComponent(created.id)}/secret`)).secret;
  // One endpoint per URL, so an event is not delivered twice: earlier ones for this URL are switched off.
  for (const hook of existing.items ?? []) {
    if (hook.url === url && hook.status !== 'disabled') await creem('PATCH', `/webhooks/${encodeURIComponent(hook.id)}`, { status: 'disabled' });
  }
  return { url, secret, id: created.id };
}

/** Confirms the key works. */
export async function checkCreemAccount() {
  await creem('GET', '/products/search?page_number=1&page_size=1');
  return { environment: creemEnvironment() };
}

// --------------------------------------------------------------------------------------------- webhooks

export interface CreemEvent {
  /** Stays the same on Creem's automatic retries; a manual resend from the dashboard gets a new one. */
  id: string;
  eventType: string;
  /** Unix time in milliseconds. */
  created_at: number;
  object: Record<string, unknown>;
}

const sign = (body: string | Buffer, secret: string) => createHmac('sha256', secret).update(body).digest('hex');

/**
 * The event when `creem-signature` is the hex HMAC-SHA256 of the exact body with the webhook secret. Creem signs no
 * time, so an old request cannot be refused by age: a replay is harmless because every event is applied once and
 * only when newer than what the workspace has seen. Returns null without a secret; throws on a missing or bad
 * signature.
 */
export function verifyCreemWebhook(rawBody: Buffer | string, signature: string | undefined,
  secret = process.env['CREEM_WEBHOOK_SECRET']?.trim()): CreemEvent | null {
  if (!secret) return null;
  if (!signature) throw new Error('Missing webhook signature');
  const expected = Buffer.from(sign(rawBody, secret));
  const given = Buffer.from(signature.trim());
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) throw new Error('Bad webhook signature');
  const event = JSON.parse(rawBody.toString()) as CreemEvent;
  if (!event?.id || !event.eventType || !event.object || typeof event.object !== 'object') throw new Error('Not a Creem event');
  return event;
}

/** The signature header for `body`, for tests. */
export const signCreemWebhook = (body: string, secret: string) => sign(body, secret);
