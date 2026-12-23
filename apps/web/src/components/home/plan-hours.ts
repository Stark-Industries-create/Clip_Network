import { SAAS_PLANS, type PlanTier } from '@clip-network/shared/client';

/**
 * Hours of streams a plan covers each month, read from the plan's own analysis limit (SAAS_PLANS), so the
 * pricing copy moves with the limit. Whole hours only: a part hour is never promised.
 */
export function streamHoursFor(planId: string): number {
  const plan = SAAS_PLANS[planId as PlanTier];
  return plan ? Math.floor(plan.monthlyAnalysisHours) : 0;
}

/** The longest single recording a plan accepts, in hours. */
export function recordingHoursFor(planId: string): number {
  return SAAS_PLANS[planId as PlanTier]?.maxRecordingHours ?? 0;
}

/** How many clips a plan makes at the same time. */
export function clipsAtOnceFor(planId: string): number {
  return SAAS_PLANS[planId as PlanTier]?.workerConcurrency ?? 1;
}

/** "40 hours of streams" (or "1 hour of streams"). */
export function streamHoursLabel(planId: string): string {
  const hours = streamHoursFor(planId);
  return `${hours.toLocaleString('en-US')} ${hours === 1 ? 'hour' : 'hours'} of streams`;
}

/** What the same footage costs where every source minute is one credit. */
export function perMinuteCredits(hours: number): number {
  return Math.round(hours * 60);
}

/** One stream length for the comparison line, in hours. */
export const EXAMPLE_STREAM_HOURS = 3;

/** The plain comparison against per-minute credit pricing, without naming anyone. */
export function creditComparisonLine(): string {
  const credits = perMinuteCredits(EXAMPLE_STREAM_HOURS);
  return `Credit-based clippers charge 1 credit per minute of video, so a ${EXAMPLE_STREAM_HOURS}-hour stream costs ${credits} credits. Here it uses ${EXAMPLE_STREAM_HOURS} of your plan's hours.`;
}
