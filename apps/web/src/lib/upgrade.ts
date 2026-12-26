/**
 * Links that take someone from a plan limit (or a pricing button) to paying. Inside the app they open the plan picker over
 * the page (components/PlanPicker.tsx). Opened as a page of its own,
 * `/settings/billing?checkout=<plan>` starts that plan's checkout as the page loads, or shows the plans to someone on
 * Free who has no finished clip yet and to someone who already pays (BillingView).
 */

export type PaidPlan = 'STARTER' | 'PRO' | 'ENTERPRISE';

const PAID: readonly PaidPlan[] = ['STARTER', 'PRO', 'ENTERPRISE'];

/** Where a plan chosen before sign-up waits until the workspace exists. */
export const PENDING_PLAN_KEY = 'cn.pendingPlan';

/** `starter`, `Pro`, `ENTERPRISE` → the paid plan; anything else (Free included) → null. */
export function parsePlanParam(raw: string | null | undefined): PaidPlan | null {
  const plan = raw?.trim().toUpperCase();
  return plan && (PAID as readonly string[]).includes(plan) ? plan as PaidPlan : null;
}

/** The plans, opened over the current page (components/PlanPicker.tsx). */
export const PLANS_HREF = '/settings/billing#plans';

/** The billing page with that plan's checkout opening at once. */
export function checkoutHref(plan: PaidPlan) {
  return `/settings/billing?checkout=${plan.toLowerCase()}`;
}

/** The checkout for the plan after `current`; the billing page itself when there is no bigger plan. */
export function upgradeHref(current: string | null | undefined) {
  const tier = (current ?? 'FREE').toUpperCase();
  if (tier === 'FREE') return checkoutHref('STARTER');
  const at = PAID.indexOf(tier as PaidPlan);
  const next = at >= 0 ? PAID[at + 1] : undefined;
  return next ? checkoutHref(next) : '/settings/billing';
}

/** Keeps a plan picked before sign-up (pricing button → /register?plan=pro). */
export function rememberPlan(plan: PaidPlan) {
  try { window.sessionStorage.setItem(PENDING_PLAN_KEY, plan); } catch { /* storage blocked: Free it is */ }
}

/** The plan picked before sign-up, once: reading it forgets it. */
export function takePendingPlan(): PaidPlan | null {
  try {
    const plan = parsePlanParam(window.sessionStorage.getItem(PENDING_PLAN_KEY));
    window.sessionStorage.removeItem(PENDING_PLAN_KEY);
    return plan;
  } catch {
    return null;
  }
}

/** Only links inside the app may be returned to after a platform sign-in: home, a clip or a replay. */
export function safeReturnPath(raw: string | null | undefined) {
  if (!raw) return null;
  return raw === '/dashboard' || /^\/(?:clips|replays)\/[A-Za-z0-9_-]+(?:#[a-z-]+)?$/.test(raw) ? raw : null;
}

/** The day the month's clips and hours come back (billing-period.ts resets them on the first, UTC): "1 January". */
export function resetDay(now = new Date()) {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1))
    .toLocaleDateString('en-GB', { day: 'numeric', month: 'long', timeZone: 'UTC' });
}

const VIDEO_KEY = 'cn.videoAfterUpgrade';

/** Keeps the video someone wanted when their limit stopped them, for the page they come back to after paying. */
export function rememberVideo(path: string) {
  try { window.sessionStorage.setItem(VIDEO_KEY, path); } catch { /* storage blocked: they find it in Recordings */ }
}

export function rememberedVideo(): string | null {
  try {
    const path = window.sessionStorage.getItem(VIDEO_KEY);
    return path && /^\/replays\/[A-Za-z0-9_-]+(?:\?url=[^&#\s]+)?$/.test(path) ? path : null;
  } catch {
    return null;
  }
}

export function forgetVideo() {
  try { window.sessionStorage.removeItem(VIDEO_KEY); } catch { /* nothing kept */ }
}

/** What the header shows: clips and recorded hours left this month (never below zero), low from the last fifth of either. */
export function quotaLeft(input: {
  monthlyClipLimit: number; clipsUsedThisPeriod: number;
  monthlyAnalysisHours?: number | null; analysisHoursUsed?: number | null;
}) {
  const clips = Math.max(0, input.monthlyClipLimit - input.clipsUsedThisPeriod);
  const hours = input.monthlyAnalysisHours == null
    ? null
    : Math.max(0, Math.round((input.monthlyAnalysisHours - (input.analysisHoursUsed ?? 0)) * 10) / 10);
  const clipShare = input.monthlyClipLimit > 0 ? clips / input.monthlyClipLimit : 1;
  const hourShare = hours !== null && input.monthlyAnalysisHours ? hours / input.monthlyAnalysisHours : 1;
  /** Whichever runs out first. */
  const scarce: 'clips' | 'hours' = hourShare < clipShare ? 'hours' : 'clips';
  return { clips, hours, low: Math.min(clipShare, hourShare) <= 0.2, scarce };
}

export type BillingInterval = 'month' | 'year';

/** The yearly price of a plan: ten months for twelve. Uses the server's figure when it sends one. */
export function yearlyPriceUsd(plan: { priceMonthlyUsd: number; priceYearlyUsd?: number }) {
  return plan.priceYearlyUsd ?? plan.priceMonthlyUsd * 10;
}

/** The answers the cancel dialog offers; the codes match CancelReasonSchema in the shared package. */
export const CANCEL_REASONS = [
  { value: 'TOO_EXPENSIVE', label: 'Too expensive' },
  { value: 'NOT_ENOUGH_CLIPS', label: 'Not enough clips' },
  { value: 'MISSING_FEATURE', label: 'Missing a feature' },
  { value: 'SWITCHING_TOOL', label: 'Switching to another tool' },
  { value: 'OTHER', label: 'Other' },
] as const;
export type CancelReason = typeof CANCEL_REASONS[number]['value'];
