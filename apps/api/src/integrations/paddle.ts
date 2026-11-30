import { createHmac, timingSafeEqual } from 'node:crypto';
import { SAAS_PLANS, type PlanTier } from '@clip-network/shared';

/**
 * Paddle Billing (merchant of record): Paddle sells the subscription, collects and files sales tax and VAT,
 * and pays out. This module talks to the Paddle API with fetch (no SDK) and verifies its webhooks.
 *
 * Settings (environment or Integrations in the admin, PADDLE_*):
 * - PADDLE_API_KEY: server key (`pdl_live_apikey_…` or `pdl_sdbx_apikey_…`).
 * - PADDLE_CLIENT_TOKEN: public token for Paddle.js in the browser (`live_…` or `test_…`).
 * - PADDLE_WEBHOOK_SECRET: the notification destination's secret key (`pdl_ntfset_…`), set by "Create webhook".
 * - PADDLE_ENVIRONMENT: `sandbox` or `production`; by default read from the API key.
 * - PADDLE_PRICE_STARTER / _PRO / _ENTERPRISE: optional price IDs (`pri_…`); otherwise created from the plans.
 */

const PAID_TIERS = ['STARTER', 'PRO', 'ENTERPRISE'] as const;
type PaidTier = typeof PAID_TIERS[number];

export function paddleApiKey() {
  const key = process.env['PADDLE_API_KEY']?.trim();
  return key && /^(pdl_(live|sdbx)_apikey_[\w-]{10,}|[a-f0-9]{40,64})$/i.test(key) ? key : null;
}

export function isPaddleConfigured() {
  return Boolean(paddleApiKey());
}

export function paddleEnvironment(): 'sandbox' | 'production' {
  const explicit = process.env['PADDLE_ENVIRONMENT']?.trim().toLowerCase();
  if (explicit === 'sandbox' || explicit === 'production') return explicit;
  return paddleApiKey()?.startsWith('pdl_sdbx_') ? 'sandbox' : 'production';
}

function apiBase() {
  return paddleEnvironment() === 'sandbox' ? 'https://sandbox-api.paddle.com' : 'https://api.paddle.com';
}

/** What the browser needs to open Paddle checkout. Null when no client token is set. */
export function paddleClientConfig() {
  const token = process.env['PADDLE_CLIENT_TOKEN']?.trim();
  if (!token || !/^(live|test)_\w{10,}$/.test(token)) return null;
  return { clientToken: token, environment: paddleEnvironment() };
}

export class PaddleApiError extends Error {
  constructor(readonly status: number, readonly code: string | null, message: string) {
    super(message);
  }
}

type FetchImpl = typeof fetch;
let fetchImpl: FetchImpl = (...args) => fetch(...args);
/** For tests. */
export function setPaddleFetch(impl: FetchImpl | null) {
  fetchImpl = impl ?? ((...args) => fetch(...args));
}

async function paddle<T>(method: 'GET' | 'POST' | 'PATCH', path: string, body?: unknown): Promise<T> {
  const key = paddleApiKey();
  if (!key) throw new PaddleApiError(0, 'not_configured', 'Paddle is not set up.');
  const response = await fetchImpl(`${apiBase()}${path}`, {
    method,
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', 'Paddle-Version': '1' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(20_000),
  });
  const json = await response.json().catch(() => ({})) as { data?: T; error?: { code?: string; detail?: string } };
  if (!response.ok) {
    throw new PaddleApiError(response.status, json.error?.code ?? null, json.error?.detail?.slice(0, 300) || `Paddle answered ${response.status}.`);
  }
  return json.data as T;
}

// ----------------------------------------------------------------------------------------------- prices

interface PaddlePrice {
  id: string;
  status: string;
  product_id: string;
  unit_price: { amount: string; currency_code: string };
  billing_cycle: { interval: string; frequency: number } | null;
  custom_data: Record<string, string> | null;
}

const lookupKey = (tier: PaidTier) => `clip_network_${tier.toLowerCase()}_monthly`;
const resolvedPrices = new Map<PaidTier, string>();
let resolvedFor = '';

function configuredPriceId(tier: PaidTier) {
  const id = process.env[`PADDLE_PRICE_${tier}`]?.trim();
  return id && /^pri_\w+$/.test(id) ? id : null;
}

function priceCache() {
  // A different key (another account or environment) has different prices.
  const key = paddleApiKey() ?? '';
  if (key !== resolvedFor) {
    resolvedPrices.clear();
    resolvedFor = key;
  }
  return resolvedPrices;
}

/**
 * The Paddle price of a plan: the configured ID, else the monthly price this app created earlier (found by
 * its custom data), else a new product and price made from the plan (tax category SaaS).
 */
export async function getPaddlePriceIdForPlan(planTier: PlanTier): Promise<string | null> {
  if (!(PAID_TIERS as readonly string[]).includes(planTier)) return null;
  const tier = planTier as PaidTier;
  const configured = configuredPriceId(tier);
  if (configured) return configured;
  if (!isPaddleConfigured()) return null;
  const cache = priceCache();
  const cached = cache.get(tier);
  if (cached) return cached;
  const plan = SAAS_PLANS[tier];
  const amount = String(Math.round(plan.priceMonthlyUsd * 100));
  const prices = await paddle<PaddlePrice[]>('GET', '/prices?status=active&per_page=200');
  let price = prices.find((p) => p.custom_data?.['lookupKey'] === lookupKey(tier)
    && p.unit_price.amount === amount && p.unit_price.currency_code === 'USD');
  if (!price) {
    const product = await paddle<{ id: string }>('POST', '/products', {
      name: `Clip Network ${plan.name}`, tax_category: 'saas', custom_data: { planTier: tier },
    });
    price = await paddle<PaddlePrice>('POST', '/prices', {
      product_id: product.id, description: `${plan.name} monthly`,
      unit_price: { amount, currency_code: 'USD' }, billing_cycle: { interval: 'month', frequency: 1 },
      custom_data: { planTier: tier, lookupKey: lookupKey(tier) },
    });
  }
  cache.set(tier, price.id);
  return price.id;
}

export async function ensurePaddlePlanPrices() {
  const result: Record<string, string | null> = {};
  for (const tier of PAID_TIERS) result[tier] = await getPaddlePriceIdForPlan(tier);
  return result;
}

/** The plan of a Paddle price: configured or created IDs first, then the price's own custom data. */
export function resolvePlanTierFromPaddlePrice(price: { id?: string | null; custom_data?: Record<string, unknown> | null } | null | undefined): PlanTier | null {
  if (!price?.id) return null;
  for (const tier of PAID_TIERS) {
    if (price.id === configuredPriceId(tier) || price.id === resolvedPrices.get(tier)) return tier;
  }
  const tagged = price.custom_data?.['planTier'];
  return typeof tagged === 'string' && (PAID_TIERS as readonly string[]).includes(tagged) ? tagged as PlanTier : null;
}

// ----------------------------------------------------------------------------------- customers, checkout

/** The Paddle customer for this email: an existing one is reused (Paddle allows one per email). */
export async function ensurePaddleCustomer(email: string, name: string) {
  const existing = await paddle<{ id: string }[]>('GET', `/customers?email=${encodeURIComponent(email)}`);
  if (existing[0]) return existing[0].id;
  try {
    const created = await paddle<{ id: string }>('POST', '/customers', { email, name: name.slice(0, 100) });
    return created.id;
  } catch (error) {
    // Created at the same moment by another request: read it back.
    if (error instanceof PaddleApiError && error.code === 'customer_already_exists') {
      const again = await paddle<{ id: string }[]>('GET', `/customers?email=${encodeURIComponent(email)}`);
      if (again[0]) return again[0].id;
    }
    throw error;
  }
}

/**
 * A draft transaction for the plan, opened in the browser with Paddle.js (`Paddle.Checkout.open({ transactionId })`).
 * `custom_data` carries the workspace; Paddle copies it to the subscription the payment creates.
 */
export async function createPaddleCheckout(params: {
  workspaceId: string; workspaceName: string; customerEmail: string; existingCustomerId?: string | null;
  planTier: PlanTier; publicAppUrl: string;
}): Promise<{ transactionId: string; customerId: string; checkoutUrl: string | null } | null> {
  const priceId = await getPaddlePriceIdForPlan(params.planTier);
  if (!priceId) return null;
  const customerId = params.existingCustomerId || await ensurePaddleCustomer(params.customerEmail, params.workspaceName);
  const transaction = await paddle<{ id: string; checkout?: { url?: string | null } | null }>('POST', '/transactions', {
    items: [{ price_id: priceId, quantity: 1 }],
    customer_id: customerId,
    collection_mode: 'automatic',
    custom_data: { workspaceId: params.workspaceId, planTier: params.planTier },
    // Paddle's own links (payment method updates) come back to the billing page, which opens the checkout.
    checkout: { url: `${params.publicAppUrl}/settings/billing` },
  });
  return { transactionId: transaction.id, customerId, checkoutUrl: transaction.checkout?.url ?? null };
}

/** Moves an existing subscription to another plan, charged pro rata now. Paddle then sends subscription.updated. */
export async function changePaddleSubscriptionPlan(subscriptionId: string, planTier: PlanTier) {
  const priceId = await getPaddlePriceIdForPlan(planTier);
  if (!priceId) return null;
  return paddle<{ id: string; status: string }>('PATCH', `/subscriptions/${encodeURIComponent(subscriptionId)}`, {
    items: [{ price_id: priceId, quantity: 1 }],
    proration_billing_mode: 'prorated_immediately',
  });
}

/** Paddle's customer portal (invoices, payment method, cancel) for this customer. */
export async function createPaddlePortalSession(customerId: string, subscriptionId?: string | null) {
  const session = await paddle<{ urls: { general: { overview: string } } }>('POST',
    `/customers/${encodeURIComponent(customerId)}/portal-sessions`,
    subscriptionId ? { subscription_ids: [subscriptionId] } : {});
  return { portalUrl: session.urls.general.overview };
}

interface PaddleSubscription {
  id: string;
  status: string;
  current_billing_period?: { ends_at: string } | null;
  scheduled_change?: { action: string; effective_at: string } | null;
}

/**
 * Cancels at the end of the paid period (what the Terms promise): the plan stays until Paddle sends
 * subscription.canceled. Returns when access ends.
 */
export async function schedulePaddleCancellation(subscriptionId: string): Promise<{ periodEnd: Date | null; alreadyEnded: boolean }> {
  const current = await paddle<PaddleSubscription>('GET', `/subscriptions/${encodeURIComponent(subscriptionId)}`);
  if (current.status === 'canceled') return { periodEnd: null, alreadyEnded: true };
  const updated = current.scheduled_change?.action === 'cancel'
    ? current
    : await paddle<PaddleSubscription>('POST', `/subscriptions/${encodeURIComponent(subscriptionId)}/cancel`, { effective_from: 'next_billing_period' });
  const end = updated.scheduled_change?.effective_at ?? updated.current_billing_period?.ends_at ?? null;
  return { periodEnd: end ? new Date(end) : null, alreadyEnded: false };
}

/** Ends the subscription now (workspace deletion). */
export async function cancelPaddleSubscriptionNow(subscriptionId: string) {
  const current = await paddle<PaddleSubscription>('GET', `/subscriptions/${encodeURIComponent(subscriptionId)}`);
  if (current.status === 'canceled') return;
  await paddle('POST', `/subscriptions/${encodeURIComponent(subscriptionId)}/cancel`, { effective_from: 'immediately' });
}

// ------------------------------------------------------------------------------------- admin helpers

export const PADDLE_WEBHOOK_EVENTS = [
  'transaction.completed', 'transaction.payment_failed',
  'subscription.created', 'subscription.updated', 'subscription.past_due', 'subscription.canceled',
];

/** Registers this server's webhook as a Paddle notification destination and returns its secret key. */
export async function createPaddleWebhook(publicApiUrl: string) {
  const url = new URL('/api/v1/billing/webhook/paddle', publicApiUrl).href;
  const existing = await paddle<{ id: string; destination: string; active: boolean }[]>('GET', '/notification-settings');
  for (const setting of existing) {
    // The secret is only shown at creation, so an earlier destination for this URL is switched off.
    if (setting.destination === url && setting.active) {
      await paddle('PATCH', `/notification-settings/${encodeURIComponent(setting.id)}`, { active: false });
    }
  }
  const created = await paddle<{ id: string; endpoint_secret_key: string }>('POST', '/notification-settings', {
    description: 'Clip Network subscriptions', destination: url, type: 'url', api_version: 1,
    subscribed_events: PADDLE_WEBHOOK_EVENTS, include_sensitive_fields: false,
  });
  return { url, secret: created.endpoint_secret_key, id: created.id };
}

/** Confirms the key works (listing event types needs only a valid key). */
export async function checkPaddleAccount() {
  await paddle('GET', '/event-types');
  return { environment: paddleEnvironment(), clientToken: Boolean(paddleClientConfig()) };
}

// --------------------------------------------------------------------------------------------- webhooks

export interface PaddleEvent {
  event_id: string;
  event_type: string;
  occurred_at: string;
  data: Record<string, unknown> & { id: string };
}

/** Webhooks signed longer ago than this are refused, so a captured request cannot be replayed later. */
const SIGNATURE_TOLERANCE_SEC = 300;

/**
 * The event when `Paddle-Signature` (`ts=…;h1=…`) is an HMAC-SHA256 of `ts:body` with the webhook secret.
 * Returns null without a secret; throws on a missing, bad or stale signature. Pure apart from the clock.
 */
export function verifyPaddleWebhook(rawBody: Buffer | string, header: string | undefined, now = Date.now(),
  secret = process.env['PADDLE_WEBHOOK_SECRET']?.trim()): PaddleEvent | null {
  if (!secret) return null;
  if (!header) throw new Error('Missing Paddle-Signature');
  const parts = header.split(';').map((part) => part.trim());
  const ts = Number(parts.find((part) => part.startsWith('ts='))?.slice(3));
  if (!Number.isInteger(ts) || Math.abs(now / 1000 - ts) > SIGNATURE_TOLERANCE_SEC) throw new Error('Stale Paddle signature');
  const body = typeof rawBody === 'string' ? rawBody : rawBody.toString('utf8');
  const expected = createHmac('sha256', secret).update(`${ts}:${body}`).digest();
  // Paddle may send several h1 values while it rotates secrets.
  const ok = parts.filter((part) => part.startsWith('h1=')).some((part) => {
    const given = Buffer.from(part.slice(3), 'hex');
    return given.length === expected.length && timingSafeEqual(given, expected);
  });
  if (!ok) throw new Error('Bad Paddle signature');
  const event = JSON.parse(body) as PaddleEvent;
  if (!event?.event_id || !event.event_type || !event.data?.id) throw new Error('Not a Paddle event');
  return event;
}

/** A Paddle signature header for `body`, for tests. */
export function signPaddleWebhook(body: string, secret: string, ts = Math.floor(Date.now() / 1000)) {
  return `ts=${ts};h1=${createHmac('sha256', secret).update(`${ts}:${body}`).digest('hex')}`;
}
