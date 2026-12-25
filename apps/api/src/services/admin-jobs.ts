import type { PrismaClient } from '@prisma/client';
import { MAX_RENDER_ATTEMPTS, RENDER_LEASE_MS } from '../engines/editing/render-clip.js';
import { rechargeClipQuota, refundClipQuota } from '../billing-period.js';
import { isSkippedShort } from '../engines/editing/channel-monitor.js';
import { NOT_AUTOMATIC_MESSAGE } from '../engines/editing/source-automation.js';
import { UNCONFIRMED_MESSAGE } from '../engines/distribution/publish-clip.js';
import { reclaimMoment } from '../engines/editing/source-automation.js';
import { isRecordingGone, RECORDING_GONE_MESSAGE } from '../engines/editing/render-failures.js';
import { postingPaused } from './posting-pause.js';

/**
 * The admin job dashboard. There is no separate job table: every piece of background work already lives
 * on its own row (a recording being analyzed, a clip or a new version being rendered, a post going out),
 * and the worker reads those rows. This module shows them as one list with a plain state and progress,
 * and retries or cancels them with the same rules the app itself uses. Running work is never touched:
 * a worker process cannot be stopped from here, so cancel only applies to work that has not started.
 */

export const JOB_KINDS = ['ANALYSIS', 'RENDER', 'VERSION', 'POST'] as const;
export type JobKind = (typeof JOB_KINDS)[number];
export const JOB_STATES = ['WAITING', 'RUNNING', 'RETRYING', 'FAILED', 'HELD', 'DONE', 'CANCELLED'] as const;
export type JobState = (typeof JOB_STATES)[number];

export interface AdminJob {
  kind: JobKind;
  id: string;
  workspaceId: string;
  workspaceName: string;
  title: string;
  state: JobState;
  /** Where it is, in plain words. */
  progress: string;
  error: string | null;
  /** What the program itself said when it failed (a clip's last failure in its log), for support; null when unknown. */
  detail: string | null;
  attempts: number | null;
  maxAttempts: number | null;
  updatedAt: string;
  canRetry: boolean;
  canCancel: boolean;
  /** Why retry or cancel is not offered, when the state alone does not say. */
  note: string | null;
  /** Recording checks only: how fast it went, once measured. */
  speed: JobSpeed | null;
}

export interface JobSpeed {
  /** Seconds of recording analysed per second of wall time. */
  realtimeFactor: number | null;
  analysisMinutes: number | null;
  /** From detection to the first rendered clip, and to the last one. */
  firstClipMinutes: number | null;
  allClipsMinutes: number | null;
  /** From the end of the scan to the first rendered clip: what the pipeline itself took after scanning. */
  firstClipAfterScanMinutes: number | null;
}

/**
 * The program's own reason for a clip's last failure, from its log: render-clip.ts writes
 * "<plain message> (<what the program said>)" after "Rendering failed: ", "First attempt failed: " or "Attempt N failed: ".
 * Query strings are dropped from any address in it (signed storage links), and it is kept short.
 */
export function failureDetail(logsJson: string, message: string | null): string | null {
  let logs: unknown;
  try { logs = JSON.parse(logsJson); } catch { return null; }
  if (!Array.isArray(logs)) return null;
  const line = [...logs].reverse().find((entry): entry is string =>
    typeof entry === 'string' && /^(Rendering failed|First attempt failed|Attempt \d+ failed): /.test(entry));
  if (!line) return null;
  let said = line.slice(line.indexOf(': ') + 2).replace(/\. Trying again in \d+ minutes?\.$/, '');
  if (message && said.startsWith(message)) said = said.slice(message.length).trim().replace(/^\(([\s\S]*)\)$/, '$1');
  said = said.replace(/(https?:\/\/[^\s?#'")]+)[?#][^\s'")]*/g, '$1').trim();
  if (!said || said === message) return null;
  return said.length > 400 ? said.slice(0, 399) + '…' : said;
}

const minutesBetween = (from: Date, to: Date | null) => (to ? Math.max(0, Math.round((to.getTime() - from.getTime()) / 6_000) / 10) : null);

export function jobSpeed(v: { detectedAt: Date; analysisMs: number | null; realtimeFactor: number | null; analysisFinishedAt?: Date | null;
  firstClipReadyAt: Date | null; allClipsReadyAt: Date | null }): JobSpeed | null {
  if (v.analysisMs == null && !v.firstClipReadyAt) return null;
  return {
    realtimeFactor: v.realtimeFactor,
    analysisMinutes: v.analysisMs == null ? null : Math.round(v.analysisMs / 6_000) / 10,
    firstClipMinutes: minutesBetween(v.detectedAt, v.firstClipReadyAt),
    allClipsMinutes: minutesBetween(v.detectedAt, v.allClipsReadyAt),
    firstClipAfterScanMinutes: v.analysisFinishedAt ? minutesBetween(v.analysisFinishedAt, v.firstClipReadyAt) : null,
  };
}

const PER_KIND = 100;
const minutesSince = (date: Date, now: number) => Math.max(0, Math.round((now - date.getTime()) / 60_000));
const at = (date: Date) => `${date.toISOString().slice(0, 16).replace('T', ' ')} UTC`;

export async function listJobs(prisma: PrismaClient, filter: { kind?: JobKind; state?: JobState } = {}, now = Date.now()) {
  const want = (kind: JobKind) => !filter.kind || filter.kind === kind;
  const fresh = new Date(now - RENDER_LEASE_MS);
  const [videos, clips, versions, posts] = await Promise.all([
    want('ANALYSIS') ? prisma.channelVideo.findMany({
      orderBy: { detectedAt: 'desc' }, take: PER_KIND,
      select: {
        id: true, workspaceId: true, title: true, detectionStatus: true, planHold: true, automationError: true,
        analysisStartedAt: true, nextAutomationAttemptAt: true, detectedAt: true, workspace: { select: { name: true } },
        analysisMs: true, realtimeFactor: true, firstClipReadyAt: true, allClipsReadyAt: true, analysisFinishedAt: true,
      },
    }) : [],
    want('RENDER') ? prisma.clipJob.findMany({
      // Clips that went through the renderer; plain sandbox clips made complete never were jobs.
      where: { OR: [{ automationSourceKey: { not: null } }, { executionStatus: { not: 'COMPLETED' } }, { renderAttempts: { gt: 0 } }] },
      orderBy: { updatedAt: 'desc' }, take: PER_KIND,
      select: {
        id: true, workspaceId: true, title: true, executionStatus: true, renderAttempts: true, errorMessage: true,
        automationSourceKey: true, updatedAt: true, renderLeaseAt: true, executionLogsJson: true, workspace: { select: { name: true } },
      },
    }) : [],
    want('VERSION') ? prisma.clipVersion.findMany({
      where: { version: { gt: 1 } }, orderBy: { updatedAt: 'desc' }, take: PER_KIND,
      select: {
        id: true, workspaceId: true, version: true, renderStatus: true, renderAttempts: true, errorMessage: true, updatedAt: true,
        clip: { select: { title: true } }, workspace: { select: { name: true } },
      },
    }) : [],
    want('POST') ? prisma.publishPost.findMany({
      // A post waiting for approval is waiting for a person, not for the system.
      where: { status: { not: 'AWAITING_APPROVAL' } }, orderBy: { updatedAt: 'desc' }, take: PER_KIND,
      select: {
        id: true, workspaceId: true, platform: true, status: true, errorMessage: true, publishAttempts: true, scheduledFor: true,
        externalPostId: true, updatedAt: true, clipJob: { select: { title: true } }, socialAccount: { select: { accountHandle: true } },
        workspace: { select: { name: true } },
      },
    }) : [],
  ]);

  const jobs: AdminJob[] = [];
  for (const v of videos) {
    const leased = v.nextAutomationAttemptAt && v.nextAutomationAttemptAt.getTime() > now;
    let state: JobState;
    let progress: string;
    if (v.detectionStatus === 'LIVE') {
      // Still broadcasting: nothing runs until it ends and the replay is up.
      state = 'WAITING'; progress = 'Live now; clipped once the broadcast ends';
    } else if (v.detectionStatus === 'FINALIZING') {
      state = 'WAITING'; progress = 'Broadcast ended; waiting for the platform to finish the replay';
    } else if (v.detectionStatus === 'DETECTED' && v.automationError && leased) {
      // Checked and released with a reason (a live broadcast, captions not ready): it waits, nothing is running.
      state = 'RETRYING'; progress = `Tries again at ${at(v.nextAutomationAttemptAt!)}`;
    } else if (v.detectionStatus === 'DETECTED' && v.analysisStartedAt && leased) {
      state = 'RUNNING'; progress = `Finding moments (${minutesSince(v.analysisStartedAt, now)} min)`;
    } else if (v.detectionStatus === 'DETECTED') {
      state = 'WAITING'; progress = 'Waiting for a free job slot';
    } else if (v.detectionStatus === 'PROCESSING') {
      state = 'RUNNING'; progress = 'Moments found; clips being made';
    } else if (v.detectionStatus === 'SKIPPED' && v.planHold) {
      state = 'HELD'; progress = 'Held by the plan; continues after an upgrade';
    } else if (v.detectionStatus === 'SKIPPED' && isSkippedShort(v.automationError)) {
      // Skipped on purpose (a Short from a watched channel), not something that went wrong.
      state = 'DONE'; progress = 'Skipped: already a Short';
    } else if (v.detectionStatus === 'SKIPPED' && v.automationError === NOT_AUTOMATIC_MESSAGE) {
      state = 'DONE'; progress = 'Set aside: this plan does not clip new videos by itself';
    } else if (v.detectionStatus === 'SKIPPED' && v.automationError) {
      state = 'FAILED'; progress = 'Stopped';
    } else if (v.detectionStatus === 'SKIPPED') {
      state = 'DONE'; progress = 'Checked; no clips made';
    } else {
      state = 'DONE'; progress = 'Clips made';
    }
    jobs.push({
      kind: 'ANALYSIS', id: v.id, workspaceId: v.workspaceId, workspaceName: v.workspace.name, title: v.title, state, progress,
      error: state === 'DONE' ? null : v.automationError, detail: null, attempts: null, maxAttempts: null, updatedAt: (v.analysisStartedAt ?? v.detectedAt).toISOString(),
      canRetry: state === 'FAILED' || state === 'RETRYING',
      // A live broadcast is not queued work: it starts by itself once the replay is up.
      canCancel: v.detectionStatus === 'DETECTED' && (state === 'WAITING' || state === 'RETRYING'),
      note: state === 'HELD' ? 'Upgrade the plan or raise its limits to continue.' : null,
      speed: jobSpeed(v),
    });
  }
  for (const c of clips) {
    const status = c.executionStatus;
    // A lease in the future: a live clip waiting for its replay (render-clip.ts ReplayPendingError).
    // A clip whose last try failed for a passing reason waits the same way; its log says which try that was.
    const lastLog = status === 'RUNNING' ? (JSON.parse(c.executionLogsJson) as string[]).at(-1) ?? '' : '';
    const retryWait = lastLog.startsWith(`Attempt ${c.renderAttempts} failed: `);
    const awaitingReplay = status === 'RUNNING' && !retryWait && Boolean(c.renderLeaseAt && c.renderLeaseAt.getTime() > Date.now() + 60_000);
    const state: JobState = status === 'PENDING' || status === 'QUEUED' || awaitingReplay ? 'WAITING'
      : status === 'RUNNING' ? (!retryWait && c.renderLeaseAt && c.renderLeaseAt > fresh ? 'RUNNING' : 'RETRYING')
        : status === 'FAILED' || status === 'TIMED_OUT' ? 'FAILED'
          : status === 'CANCELLED' ? 'CANCELLED' : 'DONE';
    const automatic = Boolean(c.automationSourceKey);
    const detail = state === 'FAILED' ? failureDetail(c.executionLogsJson, c.errorMessage) : null;
    // A deleted recording fails the same way every time, so no retry is offered (nor counted by the bulk button).
    const recordingGone = state === 'FAILED' && (c.errorMessage === RECORDING_GONE_MESSAGE || (detail !== null && isRecordingGone(new Error(detail))));
    jobs.push({
      kind: 'RENDER', id: c.id, workspaceId: c.workspaceId, workspaceName: c.workspace.name, title: c.title, state,
      progress: state === 'RUNNING' ? `Rendering (try ${c.renderAttempts} of ${MAX_RENDER_ATTEMPTS})`
        : state === 'RETRYING' ? (retryWait && c.renderLeaseAt ? `Failed; tries again at ${at(new Date(c.renderLeaseAt.getTime() + RENDER_LEASE_MS))}` : 'Stopped responding; another try starts shortly')
          : awaitingReplay ? 'Made live; waiting for the platform to finish the replay'
            : state === 'WAITING' ? 'Waiting for a free job slot' : state === 'DONE' ? 'Rendered' : state === 'CANCELLED' ? 'Cancelled' : 'Gave up',
      error: recordingGone ? RECORDING_GONE_MESSAGE : c.errorMessage ?? (retryWait ? lastLog : null),
      detail, attempts: c.renderAttempts, maxAttempts: MAX_RENDER_ATTEMPTS, updatedAt: c.updatedAt.toISOString(),
      canRetry: automatic && !recordingGone && (state === 'FAILED' || state === 'CANCELLED'), canCancel: state === 'WAITING' && !awaitingReplay,
      note: !automatic && (state === 'FAILED' || state === 'CANCELLED') ? 'A clip made by hand is retried from its clip page.' : null,
      speed: null,
    });
  }
  for (const v of versions) {
    const status = v.renderStatus;
    const state: JobState = status === 'QUEUED' ? 'WAITING'
      : status === 'RUNNING' ? (v.updatedAt > fresh ? 'RUNNING' : 'RETRYING')
        : status === 'FAILED' ? 'FAILED' : status === 'CANCELLED' ? 'CANCELLED' : 'DONE';
    jobs.push({
      kind: 'VERSION', id: v.id, workspaceId: v.workspaceId, workspaceName: v.workspace.name, title: `${v.clip.title} (version ${v.version})`,
      state,
      progress: state === 'RUNNING' ? `Rendering (try ${v.renderAttempts} of ${MAX_RENDER_ATTEMPTS})`
        : state === 'RETRYING' ? 'Stopped responding; another try starts shortly'
          : state === 'WAITING' ? 'Waiting for a free job slot' : state === 'DONE' ? 'Rendered' : state === 'CANCELLED' ? 'Cancelled' : 'Gave up',
      error: v.errorMessage, detail: null, attempts: v.renderAttempts, maxAttempts: MAX_RENDER_ATTEMPTS, updatedAt: v.updatedAt.toISOString(),
      canRetry: state === 'FAILED' || state === 'CANCELLED', canCancel: state === 'WAITING', note: null, speed: null,
    });
  }
  for (const p of posts) {
    const status = p.status;
    const unconfirmed = status === 'FAILED' && p.errorMessage === UNCONFIRMED_MESSAGE;
    const state: JobState = status === 'SCHEDULED' ? 'WAITING'
      : status === 'PUBLISHING' || status === 'SUBMITTED' ? 'RUNNING'
        : status === 'FAILED' ? 'FAILED'
          : status === 'CANCELLED' || status === 'BLOCKED' ? 'CANCELLED' : 'DONE';
    jobs.push({
      kind: 'POST', id: p.id, workspaceId: p.workspaceId, workspaceName: p.workspace.name,
      title: `${p.clipJob.title} → ${p.socialAccount.accountHandle}`, state,
      progress: status === 'SCHEDULED' ? (p.scheduledFor ? `Posts at ${at(p.scheduledFor)}` : 'Waiting to post')
        : status === 'PUBLISHING' ? 'Uploading' : status === 'SUBMITTED' ? 'Platform is finishing the upload'
          : state === 'DONE' ? (status === 'PUBLISHED_LIVE' ? 'Posted' : 'Posted (test account)')
            : state === 'CANCELLED' ? (status === 'BLOCKED' ? 'Blocked' : 'Cancelled') : unconfirmed ? 'Not confirmed; it may be live' : 'Did not go out',
      error: p.errorMessage, detail: null, attempts: p.publishAttempts, maxAttempts: null, updatedAt: p.updatedAt.toISOString(),
      canRetry: state === 'FAILED', canCancel: (status === 'SCHEDULED' || status === 'FAILED') && !p.externalPostId,
      note: unconfirmed ? 'Look at the account first. If the clip is there, cancel this; trying again would post it twice.' : null, speed: null,
    });
  }

  const counts = Object.fromEntries(JOB_STATES.map((state) => [state, jobs.filter((job) => job.state === state).length])) as Record<JobState, number>;
  // The same counts per kind, for the page's chart. Same window: the latest of each kind, before the state filter.
  const byKind = Object.fromEntries(JOB_KINDS.filter(want).map((kind) => [kind, Object.fromEntries(
    JOB_STATES.map((state) => [state, jobs.filter((job) => job.kind === kind && job.state === state).length]),
  )])) as Partial<Record<JobKind, Record<JobState, number>>>;
  const shown = jobs
    .filter((job) => !filter.state || job.state === filter.state)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, 150);
  return { jobs: shown, counts, byKind };
}

export type JobActionResult = { ok: true; workspaceId: string; detail: string } | { ok: false; status: number; error: string };

const conflict = (error: string): JobActionResult => ({ ok: false, status: 409, error });
const gone: JobActionResult = { ok: false, status: 404, error: 'That job no longer exists.' };

/**
 * Retry or cancel one job. Every change is a compare-and-set on the job's current state, so a job the
 * worker picked up in the meantime is left alone and the admin gets a clear "it already moved on".
 */
export async function runJobAction(
  prisma: PrismaClient,
  kind: JobKind,
  id: string,
  action: 'retry' | 'cancel',
  deps: { executePublishPost: (postId: string, workspaceId: string, userId?: string) => Promise<unknown>; adminUserId: string },
): Promise<JobActionResult> {
  const moved = 'It changed in the meantime. Refresh and try again.';
  if (kind === 'ANALYSIS') {
    const video = await prisma.channelVideo.findUnique({ where: { id }, select: { workspaceId: true } });
    if (!video) return gone;
    const now = new Date();
    if (action === 'retry') {
      // A failed recording, or one waiting to retry: run it again as soon as a slot is free.
      const done = await prisma.channelVideo.updateMany({
        where: { id, clipJobId: null, planHold: null, automationError: { not: null }, OR: [
          { detectionStatus: 'SKIPPED' },
          { detectionStatus: 'DETECTED', analysisStartedAt: null },
        ] },
        data: { detectionStatus: 'DETECTED', automationError: null, nextAutomationAttemptAt: null, requestedAt: now, analysisStartedAt: null },
      });
      return done.count ? { ok: true, workspaceId: video.workspaceId, detail: 'Queued again' } : conflict(moved);
    }
    // Not while a worker holds it: a start time with a lease still in the future.
    const done = await prisma.channelVideo.updateMany({
      where: { id, detectionStatus: 'DETECTED', clipJobId: null, OR: [
        { analysisStartedAt: null },
        { nextAutomationAttemptAt: { lte: now } },
        { nextAutomationAttemptAt: null },
      ] },
      data: { detectionStatus: 'SKIPPED', automationError: 'Stopped by support.', nextAutomationAttemptAt: null, requestedAt: null, analysisStartedAt: null },
    });
    return done.count ? { ok: true, workspaceId: video.workspaceId, detail: 'Stopped' } : conflict('It is running now and cannot be stopped.');
  }

  if (kind === 'RENDER') {
    const clip = await prisma.clipJob.findUnique({ where: { id } });
    if (!clip) return gone;
    if (action === 'retry') {
      if (!clip.automationSourceKey) return conflict('A clip made by hand is retried from its clip page.');
      const result = await prisma.$transaction(async (tx) => {
        const queued = await tx.clipJob.updateMany({
          where: { id, executionStatus: { in: ['FAILED', 'TIMED_OUT', 'CANCELLED'] } },
          data: { executionStatus: 'QUEUED', renderAttempts: 0, errorMessage: null },
        });
        if (!queued.count) return 'MOVED' as const;
        await reclaimMoment(tx, clip);
        // A clip that gave its monthly clip back takes one again; none left means no retry.
        if (!await rechargeClipQuota(tx, clip)) throw new Error('QUOTA');
        return 'OK' as const;
      }).catch((error: unknown) => {
        if (error instanceof Error && error.message === 'QUOTA') return 'QUOTA' as const;
        throw error;
      });
      if (result === 'QUOTA') return { ok: false, status: 402, error: 'This workspace has used all its clips for the month.' };
      return result === 'OK' ? { ok: true, workspaceId: clip.workspaceId, detail: 'Queued again' } : conflict(moved);
    }
    const result = await prisma.$transaction(async (tx) => {
      const cancelled = await tx.clipJob.updateMany({
        where: { id, executionStatus: { in: ['PENDING', 'QUEUED'] } },
        data: { executionStatus: 'CANCELLED', approvalStatus: 'REJECTED', errorMessage: 'Cancelled by support.' },
      });
      if (!cancelled.count) return false;
      if (!clip.outputMp4Path) await refundClipQuota(tx, clip);
      await tx.publishPost.updateMany({
        where: { clipJobId: id, status: { in: ['AWAITING_APPROVAL', 'FAILED'] } },
        data: { status: 'BLOCKED', errorMessage: 'Cancelled by support.' },
      });
      return true;
    });
    return result ? { ok: true, workspaceId: clip.workspaceId, detail: 'Cancelled' } : conflict('It is running now and cannot be stopped.');
  }

  if (kind === 'VERSION') {
    const version = await prisma.clipVersion.findUnique({ where: { id }, select: { workspaceId: true } });
    if (!version) return gone;
    const done = action === 'retry'
      ? await prisma.clipVersion.updateMany({
        where: { id, renderStatus: { in: ['FAILED', 'CANCELLED'] } },
        data: { renderStatus: 'QUEUED', renderAttempts: 0, errorMessage: null },
      })
      : await prisma.clipVersion.updateMany({
        where: { id, renderStatus: 'QUEUED' },
        data: { renderStatus: 'CANCELLED', errorMessage: 'Cancelled by support.' },
      });
    return done.count
      ? { ok: true, workspaceId: version.workspaceId, detail: action === 'retry' ? 'Queued again' : 'Cancelled' }
      : conflict(action === 'cancel' ? 'It is running now and cannot be stopped.' : moved);
  }

  const post = await prisma.publishPost.findUnique({ where: { id }, select: { workspaceId: true, status: true } });
  if (!post) return gone;
  if (action === 'retry') {
    if (post.status !== 'FAILED') return conflict(moved);
    if (await postingPaused(prisma)) return conflict('Posting is paused. Resume it on System health first.');
    await deps.executePublishPost(id, post.workspaceId, deps.adminUserId);
    const after = await prisma.publishPost.findUniqueOrThrow({ where: { id }, select: { status: true } });
    return { ok: true, workspaceId: post.workspaceId, detail: after.status === 'FAILED' ? 'Tried again; it failed again' : 'Tried again' };
  }
  const done = await prisma.publishPost.updateMany({
    where: { id, status: { in: ['SCHEDULED', 'FAILED'] }, externalPostId: null },
    data: { status: 'CANCELLED', errorMessage: null },
  });
  return done.count ? { ok: true, workspaceId: post.workspaceId, detail: 'Cancelled' } : conflict('It already went out or is going out now.');
}
