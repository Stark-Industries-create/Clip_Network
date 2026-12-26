import type { PlanDef, SaasWorkspace } from '@/lib/saas-types';
import { PLANS_HREF, upgradeHref } from '@/lib/upgrade';

export interface PlanNotice {
  id: string; message: string; actionLabel: string; href: string;
  /** The rest of the news, shown above the plans that its button opens. */
  detail?: string;
  /** A reminder, not news: a message from staff goes before it, and following it closes it. */
  reminder?: boolean;
}

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

const day = (date: Date) => date.toLocaleDateString('en-US', { day: 'numeric', month: 'long', timeZone: 'UTC' });

/**
 * The one line about the plan that shows above the page, or null: this month's clips are used up, the Free limits are
 * about to change, or else a weekly reminder of what Starter adds, for someone on Free who made a clip this month. Each
 * week has a new line, and closing it keeps it away until the next.
 */
export function planNotice(workspace: SaasWorkspace | null | undefined, plans: readonly PlanDef[], now = new Date()): PlanNotice | null {
  if (!workspace || workspace.limitsRestricted) return null;
  const order = ['FREE', 'STARTER', 'PRO', 'ENTERPRISE'];
  const next = plans.find((plan) => plan.id === order[order.indexOf(workspace.planTier) + 1]);
  if (next && workspace.monthlyClipLimit > 0 && workspace.clipsUsedThisPeriod >= workspace.monthlyClipLimit) {
    const reset = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
    return {
      id: `used-${workspace.id}-${reset.toISOString().slice(0, 7)}`,
      message: `You have used your ${workspace.monthlyClipLimit.toLocaleString('en-US')} clips. New ones come on ${day(reset)}.`,
      actionLabel: `Get ${next.name}`,
      href: upgradeHref(workspace.planTier),
    };
  }
  const free = plans.find((plan) => plan.id === 'FREE');
  if (free && workspace.planChangesAt && new Date(workspace.planChangesAt) > now) {
    const hours = free.monthlyAnalysisHours;
    const hd = free.hdClips;
    return {
      id: `free-change-2-${workspace.id}`,
      message: `Free changes on ${day(new Date(workspace.planChangesAt))}${hours ? `, to ${hours} hours of video a month` : ''}.`,
      detail: `From ${day(new Date(workspace.planChangesAt))} you keep ${free.monthlyClipLimit} clips a month${hours ? `, ${hours} hours of video` : ''}${free.editingStyles ? ` and ${free.editingStyles.length} editing styles` : ''}. ${hd ? `${hd} new clips a month are in full HD, and the others get a small watermark. ` : ''}The other styles, Autopilot and scheduled posts move to Starter. Automatic clipping already has, so the videos you paste start sooner.`,
      actionLabel: 'See what changes',
      href: PLANS_HREF,
    };
  }
  return weeklyReminder(workspace, next, now);
}

/** One thing Starter adds, a different one each week. */
function weeklyReminder(workspace: SaasWorkspace, next: PlanDef | undefined, now: Date): PlanNotice | null {
  if (workspace.planTier !== 'FREE' || !next || workspace.clipsUsedThisPeriod < 1) return null;
  const hd = workspace.hdClips;
  const lines = [
    `Your next stream could clip itself with ${next.name}.`,
    hd ? `${hd.left} of ${hd.limit} HD clips left this month. ${next.name} makes every clip in HD.`
      : `${next.name} makes every clip in full HD, with no watermark.`,
    `${next.name} gives you ${next.monthlyClipLimit.toLocaleString('en-US')} clips a month instead of ${workspace.monthlyClipLimit}.`,
    `Every editing style, and your own, comes with ${next.name}.`,
  ];
  const week = Math.floor(now.getTime() / WEEK_MS);
  return { id: `weekly-${workspace.id}-${week}`, message: lines[week % lines.length]!, actionLabel: `Get ${next.name}`, href: upgradeHref('FREE'), reminder: true };
}
