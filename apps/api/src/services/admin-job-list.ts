import type { Prisma, PrismaClient } from '@prisma/client';
import { isSkippedShort, SKIPPED_SHORT_TEXT } from '../engines/editing/channel-monitor.js';
import { MAX_RENDER_ATTEMPTS, RENDER_LEASE_MS } from '../engines/editing/render-clip.js';
import { isRecordingGone, RECORDING_GONE_MESSAGE } from '../engines/editing/render-failures.js';
import { LINK_IMPORTING } from '../engines/editing/replays.js';
import { MAY_ANALYZE, NOT_AUTOMATIC_MESSAGE, RUNNABLE_WORKSPACE } from '../engines/editing/source-automation.js';
import { UNCONFIRMED_MESSAGE } from '../engines/distribution/publish-clip.js';
import { postingPaused } from './posting-pause.js';
import { contains, withSearch } from './text-search.js';

/**
 * The admin job list. There is no separate job table: every piece of background work already lives on its own row (a
 * recording being analyzed, a clip or a new version being rendered, a post going out), and the worker reads those rows.
 * This module shows them as one list with a plain state and progress. "Waiting" is only what a worker would take now;
 * anything that waits for something else (a plan, a set time, a broadcast to end) is on hold, with the reason.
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
  /** Waiting work only: when its wait began. */
  since: string | null;
  canRetry: boolean;
  canCancel: boolean;
  /** Waiting work that can be moved to the front. */
  canDoNext: boolean;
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

/** Finished recordings that made nothing on purpose or for want of a moment: a result, not a failure. */
const NOTHING_MADE = ['Skipped. Use', 'No moment ', 'Every strong moment '];
const STOPPED_BY_SUPPORT = 'Stopped by support.';
/** Being brought in, by the person's browser or from a link; analysis starts once it is there. */
const ARRIVING = ['Uploading…', LINK_IMPORTING];
/** A browser upload has no worker behind it: past this, the person left before it finished. */
const UPLOAD_STALE_MS = 24 * 3_600_000;
const BEING_RENDERED = ['PENDING', 'QUEUED', 'RUNNING'];

const minutesSince = (date: Date, now: number) => Math.max(0, Math.round((now - date.getTime()) / 60_000));
const at = (date: Date) => `${date.toISOString().slice(0, 16).replace('T', ' ')} UTC`;
/** The in-memory side of RUNNABLE_WORKSPACE. */
const runnable = (w: { deletionScheduledAt: Date | null }) => !w.deletionScheduledAt;
const BEING_DELETED = 'On hold: the workspace is being deleted';

const WORKSPACE = { select: { name: true, deletionScheduledAt: true } } as const;
const VIDEO_FIELDS = {
  id: true, workspaceId: true, title: true, detectionStatus: true, planHold: true, automationError: true, clipJobId: true,
  analysisStartedAt: true, nextAutomationAttemptAt: true, detectedAt: true, requestedAt: true, workspace: WORKSPACE,
  creator: { select: { autoMonitorEnabled: true } },
  clips: { where: { executionStatus: { in: BEING_RENDERED } }, take: 1, select: { id: true } },
  analysisMs: true, realtimeFactor: true, firstClipReadyAt: true, allClipsReadyAt: true, analysisFinishedAt: true,
} satisfies Prisma.ChannelVideoSelect;
const CLIP_FIELDS = {
  id: true, workspaceId: true, title: true, executionStatus: true, renderAttempts: true, errorMessage: true,
  automationSourceKey: true, updatedAt: true, renderLeaseAt: true, executionLogsJson: true, workspace: WORKSPACE,
} satisfies Prisma.ClipJobSelect;
const VERSION_FIELDS = {
  id: true, workspaceId: true, version: true, renderStatus: true, renderAttempts: true, errorMessage: true, updatedAt: true,
  clip: { select: { title: true } }, workspace: WORKSPACE,
} satisfies Prisma.ClipVersionSelect;
const POST_FIELDS = {
  id: true, workspaceId: true, platform: true, status: true, errorMessage: true, publishAttempts: true, scheduledFor: true,
  externalPostId: true, updatedAt: true, clipJob: { select: { title: true } }, socialAccount: { select: { accountHandle: true } },
  workspace: WORKSPACE,
} satisfies Prisma.PublishPostSelect;

type VideoRow = Prisma.ChannelVideoGetPayload<{ select: typeof VIDEO_FIELDS }>;
type ClipRow = Prisma.ClipJobGetPayload<{ select: typeof CLIP_FIELDS }>;
type VersionRow = Prisma.ClipVersionGetPayload<{ select: typeof VERSION_FIELDS }>;
type PostRow = Prisma.PublishPostGetPayload<{ select: typeof POST_FIELDS }>;
/** A job with the column the database orders its rows by, so pages in both agree. */
type Listed = AdminJob & { sortAt: number };

function videoJob(v: VideoRow, now: number): Listed {
  const leased = v.nextAutomationAttemptAt !== null && v.nextAutomationAttemptAt.getTime() > now;
  const said = v.automationError;
  const starts = (prefixes: string[]) => said !== null && prefixes.some((prefix) => said.startsWith(prefix));
  let state: JobState;
  let progress: string;
  let note: string | null = null;
  let unasked = false;
  if (v.detectionStatus === 'LIVE') {
    // Still broadcasting: nothing runs until it ends and the replay is up.
    state = 'HELD'; progress = 'Live now; clipped once the broadcast ends';
  } else if (v.detectionStatus === 'FINALIZING') {
    state = 'HELD'; progress = 'Broadcast ended; waiting for the platform to finish the replay';
  } else if (v.detectionStatus === 'DETECTED' && said && leased) {
    // Checked and released with a reason (a live broadcast, captions not ready): it waits, nothing is running.
    state = 'RETRYING'; progress = `Tries again at ${at(v.nextAutomationAttemptAt!)}`;
  } else if (v.detectionStatus === 'DETECTED' && v.analysisStartedAt && leased) {
    state = 'RUNNING'; progress = `Finding moments (${minutesSince(v.analysisStartedAt, now)} min)`;
  } else if (v.detectionStatus === 'DETECTED' && v.clipJobId === null && leased) {
    state = 'HELD'; progress = `Starts after ${at(v.nextAutomationAttemptAt!)}`;
  } else if (v.detectionStatus === 'DETECTED' && v.clipJobId === null) {
    unasked = !v.requestedAt && !v.creator.autoMonitorEnabled;
    if (!runnable(v.workspace)) {
      state = 'HELD'; progress = BEING_DELETED;
    } else if (unasked) {
      state = 'HELD'; progress = 'Found, but not asked for: automatic clipping is off for this channel';
    } else {
      state = 'WAITING'; progress = v.requestedAt ? 'Waiting its turn; a person asked for it' : 'Waiting its turn; found automatically';
    }
  } else if (v.detectionStatus === 'PROCESSING' && v.clips.length) {
    state = 'RUNNING'; progress = 'Moments found; clips being made';
  } else if (v.detectionStatus === 'SKIPPED' && v.planHold && !v.planHold.startsWith('MORE_')) {
    state = 'HELD'; progress = 'Held by the plan; continues after an upgrade';
    note = 'Upgrade the plan or raise its limits to continue.';
  } else if (v.detectionStatus === 'SKIPPED' && !v.planHold && said) {
    if (isSkippedShort(said)) {
      // Skipped on purpose (a Short from a watched channel), not something that went wrong.
      state = 'DONE'; progress = 'Skipped: already a Short';
    } else if (said === NOT_AUTOMATIC_MESSAGE) {
      state = 'DONE'; progress = 'Set aside: this plan does not clip new videos by itself';
    } else if (starts(NOTHING_MADE)) {
      state = 'DONE'; progress = said.startsWith('Skipped. Use') ? 'Skipped by the customer' : said;
    } else if (said === STOPPED_BY_SUPPORT) {
      state = 'CANCELLED'; progress = 'Stopped by support';
    } else if (starts(ARRIVING)) {
      const late = v.detectedAt.getTime() < now - UPLOAD_STALE_MS;
      state = late ? 'CANCELLED' : 'RUNNING';
      progress = late ? 'The upload was never finished' : said === LINK_IMPORTING ? 'Importing from the link' : 'The customer is uploading it';
    } else {
      state = 'FAILED'; progress = 'Stopped';
    }
  } else {
    state = 'DONE';
    progress = v.detectionStatus === 'SKIPPED' ? 'Checked; no clips made'
      : v.detectionStatus === 'MOMENTS_READY' ? 'Moments found; the customer picks which to clip' : 'Clips made';
  }
  const waitingSince = v.requestedAt ?? v.detectedAt;
  const changedAt = v.analysisStartedAt ?? v.analysisFinishedAt ?? waitingSince;
  return {
    kind: 'ANALYSIS', id: v.id, workspaceId: v.workspaceId, workspaceName: v.workspace.name, title: v.title, state, progress,
    error: state === 'FAILED' || state === 'RETRYING' || (state === 'HELD' && v.planHold) ? said : null,
    detail: null, attempts: null, maxAttempts: null, updatedAt: changedAt.toISOString(),
    since: state === 'WAITING' ? waitingSince.toISOString() : null,
    canRetry: state === 'FAILED' || state === 'RETRYING',
    // A live broadcast is not queued work: it starts by itself once the replay is up.
    canCancel: v.detectionStatus === 'DETECTED' && (state === 'WAITING' || state === 'RETRYING'),
    canDoNext: state === 'WAITING' || (state === 'HELD' && unasked && runnable(v.workspace)),
    note, speed: jobSpeed(v),
    sortAt: v.detectedAt.getTime(),
  };
}

/**
 * A RUNNING clip is one of three things: rendering now, waiting for its next try or a dead worker's lease, or a live
 * clip waiting for the platform's replay (render-clip.ts ReplayPendingError sets a lease in the future).
 */
function runningClip(c: Pick<ClipRow, 'executionLogsJson' | 'renderAttempts' | 'renderLeaseAt'>, now: number) {
  let lastLog = '';
  try { lastLog = String((JSON.parse(c.executionLogsJson) as unknown[]).at(-1) ?? ''); } catch { /* an unreadable log says nothing */ }
  const retryWait = lastLog.startsWith(`Attempt ${c.renderAttempts} failed: `);
  const awaitingReplay = !retryWait && Boolean(c.renderLeaseAt && c.renderLeaseAt.getTime() > now + 60_000);
  const state: JobState = awaitingReplay ? 'HELD'
    : !retryWait && c.renderLeaseAt && c.renderLeaseAt.getTime() > now - RENDER_LEASE_MS ? 'RUNNING' : 'RETRYING';
  return { state, retryWait, lastLog };
}

const triesText = (attempts: number) => `Rendering (try ${attempts} of ${MAX_RENDER_ATTEMPTS})`;

function clipJob(c: ClipRow, now: number): Listed {
  const status = c.executionStatus;
  const automatic = Boolean(c.automationSourceKey);
  const run = status === 'RUNNING' ? runningClip(c, now) : null;
  const queued = status === 'PENDING' || status === 'QUEUED';
  const state: JobState = run ? run.state
    : queued ? (automatic && status === 'QUEUED' && runnable(c.workspace) ? 'WAITING' : 'HELD')
      : status === 'FAILED' || status === 'TIMED_OUT' ? 'FAILED' : status === 'CANCELLED' ? 'CANCELLED' : 'DONE';
  const detail = state === 'FAILED' ? failureDetail(c.executionLogsJson, c.errorMessage) : null;
  // A deleted recording fails the same way every time, so no retry is offered (nor counted by the bulk button).
  const recordingGone = state === 'FAILED' && (c.errorMessage === RECORDING_GONE_MESSAGE || (detail !== null && isRecordingGone(new Error(detail))));
  const progress = state === 'RUNNING' ? triesText(c.renderAttempts)
    : state === 'RETRYING' ? (run?.retryWait && c.renderLeaseAt ? `Failed; tries again at ${at(new Date(c.renderLeaseAt.getTime() + RENDER_LEASE_MS))}` : 'Stopped responding; another try starts shortly')
      : state === 'HELD' ? (run ? 'Made live; waiting for the platform to finish the replay' : !runnable(c.workspace) ? BEING_DELETED : 'Made by hand; starts from its clip page')
        : state === 'WAITING' ? 'Waiting its turn' : state === 'DONE' ? 'Rendered' : state === 'CANCELLED' ? 'Cancelled' : 'Gave up';
  return {
    kind: 'RENDER', id: c.id, workspaceId: c.workspaceId, workspaceName: c.workspace.name, title: c.title, state, progress,
    error: recordingGone ? RECORDING_GONE_MESSAGE : c.errorMessage ?? (run?.retryWait ? run.lastLog : null),
    detail, attempts: c.renderAttempts, maxAttempts: MAX_RENDER_ATTEMPTS, updatedAt: c.updatedAt.toISOString(),
    since: state === 'WAITING' ? c.updatedAt.toISOString() : null,
    canRetry: automatic && !recordingGone && (state === 'FAILED' || state === 'CANCELLED'), canCancel: queued, canDoNext: state === 'WAITING',
    note: !automatic && (state === 'FAILED' || state === 'CANCELLED') ? 'A clip made by hand is retried from its clip page.' : null,
    speed: null, sortAt: c.updatedAt.getTime(),
  };
}

function versionJob(v: VersionRow, now: number): Listed {
  const status = v.renderStatus;
  const state: JobState = status === 'QUEUED' ? (runnable(v.workspace) ? 'WAITING' : 'HELD')
    : status === 'RUNNING' ? (v.updatedAt.getTime() > now - RENDER_LEASE_MS ? 'RUNNING' : 'RETRYING')
      : status === 'FAILED' ? 'FAILED' : status === 'CANCELLED' ? 'CANCELLED' : 'DONE';
  return {
    kind: 'VERSION', id: v.id, workspaceId: v.workspaceId, workspaceName: v.workspace.name, title: `${v.clip.title} (version ${v.version})`,
    state,
    progress: state === 'RUNNING' ? triesText(v.renderAttempts)
      : state === 'RETRYING' ? 'Stopped responding; another try starts shortly' : state === 'HELD' ? BEING_DELETED
        : state === 'WAITING' ? 'Waiting its turn' : state === 'DONE' ? 'Rendered' : state === 'CANCELLED' ? 'Cancelled' : 'Gave up',
    error: v.errorMessage, detail: null, attempts: v.renderAttempts, maxAttempts: MAX_RENDER_ATTEMPTS, updatedAt: v.updatedAt.toISOString(),
    since: state === 'WAITING' ? v.updatedAt.toISOString() : null,
    canRetry: state === 'FAILED' || state === 'CANCELLED', canCancel: status === 'QUEUED', canDoNext: state === 'WAITING', note: null, speed: null,
    sortAt: v.updatedAt.getTime(),
  };
}

function postJob(p: PostRow, now: number, paused: boolean): Listed {
  const status = p.status;
  const unconfirmed = status === 'FAILED' && p.errorMessage === UNCONFIRMED_MESSAGE;
  const due = p.scheduledFor !== null && p.scheduledFor.getTime() <= now;
  const state: JobState = status === 'SCHEDULED' ? (due && runnable(p.workspace) ? 'WAITING' : 'HELD')
    : status === 'PUBLISHING' || status === 'SUBMITTED' ? 'RUNNING'
      : status === 'FAILED' ? 'FAILED'
        : status === 'CANCELLED' || status === 'BLOCKED' ? 'CANCELLED' : 'DONE';
  return {
    kind: 'POST', id: p.id, workspaceId: p.workspaceId, workspaceName: p.workspace.name,
    title: `${p.clipJob.title} → ${p.socialAccount.accountHandle}`, state,
    progress: state === 'WAITING' ? (paused ? 'Due; posting is paused' : 'Due; goes out next')
      : state === 'HELD' ? (!runnable(p.workspace) ? BEING_DELETED : p.scheduledFor ? `Posts at ${at(p.scheduledFor)}` : 'Has no time yet')
        : status === 'PUBLISHING' ? 'Uploading' : status === 'SUBMITTED' ? 'Platform is finishing the upload'
          : state === 'DONE' ? (status === 'PUBLISHED_LIVE' ? 'Posted' : 'Posted (test account)')
            : state === 'CANCELLED' ? (status === 'BLOCKED' ? 'Blocked' : 'Cancelled') : unconfirmed ? 'Not confirmed; it may be live' : 'Did not go out',
    error: p.errorMessage, detail: null, attempts: p.publishAttempts, maxAttempts: null, updatedAt: p.updatedAt.toISOString(),
    since: state === 'WAITING' ? p.scheduledFor!.toISOString() : null,
    canRetry: state === 'FAILED', canCancel: (status === 'SCHEDULED' || status === 'FAILED') && !p.externalPostId, canDoNext: false,
    note: unconfirmed ? 'Look at the account first. If the clip is there, cancel this; trying again would post it twice.' : null, speed: null,
    sortAt: p.updatedAt.getTime(),
  };
}

/**
 * The same rules as the four functions above, as database conditions, so counts and pages cover every row and not
 * only the newest. DONE is whatever is left. admin-jobs.test.ts checks that both sides agree.
 */
function videoWhere(state: JobState, now: Date): Prisma.ChannelVideoWhereInput {
  const due = { OR: [{ nextAutomationAttemptAt: null }, { nextAutomationAttemptAt: { lte: now } }] } satisfies Prisma.ChannelVideoWhereInput;
  const later = { nextAutomationAttemptAt: { gt: now } } satisfies Prisma.ChannelVideoWhereInput;
  const canRun = { AND: [MAY_ANALYZE, { workspace: RUNNABLE_WORKSPACE }] } satisfies Prisma.ChannelVideoWhereInput;
  const arriving = { OR: ARRIVING.map((text) => ({ automationError: { startsWith: text } })) } satisfies Prisma.ChannelVideoWhereInput;
  const uploadCutoff = new Date(now.getTime() - UPLOAD_STALE_MS);
  const stopped = { detectionStatus: 'SKIPPED', planHold: null } satisfies Prisma.ChannelVideoWhereInput;
  switch (state) {
    case 'WAITING': return { detectionStatus: 'DETECTED', clipJobId: null, AND: [due, canRun] };
    case 'RUNNING': return { OR: [
      { detectionStatus: 'DETECTED', automationError: null, analysisStartedAt: { not: null }, ...later },
      { detectionStatus: 'PROCESSING', clips: { some: { executionStatus: { in: BEING_RENDERED } } } },
      { ...stopped, detectedAt: { gte: uploadCutoff }, AND: [arriving] },
    ] };
    case 'RETRYING': return { detectionStatus: 'DETECTED', automationError: { not: null }, ...later };
    case 'HELD': return { OR: [
      { detectionStatus: { in: ['LIVE', 'FINALIZING'] } },
      { detectionStatus: 'SKIPPED', planHold: { not: null }, NOT: { planHold: { startsWith: 'MORE_' } } },
      { detectionStatus: 'DETECTED', clipJobId: null, AND: [due, { NOT: canRun }] },
      { detectionStatus: 'DETECTED', clipJobId: null, automationError: null, analysisStartedAt: null, ...later },
    ] };
    case 'FAILED': return { ...stopped, automationError: { not: null }, NOT: [
      { automationError: { contains: SKIPPED_SHORT_TEXT } }, { automationError: NOT_AUTOMATIC_MESSAGE }, { automationError: STOPPED_BY_SUPPORT },
      ...NOTHING_MADE.map((text) => ({ automationError: { startsWith: text } })), arriving,
    ] };
    case 'CANCELLED': return { ...stopped, OR: [{ automationError: STOPPED_BY_SUPPORT }, { detectedAt: { lt: uploadCutoff }, AND: [arriving] }] };
    default: return { OR: [
      { detectionStatus: { in: ['CLIPPED', 'MOMENTS_READY'] } },
      { detectionStatus: 'PROCESSING', clips: { none: { executionStatus: { in: BEING_RENDERED } } } },
      { detectionStatus: 'SKIPPED', planHold: { startsWith: 'MORE_' } },
      { ...stopped, OR: [{ automationError: null }, { automationError: { contains: SKIPPED_SHORT_TEXT } }, { automationError: NOT_AUTOMATIC_MESSAGE },
        ...NOTHING_MADE.map((text) => ({ automationError: { startsWith: text } }))] },
      { detectionStatus: 'DETECTED', clipJobId: { not: null }, OR: [due, { automationError: null, analysisStartedAt: null }] },
    ] };
  }
}

/** Clips that went through the renderer; plain sandbox clips made complete never were jobs. */
const RENDER_JOBS = { OR: [{ automationSourceKey: { not: null } }, { executionStatus: { not: 'COMPLETED' } }, { renderAttempts: { gt: 0 } }] } satisfies Prisma.ClipJobWhereInput;

/** `running` holds the ids of the RUNNING clips in each state: their log decides, which only this program can read. */
function clipWhere(state: JobState, running: ReadonlyMap<JobState, string[]>): Prisma.ClipJobWhereInput {
  const waiting = { executionStatus: 'QUEUED', automationSourceKey: { not: null }, workspace: RUNNABLE_WORKSPACE } satisfies Prisma.ClipJobWhereInput;
  switch (state) {
    case 'WAITING': return waiting;
    case 'RUNNING': case 'RETRYING': return { id: { in: running.get(state) ?? [] } };
    case 'HELD': return { OR: [{ id: { in: running.get('HELD') ?? [] } }, { executionStatus: 'PENDING' },
      { executionStatus: 'QUEUED', OR: [{ automationSourceKey: null }, { workspace: { NOT: RUNNABLE_WORKSPACE } }] }] };
    case 'FAILED': return { executionStatus: { in: ['FAILED', 'TIMED_OUT'] } };
    case 'CANCELLED': return { executionStatus: 'CANCELLED' };
    default: return { AND: [RENDER_JOBS, { executionStatus: { notIn: ['PENDING', 'QUEUED', 'RUNNING', 'FAILED', 'TIMED_OUT', 'CANCELLED'] } }] };
  }
}

function versionWhere(state: JobState, now: Date): Prisma.ClipVersionWhereInput {
  const fresh = new Date(now.getTime() - RENDER_LEASE_MS);
  const of: Record<JobState, Prisma.ClipVersionWhereInput> = {
    WAITING: { renderStatus: 'QUEUED', workspace: RUNNABLE_WORKSPACE },
    HELD: { renderStatus: 'QUEUED', workspace: { NOT: RUNNABLE_WORKSPACE } },
    RUNNING: { renderStatus: 'RUNNING', updatedAt: { gt: fresh } },
    RETRYING: { renderStatus: 'RUNNING', updatedAt: { lte: fresh } },
    FAILED: { renderStatus: 'FAILED' },
    CANCELLED: { renderStatus: 'CANCELLED' },
    DONE: { renderStatus: { notIn: ['QUEUED', 'RUNNING', 'FAILED', 'CANCELLED'] } },
  };
  // Version 1 is the clip itself.
  return { version: { gt: 1 }, AND: [of[state]] };
}

function postWhere(state: JobState, now: Date): Prisma.PublishPostWhereInput {
  switch (state) {
    case 'WAITING': return { status: 'SCHEDULED', scheduledFor: { lte: now }, workspace: RUNNABLE_WORKSPACE };
    case 'HELD': return { status: 'SCHEDULED', OR: [{ scheduledFor: null }, { scheduledFor: { gt: now } }, { workspace: { NOT: RUNNABLE_WORKSPACE } }] };
    case 'RUNNING': return { status: { in: ['PUBLISHING', 'SUBMITTED'] } };
    case 'RETRYING': return { id: { in: [] } };
    case 'FAILED': return { status: 'FAILED' };
    case 'CANCELLED': return { status: { in: ['CANCELLED', 'BLOCKED'] } };
    // A post waiting for approval is waiting for a person, not for the system.
    default: return { status: { notIn: ['AWAITING_APPROVAL', 'SCHEDULED', 'PUBLISHING', 'SUBMITTED', 'FAILED', 'CANCELLED', 'BLOCKED'] } };
  }
}

export const JOB_PAGE_SIZE = 50;
/** The last page that can be opened: past it, a search or a filter finds a row faster. */
const MAX_ROWS = 2000;

export interface JobFilter {
  kind?: JobKind | undefined;
  state?: JobState | undefined;
  workspaceId?: string | undefined;
  /** Part of the title or of the workspace's name. */
  q?: string | undefined;
  /** Only what changed in the last so many days. */
  days?: number | undefined;
  page?: number | undefined;
}

/**
 * One page of jobs, with counts over everything that matches the other filters. Waiting work comes in the order it has
 * waited, longest first; everything else newest first.
 */
export async function listJobs(prisma: PrismaClient, filter: JobFilter = {}, nowMs = Date.now()) {
  const now = new Date(nowMs);
  const kinds = JOB_KINDS.filter((kind) => !filter.kind || filter.kind === kind);
  const q = filter.q?.trim().slice(0, 100) ?? '';
  const since = filter.days ? new Date(nowMs - filter.days * 86_400_000) : null;
  const lastPage = MAX_ROWS / JOB_PAGE_SIZE;
  const page = Math.min(lastPage, Math.max(1, filter.page ?? 1));
  const longestFirst = filter.state === 'WAITING';
  // Waiting recordings are ordered by a time that is one of two columns, so all of them are read and sorted here.
  const take = longestFirst ? MAX_ROWS : page * JOB_PAGE_SIZE;
  const states: readonly JobState[] = filter.state ? [filter.state] : JOB_STATES;

  const run = async (ci: boolean) => {
    const own = filter.workspaceId ? { workspaceId: filter.workspaceId } : {};
    const workspace = { name: contains(q, ci) };
    const changed = since ? { updatedAt: { gte: since } } : {};
    const videos: Prisma.ChannelVideoWhereInput = { ...own, AND: [
      q ? { OR: [{ title: contains(q, ci) }, { workspace }, { id: q }] } : {},
      since ? { OR: [{ detectedAt: { gte: since } }, { requestedAt: { gte: since } }, { analysisStartedAt: { gte: since } }, { analysisFinishedAt: { gte: since } }] } : {},
    ] };
    const clips: Prisma.ClipJobWhereInput = { ...own, ...changed, AND: [q ? { OR: [{ title: contains(q, ci) }, { workspace }, { id: q }] } : {}] };
    const versions: Prisma.ClipVersionWhereInput = { ...own, ...changed, ...(q ? { OR: [{ clip: { title: contains(q, ci) } }, { workspace }, { id: q }] } : {}) };
    const posts: Prisma.PublishPostWhereInput = { ...own, ...changed, ...(q ? { OR: [{ clipJob: { title: contains(q, ci) } }, { workspace }, { id: q }] } : {}) };

    // At most one per worker slot, plus those waiting for a replay or their next try.
    const running = new Map<JobState, string[]>();
    if (kinds.includes('RENDER')) {
      const rows = await prisma.clipJob.findMany({ where: { executionStatus: 'RUNNING' }, take: MAX_ROWS,
        select: { id: true, executionLogsJson: true, renderAttempts: true, renderLeaseAt: true } });
      for (const row of rows) {
        const { state } = runningClip(row, nowMs);
        running.set(state, [...running.get(state) ?? [], row.id]);
      }
    }
    // Spread last would let one side overwrite the other's OR or AND, so the two are always joined with AND.
    const count: Record<JobKind, (state: JobState) => Promise<number>> = {
      ANALYSIS: (state) => prisma.channelVideo.count({ where: { AND: [videos, videoWhere(state, now)] } }),
      RENDER: (state) => prisma.clipJob.count({ where: { AND: [clips, clipWhere(state, running)] } }),
      VERSION: (state) => prisma.clipVersion.count({ where: { AND: [versions, versionWhere(state, now)] } }),
      POST: (state) => prisma.publishPost.count({ where: { AND: [posts, postWhere(state, now)] } }),
    };
    const wanted = <W>(where: (state: JobState) => W) => ({ OR: states.map(where) });
    // Rows with the same time keep one order (the sort below is stable), or a page could repeat or skip some.
    const direction = longestFirst ? 'asc' as const : 'desc' as const;
    const newest = { orderBy: [{ updatedAt: direction }, { id: direction }], take };
    const rows: Record<JobKind, () => Promise<Listed[]>> = {
      ANALYSIS: async () => (await prisma.channelVideo.findMany({
        where: { AND: [videos, wanted((state) => videoWhere(state, now))] }, select: VIDEO_FIELDS,
        orderBy: [{ detectedAt: direction }, { id: direction }], take,
      })).map((row) => videoJob(row, nowMs)),
      RENDER: async () => (await prisma.clipJob.findMany({
        where: { AND: [clips, wanted((state) => clipWhere(state, running))] }, select: CLIP_FIELDS, ...newest,
      })).map((row) => clipJob(row, nowMs)),
      VERSION: async () => (await prisma.clipVersion.findMany({
        where: { AND: [versions, wanted((state) => versionWhere(state, now))] }, select: VERSION_FIELDS, ...newest,
      })).map((row) => versionJob(row, nowMs)),
      POST: async () => {
        const paused = await postingPaused(prisma);
        return (await prisma.publishPost.findMany({
          where: { AND: [posts, wanted((state) => postWhere(state, now))] }, select: POST_FIELDS, ...newest,
        })).map((row) => postJob(row, nowMs, paused));
      },
    };
    const [lists, perKind] = await Promise.all([
      Promise.all(kinds.map((kind) => rows[kind]())),
      Promise.all(kinds.map(async (kind) => [kind, Object.fromEntries(await Promise.all(
        JOB_STATES.map(async (state) => [state, await count[kind](state)] as const),
      ))] as const)),
    ]);
    return { lists, byKind: Object.fromEntries(perKind) as Partial<Record<JobKind, Record<JobState, number>>> };
  };
  const { lists, byKind } = q ? await withSearch(run) : await run(false);

  const counts = Object.fromEntries(JOB_STATES.map((state) =>
    [state, kinds.reduce((sum, kind) => sum + (byKind[kind]?.[state] ?? 0), 0)])) as Record<JobState, number>;
  const total = states.reduce((sum, state) => sum + counts[state], 0);
  const jobs = lists.flat()
    .sort((a, b) => (longestFirst ? Date.parse(a.since!) - Date.parse(b.since!) : b.sortAt - a.sortAt))
    .slice((page - 1) * JOB_PAGE_SIZE, page * JOB_PAGE_SIZE)
    .map(({ sortAt: _sortAt, ...job }): AdminJob => job);
  return { jobs, counts, byKind, page, pageSize: JOB_PAGE_SIZE, total, /** Rows past this cannot be paged to. */ reachable: Math.min(total, MAX_ROWS) };
}
