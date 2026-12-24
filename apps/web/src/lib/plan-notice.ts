import type { PlanDef, SaasWorkspace } from '@/lib/saas-types';
import { upgradeHref } from '@/lib/upgrade';

export interface PlanNotice { id: string; message: string; actionLabel: string; href: string }

const day = (date: Date) => date.toLocaleDateString('en-US', { day: 'numeric', month: 'long', timeZone: 'UTC' });

/**
 * The one line about the plan that shows above the page, or null. Two cases only: this month's clips are used up, or
 * the Free limits are about to change. Nobody sees it while they still have clips and nothing changes for them.
 */
export function planNotice(workspace: SaasWorkspace | null | undefined, plans: readonly PlanDef[], now = new Date()): PlanNotice | null {
  if (!workspace || workspace.limitsRestricted) return null;
  const order = ['FREE', 'STARTER', 'PRO', 'ENTERPRISE'];
  const next = plans.find((plan) => plan.id === order[order.indexOf(workspace.planTier) + 1]);
  if (next && workspace.monthlyClipLimit > 0 && workspace.clipsUsedThisPeriod >= workspace.monthlyClipLimit) {
    const reset = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
    return {
      id: `used-${workspace.id}-${reset.toISOString().slice(0, 7)}`,
      message: `You have used your ${workspace.monthlyClipLimit.toLocaleString('en-US')} clips. New ones come on ${day(reset)}, or carry on today with ${next.name}: ${next.monthlyClipLimit.toLocaleString('en-US')} clips a month for $${next.priceMonthlyUsd}.`,
      actionLabel: `Get ${next.name}`,
      href: upgradeHref(workspace.planTier),
    };
  }
  const free = plans.find((plan) => plan.id === 'FREE');
  if (free && workspace.planChangesAt && new Date(workspace.planChangesAt) > now) {
    const hours = free.monthlyAnalysisHours;
    return {
      id: `free-change-${workspace.id}`,
      message: `Free changes on ${day(new Date(workspace.planChangesAt))}. You keep ${free.monthlyClipLimit} clips a month with no watermark${hours ? `, ${hours} hours of video` : ''}${free.editingStyles ? ` and ${free.editingStyles.length} editing styles` : ''}. The other styles, automatic clipping, Autopilot and scheduled posts move to Starter.`,
      actionLabel: 'See plans',
      href: '/settings/billing',
    };
  }
  return null;
}
