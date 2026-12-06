import { Prisma, type PrismaClient, type Workspace } from '@prisma/client';
import { SAAS_PLANS, type PlanTier } from '@clip-network/shared';
import { resolvePlanTierFromPaddlePrice, type PaddleEvent } from '../integrations/paddle.js';
import { normalizeCountry } from './geo-country.js';

/**
 * What a verified Paddle webhook does to a workspace.
 *
 * Paddle does not promise delivery order and may deliver an event more than once. Every subscription event (and
 * every transaction of a subscription) carries the subscription's state at `occurred_at`, so the workspace keeps
 * the time of the newest billing event it applied (`billingEventAt`) and only a newer event may change its plan,
 * status or linked subscription. Payments are recorded once per event whatever the order. A model-based property
 * test (property-models.test.ts) delivers random lifecycles shuffled and duplicated and requires the same end state
 * as in-order delivery; it found that a cancellation arriving after the next subscription's creation left a paying
 * customer on Free.
 *
 * - subscription.created / updated / past_due (and transaction.completed): the subscription, its plan and status.
 *   A newer subscription replaces an older one (checkout never starts a second one while one is live).
 * - subscription.canceled: back to Free, unlinked, when it is the newest event the workspace has seen.
 * - transaction.completed: a PAID row; transaction.payment_failed on a subscription: a FAILED row (the 7-day grace
 *   counts from it) and an email. A card declined inside the checkout has no subscription yet: nothing to record.
 */

type Email = (message: { to: string; kind: 'PAYMENT_FAILED' | 'SUBSCRIPTION_CANCELLED'; workspaceName: string; actionUrl?: string }) => unknown;

interface SubscriptionData {
  id: string;
  status?: string;
  customer_id?: string | null;
  custom_data?: Record<string, unknown> | null;
  items?: { price?: { id?: string; custom_data?: Record<string, unknown> | null } | null }[];
}

interface TransactionData {
  id: string;
  status?: string;
  customer_id?: string | null;
  subscription_id?: string | null;
  custom_data?: Record<string, unknown> | null;
  currency_code?: string | null;
  details?: { totals?: { grand_total?: string | null; total?: string | null } | null } | null;
  items?: { price?: { id?: string; custom_data?: Record<string, unknown> | null } | null }[];
  // Present when the webhook includes the billing address (Paddle Billing `address`), or on older payloads.
  address?: { country_code?: string | null } | null;
  billing_details?: { address?: { country_code?: string | null } | null } | null;
}

const text = (value: unknown) => (typeof value === 'string' && value ? value : null);

/** The workspace an event belongs to: the workspace named in custom data, then by subscription, then by customer. */
async function findWorkspace(prisma: PrismaClient, ids: { subscriptionId?: string | null | undefined; workspaceId?: string | null | undefined; customerId?: string | null | undefined }) {
  if (ids.workspaceId) {
    const byId = await prisma.workspace.findUnique({ where: { id: ids.workspaceId } });
    if (byId) return byId;
  }
  if (ids.subscriptionId) {
    const bySubscription = await prisma.workspace.findFirst({ where: { billingSubscriptionId: ids.subscriptionId } });
    if (bySubscription) return bySubscription;
  }
  if (ids.customerId) return prisma.workspace.findFirst({ where: { billingCustomerId: ids.customerId } });
  return null;
}

/** When Paddle says the event happened; an unreadable time counts as now. */
export function eventTime(event: Pick<PaddleEvent, 'occurred_at'>, now = new Date()) {
  const at = new Date(event.occurred_at);
  return Number.isNaN(at.getTime()) ? now : at;
}

/** Database condition: this event is not older than the newest one the workspace applied. */
const notOlder = (at: Date) => ({ OR: [{ billingEventAt: null }, { billingEventAt: { lte: at } }] });

const statusOf = (status: string | undefined) => (status === 'past_due' || status === 'paused' ? 'PAST_DUE' : 'ACTIVE');

/**
 * Applies a subscription's state if this event is the newest the workspace has seen (compare-and-set, so two
 * webhooks handled at once cannot both win). Returns whether it was applied.
 */
async function applySubscriptionState(prisma: PrismaClient | Prisma.TransactionClient, workspace: Workspace, at: Date, state: {
  subscriptionId: string; customerId: string | null; tier: PlanTier | null; status: 'ACTIVE' | 'PAST_DUE';
}) {
  const plan = state.tier ? SAAS_PLANS[state.tier] : null;
  const applied = await prisma.workspace.updateMany({
    where: { id: workspace.id, ...notOlder(at) },
    data: {
      billingSubscriptionId: state.subscriptionId, billingProviderMode: 'PADDLE', subscriptionStatus: state.status, billingEventAt: at,
      ...(state.customerId ? { billingCustomerId: state.customerId } : {}),
      ...(plan ? { planTier: plan.id, monthlyClipLimit: plan.monthlyClipLimit } : {}),
    },
  });
  return applied.count > 0;
}

/**
 * Country for a payment row: the billing address on the event when Paddle sends one, else where the owner
 * signed up, else their latest sign-in. Two letters only, for the admin globe.
 */
async function paymentCountry(prisma: PrismaClient, workspaceId: string, txn: TransactionData) {
  const fromPaddle = normalizeCountry(txn.address?.country_code ?? txn.billing_details?.address?.country_code);
  if (fromPaddle) return fromPaddle;
  const owner = await prisma.workspaceMember.findFirst({
    where: { workspaceId, role: 'OWNER' },
    select: { user: { select: { signupCountry: true, sessions: { where: { country: { not: null } }, orderBy: { createdAt: 'desc' }, take: 1, select: { country: true } } } } },
  });
  return owner?.user.signupCountry ?? owner?.user.sessions[0]?.country ?? null;
}

async function ownerEmail(prisma: PrismaClient, workspaceId: string) {
  const owner = await prisma.workspaceMember.findFirst({ where: { workspaceId, role: 'OWNER' }, include: { user: true } });
  return owner?.user.email ?? null;
}

/** Paddle totals are strings in minor units ("2900" is $29.00). */
export function paddleAmountCents(value: string | null | undefined) {
  const amount = Number(value);
  return Number.isFinite(amount) && amount >= 0 ? Math.round(amount) : 0;
}

/** A plan from the price, else from the plan the checkout named. */
function tierOf(price: { id?: string; custom_data?: Record<string, unknown> | null } | null | undefined, custom: Record<string, unknown> | null | undefined) {
  const tagged = text(custom?.['planTier']);
  return resolvePlanTierFromPaddlePrice(price) ?? (tagged && tagged in SAAS_PLANS && tagged !== 'FREE' ? tagged as PlanTier : null);
}

const isDuplicateEvent = (error: unknown) =>
  error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';

export async function handlePaddleEvent(prisma: PrismaClient, event: PaddleEvent, deps: { sendEmail: Email; publicAppUrl: string }) {
  try {
    return await applyPaddleEvent(prisma, event, deps);
  } catch (error) {
    // The same event delivered twice at once: the second one loses the unique invoice row and changes nothing.
    if (isDuplicateEvent(error)) return { deduplicated: true };
    throw error;
  }
}

async function applyPaddleEvent(prisma: PrismaClient, event: PaddleEvent, deps: { sendEmail: Email; publicAppUrl: string }) {
  // Events that write an invoice row are recorded once per event ID.
  if (await prisma.subscriptionInvoice.findUnique({ where: { externalEventId: event.event_id } })) {
    return { deduplicated: true };
  }
  const at = eventTime(event);

  if (event.event_type.startsWith('subscription.')) {
    const sub = event.data as unknown as SubscriptionData;
    const workspace = await findWorkspace(prisma, {
      subscriptionId: sub.id, workspaceId: text(sub.custom_data?.['workspaceId']), customerId: sub.customer_id,
    });
    if (!workspace) return { ignored: 'no workspace' };

    if (event.event_type === 'subscription.canceled' || sub.status === 'canceled') {
      // The newest event wins, whichever subscription is linked: a cancellation newer than everything the workspace
      // applied is the latest truth (property-models.test.ts found a second subscription's cancellation arriving
      // before its creation, which left the workspace on a paid plan). An older one changes nothing.
      // The plan change and its invoice row commit together: a row without the change would make Paddle's retry
      // look like a duplicate and skip it.
      const ended = await prisma.$transaction(async (tx) => {
        const changed = await tx.workspace.updateMany({
          where: { id: workspace.id, ...notOlder(at) },
          data: { planTier: 'FREE', monthlyClipLimit: SAAS_PLANS.FREE.monthlyClipLimit, subscriptionStatus: 'CANCELLED', billingSubscriptionId: null, billingEventAt: at },
        });
        if (!changed.count) return false;
        await tx.subscriptionInvoice.create({ data: {
          workspaceId: workspace.id, externalEventId: event.event_id, planTier: workspace.planTier,
          amountCents: 0, status: 'CANCELLED', providerMode: 'PADDLE',
        } });
        return true;
      });
      if (!ended) return { ignored: 'stale or not the current subscription' };
      if (workspace.billingSubscriptionId === sub.id) {
        const to = await ownerEmail(prisma, workspace.id);
        if (to) void deps.sendEmail({ to, kind: 'SUBSCRIPTION_CANCELLED', workspaceName: workspace.name });
      }
      return { workspaceId: workspace.id };
    }

    const applied = await applySubscriptionState(prisma, workspace, at, {
      subscriptionId: sub.id, customerId: sub.customer_id ?? null, tier: tierOf(sub.items?.[0]?.price, sub.custom_data),
      status: event.event_type === 'subscription.past_due' ? 'PAST_DUE' : statusOf(sub.status),
    });
    return applied ? { workspaceId: workspace.id } : { ignored: 'stale' };
  }

  if (event.event_type === 'transaction.completed' || event.event_type === 'transaction.payment_failed') {
    const txn = event.data as unknown as TransactionData;
    const failed = event.event_type === 'transaction.payment_failed';
    if (failed && !txn.subscription_id) return { ignored: 'checkout payment failure' };
    const workspace = await findWorkspace(prisma, {
      subscriptionId: txn.subscription_id, workspaceId: text(txn.custom_data?.['workspaceId']), customerId: txn.customer_id,
    });
    if (!workspace) return { ignored: 'no workspace' };
    const country = await paymentCountry(prisma, workspace.id, txn);
    const tier = tierOf(txn.items?.[0]?.price, txn.custom_data);
    // The money moved whatever the order: one row per payment event. The row and the subscription state commit
    // together, so a failure between them cannot leave a recorded payment whose plan Paddle's retry then skips
    // as a duplicate.
    const marked = await prisma.$transaction(async (tx) => {
      await tx.subscriptionInvoice.create({ data: {
        workspaceId: workspace.id, externalEventId: event.event_id, planTier: workspace.planTier,
        amountCents: paddleAmountCents(txn.details?.totals?.grand_total ?? txn.details?.totals?.total),
        currency: (txn.currency_code ?? 'USD').toUpperCase(), status: failed ? 'FAILED' : 'PAID', providerMode: 'PADDLE',
        country,
      } });
      if (!txn.subscription_id) return false;
      // A failed renewal: that subscription, past due, when nothing newer is known. A completed payment: the
      // subscription is live with the plan paid for (it may arrive before subscription.created).
      return applySubscriptionState(tx, workspace, at, {
        subscriptionId: txn.subscription_id, customerId: txn.customer_id ?? null, tier, status: failed ? 'PAST_DUE' : 'ACTIVE',
      });
    });
    if (failed && marked) {
      const to = await ownerEmail(prisma, workspace.id);
      if (to) void deps.sendEmail({ to, kind: 'PAYMENT_FAILED', workspaceName: workspace.name, actionUrl: `${deps.publicAppUrl}/settings/billing` });
    }
    return { workspaceId: workspace.id };
  }

  return { ignored: event.event_type };
}
