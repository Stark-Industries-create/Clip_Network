import type { PrismaClient } from '@prisma/client';
import { SAAS_PLANS, type PlanTier } from '@clip-network/shared';
import { isBillingPeriodExpired } from '../billing-period.js';
import { MAY_ANALYZE } from '../engines/editing/source-automation.js';
import { queueMetrics, waitingSince } from './queue-metrics.js';
import { PAYING_WORKSPACE } from './paying.js';
import { cohortWeek, percentile } from './retention-metrics.js';

/**
 * The admin console's key figures: revenue health, customer activity, and how well the service makes and posts clips.
 *
 * Every figure is counted from recorded rows. One with nothing to divide by is null, never 0 or 100 %, so a quiet
 * period cannot read as a perfect or a failed one. The arithmetic is pure (saas-kpis.test.ts); `loadKpis` reads the rows.
 *
 * "Active" means a person in the workspace did something with it: played or downloaded a clip, pasted a replay,
 * switched on auto-clip, or decided on a clip. Sign-ins are not used, because a session lasts for weeks and somebody
 * who works every day may sign in once.
 */

const DAY = 86_400_000;
const WEEK = 7 * DAY;
/** Sign-up weeks shown in the retention grid, the current one included. */
export const COHORT_WEEKS = 9;

export const ACTIVE_EVENTS = ['CLIP_PREVIEW_PLAYED', 'CLIP_DOWNLOADED', 'REPLAY_SUBMITTED', 'MONITORING_ENABLED'] as const;

/** A share as a percentage with one decimal; null when there is nothing to divide by. */
export function pct(part: number, whole: number) {
  return whole > 0 ? Math.round((part / whole) * 1000) / 10 : null;
}

const dayKey = (date: Date) => date.toISOString().slice(0, 10);

/** Every UTC day from the day of `from` to the day of `to`. */
function dayKeys(from: Date, to: Date) {
  const days: string[] = [];
  for (let t = Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), from.getUTCDate()); t <= to.getTime(); t += DAY) days.push(dayKey(new Date(t)));
  return days;
}

// ---------------------------------------------------------------------------------------------------------------------
// Revenue

export interface RevenueInput {
  workspaces: { id: string; planTier: string; subscriptionStatus: string; billingSubscriptionId: string | null }[];
  /** SUBSCRIPTION_ACTIVATED events in the period. */
  startedIds: readonly string[];
  /** Workspaces whose paid subscription ended in the period. */
  cancelledIds: readonly string[];
  payments: { paid: number; failed: number };
}

export function revenueKpis(input: RevenueInput) {
  const price = (tier: string) => SAAS_PLANS[tier as PlanTier]?.priceMonthlyUsd ?? 0;
  const onPaidPlan = input.workspaces.filter((w) => w.subscriptionStatus === 'ACTIVE' && price(w.planTier) > 0);
  // A plan an admin gave has no subscription behind it: it is worth its list price to the customer, not to us.
  const billed = onPaidPlan.filter((w) => w.billingSubscriptionId);
  const sum = (rows: typeof onPaidPlan) => rows.reduce((total, w) => total + price(w.planTier), 0);
  const billedMrr = sum(billed);

  // Churn: of the customers there were when the period began, the share that cancelled in it. Someone who both started
  // and cancelled inside the period was not there at the beginning.
  const started = new Set(input.startedIds);
  const cancelled = new Set(input.cancelledIds);
  const stillPaying = new Set(input.workspaces.filter((w) => w.billingSubscriptionId && price(w.planTier) > 0).map((w) => w.id));
  const lost = [...cancelled].filter((id) => !started.has(id) && !stillPaying.has(id));
  const kept = [...stillPaying].filter((id) => !started.has(id));
  return {
    billedMrrUsd: billedMrr,
    arrUsd: billedMrr * 12,
    customers: billed.length,
    /** On a paid plan with no subscription: given by an admin, or a test. */
    grantedPlans: onPaidPlan.length - billed.length,
    arpaUsd: billed.length ? Math.round((billedMrr / billed.length) * 100) / 100 : null,
    paidSharePct: pct(billed.length, input.workspaces.length),
    started: started.size,
    cancelled: cancelled.size,
    churnPct: pct(lost.length, lost.length + kept.length),
    /** customersAtStart - lost + joined = customersNow, overdue payers included. */
    customersAtStart: lost.length + kept.length,
    lost: lost.length,
    joined: stillPaying.size - kept.length,
    customersNow: stillPaying.size,
    paymentSuccessPct: pct(input.payments.paid, input.payments.paid + input.payments.failed),
    failedPayments: input.payments.failed,
  };
}

/** Plan prices gained and lost in the period, per month. Moves between paid plans are not recorded, so neither side has them. */
export function revenueMovement(activated: readonly { workspaceId: string; metadataJson: string }[], cancelled: readonly { workspaceId: string; planTier: string }[]) {
  const price = (tier: unknown) => SAAS_PLANS[tier as PlanTier]?.priceMonthlyUsd ?? 0;
  // One gain and one loss per workspace, whatever its history inside the period.
  const gained = new Map<string, number>();
  for (const row of activated) {
    try { gained.set(row.workspaceId, price((JSON.parse(row.metadataJson) as { planTier?: unknown }).planTier)); } catch { /* an unreadable event adds nothing */ }
  }
  const lost = new Map(cancelled.map((row) => [row.workspaceId, price(row.planTier)]));
  const sum = (values: Map<string, number>) => [...values.values()].reduce((total, v) => total + v, 0);
  const gainedUsd = sum(gained);
  const lostUsd = sum(lost);
  return { gainedUsd, lostUsd, gainedPerDollarLost: lostUsd > 0 ? Math.round((gainedUsd / lostUsd) * 10) / 10 : null };
}

/** Of the workspaces whose payment failed in the period, how many have paid since that failure. */
export function paymentRecovery(rows: readonly { workspaceId: string; status: string; createdAt: Date }[]) {
  const firstFailure = new Map<string, number>();
  const lastPaid = new Map<string, number>();
  for (const row of rows) {
    const at = row.createdAt.getTime();
    if (row.status === 'FAILED') firstFailure.set(row.workspaceId, Math.min(firstFailure.get(row.workspaceId) ?? Infinity, at));
    if (row.status === 'PAID') lastPaid.set(row.workspaceId, Math.max(lastPaid.get(row.workspaceId) ?? 0, at));
  }
  const recovered = [...firstFailure].filter(([id, at]) => (lastPaid.get(id) ?? 0) > at).length;
  return { failed: firstFailure.size, recovered, pct: pct(recovered, firstFailure.size) };
}

// ---------------------------------------------------------------------------------------------------------------------
// Engagement

export interface ActivityRow { workspaceId: string; at: Date }
export interface NewWorkspace { id: string; createdAt: Date }

/** Workspaces with activity in [from, to). */
export function activeCount(activity: readonly ActivityRow[], from: Date, to: Date) {
  const ids = new Set<string>();
  for (const row of activity) if (row.at >= from && row.at < to) ids.add(row.workspaceId);
  return ids.size;
}

/** Of the workspaces created in [from, to) that are at least a day old, how many played a clip within 24 hours. */
export function activation(workspaces: readonly NewWorkspace[], plays: readonly ActivityRow[], from: Date, to: Date, now: Date) {
  const playsBy = new Map<string, number[]>();
  for (const play of plays) playsBy.set(play.workspaceId, [...(playsBy.get(play.workspaceId) ?? []), play.at.getTime()]);
  const eligible = workspaces.filter((w) => w.createdAt >= from && w.createdAt < to && now.getTime() - w.createdAt.getTime() >= DAY);
  const activated = eligible.filter((w) => (playsBy.get(w.id) ?? []).some((t) => t >= w.createdAt.getTime() && t - w.createdAt.getTime() <= DAY));
  return { eligible: eligible.length, activated: activated.length, pct: pct(activated.length, eligible.length) };
}

/**
 * Weekly retention: each sign-up week (Monday, UTC), and the share of its workspaces active in their own week 0, 1, 2
 * and so on since signing up. A week counts only once every workspace of the cohort has lived through it (null until
 * then), so a young cohort never reads as a drop.
 */
export function retentionGrid(workspaces: readonly NewWorkspace[], activity: readonly ActivityRow[], now: Date, weeks = COHORT_WEEKS) {
  const created = new Map(workspaces.map((w) => [w.id, w.createdAt.getTime()]));
  const activeWeeks = new Map<string, Set<number>>();
  for (const row of activity) {
    const start = created.get(row.workspaceId);
    if (start === undefined || row.at.getTime() < start) continue;
    const set = activeWeeks.get(row.workspaceId) ?? new Set<number>();
    set.add(Math.floor((row.at.getTime() - start) / WEEK));
    activeWeeks.set(row.workspaceId, set);
  }
  const cohorts = new Map<string, NewWorkspace[]>();
  const first = Date.parse(cohortWeek(now)) - (weeks - 1) * WEEK;
  for (const w of workspaces) {
    if (w.createdAt.getTime() < first) continue;
    const week = cohortWeek(w.createdAt);
    cohorts.set(week, [...(cohorts.get(week) ?? []), w]);
  }
  return [...cohorts.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([week, members]) => {
    const youngest = Math.max(...members.map((w) => w.createdAt.getTime()));
    return {
      week,
      workspaces: members.length,
      activePct: Array.from({ length: weeks - 1 }, (_, index) => (now.getTime() - youngest >= (index + 1) * WEEK
        ? pct(members.filter((w) => activeWeeks.get(w.id)?.has(index)).length, members.length) : null)),
    };
  });
}

export function engagementKpis(workspaces: readonly NewWorkspace[], activity: readonly ActivityRow[], from: Date, now: Date) {
  const ago = (days: number) => new Date(now.getTime() - days * DAY);
  const end = new Date(now.getTime() + 1);
  const month = activity.filter((row) => row.at >= ago(30));
  const active30d = activeCount(month, ago(30), end);
  const daily = Array.from({ length: 30 }, (_, i) => activeCount(month, ago(i + 1), i ? ago(i) : end));
  const perDay = new Map<string, Set<string>>();
  for (const row of activity) {
    const set = perDay.get(dayKey(row.at)) ?? new Set<string>();
    set.add(row.workspaceId);
    perDay.set(dayKey(row.at), set);
  }
  return {
    active24h: daily[0]!,
    active7d: activeCount(activity, ago(7), end),
    /** Null when the first recorded use is younger than that week: part of a week is nothing to compare with. */
    active7dBefore: activity.some((row) => row.at < ago(14)) ? activeCount(activity, ago(14), ago(7)) : null,
    active30d,
    /** Of the month's active workspaces, the share active on an average day. */
    stickinessPct: pct(daily.reduce((sum, n) => sum + n, 0) / 30, active30d),
    totalWorkspaces: workspaces.length,
    series: dayKeys(from, now).map((date) => ({ date, active: perDay.get(date)?.size ?? 0 })),
    cohorts: retentionGrid(workspaces, activity, now),
  };
}

/** Days each workspace was active in the last 28, grouped: how much of the base comes back often, not just once. */
export function activeDays(activity: readonly ActivityRow[], now: Date) {
  const since = now.getTime() - 28 * DAY;
  const days = new Map<string, Set<string>>();
  for (const row of activity) {
    if (row.at.getTime() < since) continue;
    const set = days.get(row.workspaceId) ?? new Set<string>();
    set.add(dayKey(row.at));
    days.set(row.workspaceId, set);
  }
  const groups = [
    { key: 'MOST', from: 12, to: Infinity }, { key: 'WEEKLY', from: 4, to: 11 }, { key: 'FEW', from: 2, to: 3 }, { key: 'ONCE', from: 1, to: 1 },
  ];
  return groups.map((g) => ({ key: g.key, workspaces: [...days.values()].filter((d) => d.size >= g.from && d.size <= g.to).length }));
}

export interface AccountRow {
  id: string; name: string; planTier: string; subscriptionStatus: string; billingSubscriptionId: string | null;
  createdAt: Date; clipsUsedThisPeriod: number; monthlyClipLimit: number;
  /** When this month's count started. The count is reset on next use, so an older one is last month's. */
  periodResetAt?: Date;
}

/** Free workspaces that used most of their clips and are still active: the ones most likely to need a paid plan. */
export function upgradeReady(workspaces: readonly Omit<AccountRow, 'subscriptionStatus' | 'billingSubscriptionId' | 'createdAt'>[], lastActive: ReadonlyMap<string, Date>, now: Date) {
  return workspaces
    .filter((w) => w.planTier === 'FREE' && w.monthlyClipLimit > 0 && w.clipsUsedThisPeriod / w.monthlyClipLimit >= 0.8)
    .filter((w) => !w.periodResetAt || !isBillingPeriodExpired(w.periodResetAt, now))
    .flatMap((w) => {
      const at = lastActive.get(w.id);
      return at && now.getTime() - at.getTime() <= 14 * DAY
        ? [{ id: w.id, name: w.name, clipsUsed: w.clipsUsedThisPeriod, clipLimit: w.monthlyClipLimit, lastActiveAt: at.toISOString() }] : [];
    })
    .sort((a, b) => b.lastActiveAt.localeCompare(a.lastActiveAt));
}

/** The same list on its own, for the admin email to these people (admin-email-routes.ts). */
export async function loadUpgradeReady(prisma: PrismaClient, now = new Date()) {
  const since = { gte: new Date(now.getTime() - 14 * DAY) };
  const [workspaces, events, reviews] = await Promise.all([
    prisma.workspace.findMany({
      where: { planTier: 'FREE', clipsUsedThisPeriod: { gt: 0 } },
      select: { id: true, name: true, planTier: true, clipsUsedThisPeriod: true, monthlyClipLimit: true, periodResetAt: true },
    }),
    prisma.conversionEvent.groupBy({
      by: ['workspaceId'], where: { eventName: { in: [...ACTIVE_EVENTS] }, workspaceId: { not: null }, createdAt: since }, _max: { createdAt: true },
    }),
    prisma.reviewEvent.groupBy({ by: ['workspaceId'], where: { actorId: { not: null }, createdAt: since }, _max: { createdAt: true } }),
  ]);
  const lastActive = new Map<string, Date>();
  for (const { workspaceId, _max: { createdAt } } of [...events, ...reviews]) {
    if (workspaceId && createdAt && createdAt > (lastActive.get(workspaceId) ?? new Date(0))) lastActive.set(workspaceId, createdAt);
  }
  return upgradeReady(workspaces, lastActive, now);
}

/** Paying workspaces nobody has used for 14 days: they tend to cancel next. Ones younger than that are left out. */
export function quietCustomers(workspaces: readonly AccountRow[], lastActive: ReadonlyMap<string, Date>, now: Date) {
  return workspaces
    .filter((w) => w.billingSubscriptionId && w.planTier !== 'FREE' && now.getTime() - w.createdAt.getTime() > 14 * DAY)
    .filter((w) => now.getTime() - (lastActive.get(w.id)?.getTime() ?? 0) > 14 * DAY)
    .map((w) => ({ id: w.id, name: w.name, planTier: w.planTier, lastActiveAt: lastActive.get(w.id)?.toISOString() ?? null }))
    .sort((a, b) => (a.lastActiveAt ?? '').localeCompare(b.lastActiveAt ?? ''));
}

// ---------------------------------------------------------------------------------------------------------------------
// Service

/**
 * An error as one plain reason that groups with others like it: its first sentence, without the attempt number or what
 * the program printed. "Attempt 2 failed: Could not download this section. Check… (yt-dlp: …)" is "Could not download this section".
 */
export function failureReason(message: string | null | undefined) {
  const text = (message ?? '').replace(/^Attempt \d+ failed:\s*/i, '').replace(/\s+/g, ' ').trim();
  const sentence = text.split(/[.!?](?:\s|$)| \(/)[0]!.trim();
  return sentence ? sentence.slice(0, 120) : 'No reason recorded';
}

export function topFailures(rows: readonly { kind: 'CLIP' | 'POST'; message: string | null }[], limit = 6) {
  const counts = new Map<string, { kind: 'CLIP' | 'POST'; reason: string; count: number }>();
  for (const row of rows) {
    const reason = failureReason(row.message);
    const key = `${row.kind}|${reason}`;
    const found = counts.get(key);
    if (found) found.count++; else counts.set(key, { kind: row.kind, reason, count: 1 });
  }
  return [...counts.values()].sort((a, b) => b.count - a.count || a.reason.localeCompare(b.reason)).slice(0, limit);
}

/**
 * Whether the recordings waiting to be checked are being worked off, from the last 24 hours: checked against newly
 * found. `days` is how long the queue takes to clear at that pace, null unless it is shrinking.
 */
export function backlog(waiting: number, found24h: number, checked24h: number) {
  const net = checked24h - found24h;
  if (!waiting) return { trend: 'CLEAR' as const, days: null };
  if (net > 0) return { trend: 'SHRINKING' as const, days: Math.round((waiting / net) * 10) / 10 };
  return { trend: net < 0 ? 'GROWING' as const : 'STEADY' as const, days: null };
}

/** Minutes from when a recording was asked for (or found) to its first finished clip: median and 90th percentile. */
export function firstClipMinutes(rows: readonly { detectedAt: Date; requestedAt: Date | null; firstClipReadyAt: Date | null }[]) {
  const minutes = rows.flatMap((row) => {
    if (!row.firstClipReadyAt) return [];
    // Asked for again after its first clip: that request did not start the wait.
    const start = row.requestedAt && row.requestedAt <= row.firstClipReadyAt ? row.requestedAt : row.detectedAt;
    return row.firstClipReadyAt >= start ? [(row.firstClipReadyAt.getTime() - start.getTime()) / 60_000] : [];
  });
  return {
    median: percentile(minutes, 0.5), p90: percentile(minutes, 0.9), samples: minutes.length,
    withinHourPct: pct(minutes.filter((m) => m <= 60).length, minutes.length),
  };
}

/** A paying customer's recording should start within this many minutes. */
export const START_TARGET_MIN = 15;

/**
 * Minutes a recording waited before its check started. The start is its end less the time it took; tries that failed before
 * count as waiting, because for the customer they were.
 */
export function startWaitMinutes(rows: readonly { detectedAt: Date; readyAt: Date | null; requestedAt: Date | null; analysisFinishedAt: Date | null; analysisMs: number | null }[]) {
  const minutes = rows.flatMap((row) => {
    if (!row.analysisFinishedAt || row.analysisMs === null) return [];
    const started = row.analysisFinishedAt.getTime() - row.analysisMs;
    // Asked for, or released, again after this check: that did not start the wait.
    const since = waitingSince(row, new Date(started));
    return since ? [(started - since.getTime()) / 60_000] : [];
  });
  return {
    median: percentile(minutes, 0.5), p90: percentile(minutes, 0.9), samples: minutes.length,
    onTimePct: pct(minutes.filter((m) => m <= START_TARGET_MIN).length, minutes.length),
  };
}

/** Of the clips a person decided on, the share they kept, by the last decision on each. Rows oldest first. */
export function keptByPeople(decisions: readonly { clipId: string; action: string }[]) {
  const last = new Map<string, string>();
  for (const row of decisions) if (row.action === 'APPROVE' || row.action === 'REJECT') last.set(row.clipId, row.action);
  const kept = [...last.values()].filter((action) => action === 'APPROVE').length;
  return { decided: last.size, kept, pct: pct(kept, last.size) };
}

// ---------------------------------------------------------------------------------------------------------------------

/** Reads the rows and computes every figure for the last `days` days, with the period before for comparison. */
export async function loadKpis(prisma: PrismaClient, days: number, now = new Date()) {
  const from = new Date(now.getTime() - days * DAY);
  const before = new Date(from.getTime() - days * DAY);
  const dayAgo = new Date(now.getTime() - DAY);
  const monthAgo = new Date(now.getTime() - 30 * DAY);
  const activitySince = new Date(Math.min(before.getTime(), now.getTime() - (COHORT_WEEKS + 1) * WEEK));
  const posted = ['PUBLISHED_LIVE', 'PUBLISHED_SANDBOX'];
  const failedClip = ['FAILED', 'TIMED_OUT'];
  const earlier = { gte: before, lt: from };
  // Recordings that needed a check: checked since, or still waiting for one. Shorts, held and unwatched ones never do.
  const needsCheck = {
    kind: { not: 'SHORT' },
    OR: [{ analysisFinishedAt: { not: null } }, { detectionStatus: 'DETECTED', planHold: null, AND: [MAY_ANALYZE] }],
  };

  const [
    workspaces, events, reviews, started, startedBefore, cancelled, cancelledBefore, payments,
    clipsMade, clipsMadeBefore, clipFailures, clipFailuresBefore, postsOut, postsOutBefore, postFailures, postFailuresBefore,
    firstClips, firstClipsBefore, found, checked, openTickets, oldestTicket, queue,
    watching, connected, posting, editing, styled, uploaded, payingChecked,
  ] = await Promise.all([
    prisma.workspace.findMany({ select: {
      id: true, name: true, createdAt: true, planTier: true, subscriptionStatus: true, billingSubscriptionId: true, clipsUsedThisPeriod: true, monthlyClipLimit: true, periodResetAt: true,
    } }),
    prisma.conversionEvent.findMany({
      where: { eventName: { in: [...ACTIVE_EVENTS] }, workspaceId: { not: null }, createdAt: { gte: activitySince } },
      select: { workspaceId: true, eventName: true, createdAt: true }, orderBy: { createdAt: 'desc' }, take: 300_000,
    }),
    prisma.reviewEvent.findMany({
      where: { actorId: { not: null }, createdAt: { gte: activitySince } },
      select: { workspaceId: true, clipId: true, action: true, createdAt: true }, orderBy: { createdAt: 'desc' }, take: 300_000,
    }),
    prisma.conversionEvent.findMany({ where: { eventName: 'SUBSCRIPTION_ACTIVATED', workspaceId: { not: null }, createdAt: { gte: from } }, orderBy: { createdAt: 'asc' }, select: { workspaceId: true, metadataJson: true } }),
    prisma.conversionEvent.findMany({ where: { eventName: 'SUBSCRIPTION_ACTIVATED', workspaceId: { not: null }, createdAt: earlier }, distinct: ['workspaceId'], select: { workspaceId: true } }),
    prisma.subscriptionInvoice.findMany({ where: { status: 'CANCELLED', createdAt: { gte: from } }, orderBy: { createdAt: 'asc' }, select: { workspaceId: true, planTier: true } }),
    prisma.subscriptionInvoice.findMany({ where: { status: 'CANCELLED', createdAt: earlier }, distinct: ['workspaceId'], select: { workspaceId: true } }),
    prisma.subscriptionInvoice.findMany({ where: { status: { in: ['PAID', 'FAILED'] }, createdAt: { gte: from } }, select: { workspaceId: true, status: true, createdAt: true } }),
    prisma.clipJob.count({ where: { executionStatus: 'COMPLETED', completedAt: { gte: from } } }),
    prisma.clipJob.count({ where: { executionStatus: 'COMPLETED', completedAt: earlier } }),
    prisma.clipJob.findMany({ where: { executionStatus: { in: failedClip }, updatedAt: { gte: from } }, select: { errorMessage: true }, take: 50_000 }),
    prisma.clipJob.count({ where: { executionStatus: { in: failedClip }, updatedAt: earlier } }),
    prisma.publishPost.count({ where: { status: { in: posted }, publishedAt: { gte: from } } }),
    prisma.publishPost.count({ where: { status: { in: posted }, publishedAt: earlier } }),
    prisma.publishPost.findMany({ where: { status: 'FAILED', updatedAt: { gte: from } }, select: { errorMessage: true }, take: 50_000 }),
    prisma.publishPost.count({ where: { status: 'FAILED', updatedAt: earlier } }),
    prisma.channelVideo.findMany({ where: { firstClipReadyAt: { gte: from } }, select: { detectedAt: true, requestedAt: true, firstClipReadyAt: true }, take: 50_000 }),
    prisma.channelVideo.findMany({ where: { firstClipReadyAt: earlier }, select: { detectedAt: true, requestedAt: true, firstClipReadyAt: true }, take: 50_000 }),
    prisma.channelVideo.findMany({ where: { detectedAt: { gte: from }, ...needsCheck }, select: { detectedAt: true }, take: 200_000 }),
    prisma.channelVideo.findMany({ where: { analysisFinishedAt: { gte: from } }, select: { analysisFinishedAt: true, durationSec: true, realtimeFactor: true }, take: 200_000 }),
    prisma.supportTicket.count({ where: { status: { not: 'RESOLVED' } } }),
    prisma.supportTicket.findFirst({ where: { status: { not: 'RESOLVED' } }, orderBy: { createdAt: 'asc' }, select: { createdAt: true } }),
    queueMetrics(prisma, now),
    prisma.creatorAccount.findMany({ where: { autoMonitorEnabled: true, removedAt: null }, distinct: ['workspaceId'], select: { workspaceId: true } }),
    prisma.socialAccount.findMany({ distinct: ['workspaceId'], select: { workspaceId: true } }),
    prisma.publishPost.findMany({ where: { status: { in: posted }, publishedAt: { gte: monthAgo } }, distinct: ['workspaceId'], select: { workspaceId: true } }),
    prisma.clipVersion.findMany({ where: { version: { gt: 1 }, createdAt: { gte: monthAgo } }, distinct: ['workspaceId'], select: { workspaceId: true } }),
    prisma.editingStyle.findMany({ distinct: ['workspaceId'], select: { workspaceId: true } }),
    prisma.mediaAsset.findMany({ distinct: ['workspaceId'], select: { workspaceId: true } }),
    prisma.channelVideo.findMany({ where: { analysisFinishedAt: { gte: from }, workspace: PAYING_WORKSPACE },
      select: { detectedAt: true, readyAt: true, requestedAt: true, analysisFinishedAt: true, analysisMs: true }, take: 50_000 }),
  ]);

  const ids = (rows: readonly { workspaceId: string | null }[]) => rows.flatMap((row) => (row.workspaceId ? [row.workspaceId] : []));
  const activity: ActivityRow[] = [
    ...events.map((e) => ({ workspaceId: e.workspaceId!, at: e.createdAt })),
    ...reviews.map((r) => ({ workspaceId: r.workspaceId, at: r.createdAt })),
  ];
  const plays = events.filter((e) => e.eventName === 'CLIP_PREVIEW_PLAYED').map((e) => ({ workspaceId: e.workspaceId!, at: e.createdAt }));
  const decisions = reviews.filter((r) => r.createdAt >= from).reverse();
  const lastActive = new Map<string, Date>();
  for (const row of activity) if (row.at > (lastActive.get(row.workspaceId) ?? new Date(0))) lastActive.set(row.workspaceId, row.at);
  const activeMonth = new Set(activity.filter((row) => row.at >= monthAgo).map((row) => row.workspaceId));
  // Share of the month's active workspaces that use each part, so accounts nobody opens don't pull every part down.
  const uses = (key: string, rows: readonly { workspaceId: string | null }[]) => {
    const count = ids(rows).filter((id) => activeMonth.has(id)).length;
    return { key, workspaces: count, pct: pct(count, activeMonth.size) };
  };
  const speeds = checked.flatMap((v) => (v.realtimeFactor ? [v.realtimeFactor] : []));
  const paid = payments.filter((p) => p.status === 'PAID').length;
  const failedPayments = payments.length - paid;
  const upgrades = upgradeReady(workspaces, lastActive, now);
  const quiet = quietCustomers(workspaces, lastActive, now);
  const inRange = activation(workspaces, plays, from, now, now);
  const waiting = queue.waiting.analysis.count;
  const found24h = found.filter((v) => v.detectedAt >= dayAgo).length;
  const checked24h = checked.filter((v) => v.analysisFinishedAt! >= dayAgo).length;
  const series = new Map(dayKeys(from, now).map((date) => [date, { date, found: 0, checked: 0 }]));
  for (const v of found) { const point = series.get(dayKey(v.detectedAt)); if (point) point.found++; }
  for (const v of checked) { const point = series.get(dayKey(v.analysisFinishedAt!)); if (point) point.checked++; }

  return {
    range: { days, from: from.toISOString(), to: now.toISOString() },
    revenue: {
      ...revenueKpis({ workspaces, startedIds: ids(started), cancelledIds: ids(cancelled), payments: { paid, failed: failedPayments } }),
      startedBefore: startedBefore.length, cancelledBefore: cancelledBefore.length,
      movement: revenueMovement(started.map((e) => ({ workspaceId: e.workspaceId!, metadataJson: e.metadataJson })), cancelled),
      /** Monthly value of subscriptions whose last payment did not go through. */
      overdueMrrUsd: workspaces.filter((w) => w.billingSubscriptionId && w.subscriptionStatus === 'PAST_DUE')
        .reduce((sum, w) => sum + (SAAS_PLANS[w.planTier as PlanTier]?.priceMonthlyUsd ?? 0), 0),
      recovery: paymentRecovery(payments),
    },
    activation: { ...inRange, pctBefore: activation(workspaces, plays, before, from, now).pct },
    engagement: {
      ...engagementKpis(workspaces, activity, from, now),
      activeDays: activeDays(activity, now),
      adoption: [
        uses('WATCHING', watching), uses('CONNECTED', connected), uses('POSTING', posting),
        uses('EDITING', editing), uses('STYLES', styled), uses('MEDIA', uploaded),
      ],
    },
    accounts: {
      upgradeReady: { total: upgrades.length, rows: upgrades.slice(0, 8) },
      quietCustomers: { total: quiet.length, rows: quiet.slice(0, 8) },
    },
    service: {
      clips: { made: clipsMade, failed: clipFailures.length, successPct: pct(clipsMade, clipsMade + clipFailures.length), successPctBefore: pct(clipsMadeBefore, clipsMadeBefore + clipFailuresBefore) },
      posts: { out: postsOut, failed: postFailures.length, successPct: pct(postsOut, postsOut + postFailures.length), successPctBefore: pct(postsOutBefore, postsOutBefore + postFailuresBefore) },
      firstClip: { ...firstClipMinutes(firstClips), medianBefore: firstClipMinutes(firstClipsBefore).median },
      /** Paying customers only: how long their recordings waited to start, and what waits now. */
      payingStart: { ...startWaitMinutes(payingChecked), waiting: queue.paying.count, oldestWaitSec: queue.paying.oldestWaitSec },
      recordings: {
        waiting, oldestWaitSec: queue.waiting.analysis.oldestWaitSec, found: found.length, checked: checked.length,
        hoursChecked: Math.round(checked.reduce((sum, v) => sum + v.durationSec, 0) / 360) / 10,
        /** Hours of recording checked per hour of work: the typical one. */
        speed: percentile(speeds, 0.5),
        found24h, checked24h, ...backlog(waiting, found24h, checked24h),
      },
      series: [...series.values()],
      kept: keptByPeople(decisions),
      failures: topFailures([
        ...clipFailures.map((row) => ({ kind: 'CLIP' as const, message: row.errorMessage })),
        ...postFailures.map((row) => ({ kind: 'POST' as const, message: row.errorMessage })),
      ]),
    },
    support: { open: openTickets, oldestOpenAt: oldestTicket?.createdAt.toISOString() ?? null },
  };
}

export type SaasKpis = Awaited<ReturnType<typeof loadKpis>>;
