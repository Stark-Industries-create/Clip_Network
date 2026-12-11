import { Prisma, type PrismaClient, type Workspace } from '@prisma/client';
import { SAAS_PLANS, type PlanTier } from '@clip-network/shared';
import { cancelDodoSubscriptionNow, getDodoPayment, resolvePlanTierFromDodoProduct, type DodoEvent } from '../integrations/dodo.js';
import { normalizeCountry } from './geo-country.js';

/**
 * What a verified Dodo Payments webhook does to a workspace.
 *
 * Dodo does not promise delivery order and retries an event up to 8 times (same `webhook-id`). Every event carries
 * the time it happened (`timestamp`), so the workspace keeps the time of the newest billing event it applied
 * (`billingEventAt`) and only a newer event may change its plan, status or linked subscription. Payments are
 * recorded once per event whatever the order. A model-based property test (property-models.test.ts) delivers random
 * lifecycles shuffled and duplicated and requires the same end state as in-order delivery.
 *
 * - subscription.* (active, renewed, plan_changed, updated, on_hold, past_due, paused, unpaused): the subscription,
 *   its plan and status, read from the subscription's own `status` (on_hold, past_due and paused are past due).
 * - subscription.cancelled / expired, or any subscription event whose status is cancelled or expired: back to Free,
 *   unlinked, when it is the newest event the workspace has seen. A cancellation scheduled for the period end keeps
 *   status active, so it changes nothing until Dodo ends the subscription.
 * - subscription.failed: the first payment never went through; nothing to undo.
 * - payment.succeeded: a PAID row and the subscription live; payment.failed on a subscription: a FAILED row (the
 *   7-day grace counts from it) and an email. A card declined inside the checkout has no subscription yet.
 * - refund.succeeded / dispute.lost: a REFUNDED row for the money returned. A full refund or a lost dispute also
 *   does what the refund policy (/refunds) promises: the subscription is cancelled in Dodo and the workspace moves
 *   to Free, when no newer billing event is known. A partial refund only records the money.
 */

type Email = (message: {
  to: string; kind: 'PAYMENT_FAILED' | 'SUBSCRIPTION_CANCELLED' | 'SUBSCRIPTION_ACTIVATED'; workspaceName: string; planName?: string; actionUrl?: string;
}) => unknown;

interface Customer { customer_id?: string | null }

interface SubscriptionData {
  subscription_id: string;
  status?: string;
  product_id?: string | null;
  customer?: Customer | null;
  metadata?: Record<string, unknown> | null;
}

interface RefundData {
  refund_id?: string | null;
  dispute_id?: string | null;
  payment_id?: string | null;
  amount?: number | string | null;
  currency?: string | null;
  is_partial?: boolean | null;
  customer?: Customer | null;
  metadata?: Record<string, unknown> | null;
}

interface PaymentData {
  payment_id: string;
  status?: string;
  subscription_id?: string | null;
  customer?: Customer | null;
  metadata?: Record<string, unknown> | null;
  currency?: string | null;
  total_amount?: number | string | null;
  billing?: { country?: string | null } | null;
  product_cart?: { product_id?: string | null }[] | null;
}

const text = (value: unknown) => (typeof value === 'string' && value ? value : null);

/** The workspace an event belongs to: the workspace named in metadata, then by subscription, then by customer. */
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

/** When Dodo says the event happened; an unreadable time counts as now. */
export function eventTime(event: Pick<DodoEvent, 'timestamp'>, now = new Date()) {
  const at = new Date(event.timestamp);
  return Number.isNaN(at.getTime()) ? now : at;
}

/** Database condition: this event is not older than the newest one the workspace applied. */
const notOlder = (at: Date) => ({ OR: [{ billingEventAt: null }, { billingEventAt: { lte: at } }] });

const PAST_DUE = new Set(['on_hold', 'past_due', 'paused']);
const ENDED = new Set(['cancelled', 'expired']);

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
      billingSubscriptionId: state.subscriptionId, billingProviderMode: 'DODO', subscriptionStatus: state.status, billingEventAt: at,
      ...(state.customerId ? { billingCustomerId: state.customerId } : {}),
      // A new plan's limit keeps any referral extra clips earned this month.
      ...(plan ? { planTier: plan.id, monthlyClipLimit: plan.monthlyClipLimit + workspace.bonusClips } : {}),
    },
  });
  return applied.count > 0;
}

/**
 * Country for a payment row: the billing country on the payment, else where the owner signed up, else their
 * latest sign-in. Two letters only, for the admin globe.
 */
async function paymentCountry(prisma: PrismaClient, workspaceId: string, payment: PaymentData) {
  const fromDodo = normalizeCountry(payment.billing?.country);
  if (fromDodo) return fromDodo;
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

/** Dodo amounts are integers in the smallest currency unit (2900 is $29.00). */
export function dodoAmountCents(value: number | string | null | undefined) {
  const amount = Number(value);
  return Number.isFinite(amount) && amount >= 0 ? Math.round(amount) : 0;
}

/** A plan from the product, else from the plan the checkout named. */
function tierOf(productId: string | null | undefined, metadata: Record<string, unknown> | null | undefined) {
  const tagged = text(metadata?.['planTier']);
  return resolvePlanTierFromDodoProduct(productId) ?? (tagged && tagged in SAAS_PLANS && tagged !== 'FREE' ? tagged as PlanTier : null);
}

/**
 * A workspace that just started paying: a SUBSCRIPTION_ACTIVATED funnel event and the "plan activated" email, once
 * per subscription. Plan changes on a subscription that was already paying are not a new activation.
 */
async function noteActivation(prisma: PrismaClient, workspace: Workspace, subscriptionId: string, tier: PlanTier | null, deps: { sendEmail: Email; publicAppUrl: string }) {
  if (!tier || tier === 'FREE') return;
  if (workspace.planTier !== 'FREE' && workspace.billingSubscriptionId === subscriptionId) return;
  const marker = `"subscriptionId":${JSON.stringify(subscriptionId)}`;
  const seen = await prisma.conversionEvent.findFirst({
    where: { workspaceId: workspace.id, eventName: 'SUBSCRIPTION_ACTIVATED', metadataJson: { contains: marker } }, select: { id: true },
  });
  if (seen) return;
  await prisma.conversionEvent.create({ data: {
    workspaceId: workspace.id, eventName: 'SUBSCRIPTION_ACTIVATED', metadataJson: JSON.stringify({ subscriptionId, planTier: tier }),
  } });
  const to = await ownerEmail(prisma, workspace.id);
  if (to) void deps.sendEmail({ to, kind: 'SUBSCRIPTION_ACTIVATED', workspaceName: workspace.name, planName: SAAS_PLANS[tier].name, actionUrl: `${deps.publicAppUrl}/settings/billing` });
}

const isDuplicateEvent = (error: unknown) =>
  error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';

interface Deps {
  sendEmail: Email; publicAppUrl: string;
  /** Ends a Dodo subscription now; the default calls the Dodo API. */
  cancelSubscription?: (subscriptionId: string) => Promise<unknown>;
}

export async function handleDodoEvent(prisma: PrismaClient, event: DodoEvent, deps: Deps) {
  try {
    return await applyDodoEvent(prisma, event, deps);
  } catch (error) {
    // The same event delivered twice at once: the second one loses the unique invoice row and changes nothing.
    if (isDuplicateEvent(error)) return { deduplicated: true };
    throw error;
  }
}

async function applyDodoEvent(prisma: PrismaClient, event: DodoEvent, deps: Deps) {
  // Events that write an invoice row are recorded once per event ID.
  if (await prisma.subscriptionInvoice.findUnique({ where: { externalEventId: event.event_id } })) {
    return { deduplicated: true };
  }
  const at = eventTime(event);

  if (event.type.startsWith('subscription.')) {
    const sub = event.data as unknown as SubscriptionData;
    if (!sub.subscription_id) return { ignored: 'no subscription' };
    if (event.type === 'subscription.failed' || sub.status === 'failed' || sub.status === 'pending') {
      return { ignored: 'subscription never started' };
    }
    const workspace = await findWorkspace(prisma, {
      subscriptionId: sub.subscription_id, workspaceId: text(sub.metadata?.['workspaceId']), customerId: sub.customer?.customer_id,
    });
    if (!workspace) return { ignored: 'no workspace' };

    // The payload holds the subscription's state, so its status decides; the event name only fills a missing one.
    const status = sub.status ?? (event.type === 'subscription.cancelled' ? 'cancelled' : event.type === 'subscription.expired' ? 'expired' : undefined);
    if (status && ENDED.has(status)) {
      // The newest event wins, whichever subscription is linked: a cancellation newer than everything the workspace
      // applied is the latest truth, an older one changes nothing. The plan change and its invoice row commit
      // together: a row without the change would make Dodo's retry look like a duplicate and skip it.
      const ended = await prisma.$transaction(async (tx) => {
        const changed = await tx.workspace.updateMany({
          where: { id: workspace.id, ...notOlder(at) },
          data: { planTier: 'FREE', monthlyClipLimit: SAAS_PLANS.FREE.monthlyClipLimit, subscriptionStatus: 'CANCELLED', billingSubscriptionId: null, billingEventAt: at },
        });
        if (!changed.count) return false;
        await tx.subscriptionInvoice.create({ data: {
          workspaceId: workspace.id, externalEventId: event.event_id, planTier: workspace.planTier,
          amountCents: 0, status: 'CANCELLED', providerMode: 'DODO',
        } });
        return true;
      });
      if (!ended) return { ignored: 'stale or not the current subscription' };
      if (workspace.billingSubscriptionId === sub.subscription_id) {
        const to = await ownerEmail(prisma, workspace.id);
        if (to) void deps.sendEmail({ to, kind: 'SUBSCRIPTION_CANCELLED', workspaceName: workspace.name });
        await prisma.conversionEvent.create({ data: {
          workspaceId: workspace.id, eventName: 'SUBSCRIPTION_CANCELLED', metadataJson: JSON.stringify({ subscriptionId: sub.subscription_id, planTier: workspace.planTier }),
        } });
      }
      return { workspaceId: workspace.id };
    }

    const pastDue = (status !== undefined && PAST_DUE.has(status)) || event.type === 'subscription.on_hold' || event.type === 'subscription.past_due';
    const tier = tierOf(sub.product_id, sub.metadata);
    const applied = await applySubscriptionState(prisma, workspace, at, {
      subscriptionId: sub.subscription_id, customerId: sub.customer?.customer_id ?? null, tier, status: pastDue ? 'PAST_DUE' : 'ACTIVE',
    });
    if (applied && !pastDue) await noteActivation(prisma, workspace, sub.subscription_id, tier, deps);
    return applied ? { workspaceId: workspace.id } : { ignored: 'stale' };
  }

  if (event.type === 'payment.succeeded' || event.type === 'payment.failed') {
    const payment = event.data as unknown as PaymentData;
    const failed = event.type === 'payment.failed';
    if (failed && !payment.subscription_id) return { ignored: 'checkout payment failure' };
    const workspace = await findWorkspace(prisma, {
      subscriptionId: payment.subscription_id, workspaceId: text(payment.metadata?.['workspaceId']), customerId: payment.customer?.customer_id,
    });
    if (!workspace) return { ignored: 'no workspace' };
    const country = await paymentCountry(prisma, workspace.id, payment);
    const tier = tierOf(payment.product_cart?.[0]?.product_id, payment.metadata);
    // The money moved whatever the order: one row per payment event. The row and the subscription state commit
    // together, so a failure between them cannot leave a recorded payment whose plan Dodo's retry then skips
    // as a duplicate.
    const marked = await prisma.$transaction(async (tx) => {
      await tx.subscriptionInvoice.create({ data: {
        workspaceId: workspace.id, externalEventId: event.event_id, planTier: tier ?? workspace.planTier,
        amountCents: dodoAmountCents(payment.total_amount),
        currency: (payment.currency ?? 'USD').toUpperCase(), status: failed ? 'FAILED' : 'PAID', providerMode: 'DODO',
        country,
      } });
      if (!payment.subscription_id) return false;
      // A failed renewal: that subscription, past due, when nothing newer is known. A succeeded payment: the
      // subscription is live with the plan paid for (it may arrive before subscription.active).
      return applySubscriptionState(tx, workspace, at, {
        subscriptionId: payment.subscription_id, customerId: payment.customer?.customer_id ?? null, tier, status: failed ? 'PAST_DUE' : 'ACTIVE',
      });
    });
    if (!failed && marked && payment.subscription_id) await noteActivation(prisma, workspace, payment.subscription_id, tier, deps);
    if (failed && marked) {
      const to = await ownerEmail(prisma, workspace.id);
      if (to) void deps.sendEmail({ to, kind: 'PAYMENT_FAILED', workspaceName: workspace.name, actionUrl: `${deps.publicAppUrl}/settings/billing` });
    }
    return { workspaceId: workspace.id };
  }

  if (event.type === 'refund.succeeded' || event.type === 'dispute.lost') {
    const refund = event.data as unknown as RefundData;
    let ids = { workspaceId: text(refund.metadata?.['workspaceId']), customerId: refund.customer?.customer_id ?? null, subscriptionId: null as string | null };
    let workspace = await findWorkspace(prisma, ids);
    if (!workspace && refund.payment_id) {
      // The payload names only the payment: ask Dodo which subscription and customer it belonged to. A failure
      // here throws, so Dodo retries the event later.
      const paid = await getDodoPayment(refund.payment_id);
      ids = { workspaceId: text(paid.metadata?.['workspaceId']), customerId: paid.customer?.customer_id ?? null, subscriptionId: paid.subscription_id ?? null };
      workspace = await findWorkspace(prisma, ids);
    }
    if (!workspace) return { ignored: 'no workspace' };
    // A lost dispute takes the whole payment back; a refund is full unless Dodo marks it partial.
    const full = event.type === 'dispute.lost' || refund.is_partial !== true;
    const subscriptionId = workspace.billingSubscriptionId;
    const downgraded = await prisma.$transaction(async (tx) => {
      await tx.subscriptionInvoice.create({ data: {
        workspaceId: workspace.id, externalEventId: event.event_id, planTier: workspace.planTier,
        amountCents: dodoAmountCents(refund.amount), currency: (refund.currency ?? 'USD').toUpperCase(), status: 'REFUNDED', providerMode: 'DODO',
      } });
      if (!full || workspace.planTier === 'FREE') return false;
      const changed = await tx.workspace.updateMany({
        where: { id: workspace.id, ...notOlder(at) },
        data: { planTier: 'FREE', monthlyClipLimit: SAAS_PLANS.FREE.monthlyClipLimit + workspace.bonusClips, subscriptionStatus: 'CANCELLED', billingSubscriptionId: null, billingEventAt: at },
      });
      return changed.count > 0;
    });
    if (downgraded && subscriptionId) {
      // Without this the subscription would renew and charge again. The workspace is already on Free, so a
      // failure is logged for a person to finish in the Dodo dashboard rather than retried.
      try {
        await (deps.cancelSubscription ?? cancelDodoSubscriptionNow)(subscriptionId);
      } catch (error) {
        return { workspaceId: workspace.id, refunded: true, cancelFailed: error instanceof Error ? error.message : 'UnknownError' };
      }
    }
    if (downgraded) {
      await prisma.conversionEvent.create({ data: {
        workspaceId: workspace.id, eventName: 'SUBSCRIPTION_CANCELLED',
        metadataJson: JSON.stringify({ subscriptionId, planTier: workspace.planTier, reason: event.type }),
      } });
    }
    return { workspaceId: workspace.id, refunded: true, downgraded };
  }

  return { ignored: event.type };
}
