import type { PrismaClient, Workspace } from '@prisma/client';
import { SAAS_PLANS, type PlanTier } from '@clip-network/shared';
import { resolvePlanTierFromPaddlePrice, type PaddleEvent } from '../integrations/paddle.js';

/**
 * What a verified Paddle webhook does to a workspace. Paddle does not promise delivery order and may deliver an
 * event more than once, so every step is safe to repeat and only the workspace's current subscription may change
 * its plan:
 * - subscription.created: links the subscription and sets the plan (also done by the first transaction.completed,
 *   whichever comes first).
 * - subscription.updated: plan (after a plan change) and status, for the linked subscription only.
 * - subscription.past_due: PAST_DUE.
 * - subscription.canceled: back to Free, the subscription unlinked.
 * - transaction.completed: one PAID invoice row per transaction, status ACTIVE.
 * - transaction.payment_failed on a subscription: one FAILED row (the 7-day grace counts from it) and an email.
 *   A card declined inside the checkout has no subscription yet; the buyer sees that in the checkout itself.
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
}

const text = (value: unknown) => (typeof value === 'string' && value ? value : null);

/** The workspace an event belongs to: by subscription, then the workspace named in custom data, then by customer. */
async function findWorkspace(prisma: PrismaClient, ids: { subscriptionId?: string | null | undefined; workspaceId?: string | null | undefined; customerId?: string | null | undefined }) {
  if (ids.subscriptionId) {
    const bySubscription = await prisma.workspace.findFirst({ where: { billingSubscriptionId: ids.subscriptionId } });
    if (bySubscription) return bySubscription;
  }
  if (ids.workspaceId) {
    const byId = await prisma.workspace.findUnique({ where: { id: ids.workspaceId } });
    if (byId) return byId;
  }
  if (ids.customerId) return prisma.workspace.findFirst({ where: { billingCustomerId: ids.customerId } });
  return null;
}

/** Links a new subscription when the workspace has none (or only a cancelled one). Never takes over a live one. */
async function linkSubscription(prisma: PrismaClient, workspace: Workspace, subscriptionId: string, customerId: string | null, tier: PlanTier | null) {
  const open = !workspace.billingSubscriptionId || workspace.subscriptionStatus === 'CANCELLED';
  if (!open && workspace.billingSubscriptionId !== subscriptionId) return false;
  const plan = tier ? SAAS_PLANS[tier] : null;
  await prisma.workspace.updateMany({
    where: { id: workspace.id, OR: [{ billingSubscriptionId: null }, { billingSubscriptionId: subscriptionId }, { subscriptionStatus: 'CANCELLED' }] },
    data: {
      billingSubscriptionId: subscriptionId, billingProviderMode: 'PADDLE', subscriptionStatus: 'ACTIVE',
      ...(customerId ? { billingCustomerId: customerId } : {}),
      ...(plan ? { planTier: plan.id, monthlyClipLimit: plan.monthlyClipLimit } : {}),
    },
  });
  return true;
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

export async function handlePaddleEvent(prisma: PrismaClient, event: PaddleEvent, deps: { sendEmail: Email; publicAppUrl: string }) {
  // Events that write an invoice row are recorded once per event ID.
  if (await prisma.subscriptionInvoice.findUnique({ where: { externalEventId: event.event_id } })) {
    return { deduplicated: true };
  }

  if (event.event_type.startsWith('subscription.')) {
    const sub = event.data as unknown as SubscriptionData;
    const workspace = await findWorkspace(prisma, {
      subscriptionId: sub.id, workspaceId: text(sub.custom_data?.['workspaceId']), customerId: sub.customer_id,
    });
    if (!workspace) return { ignored: 'no workspace' };
    const tier = resolvePlanTierFromPaddlePrice(sub.items?.[0]?.price);

    if (event.event_type === 'subscription.created') {
      await linkSubscription(prisma, workspace, sub.id, sub.customer_id ?? null, tier);
    } else if (event.event_type === 'subscription.updated') {
      // Ended subscriptions are handled by subscription.canceled, which moves the workspace to Free.
      if (sub.status !== 'canceled') {
        const plan = tier ? SAAS_PLANS[tier] : null;
        await prisma.workspace.updateMany({
          where: { id: workspace.id, billingSubscriptionId: sub.id },
          data: {
            subscriptionStatus: sub.status === 'active' || sub.status === 'trialing' ? 'ACTIVE' : 'PAST_DUE',
            ...(plan ? { planTier: plan.id, monthlyClipLimit: plan.monthlyClipLimit } : {}),
          },
        });
      }
    } else if (event.event_type === 'subscription.past_due') {
      await prisma.workspace.updateMany({ where: { id: workspace.id, billingSubscriptionId: sub.id }, data: { subscriptionStatus: 'PAST_DUE' } });
    } else if (event.event_type === 'subscription.canceled') {
      if (workspace.billingSubscriptionId !== sub.id) return { ignored: 'not the current subscription' };
      await prisma.$transaction([
        prisma.subscriptionInvoice.create({ data: {
          workspaceId: workspace.id, externalEventId: event.event_id, planTier: workspace.planTier,
          amountCents: 0, status: 'CANCELLED', providerMode: 'PADDLE',
        } }),
        prisma.workspace.updateMany({
          where: { id: workspace.id, billingSubscriptionId: sub.id },
          data: { planTier: 'FREE', monthlyClipLimit: SAAS_PLANS.FREE.monthlyClipLimit, subscriptionStatus: 'CANCELLED', billingSubscriptionId: null },
        }),
      ]);
      const to = await ownerEmail(prisma, workspace.id);
      if (to) void deps.sendEmail({ to, kind: 'SUBSCRIPTION_CANCELLED', workspaceName: workspace.name });
    }
    return { workspaceId: workspace.id };
  }

  if (event.event_type === 'transaction.completed' || event.event_type === 'transaction.payment_failed') {
    const txn = event.data as unknown as TransactionData;
    const failed = event.event_type === 'transaction.payment_failed';
    if (failed && !txn.subscription_id) return { ignored: 'checkout payment failure' };
    let workspace = await findWorkspace(prisma, {
      subscriptionId: txn.subscription_id, workspaceId: text(txn.custom_data?.['workspaceId']), customerId: txn.customer_id,
    });
    if (!workspace) return { ignored: 'no workspace' };
    if (!failed && txn.subscription_id && workspace.billingSubscriptionId !== txn.subscription_id) {
      // The first payment may arrive before subscription.created: link it here too.
      const tagged = text(txn.custom_data?.['planTier']);
      const tier = resolvePlanTierFromPaddlePrice(txn.items?.[0]?.price)
        ?? (tagged && tagged in SAAS_PLANS && tagged !== 'FREE' ? tagged as PlanTier : null);
      await linkSubscription(prisma, workspace, txn.subscription_id, txn.customer_id ?? null, tier);
      workspace = await prisma.workspace.findUniqueOrThrow({ where: { id: workspace.id } });
    }
    // A payment for a subscription this workspace no longer has (replaced or cancelled) changes nothing here.
    const current = !txn.subscription_id || workspace.billingSubscriptionId === txn.subscription_id;
    await prisma.$transaction([
      prisma.subscriptionInvoice.create({ data: {
        workspaceId: workspace.id, externalEventId: event.event_id, planTier: workspace.planTier,
        amountCents: paddleAmountCents(txn.details?.totals?.grand_total ?? txn.details?.totals?.total),
        currency: (txn.currency_code ?? 'USD').toUpperCase(), status: failed ? 'FAILED' : 'PAID', providerMode: 'PADDLE',
      } }),
      ...(current ? [prisma.workspace.update({ where: { id: workspace.id }, data: { subscriptionStatus: failed ? 'PAST_DUE' : 'ACTIVE' } })] : []),
    ]);
    if (failed && current) {
      const to = await ownerEmail(prisma, workspace.id);
      if (to) void deps.sendEmail({ to, kind: 'PAYMENT_FAILED', workspaceName: workspace.name, actionUrl: `${deps.publicAppUrl}/settings/billing` });
    }
    return { workspaceId: workspace.id };
  }

  return { ignored: event.event_type };
}
