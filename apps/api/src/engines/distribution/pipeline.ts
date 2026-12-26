import { LONGEST_PART_SEC } from '../editing/run-parts.js';
import { hostname } from 'node:os';
import { postingPaused } from '../../services/posting-pause.js';
import type { PrismaClient } from '@prisma/client';
import { planFor } from '@clip-network/shared';
import { automationAllowed, ensureCurrentBillingPeriod } from '../../billing-period.js';
import { clipMakingPaused } from '../../services/clip-making-pause.js';
import { ensureRoutePosts } from './publish-clip.js';
import { liveClippingConfig } from '../editing/live-windows.js';

/**
 * Requeues recordings that a plan limit held back once the workspace's current plan and usage allow
 * them: after an upgrade, an admin override, a Creem payment or the monthly reset. Recordings still
 * over a limit stay held. Returns how many were requeued.
 */
export async function resumePlanHolds(prisma: PrismaClient, workspaceId: string) {
  const held = await prisma.channelVideo.findMany({
    // A clip-limit hold may already have clips (the limit ran out partway); resuming skips the ones made.
    where: { workspaceId, planHold: { not: null }, clipJobId: null, OR: [{ clips: { none: {} } }, { planHold: 'CLIP_QUOTA' }, { detectionStatus: 'LIVE' }] },
    select: { id: true, planHold: true, durationSec: true, detectionStatus: true },
    take: 200,
  });
  if (!held.length) return 0;
  const workspace = await ensureCurrentBillingPeriod(prisma, workspaceId);
  if (!workspace) return 0;
  const plan = planFor(workspace);
  const remainingSec = plan.monthlyAnalysisHours * 3600 - workspace.analysisSecondsUsed;
  const clipsLeft = workspace.monthlyClipLimit - workspace.clipsUsedThisPeriod;
  const fits = (hold: string | null, durationSec: number) => {
    if (clipsLeft <= 0) return false;
    if (hold === 'CLIP_QUOTA') return true;
    if (hold === 'ANALYSIS_HOURS') return remainingSec > 0 && (durationSec <= 0 || Math.min(durationSec, LONGEST_PART_SEC) <= remainingSec);
    return durationSec <= plan.maxRecordingHours * 3600 && durationSec <= remainingSec;
  };
  // A broadcast held while it was being clipped live stays live: only its hold is lifted, so live windows continue.
  const isLive = (status: string) => status === 'LIVE' || status === 'FINALIZING';
  // A live broadcast has no length yet, so the checks above would always pass and lift its hold on every tick, only for
  // the next window to be held again after fetching the playlist through the proxy. Lift it only when a whole window
  // fits; a length hold stays until the broadcast ends (the monitor clears it then and the replay is checked again).
  const fitsLive = (hold: string | null) => {
    if (clipsLeft <= 0) return false;
    if (hold === 'CLIP_QUOTA') return true;
    if (hold === 'ANALYSIS_HOURS') return remainingSec >= liveClippingConfig().windowSec;
    return false;
  };
  const fitting = held.filter((video) => isLive(video.detectionStatus) ? fitsLive(video.planHold) : fits(video.planHold, video.durationSec));
  const ids = fitting.filter((video) => !isLive(video.detectionStatus)).map((video) => video.id);
  const liveIds = fitting.filter((video) => isLive(video.detectionStatus)).map((video) => video.id);
  if (!ids.length && !liveIds.length) return 0;
  const resumed = ids.length ? await prisma.channelVideo.updateMany({
    where: { id: { in: ids }, workspaceId, planHold: { not: null }, clipJobId: null, detectionStatus: { notIn: ['LIVE', 'FINALIZING'] } },
    data: { detectionStatus: 'DETECTED', planHold: null, automationError: null, nextAutomationAttemptAt: null, analysisStartedAt: null, readyAt: new Date() },
  }) : { count: 0 };
  const resumedLive = liveIds.length ? await prisma.channelVideo.updateMany({
    where: { id: { in: liveIds }, workspaceId, planHold: { not: null }, detectionStatus: { in: ['LIVE', 'FINALIZING'] } },
    data: { planHold: null, automationError: null, nextAutomationAttemptAt: null },
  }) : { count: 0 };
  return resumed.count + resumedLive.count;
}

const FFMPEG_FOLLOW_UP = /^(To ignore this, add a trailing|Failed to set value .* for option|Error (parsing options|opening output|opening input files))/;

/**
 * A short, log-safe description of an error: its message with whitespace collapsed, URL query strings
 * (presigned signatures) and anything that looks like a token or password removed, at most 300 chars.
 */
export function logSafeError(error: unknown) {
  if (!(error instanceof Error)) return 'UnknownError';
  // A failed tool's message is mostly its command line; say why it stopped and keep its last error line.
  const failure = error as Error & { killed?: boolean; signal?: string | null; code?: unknown; stderr?: unknown };
  const cause = failure.killed || failure.signal
    ? ` [stopped${failure.signal ? ` by ${failure.signal}` : ''}${failure.killed ? ', time limit reached' : ''}]`
    : typeof failure.code === 'number' ? ` [exit ${failure.code}]` : '';
  // ffmpeg follows the reason with general lines ("To ignore this, add a trailing '?' to the map."): keep the reason.
  const lines = typeof failure.stderr === 'string' ? failure.stderr.trim().split(/\r?\n/) : [];
  const lastLine = (lines.filter((line) => !FFMPEG_FOLLOW_UP.test(line)).at(-1) ?? lines.at(-1) ?? '').slice(0, 160);
  const message = failure.message.startsWith('Command failed:')
    ? `Command failed: ${failure.message.slice(16).trim().split(/\s+/)[0]?.split('/').pop() ?? ''}${cause}${lastLine ? ` ${lastLine}` : ''}`
    : `${failure.message}${cause}`;
  const text = `${error.name}: ${message}`
    .replace(/\s+/g, ' ')
    .replace(/(https?:\/\/[^\s?#]+)[?#]\S*/gi, '$1?[redacted]')
    .replace(/\b(bearer|basic)\s+[\w.~+/=-]+/gi, '$1 [redacted]')
    .replace(/\b([\w-]*(?:token|secret|password|passwd|api[_-]?key|signature|authorization|credential)[\w-]*)(["']?\s*[:=]\s*["']?)[^\s"',;&]+/gi, '$1$2[redacted]');
  return text.slice(0, 300);
}

/** Records that this worker process is alive, for the pipeline status shown to users. */
export async function recordWorkerHeartbeat(prisma: PrismaClient, activeTasks = 0) {
  const id = hostname().slice(0, 100) || 'worker';
  const seenAt = new Date();
  await prisma.workerHeartbeat.upsert({ where: { id }, update: { seenAt, activeTasks }, create: { id, seenAt, activeTasks } });
}

export type PipelineStage = 'WAITING_FOR_STREAM' | 'CLIPPING_LIVE' | 'QUEUED' | 'FINDING_MOMENTS' | 'RETRYING' | 'RENDERING' | 'HELD_BY_PLAN' | 'PAUSED';

const ACTIVE_STATUSES = ['LIVE', 'FINALIZING', 'DETECTED', 'PROCESSING'];
/** A worker that has not reported in for this long is treated as stopped. */
const WORKER_STALE_MS = 20 * 60_000;

/**
 * What the clipping engine is doing for a workspace right now: every recording between "found on the
 * channel" and "clips ready for review", with the stage it is in. Recordings held by a plan limit are
 * listed too, so users can see why nothing is happening and that upgrading would continue them.
 */
export async function getPipelineStatus(prisma: PrismaClient, workspaceId: string) {
  const now = Date.now();
  const [videos, heartbeat] = await Promise.all([
    prisma.channelVideo.findMany({
      where: {
        workspaceId,
        OR: [
          { detectionStatus: { in: ACTIVE_STATUSES } },
          { planHold: { not: null }, clipJobId: null },
        ],
      },
      orderBy: { detectedAt: 'desc' },
      take: 40,
      select: {
        id: true, title: true, thumbnailUrl: true, detectionSource: true, detectionStatus: true, automationError: true, planHold: true,
        analysisStartedAt: true, nextAutomationAttemptAt: true, requestedAt: true, detectedAt: true, liveClipping: true, liveCoveredSec: true,
        creator: { select: { id: true, displayName: true, avatarUrl: true, autoMonitorEnabled: true } },
        clips: { select: { executionStatus: true, approvalStatus: true } },
      },
    }),
    prisma.workerHeartbeat.findFirst({ orderBy: { seenAt: 'desc' } }),
  ]);

  const items = videos.flatMap((video) => {
    const total = video.clips.length;
    const finished = video.clips.filter((clip) => !['QUEUED', 'RUNNING', 'PENDING'].includes(clip.executionStatus)).length;
    // Rendered and not rejected: in the Approval Queue (or already approved) while the rest are still made.
    const ready = video.clips.filter((clip) => clip.executionStatus === 'COMPLETED' && !['REJECTED', 'DISQUALIFIED'].includes(clip.approvalStatus)).length;
    let stage: PipelineStage;
    // MORE_MOMENTS / MORE_REQUESTED (Free's per-recording cap) are not limits waiting on an upgrade: the clips made render as usual.
    if (video.planHold && !video.planHold.startsWith('MORE_')) stage = 'HELD_BY_PLAN';
    // One a person asked for goes on while the creator's automatic clipping is off (MAY_ANALYZE, source-automation.ts).
    else if (!video.creator.autoMonitorEnabled && !video.requestedAt) stage = 'PAUSED';
    // Clipped while live (docs/LIVE_CLIPPING_PLAN.md): clips arrive window by window until the stream ends.
    else if (video.detectionStatus === 'LIVE' && video.liveClipping) stage = 'CLIPPING_LIVE';
    else if (video.detectionStatus === 'LIVE' || video.detectionStatus === 'FINALIZING') stage = 'WAITING_FOR_STREAM';
    else if (video.detectionStatus === 'PROCESSING') {
      // All clips rendered: the recording is done and its clips are in review.
      if (total > 0 && finished === total) return [];
      stage = 'RENDERING';
    } else if (video.analysisStartedAt && video.nextAutomationAttemptAt && video.nextAutomationAttemptAt.getTime() > now) stage = 'FINDING_MOMENTS';
    else if (video.automationError) stage = 'RETRYING';
    else stage = 'QUEUED';
    return [{
      videoId: video.id, title: video.title, thumbnailUrl: video.thumbnailUrl, detectionSource: video.detectionSource,
      creator: { id: video.creator.id, displayName: video.creator.displayName, avatarUrl: video.creator.avatarUrl },
      stage, detail: video.automationError, hold: video.planHold && !video.planHold.startsWith('MORE_') ? video.planHold : null, since: (video.analysisStartedAt ?? video.detectedAt).toISOString(),
      nextAttemptAt: stage === 'RETRYING' ? video.nextAutomationAttemptAt?.toISOString() ?? null : null,
      clipsTotal: total, clipsFinished: finished, clipsReady: ready,
      // How far into the stream live clipping has looked, in seconds (CLIPPING_LIVE only).
      liveCoveredSec: stage === 'CLIPPING_LIVE' ? video.liveCoveredSec : null,
    }];
  });

  // Clip making paused by staff reads the same to a customer: nothing is being made, and it resumes on its own.
  const workerOnline = Boolean(heartbeat && now - heartbeat.seenAt.getTime() < WORKER_STALE_MS) && !await clipMakingPaused(prisma);
  // Paused: every channel's automatic clipping is off (the workspace-wide pause, or each one by hand).
  const [channels, watched] = await Promise.all([
    prisma.creatorAccount.count({ where: { workspaceId, platform: { not: 'UPLOAD' }, removedAt: null } }),
    prisma.creatorAccount.count({ where: { workspaceId, platform: { not: 'UPLOAD' }, autoMonitorEnabled: true, removedAt: null } }),
  ]);
  const working = items.filter((item) => !['HELD_BY_PLAN', 'PAUSED'].includes(item.stage)).length;
  return {
    items,
    working,
    held: items.filter((item) => item.stage === 'HELD_BY_PLAN').length,
    workerOnline,
    paused: channels > 0 && watched === 0,
    workerSeenAt: heartbeat?.seenAt.toISOString() ?? null,
  };
}

/**
 * What happened to recordings that just left the pipeline: how many clips reached review, or why none
 * did (for example no moment matched the creator's rules). Used for the "finished" notification.
 */
export async function getPipelineOutcomes(prisma: PrismaClient, workspaceId: string, videoIds: string[]) {
  const videos = await prisma.channelVideo.findMany({
    where: { workspaceId, id: { in: videoIds.slice(0, 20) } },
    select: {
      id: true, title: true, detectionStatus: true, automationError: true, planHold: true,
      clips: { select: { executionStatus: true, approvalStatus: true } },
    },
  });
  return videos.map((video) => {
    const ready = video.clips.filter((clip) => clip.executionStatus === 'COMPLETED' && clip.approvalStatus !== 'REJECTED').length;
    return {
      videoId: video.id, title: video.title, clipsReady: ready,
      outcome: ready > 0 ? 'CLIPS_READY' as const : video.planHold && !video.planHold.startsWith('MORE_') ? 'HELD_BY_PLAN' as const
        : video.detectionStatus === 'SKIPPED' ? 'NO_CLIPS' as const : 'IN_PROGRESS' as const,
      reason: ready > 0 ? null : video.automationError,
    };
  });
}

/**
 * Autopilot: approves rendered, compliant clips that nobody reviewed within the workspace's
 * `autoApproveAfterHours` (0 approves as soon as they are ready). Clips flagged for a quality issue
 * (NEEDS_REVIEW) always wait for a person. Approved clips then post through the normal publishing
 * step to accounts with automatic posting on. Returns the IDs of the clips it approved.
 */
export async function autoApproveClips(prisma: PrismaClient, workspaceId: string, now = new Date()) {
  // Autopilot does not approve clips while posting is paused: nobody would see them post, and on resume they
  // would all go out at once.
  if (await postingPaused(prisma)) return [];
  const workspace = await prisma.workspace.findUnique({ where: { id: workspaceId }, select: { autoApproveAfterHours: true } });
  const hours = workspace?.autoApproveAfterHours;
  if (hours === null || hours === undefined || hours < 0) return [];
  if (!await automationAllowed(prisma, workspaceId, now)) return [];
  const readyBefore = new Date(now.getTime() - hours * 3_600_000);
  // "Ready since" is when the render completed; later edits (captions, routing) must not restart the
  // window. Clips completed before completedAt existed, or stored without a render, fall back to updatedAt.
  const due = await prisma.clipJob.findMany({
    where: {
      workspaceId, executionStatus: 'COMPLETED', compliancePassed: true, approvalStatus: 'AWAITING_APPROVAL',
      outputMp4Path: { not: null },
      // Only clips every campaign passed, where every campaign allows approval without a person.
      campaignEvaluatedAt: { not: null }, campaignAutoPublish: true,
      OR: [{ completedAt: { lte: readyBefore } }, { completedAt: null, updatedAt: { lte: readyBefore } }],
    },
    select: { id: true }, orderBy: [{ completedAt: 'asc' }, { updatedAt: 'asc' }], take: 50,
  });
  const approved: string[] = [];
  for (const { id } of due) {
    const done = await prisma.clipJob.updateMany({
      where: { id, workspaceId, approvalStatus: 'AWAITING_APPROVAL', executionStatus: 'COMPLETED' },
      data: { approvalStatus: 'APPROVED', approvedAt: now },
    });
    if (done.count) approved.push(id);
  }
  if (approved.length) {
    // Accounts routed after the clip was made receive it too.
    await ensureRoutePosts(prisma, workspaceId, { clipIds: approved });
    // Posts someone already gave a time keep it, as when a person approves the clip.
    await prisma.publishPost.updateMany({
      where: { workspaceId, clipJobId: { in: approved }, status: 'AWAITING_APPROVAL', externalPostId: null, scheduledFor: { not: null } },
      data: { status: 'SCHEDULED', errorMessage: null },
    });
    await prisma.auditLog.create({ data: {
      workspaceId, action: 'CLIPS_AUTO_APPROVED', entityType: 'Workspace', entityId: workspaceId,
      details: JSON.stringify({ clipIds: approved, afterHours: hours }),
    } }).catch(() => undefined);
  }
  return approved;
}
