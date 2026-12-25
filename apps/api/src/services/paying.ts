import type { Prisma } from '@prisma/client';
import { SAAS_PLANS, type PlanTier } from '@clip-network/shared';

/**
 * Who really pays. A workspace on a paid plan without a subscription at the payment provider was given that plan
 * by staff: it uses the plan's limits, and it brings in nothing. Every revenue figure in the admin console uses
 * these, so a gift never shows up as income.
 */

type Billed = { planTier: string; subscriptionStatus: string; billingSubscriptionId: string | null };

const listPrice = (tier: string) => SAAS_PLANS[tier as PlanTier]?.priceMonthlyUsd ?? 0;

const onPaidPlan = (w: Billed) => w.subscriptionStatus === 'ACTIVE' && listPrice(w.planTier) > 0;

/** On a paid plan with a running subscription. */
export const isPaying = (w: Billed) => onPaidPlan(w) && w.billingSubscriptionId !== null;

/** On a paid plan nobody is charged for. */
export const isGiven = (w: Billed) => onPaidPlan(w) && w.billingSubscriptionId === null;

/** isPaying as a filter on workspaces. */
export const PAYING_WORKSPACE = {
  planTier: { not: 'FREE' }, subscriptionStatus: 'ACTIVE', billingSubscriptionId: { not: null },
} satisfies Prisma.WorkspaceWhereInput;

/** The other workspaces on a paid plan: given by staff, or with a payment that did not go through. */
export const GIVEN_WORKSPACE = {
  planTier: { not: 'FREE' }, OR: [{ subscriptionStatus: { not: 'ACTIVE' } }, { billingSubscriptionId: null }],
} satisfies Prisma.WorkspaceWhereInput;

/** What one workspace brings in per month, at the plan's list price. */
export const monthlyUsd = (w: Billed) => (isPaying(w) ? listPrice(w.planTier) : 0);

export const recurringUsd = (workspaces: readonly Billed[]) => workspaces.reduce((sum, w) => sum + monthlyUsd(w), 0);
