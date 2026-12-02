import { createHash } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';

/**
 * Retention around the next stream, for the onboarding experiment ("paste a replay first" against the
 * channel-first flow). Four measures, each split by onboarding variant:
 *
 * 1. Day-one activation: share of new workspaces that play a rendered clip within 24 hours of signing up,
 *    plus median and 90th-percentile minutes from pasting a replay to its first playable clip.
 * 2. First clip used: share of activated workspaces that download a clip or publish one within 7 days.
 * 3. Next-stream retention: among activated workspaces whose watched channel produced another recording,
 *    share that reviewed, downloaded or published a clip from it. Monitoring opt-in is reported apart.
 * 4. Week-four retention: share of each signup week that reviews, downloads or publishes in days 21-28,
 *    split by creators (one member) and teams.
 */

export const ONBOARDING_VARIANTS = ['replay', 'channel'] as const;
export type OnboardingVariant = (typeof ONBOARDING_VARIANTS)[number];

/**
 * The onboarding a workspace sees: replay-first for everyone (the channel-first run left Free workspaces
 * whose newest broadcast is over 2 hours with no clip at all). `ONBOARDING_EXPERIMENT=channel` forces the
 * channel run; `split` brings back the even, stable split by workspace id.
 */
export function onboardingVariant(workspaceId: string, setting = process.env['ONBOARDING_EXPERIMENT']): OnboardingVariant {
  if (setting === 'channel') return 'channel';
  if (setting !== 'split') return 'replay';
  return createHash('sha256').update(`onboarding:${workspaceId}`).digest()[0]! % 2 === 0 ? 'replay' : 'channel';
}

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

export interface RetentionInput {
  now: Date;
  workspaces: { id: string; createdAt: Date; members: number; variant: string | null }[];
  /** Preview plays (CLIP_PREVIEW_PLAYED). */
  plays: { workspaceId: string; at: Date }[];
  /** Replays pasted, with when their first clip became playable (null while none is). */
  submissions: { workspaceId: string; at: Date; firstClipReadyAt: Date | null }[];
  /** Clip used: a download, a successful publish, or a review decision, with the recording it came from. */
  uses: { workspaceId: string; at: Date; kind: 'DOWNLOAD' | 'PUBLISH' | 'REVIEW'; sourceVideoId: string | null }[];
  /** "Auto-clip my next stream" switched on. */
  monitoring: { workspaceId: string; at: Date }[];
  /** Recordings found by watching a channel (not pasted), with when they were found. */
  watchedRecordings: { workspaceId: string; id: string; detectedAt: Date; clips: number }[];
}

export interface RetentionVariantReport {
  variant: string;
  signups: number;
  activated: number;
  activationRate: number | null;
  minutesToPreview: { median: number | null; p90: number | null; samples: number };
  firstClipUsed: number;
  firstClipUsedRate: number | null;
  monitoringOptIn: number;
  monitoringOptInRate: number | null;
  nextStreamEligible: number;
  nextStreamRetained: number;
  nextStreamRate: number | null;
  weekFour: { cohort: string; segment: 'CREATOR' | 'TEAM'; eligible: number; retained: number; rate: number | null }[];
}

const rate = (part: number, whole: number) => (whole ? Math.round((part / whole) * 1000) / 1000 : null);

/** The value at a share (0-1) of the sorted list, interpolated; null when empty. */
export function percentile(values: readonly number[], share: number): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const index = (sorted.length - 1) * share;
  const low = Math.floor(index);
  const high = Math.ceil(index);
  return Math.round((sorted[low]! + (sorted[high]! - sorted[low]!) * (index - low)) * 10) / 10;
}

/** Monday (UTC) of the week a date falls in, as YYYY-MM-DD. */
export function cohortWeek(date: Date) {
  const day = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  day.setUTCDate(day.getUTCDate() - ((day.getUTCDay() + 6) % 7));
  return day.toISOString().slice(0, 10);
}

function groupByWorkspace<T extends { workspaceId: string }>(rows: readonly T[]) {
  const map = new Map<string, T[]>();
  for (const row of rows) {
    const list = map.get(row.workspaceId);
    if (list) list.push(row); else map.set(row.workspaceId, [row]);
  }
  return map;
}

/** The four measures from plain rows. Pure, so the definitions can be tested without a database. */
export function computeRetention(input: RetentionInput): RetentionVariantReport[] {
  const now = input.now.getTime();
  const plays = groupByWorkspace(input.plays);
  const submissions = groupByWorkspace(input.submissions);
  const uses = groupByWorkspace(input.uses);
  const monitoring = groupByWorkspace(input.monitoring);
  const watched = groupByWorkspace(input.watchedRecordings);
  const variants = [...new Set(input.workspaces.map((w) => w.variant ?? 'unassigned'))].sort();

  return variants.map((variant) => {
    const cohort = input.workspaces.filter((w) => (w.variant ?? 'unassigned') === variant);
    // Only workspaces old enough for a measure count towards it, so young cohorts do not drag rates down.
    const dayOld = cohort.filter((w) => now - w.createdAt.getTime() >= DAY);
    const activatedAt = new Map<string, number>();
    for (const w of dayOld) {
      const times = (plays.get(w.id) ?? []).map((p) => p.at.getTime()).filter((t) => t - w.createdAt.getTime() <= DAY);
      if (times.length) activatedAt.set(w.id, Math.min(...times));
    }
    const minutes = cohort.flatMap((w) => {
      const first = [...(submissions.get(w.id) ?? [])].sort((a, b) => a.at.getTime() - b.at.getTime())[0];
      return first?.firstClipReadyAt ? [Math.max(0, (first.firstClipReadyAt.getTime() - first.at.getTime()) / 60_000)] : [];
    });

    const activated = [...activatedAt.entries()];
    const weekOld = activated.filter(([, at]) => now - at >= 7 * DAY);
    const used = weekOld.filter(([id, at]) => (uses.get(id) ?? []).some((u) =>
      u.kind !== 'REVIEW' && u.at.getTime() >= at - DAY && u.at.getTime() - at <= 7 * DAY));

    const optedIn = activated.filter(([id]) => monitoring.has(id));
    let eligible = 0;
    let retained = 0;
    for (const [id] of optedIn) {
      const since = Math.min(...monitoring.get(id)!.map((m) => m.at.getTime()));
      const next = (watched.get(id) ?? []).filter((r) => r.detectedAt.getTime() >= since && r.clips > 0);
      if (!next.length) continue;
      eligible++;
      const ids = new Set(next.map((r) => r.id));
      if ((uses.get(id) ?? []).some((u) => u.sourceVideoId !== null && ids.has(u.sourceVideoId))) retained++;
    }

    const weekFour = new Map<string, { cohort: string; segment: 'CREATOR' | 'TEAM'; eligible: number; retained: number }>();
    for (const w of cohort) {
      if (now - w.createdAt.getTime() < 28 * DAY) continue;
      const segment = w.members > 1 ? 'TEAM' as const : 'CREATOR' as const;
      const week = cohortWeek(w.createdAt);
      const row = weekFour.get(`${week}|${segment}`) ?? { cohort: week, segment, eligible: 0, retained: 0 };
      row.eligible++;
      const from = w.createdAt.getTime() + 21 * DAY;
      const to = w.createdAt.getTime() + 28 * DAY;
      if ((uses.get(w.id) ?? []).some((u) => u.at.getTime() >= from && u.at.getTime() < to)) row.retained++;
      weekFour.set(`${week}|${segment}`, row);
    }

    return {
      variant,
      signups: dayOld.length,
      activated: activated.length,
      activationRate: rate(activated.length, dayOld.length),
      minutesToPreview: { median: percentile(minutes, 0.5), p90: percentile(minutes, 0.9), samples: minutes.length },
      firstClipUsed: used.length,
      firstClipUsedRate: rate(used.length, weekOld.length),
      monitoringOptIn: optedIn.length,
      monitoringOptInRate: rate(optedIn.length, activated.length),
      nextStreamEligible: eligible,
      nextStreamRetained: retained,
      nextStreamRate: rate(retained, eligible),
      weekFour: [...weekFour.values()].sort((a, b) => a.cohort.localeCompare(b.cohort) || a.segment.localeCompare(b.segment))
        .map((row) => ({ ...row, rate: rate(row.retained, row.eligible) })),
    };
  });
}

function metadata(json: string): Record<string, unknown> {
  try { return JSON.parse(json) as Record<string, unknown>; } catch { return {}; }
}

/** Loads the rows for workspaces created in the last `days` days and computes the report. */
export async function retentionReport(prisma: PrismaClient, days = 90, now = new Date()) {
  const since = new Date(now.getTime() - days * DAY);
  const workspaces = await prisma.workspace.findMany({
    where: { createdAt: { gte: since } }, select: { id: true, createdAt: true, _count: { select: { members: true } } }, take: 20_000,
  });
  const inScope = { workspaceId: { in: workspaces.map((w) => w.id) } };
  const [events, videos, posts, reviews] = await Promise.all([
    prisma.conversionEvent.findMany({
      where: { ...inScope, eventName: { in: ['ONBOARDING_ASSIGNED', 'CLIP_PREVIEW_PLAYED', 'CLIP_DOWNLOADED', 'REPLAY_SUBMITTED', 'MONITORING_ENABLED'] } },
      select: { workspaceId: true, eventName: true, metadataJson: true, createdAt: true },
    }),
    prisma.channelVideo.findMany({
      where: inScope,
      select: { id: true, workspaceId: true, detectedAt: true, detectionSource: true, firstClipReadyAt: true, _count: { select: { clips: true } } },
    }),
    prisma.publishPost.findMany({
      where: { ...inScope, status: 'PUBLISHED_LIVE' },
      select: { workspaceId: true, publishedAt: true, updatedAt: true, clipJob: { select: { sourceVideoId: true } } },
    }),
    prisma.reviewEvent.findMany({
      where: { ...inScope, action: { in: ['APPROVE', 'REJECT', 'REQUEST_CHANGES', 'EDIT'] } },
      select: { workspaceId: true, createdAt: true, clipId: true },
    }),
  ]);
  const clipSources = new Map((await prisma.clipJob.findMany({
    where: { id: { in: [...new Set(reviews.map((r) => r.clipId))] } }, select: { id: true, sourceVideoId: true },
  })).map((clip) => [clip.id, clip.sourceVideoId]));
  const videoById = new Map(videos.map((v) => [v.id, v]));
  const variant = new Map<string, string>();
  const of = (name: string) => events.flatMap((e) => (e.eventName === name && e.workspaceId ? [{ ...e, workspaceId: e.workspaceId }] : []));
  for (const e of of('ONBOARDING_ASSIGNED')) variant.set(e.workspaceId, String(metadata(e.metadataJson)['variant'] ?? ''));

  return computeRetention({
    now,
    workspaces: workspaces.map((w) => ({ id: w.id, createdAt: w.createdAt, members: w._count.members, variant: variant.get(w.id) || null })),
    plays: of('CLIP_PREVIEW_PLAYED').map((e) => ({ workspaceId: e.workspaceId, at: e.createdAt })),
    submissions: of('REPLAY_SUBMITTED').map((e) => ({
      workspaceId: e.workspaceId, at: e.createdAt,
      firstClipReadyAt: videoById.get(String(metadata(e.metadataJson)['videoId'] ?? ''))?.firstClipReadyAt ?? null,
    })),
    uses: [
      ...of('CLIP_DOWNLOADED').map((e) => {
        const source = metadata(e.metadataJson)['sourceVideoId'];
        return { workspaceId: e.workspaceId, at: e.createdAt, kind: 'DOWNLOAD' as const, sourceVideoId: typeof source === 'string' ? source : null };
      }),
      ...posts.map((p) => ({ workspaceId: p.workspaceId, at: p.publishedAt ?? p.updatedAt, kind: 'PUBLISH' as const, sourceVideoId: p.clipJob.sourceVideoId })),
      ...reviews.map((r) => ({ workspaceId: r.workspaceId, at: r.createdAt, kind: 'REVIEW' as const, sourceVideoId: clipSources.get(r.clipId) ?? null })),
    ],
    monitoring: of('MONITORING_ENABLED').map((e) => ({ workspaceId: e.workspaceId, at: e.createdAt })),
    watchedRecordings: videos.filter((v) => v.detectionSource !== 'PASTED_REPLAY')
      .map((v) => ({ workspaceId: v.workspaceId, id: v.id, detectedAt: v.detectedAt, clips: v._count.clips })),
  });
}
