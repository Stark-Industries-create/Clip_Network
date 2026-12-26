import type { PrismaClient } from '@prisma/client';
import { rechargeClipQuota, refundClipQuota } from '../billing-period.js';
import { reclaimMoment, REQUESTED_ATTEMPT_AT, RUNNABLE_WORKSPACE } from '../engines/editing/source-automation.js';
import type { JobKind } from './admin-job-list.js';
import { postingPaused } from './posting-pause.js';

export * from './admin-job-list.js';

/**
 * Retry, cancel or move up one job, with the same rules the app itself uses. Running work is never touched: a worker
 * process cannot be stopped from here, so cancel only applies to work that has not started.
 */

export const JOB_ACTIONS = ['retry', 'cancel', 'next'] as const;
export type JobAction = (typeof JOB_ACTIONS)[number];

export type JobActionResult = { ok: true; workspaceId: string; detail: string } | { ok: false; status: number; error: string };

const conflict = (error: string): JobActionResult => ({ ok: false, status: 409, error });
const gone: JobActionResult = { ok: false, status: 404, error: 'That job no longer exists.' };

/**
 * Moves waiting work to the front. A workspace that has not been served for the longest goes first, so its turn is
 * marked as never served; a recording also goes ahead of the workspace's other recordings. It starts when a worker is
 * free, and paid workspaces still go before free ones. Null when the job is not waiting any more.
 */
async function doNext(prisma: PrismaClient, kind: JobKind, id: string): Promise<JobActionResult | null> {
  if (kind === 'POST') return conflict('A post goes out at its own time.');
  const first = (workspaceId: string) => prisma.workspace.updateMany({ where: { id: workspaceId }, data: { lastServedAt: null } });
  if (kind === 'ANALYSIS') {
    const video = await prisma.channelVideo.findUnique({ where: { id }, select: { workspaceId: true, requestedAt: true } });
    if (!video) return gone;
    const now = new Date();
    const moved = await prisma.channelVideo.updateMany({
      where: { id, detectionStatus: 'DETECTED', clipJobId: null, workspace: RUNNABLE_WORKSPACE,
        OR: [{ nextAutomationAttemptAt: null }, { nextAutomationAttemptAt: { lte: now } }] },
      data: { nextAutomationAttemptAt: REQUESTED_ATTEMPT_AT, requestedAt: video.requestedAt ?? now },
    });
    if (!moved.count) return null;
    await first(video.workspaceId);
    return { ok: true, workspaceId: video.workspaceId, detail: 'Next in line' };
  }
  const row = kind === 'RENDER'
    ? await prisma.clipJob.findUnique({ where: { id }, select: { workspaceId: true, executionStatus: true } })
    : await prisma.clipVersion.findUnique({ where: { id }, select: { workspaceId: true, renderStatus: true } });
  if (!row) return gone;
  if (('executionStatus' in row ? row.executionStatus : row.renderStatus) !== 'QUEUED') return null;
  await first(row.workspaceId);
  return { ok: true, workspaceId: row.workspaceId, detail: 'Next in line' };
}

/**
 * Retry or cancel one job. Every change is a compare-and-set on the job's current state, so a job the
 * worker picked up in the meantime is left alone and the admin gets a clear "it already moved on".
 */
export async function runJobAction(
  prisma: PrismaClient,
  kind: JobKind,
  id: string,
  action: JobAction,
  deps: { executePublishPost: (postId: string, workspaceId: string, userId?: string) => Promise<unknown>; adminUserId: string },
): Promise<JobActionResult> {
  const moved = 'It changed in the meantime. Refresh and try again.';
  if (action === 'next') return await doNext(prisma, kind, id) ?? conflict(moved);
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
        // Fresh tries too: with the old count at its limit the worker would stop the recording again at once.
        data: { detectionStatus: 'DETECTED', automationError: null, nextAutomationAttemptAt: null, requestedAt: now, analysisStartedAt: null,
          automationFailures: 0 },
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
