import type { Prisma, PrismaClient, Workspace } from '@prisma/client';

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

/**
 * Ensures workspace.clipsUsedThisPeriod reflects the current UTC billing month.
 * Atomically resets usage to 0 and advances periodResetAt when a new UTC month starts.
 */
export async function ensureCurrentBillingPeriod(
  prisma: PrismaClient,
  workspaceId: string,
  now = new Date(),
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
      periodResetAt: currentMonth,
    },
  });
  return prisma.workspace.findUnique({ where: { id: workspaceId } });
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
  const reserved = await tx.workspace.updateMany({
    where: { id: clip.workspaceId, clipsUsedThisPeriod: { lt: tx.workspace.fields.monthlyClipLimit } },
    data: { clipsUsedThisPeriod: { increment: 1 } },
  });
  if (reserved.count) return true;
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
