import type { Prisma, PrismaClient, Workspace } from '@prisma/client';
import { FREE_PLAN_CHANGE, planFor, PREVIOUS_FREE_PLAN, SAAS_PLANS, type SaasPlanDefinition } from '@clip-network/shared';

/**
 * Returns the UTC start of the current calendar month (YYYY-MM-01T00:00:00.000Z).
 * Eliminates local timezone boundary bugs across multi-region workspaces.
 */
export function getUtcBillingMonthStart(now = new Date()): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1, 0, 0, 0, 0));
}

export function isBillingPeriodExpired(periodResetAt: Date, now = new Date()): boolean {
  const currentMonthStart = getUtcBillingMonthStart(now);
  return periodResetAt.getTime() < currentMonthStart.getTime();
}

/** How long a workspace keeps its paid limits after a payment first fails. */
export const PAST_DUE_GRACE_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * When the current run of failed payments started: the first FAILED invoice after the latest PAID one.
 * Null when no failed payment is on record (for example PAST_DUE set by hand or by a subscription update).
 */
export async function findPastDueSince(prisma: PrismaClient | Prisma.TransactionClient, workspaceId: string): Promise<Date | null> {
  const lastPaid = await prisma.subscriptionInvoice.findFirst({
    where: { workspaceId, status: 'PAID' }, orderBy: { createdAt: 'desc' }, select: { createdAt: true },
  });
  const firstFailed = await prisma.subscriptionInvoice.findFirst({
    where: { workspaceId, status: 'FAILED', ...(lastPaid ? { createdAt: { gt: lastPaid.createdAt } } : {}) },
    orderBy: { createdAt: 'asc' }, select: { createdAt: true },
  });
  return firstFailed?.createdAt ?? null;
}

/**
 * The limits a workspace may actually use. A CANCELLED workspace, and one PAST_DUE for longer than the
 * grace period, is held to the Free plan; the stored plan is untouched so a recovered payment restores it.
 * PAST_DUE with no failed payment on record keeps its paid limits (there is nothing to measure grace from).
 */
export function applyBillingStanding<W extends Pick<Workspace, 'planTier' | 'subscriptionStatus' | 'monthlyClipLimit'>>(
  workspace: W,
  pastDueSince: Date | null,
  now = new Date(),
): W {
  const lapsed = isBillingLapsed(workspace.subscriptionStatus, pastDueSince, now);
  if (!lapsed || workspace.planTier === SAAS_PLANS.FREE.id) return workspace;
  return {
    ...workspace,
    planTier: SAAS_PLANS.FREE.id,
    monthlyClipLimit: Math.min(workspace.monthlyClipLimit, SAAS_PLANS.FREE.monthlyClipLimit),
  };
}

function isBillingLapsed(subscriptionStatus: string, pastDueSince: Date | null, now: Date) {
  return subscriptionStatus === 'CANCELLED' ||
    (subscriptionStatus === 'PAST_DUE' && pastDueSince !== null &&
      now.getTime() - pastDueSince.getTime() > PAST_DUE_GRACE_MS);
}

/** Shown when a cap blocks a new creator, social account or API key because the plan is held to Free. */
export const OVERDUE_FREE_LIMITS_MESSAGE = 'Your payment is overdue, so your workspace is on Free limits until it is paid.';

export interface EffectivePlan {
  plan: SaasPlanDefinition;
  /** True when a paid plan is held to Free limits (cancelled, or past due beyond the grace period). */
  restricted: boolean;
}

/**
 * The plan whose caps (creators, social accounts, API keys, worker concurrency) apply now, using the
 * same standing rules as applyBillingStanding. Caps only block new items: nothing over a cap is removed.
 */
export function effectivePlanFor(
  workspace: Pick<Workspace, 'planTier' | 'subscriptionStatus' | 'createdAt'>,
  pastDueSince: Date | null,
  now = new Date(),
): EffectivePlan {
  const stored = planFor(workspace, now);
  if (stored.id === SAAS_PLANS.FREE.id || !isBillingLapsed(workspace.subscriptionStatus, pastDueSince, now)) {
    return { plan: stored, restricted: false };
  }
  return { plan: SAAS_PLANS.FREE, restricted: true };
}

/** effectivePlanFor, looking up when the payments started failing (only for a PAST_DUE workspace). */
export async function effectivePlan(
  prisma: PrismaClient | Prisma.TransactionClient,
  workspace: Pick<Workspace, 'id' | 'planTier' | 'subscriptionStatus' | 'createdAt'> | null,
  now = new Date(),
): Promise<EffectivePlan> {
  if (!workspace) return { plan: SAAS_PLANS.FREE, restricted: false };
  const pastDueSince = workspace.subscriptionStatus === 'PAST_DUE' ? await findPastDueSince(prisma, workspace.id) : null;
  return effectivePlanFor(workspace, pastDueSince, now);
}

/** The error for a reached cap: the overdue notice when Free limits are in force, otherwise the plan's own message. */
export function planLimitError(effective: EffectivePlan, planMessage: string): string {
  return effective.restricted ? OVERDUE_FREE_LIMITS_MESSAGE : planMessage;
}

/**
 * Ensures workspace.clipsUsedThisPeriod reflects the current UTC billing month.
 * Atomically resets usage to 0 and advances periodResetAt when a new UTC month starts.
 * The returned workspace carries the limits it may use now (see applyBillingStanding).
 */
export async function ensureCurrentBillingPeriod(
  prisma: PrismaClient,
  workspaceId: string,
  now = new Date(),
): Promise<Workspace | null> {
  const workspace = await loadCurrentBillingPeriod(prisma, workspaceId, now);
  if (!workspace) return null;
  if (workspace.subscriptionStatus === 'ACTIVE') return withPlanAutomation(workspace, null, now);
  const pastDueSince = workspace.subscriptionStatus === 'PAST_DUE' ? await findPastDueSince(prisma, workspaceId) : null;
  return withPlanAutomation(applyBillingStanding(workspace, pastDueSince, now), pastDueSince, now);
}

/** Autopilot reads as off on a plan without automation. The stored choice stays, so an upgrade brings it back. */
function withPlanAutomation(workspace: Workspace, pastDueSince: Date | null, now: Date): Workspace {
  if (effectivePlanFor(workspace, pastDueSince, now).plan.automation) return workspace;
  return { ...workspace, autoPublishEnabled: false, autoApproveAfterHours: null, clipMode: 'MOMENTS' };
}

type PlanDb = Pick<PrismaClient, 'workspace' | 'subscriptionInvoice'>;

/** The plan whose limits apply to a workspace now, by its id. */
export async function planOf(db: PlanDb, workspaceId: string, now = new Date()): Promise<SaasPlanDefinition> {
  const workspace = await db.workspace.findUnique({
    where: { id: workspaceId }, select: { id: true, planTier: true, subscriptionStatus: true, createdAt: true },
  });
  return (await effectivePlan(db as PrismaClient, workspace, now)).plan;
}

/** Whether the workspace's plan does work by itself: watching channels, Autopilot, posts at a set time. */
export async function automationAllowed(db: PlanDb, workspaceId: string, now = new Date()) {
  return (await planOf(db, workspaceId, now)).automation;
}

/** Whether the workspace's plan clips new recordings of a watched channel by itself. */
export async function watchingAllowed(db: PlanDb, workspaceId: string, now = new Date()) {
  return (await planOf(db, workspaceId, now)).watching;
}

const AUTOMATION_OFFERS = {
  WATCH: 'Clipping every new stream by itself is part of Starter. On Free, paste a link and we clip it.',
  AUTOPILOT: 'Autopilot is part of Starter. On Free, you approve each clip.',
  SCHEDULE: 'Picking a posting time is part of Starter. On Free, you can post a clip right away.',
} as const;

/** The 402 answer when the plan does not include this automatic work, or null when it does. */
export async function automationRefusal(db: PrismaClient, workspaceId: string, what: keyof typeof AUTOMATION_OFFERS) {
  if (await (what === 'WATCH' ? watchingAllowed : automationAllowed)(db, workspaceId)) return null;
  return { success: false as const, errorCode: 'PLAN_LIMIT_REACHED' as const, error: AUTOMATION_OFFERS[what] };
}

/**
 * Called when a plan that watches channels replaces one that does not: every channel is watched from this moment, so the
 * recordings published while nobody was watching do not all start at once and spend the new plan's hours.
 */
export async function watchFromNow(db: Pick<PrismaClient, 'creatorAccount'>, workspaceId: string, now = new Date()) {
  await db.creatorAccount.updateMany({ where: { workspaceId, watchNewRecordings: true, removedAt: null }, data: { watchStartedAt: now } });
}

async function loadCurrentBillingPeriod(
  prisma: PrismaClient,
  workspaceId: string,
  now: Date,
): Promise<Workspace | null> {
  const workspace = await prisma.workspace.findUnique({ where: { id: workspaceId } });
  if (!workspace) return null;

  if (!isBillingPeriodExpired(workspace.periodResetAt, now)) {
    return workspace;
  }

  const currentMonth = getUtcBillingMonthStart(now);
  await prisma.workspace.updateMany({
    where: { id: workspace.id, periodResetAt: { lt: currentMonth } },
    data: {
      clipsUsedThisPeriod: 0,
      analysisSecondsUsed: 0,
      hdClipsUsed: 0,
      periodResetAt: currentMonth,
      // Referral extra clips last for the month they were earned in (services/referrals.ts).
      ...(workspace.bonusClips > 0 ? { monthlyClipLimit: { decrement: workspace.bonusClips }, bonusClips: 0 } : {}),
    },
  });
  return prisma.workspace.findUnique({ where: { id: workspaceId } });
}

/**
 * The clip count a lapsed paid workspace is held to (the Free limit), or null when the stored limit applies.
 * Atomic reservations compare against the stored monthlyClipLimit, which keeps the paid value while the plan
 * is lapsed, so they need this extra ceiling to enforce the same standing as applyBillingStanding.
 */
export async function lapsedClipCeiling(
  db: PrismaClient | Prisma.TransactionClient,
  workspaceId: string,
  now = new Date(),
): Promise<number | null> {
  const workspace = await db.workspace.findUnique({ where: { id: workspaceId }, select: { planTier: true, subscriptionStatus: true, createdAt: true } });
  if (!workspace || workspace.subscriptionStatus === 'ACTIVE') return null;
  const pastDueSince = workspace.subscriptionStatus === 'PAST_DUE' ? await findPastDueSince(db, workspaceId) : null;
  return effectivePlanFor(workspace, pastDueSince, now).restricted ? SAAS_PLANS.FREE.monthlyClipLimit : null;
}

type PlanLimits = Pick<SaasPlanDefinition, 'maxCreators' | 'maxSocialAccounts' | 'apiKeysAllowed'>;

/**
 * The workspace as shown to its members, with the limits that apply now: a lapsed paid plan keeps its stored
 * plan (so the billing page can show it and offer to pay) but its clip limit and caps are the Free plan's.
 * limitsPlanTier names the plan whose caps apply; limitsRestricted is true while Free limits are in force.
 */
export async function withEffectiveLimits<W extends Pick<Workspace, 'id' | 'planTier' | 'subscriptionStatus' | 'monthlyClipLimit' | 'createdAt'>>(
  db: PrismaClient | Prisma.TransactionClient,
  workspace: W & { hdClipsUsed?: number },
  now = new Date(),
): Promise<W & { limitsPlanTier: string; limitsRestricted: boolean; automation: boolean; watching: boolean; hdClips: { limit: number; left: number } | null; planChangesAt: string | null; limits: PlanLimits }> {
  const effective = await effectivePlan(db, workspace, now);
  return {
    ...workspace,
    monthlyClipLimit: effective.restricted ? Math.min(workspace.monthlyClipLimit, effective.plan.monthlyClipLimit) : workspace.monthlyClipLimit,
    limitsPlanTier: effective.plan.id,
    limitsRestricted: effective.restricted,
    automation: effective.plan.automation,
    watching: effective.plan.watching,
    hdClips: effective.plan.hdClips === null ? null
      : { limit: effective.plan.hdClips, left: Math.max(0, effective.plan.hdClips - (workspace.hdClipsUsed ?? 0)) },
    limits: { maxCreators: effective.plan.maxCreators, maxSocialAccounts: effective.plan.maxSocialAccounts, apiKeysAllowed: effective.plan.apiKeysAllowed },
    /** When this workspace's earlier Free limits end, while they still apply (FREE_PLAN_CHANGE). */
    planChangesAt: effective.plan === PREVIOUS_FREE_PLAN ? new Date(FREE_PLAN_CHANGE.at).toISOString() : null,
  };
}

/**
 * Takes one of the month's clips for the workspace (compare-and-set, safe under concurrency). Returns false
 * when the limit is used up. Pass the ceiling from lapsedClipCeiling when reserving several clips in a row;
 * left out, it is looked up here.
 */
export async function reserveClipQuota(tx: Prisma.TransactionClient, workspaceId: string, ceiling?: number | null) {
  const cap = ceiling === undefined ? await lapsedClipCeiling(tx, workspaceId) : ceiling;
  const reserved = await tx.workspace.updateMany({
    where: {
      id: workspaceId,
      AND: [
        { clipsUsedThisPeriod: { lt: tx.workspace.fields.monthlyClipLimit } },
        ...(cap === null ? [] : [{ clipsUsedThisPeriod: { lt: cap } }]),
      ],
    },
    data: { clipsUsedThisPeriod: { increment: 1 } },
  });
  return reserved.count > 0;
}

/**
 * Takes one of the month's clips for a clip that was refunded earlier and is now being produced again.
 * Returns false when the monthly limit is used up. A clip that still holds its charge is not charged twice.
 */
export async function rechargeClipQuota(tx: Prisma.TransactionClient, clip: { id: string; workspaceId: string }) {
  // Claim the charge on the clip row first (compare-and-set): of two concurrent retries only one sees
  // quotaChargedAt still empty, so the workspace is charged once.
  const claimed = await tx.clipJob.updateMany({ where: { id: clip.id, quotaChargedAt: null }, data: { quotaChargedAt: new Date() } });
  if (!claimed.count) return true;
  if (await reserveClipQuota(tx, clip.workspaceId)) return true;
  await tx.clipJob.update({ where: { id: clip.id }, data: { quotaChargedAt: null } });
  return false;
}

/**
 * Gives back the monthly clip a clip took when it ended without media (render failed or cancelled).
 * Runs at most once per charge, and only when the charge belongs to the current billing period.
 */
export async function refundClipQuota(tx: Prisma.TransactionClient, clip: { id: string; workspaceId: string }) {
  const workspace = await tx.workspace.findUnique({ where: { id: clip.workspaceId }, select: { periodResetAt: true } });
  if (!workspace) return false;
  const released = await tx.clipJob.updateMany({
    where: { id: clip.id, quotaChargedAt: { gte: workspace.periodResetAt } },
    data: { quotaChargedAt: null },
  });
  if (!released.count) {
    // A charge from an earlier period is simply dropped; that period's usage is already closed.
    await tx.clipJob.updateMany({ where: { id: clip.id, quotaChargedAt: { not: null } }, data: { quotaChargedAt: null } });
    return false;
  }
  await tx.workspace.updateMany({
    where: { id: clip.workspaceId, clipsUsedThisPeriod: { gt: 0 } },
    data: { clipsUsedThisPeriod: { decrement: 1 } },
  });
  return true;
}
