import { Prisma, type PrismaClient, type Workspace } from '@prisma/client';
import { effectivePlan, watchFromNow } from '../billing-period.js';
import { SAAS_PLANS, type PlanTier } from '@clip-network/shared';
import {
  cancelCreemSubscriptionNow, creemBilledProductId, getCreemProductIdForPlan, resolvePlanTierFromCreemProduct, type CreemEvent, type CreemProduct,
} from '../integrations/creem.js';
import { normalizeCountry } from './geo-country.js';

/**
 * What a verified Creem webhook does to a workspace.
 *
 * Creem does not promise delivery order, retries an event up to 5 times (same `id`), and a manual resend from its
 * dashboard carries a new `id`. So each event is recorded under what it is about (the transaction, refund or
 * unpaid period), and a subscription's state is ordered by its own `updated_at`: the workspace keeps the time of
 * the newest state it applied (`billingEventAt`) and only a newer one may change its plan, status or linked
 * subscription. A model-based property test (property-models.test.ts) delivers random lifecycles shuffled and
 * duplicated and requires the same end state as in-order delivery.
 *
 * - subscription.paid: a PAID row for the transaction, and the subscription live with the plan paid for.
 * - subscription.active, update, trialing, scheduled_cancel: the subscription, its plan and status. A cancellation
 *   scheduled for the period end keeps the plan until subscription.canceled.
 * - subscription.past_due / unpaid / paused: past due, with a FAILED row the 7-day grace counts from. An email goes
 *   out when a payment failed (a pause is the customer's own choice, and its row carries no amount).
 * - subscription.canceled: back to Free, unlinked, when it is the newest state the workspace has seen.
 * - subscription.expired: ignored. It only says a period ended without payment and changes nothing in Creem.
 * - refund.created / dispute.created: a REFUNDED row for the money returned. A full refund or a dispute also does
 *   what the refund policy (/refunds) promises: the subscription is cancelled in Creem and the workspace moves to
 *   Free, when no newer state is known. A partial refund, or the refund Creem makes for the unused time of a
 *   smaller plan, only records the money.
 */

type Email = (message: {
  to: string; kind: 'PAYMENT_FAILED' | 'SUBSCRIPTION_CANCELLED' | 'SUBSCRIPTION_ACTIVATED'; workspaceName: string; planName?: string; actionUrl?: string;
}) => unknown;

type Ref<T> = string | T | null | undefined;

interface TransactionData {
  id: string;
  amount?: number | null;
  amount_paid?: number | null;
  currency?: string | null;
  tax_country?: string | null;
}

interface CustomerData { id: string; country?: string | null }

interface SubscriptionData {
  id: string;
  status?: string;
  product?: Ref<CreemProduct>;
  customer?: Ref<CustomerData>;
  items?: { product_id?: string | null }[] | null;
  metadata?: Record<string, unknown> | null;
  last_transaction?: TransactionData | null;
  current_period_end_date?: string | null;
  updated_at?: string | null;
}

/** A refund (refund_amount, refund_currency) or a dispute (amount, currency). */
interface ReturnedMoneyData {
  id: string;
  status?: string;
  refund_amount?: number | null;
  refund_currency?: string | null;
  amount?: number | null;
  currency?: string | null;
  transaction?: TransactionData | null;
  subscription?: Ref<SubscriptionData>;
  customer?: Ref<CustomerData>;
}

const idOf = (value: Ref<{ id: string }>) => (typeof value === 'string' ? value : value?.id) ?? null;
const objectOf = <T extends object>(value: Ref<T>) => (value && typeof value === 'object' ? value : null);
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

const validDate = (value: string | number | null | undefined) => {
  const at = value === null || value === undefined ? null : new Date(value);
  return at && !Number.isNaN(at.getTime()) ? at : null;
};

/** When Creem says the event happened; an unreadable time counts as now. */
export function eventTime(event: Pick<CreemEvent, 'created_at'>, now = new Date()) {
  return validDate(event.created_at) ?? now;
}

/** Database condition: this event is not older than the newest one the workspace applied. */
const notOlder = (at: Date) => ({ OR: [{ billingEventAt: null }, { billingEventAt: { lte: at } }] });

const PAST_DUE = new Set(['past_due', 'unpaid', 'paused']);

/**
 * Applies a subscription's state if this event is the newest the workspace has seen (compare-and-set, so two
 * webhooks handled at once cannot both win). Returns whether it was applied.
 */
async function applySubscriptionState(prisma: PrismaClient | Prisma.TransactionClient, workspace: Workspace, at: Date, state: {
  subscriptionId: string; customerId: string | null; tier: PlanTier | null; status: 'ACTIVE' | 'PAST_DUE';
}) {
  const plan = state.tier ? SAAS_PLANS[state.tier] : null;
  const before = await effectivePlan(prisma as PrismaClient, workspace);
  const applied = await prisma.workspace.updateMany({
    where: { id: workspace.id, ...notOlder(at) },
    data: {
      billingSubscriptionId: state.subscriptionId, billingProviderMode: 'CREEM', subscriptionStatus: state.status, billingEventAt: at,
      ...(state.customerId ? { billingCustomerId: state.customerId } : {}),
      // A new plan's limit keeps any referral extra clips earned this month.
      ...(plan ? { planTier: plan.id, monthlyClipLimit: plan.monthlyClipLimit + workspace.bonusClips } : {}),
    },
  });
  if (applied.count > 0 && state.status === 'ACTIVE' && plan?.automation && !before.plan.automation) await watchFromNow(prisma, workspace.id);
  return applied.count > 0;
}

/**
 * Country for a payment row: the billing country on the payment, else where the owner signed up, else their
 * latest sign-in. Two letters only, for the admin globe.
 */
async function paymentCountry(prisma: PrismaClient, workspaceId: string, billed: string | null | undefined) {
  const fromCreem = normalizeCountry(billed);
  if (fromCreem) return fromCreem;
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

/** Creem amounts are integers in the smallest currency unit (2900 is $29.00). */
export function creemAmountCents(value: number | string | null | undefined) {
  const amount = Number(value);
  return Number.isFinite(amount) && amount >= 0 ? Math.round(amount) : 0;
}

/** The plan a subscription bills for. An unknown product keeps the plan of a subscription already linked. */
async function tierOf(sub: SubscriptionData, workspace: Workspace): Promise<PlanTier | null> {
  const product = objectOf<CreemProduct>(sub.product);
  const billed = creemBilledProductId(sub);
  const find = () => resolvePlanTierFromCreemProduct(product && product.id === billed ? product : billed);
  let tier = find();
  if (!tier && billed) {
    // After a restart the store's products are not known yet: read them once, then look again.
    await getCreemProductIdForPlan('STARTER').catch(() => null);
    tier = find() ?? resolvePlanTierFromCreemProduct(product);
  }
  if (tier) return tier;
  // The checkout's own note of the plan is right only until the first plan change.
  const tagged = text(sub.metadata?.['planTier']);
  return workspace.billingSubscriptionId !== sub.id && tagged && tagged in SAAS_PLANS && tagged !== 'FREE' ? tagged as PlanTier : null;
}

/** How long after a plan change its settlement refund may arrive. */
const PLAN_CHANGE_REFUND_MS = 60 * 60 * 1000;

/** Whether this refund settles a plan change the customer just asked for, rather than ending the subscription. */
async function settlesPlanChange(prisma: PrismaClient, workspaceId: string, at: Date) {
  return Boolean(await prisma.auditLog.findFirst({
    where: { workspaceId, action: 'BILLING_PLAN_CHANGE_REQUESTED',
      createdAt: { gte: new Date(at.getTime() - PLAN_CHANGE_REFUND_MS), lte: new Date(at.getTime() + 60_000) } },
    select: { id: true },
  }));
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
  /** Ends a Creem subscription now; the default calls the Creem API. */
  cancelSubscription?: (subscriptionId: string) => Promise<unknown>;
}

export async function handleCreemEvent(prisma: PrismaClient, event: CreemEvent, deps: Deps) {
  try {
    return await applyCreemEvent(prisma, event, deps);
  } catch (error) {
    // The same event delivered twice at once: the second one loses the unique invoice row and changes nothing.
    if (isDuplicateEvent(error)) return { deduplicated: true };
    throw error;
  }
}

async function applyCreemEvent(prisma: PrismaClient, event: CreemEvent, deps: Deps) {
  if (event.eventType === 'subscription.expired') return { ignored: event.eventType };
  if (event.eventType.startsWith('subscription.')) return applySubscriptionEvent(prisma, event, deps);
  if (event.eventType === 'refund.created' || event.eventType === 'dispute.created') return applyReturnedMoney(prisma, event, deps);
  return { ignored: event.eventType };
}

const recorded = (prisma: PrismaClient, externalEventId: string) =>
  prisma.subscriptionInvoice.findUnique({ where: { externalEventId }, select: { id: true } });

async function applySubscriptionEvent(prisma: PrismaClient, event: CreemEvent, deps: Deps) {
  const sub = event.object as unknown as SubscriptionData;
  if (!sub.id) return { ignored: 'no subscription' };
  const happened = eventTime(event);
  // The time of the state in the payload, so a resent old event cannot pass for news.
  const at = validDate(sub.updated_at) ?? happened;
  const customerId = idOf(sub.customer);
  const workspace = await findWorkspace(prisma, { subscriptionId: sub.id, workspaceId: text(sub.metadata?.['workspaceId']), customerId });
  if (!workspace) return { ignored: 'no workspace' };
  const named = event.eventType.slice('subscription.'.length);
  const status = named === 'canceled' ? named : sub.status ?? named;

  if (event.eventType === 'subscription.paid') {
    const paid = sub.last_transaction ?? null;
    const externalEventId = paid?.id ? `paid:${paid.id}` : event.id;
    if (await recorded(prisma, externalEventId)) return { deduplicated: true };
    const tier = await tierOf(sub, workspace);
    const country = await paymentCountry(prisma, workspace.id, paid?.tax_country ?? objectOf<CustomerData>(sub.customer)?.country);
    // The money moved whatever the order: one row per transaction. The row and the subscription state commit
    // together, so a failure between them cannot leave a recorded payment whose plan Creem's retry then skips
    // as a duplicate.
    const applied = await prisma.$transaction(async (tx) => {
      await tx.subscriptionInvoice.create({ data: {
        workspaceId: workspace.id, externalEventId, planTier: tier ?? workspace.planTier,
        amountCents: creemAmountCents(paid?.amount_paid ?? paid?.amount), currency: (paid?.currency ?? 'USD').toUpperCase(),
        status: 'PAID', providerMode: 'CREEM', country, createdAt: happened,
      } });
      return applySubscriptionState(tx, workspace, at, { subscriptionId: sub.id, customerId, tier, status: 'ACTIVE' });
    });
    if (applied) await noteActivation(prisma, workspace, sub.id, tier, deps);
    return { workspaceId: workspace.id };
  }

  if (status === 'canceled') {
    const externalEventId = `canceled:${sub.id}`;
    if (await recorded(prisma, externalEventId)) return { deduplicated: true };
    // The newest state wins, whichever subscription is linked: a cancellation newer than everything the workspace
    // applied is the latest truth, an older one changes nothing. The plan change and its invoice row commit
    // together: a row without the change would make Creem's retry look like a duplicate and skip it.
    const ended = await prisma.$transaction(async (tx) => {
      const changed = await tx.workspace.updateMany({
        where: { id: workspace.id, ...notOlder(at) },
        data: { planTier: 'FREE', monthlyClipLimit: SAAS_PLANS.FREE.monthlyClipLimit, subscriptionStatus: 'CANCELLED', billingSubscriptionId: null, billingEventAt: at },
      });
      if (!changed.count) return false;
      await tx.subscriptionInvoice.create({ data: {
        workspaceId: workspace.id, externalEventId, planTier: workspace.planTier, amountCents: 0, status: 'CANCELLED', providerMode: 'CREEM',
      } });
      return true;
    });
    if (!ended) return { ignored: 'stale or not the current subscription' };
    if (workspace.billingSubscriptionId === sub.id) {
      const to = await ownerEmail(prisma, workspace.id);
      if (to) void deps.sendEmail({ to, kind: 'SUBSCRIPTION_CANCELLED', workspaceName: workspace.name });
      await prisma.conversionEvent.create({ data: {
        workspaceId: workspace.id, eventName: 'SUBSCRIPTION_CANCELLED', metadataJson: JSON.stringify({ subscriptionId: sub.id, planTier: workspace.planTier }),
      } });
    }
    return { workspaceId: workspace.id };
  }

  const tier = await tierOf(sub, workspace);
  if (!PAST_DUE.has(status)) {
    const applied = await applySubscriptionState(prisma, workspace, at, { subscriptionId: sub.id, customerId, tier, status: 'ACTIVE' });
    if (applied) await noteActivation(prisma, workspace, sub.id, tier, deps);
    return applied ? { workspaceId: workspace.id } : { ignored: 'stale' };
  }

  // One FAILED row per unpaid period, however many events (past_due, then unpaid) report it.
  const paused = status === 'paused';
  const externalEventId = `${paused ? 'paused' : 'unpaid'}:${sub.id}:${sub.current_period_end_date ?? event.id}`;
  const known = Boolean(await recorded(prisma, externalEventId));
  const product = objectOf<CreemProduct>(sub.product);
  const applied = await prisma.$transaction(async (tx) => {
    if (!known) {
      await tx.subscriptionInvoice.create({ data: {
        workspaceId: workspace.id, externalEventId, planTier: tier ?? workspace.planTier,
        amountCents: paused ? 0 : creemAmountCents(product?.price), currency: (product?.currency ?? 'USD').toUpperCase(),
        status: 'FAILED', providerMode: 'CREEM', createdAt: happened,
      } });
    }
    return applySubscriptionState(tx, workspace, at, { subscriptionId: sub.id, customerId, tier, status: 'PAST_DUE' });
  });
  if (applied && !known && !paused) {
    const to = await ownerEmail(prisma, workspace.id);
    if (to) void deps.sendEmail({ to, kind: 'PAYMENT_FAILED', workspaceName: workspace.name, actionUrl: `${deps.publicAppUrl}/settings/billing` });
  }
  return applied ? { workspaceId: workspace.id } : { ignored: 'stale' };
}

async function applyReturnedMoney(prisma: PrismaClient, event: CreemEvent, deps: Deps) {
  const money = event.object as unknown as ReturnedMoneyData;
  const dispute = event.eventType === 'dispute.created';
  if (!dispute && (money.status === 'failed' || money.status === 'canceled')) return { ignored: 'refund did not go through' };
  const externalEventId = `${dispute ? 'dispute' : 'refund'}:${money.id ?? event.id}`;
  if (await recorded(prisma, externalEventId)) return { deduplicated: true };
  const at = eventTime(event);
  const workspace = await findWorkspace(prisma, {
    workspaceId: text(objectOf<SubscriptionData>(money.subscription)?.metadata?.['workspaceId']),
    subscriptionId: idOf(money.subscription), customerId: idOf(money.customer),
  });
  if (!workspace) return { ignored: 'no workspace' };
  const returned = creemAmountCents(dispute ? money.amount : money.refund_amount);
  // refund_amount and the transaction's amount_paid are in the same currency.
  const full = dispute || (returned >= creemAmountCents(money.transaction?.amount_paid ?? money.transaction?.amount)
    && !(await settlesPlanChange(prisma, workspace.id, at)));
  const subscriptionId = workspace.billingSubscriptionId;
  const downgraded = await prisma.$transaction(async (tx) => {
    await tx.subscriptionInvoice.create({ data: {
      workspaceId: workspace.id, externalEventId, planTier: workspace.planTier, amountCents: returned,
      currency: ((dispute ? money.currency : money.refund_currency) ?? 'USD').toUpperCase(), status: 'REFUNDED', providerMode: 'CREEM',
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
    // failure is logged for a person to finish in the Creem dashboard rather than retried.
    try {
      await (deps.cancelSubscription ?? cancelCreemSubscriptionNow)(subscriptionId);
    } catch (error) {
      return { workspaceId: workspace.id, refunded: true, cancelFailed: error instanceof Error ? error.message : 'UnknownError' };
    }
  }
  if (downgraded) {
    await prisma.conversionEvent.create({ data: {
      workspaceId: workspace.id, eventName: 'SUBSCRIPTION_CANCELLED',
      metadataJson: JSON.stringify({ subscriptionId, planTier: workspace.planTier, reason: event.eventType }),
    } });
  }
  return { workspaceId: workspace.id, refunded: true, downgraded };
}
