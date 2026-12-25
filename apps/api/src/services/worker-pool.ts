import { autoApproveClips, logSafeError } from '../engines/distribution/pipeline.js';
import { diskTooFullForClips } from './storage-limit.js';
import { postingPaused } from './posting-pause.js';
import { readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Prisma, PrismaClient } from '@prisma/client';
import { planKindCaps, planPriorityBoost, type CappedWorkKind } from '@clip-network/shared';
import { effectivePlan } from '../billing-period.js';
import { clipMakingPaused } from './clip-making-pause.js';
import { GIVEN_WORKSPACE, PAYING_WORKSPACE } from './paying.js';
import { hostedTranscriptionOrNull, hostedTranscriptionPaused } from '../integrations/hosted-transcription.js';
import type { S3StorageConfig } from '../integrations/storage.js';
import { claimDueMetricPost, dueMetricPosts, dueMetricsWhere, refreshPostMetrics } from '../engines/distribution/post-metrics.js';
import { autoPublishAllowed, dueScheduledPosts, publishClipPost, scheduledDueWhere } from '../engines/distribution/publish-clip.js';
import { MAX_RENDER_ATTEMPTS, RENDER_LEASE_MS, renderStoredClip } from '../engines/editing/render-clip.js';
import { analyzeSource, ASKED_FOR, MAY_ANALYZE, readyClips, readyPosts, readySources, RUNNABLE_WORKSPACE, type RecordingAnalyzer } from '../engines/editing/source-automation.js';
import { readyVersions, renderClipVersion } from '../engines/editing/clip-versions.js';
import { analyzeLiveWindow, liveReadyWhere, readyLiveSources } from '../engines/editing/live-automation.js';
import { liveClippingConfig } from '../engines/editing/live-windows.js';
import { recordDuration } from './stage-stats.js';

/** LIVE_ANALYZE: one window of a broadcast that is still live (live-automation.ts); it counts as an analysis. */
export type TaskKind = 'PUBLISH' | 'RENDER' | 'ANALYZE' | 'LIVE_ANALYZE' | 'METRICS';

/**
 * Which work a worker process takes (`WORKER_QUEUES`, comma separated; empty means all of them).
 * publish: posting; render: clip and version renders; analysis: finding moments in recordings;
 * metrics: views and likes snapshots; upkeep: the timers one worker is enough for (channel discovery,
 * campaign checks, notifications, giving up stuck renders). Split them to scale rendering on its own:
 * run extra workers with `WORKER_QUEUES=render`. Plan job limits count jobs across every process.
 */
export const WORKER_QUEUES = ['publish', 'render', 'analysis', 'metrics', 'upkeep'] as const;
export type WorkerQueue = (typeof WORKER_QUEUES)[number];
const QUEUE_OF: Record<TaskKind, WorkerQueue> = { PUBLISH: 'publish', RENDER: 'render', ANALYZE: 'analysis', LIVE_ANALYZE: 'analysis', METRICS: 'metrics' };

export function parseWorkerQueues(raw: string | undefined): ReadonlySet<WorkerQueue> {
  const names = (raw ?? '').split(',').map((name) => name.trim().toLowerCase()).filter(Boolean);
  if (!names.length) return new Set(WORKER_QUEUES);
  const unknown = names.filter((name) => !(WORKER_QUEUES as readonly string[]).includes(name));
  if (unknown.length) throw new Error(`WORKER_QUEUES has unknown queue(s): ${unknown.join(', ')}. Use any of: ${WORKER_QUEUES.join(', ')}.`);
  return new Set(names as WorkerQueue[]);
}

export interface PoolTask {
  workspaceId: string;
  kind: TaskKind;
  subjectId: string;
  run: () => Promise<unknown>;
}

interface PoolDeps {
  prisma: PrismaClient;
  storage: S3StorageConfig;
  analyzer?: RecordingAnalyzer | undefined;
  /** Queues this process takes work from; all of them when not given. */
  queues?: ReadonlySet<WorkerQueue> | undefined;
  /** Only start recording checks of paying customers (the paying lane). */
  payingChecksOnly?: boolean | undefined;
  /**
   * Run when this process has nothing of its own to do: transcribes windows of recordings other workers are analysing
   * (shared-scan.ts). Returns how many it did.
   */
  helper?: (() => Promise<number>) | undefined;
}

/** Work items this process is running, per workspace: subject ID (recording, clip, version or post) to its kind. */
const inFlight = new Map<string, Map<string, TaskKind>>();
const claimedSubjects = new Set<string>();

/** Reserve a task in this process. Synchronous, so two slots can never both pass the same check. */
function reserve(workspaceId: string, subjectId: string, kind: TaskKind) {
  claimedSubjects.add(subjectId);
  const mine = inFlight.get(workspaceId) ?? new Map<string, TaskKind>();
  mine.set(subjectId, kind);
  inFlight.set(workspaceId, mine);
}

/** Give back a task reserved by nextTask once it has finished (or was never run). */
export function releaseTask(task: Pick<PoolTask, 'workspaceId' | 'subjectId'>) {
  claimedSubjects.delete(task.subjectId);
  const remaining = inFlight.get(task.workspaceId);
  remaining?.delete(task.subjectId);
  if (!remaining?.size) inFlight.delete(task.workspaceId);
}

/** How many workspaces one scan page holds (`WORKER_SCAN_BATCH`, 10-1000, default 200). */
export function scanBatch() {
  const value = Number(process.env['WORKER_SCAN_BATCH'] ?? 200);
  return Number.isInteger(value) && value >= 10 && value <= 1000 ? value : 200;
}
/** Pages one pick may walk when every workspace on a page is at its plan's job limit. */
const MAX_SCAN_PAGES = 20;

/**
 * "Has ready work of this kind" as workspace filters, only for the queues this process takes. With `askedOnly`, just
 * the work a person asked for and is waiting on: edited versions, recordings they pasted or asked to search, the
 * clips of those, and posts whose picked time has come.
 */
function readyWorkFilters(queues: ReadonlySet<WorkerQueue>, now: Date, askedOnly = false): Prisma.WorkspaceWhereInput[] {
  const stale = new Date(now.getTime() - RENDER_LEASE_MS);
  const filters: Prisma.WorkspaceWhereInput[] = [];
  if (queues.has('analysis')) {
    filters.push({ channelVideos: { some: { clipJobId: null, detectionStatus: 'DETECTED', AND: [askedOnly ? ASKED_FOR : MAY_ANALYZE],
      OR: [{ nextAutomationAttemptAt: null }, { nextAutomationAttemptAt: { lte: now } }] } } });
    // Broadcasts clipped while live with a window due (LIVE_CLIPPING=youtube only).
    if (!askedOnly && liveClippingConfig().enabled) filters.push({ channelVideos: { some: liveReadyWhere(now) } });
  }
  if (queues.has('render')) {
    // Clips of a paused channel too: they were already chosen and counted (readyClips).
    filters.push({ clips: { some: { automationSourceKey: { not: null }, ...(askedOnly ? { sourceVideo: ASKED_FOR } : {}),
      OR: [{ executionStatus: 'QUEUED' }, { executionStatus: 'RUNNING', renderLeaseAt: { lt: stale }, renderAttempts: { lt: MAX_RENDER_ATTEMPTS } }] } } });
    // Edited versions of any clip (automatic or manual) are rendered here.
    filters.push({ clipVersions: { some: { OR: [{ renderStatus: 'QUEUED' }, {
      renderStatus: 'RUNNING', updatedAt: { lt: stale }, renderAttempts: { lt: MAX_RENDER_ATTEMPTS } }] } } });
  }
  if (queues.has('publish')) {
    if (!askedOnly) filters.push({ autoPublishEnabled: true, publishPosts: { some: { status: 'AWAITING_APPROVAL', socialAccount: { autoPublishApproved: true },
      OR: [{ scheduledFor: null }, { scheduledFor: { lte: now } }],
      clipJob: { automationSourceKey: { not: null }, executionStatus: 'COMPLETED', approvalStatus: 'APPROVED' } } } });
    // Posts a person scheduled whose time has come (and retries of posts that failed safely).
    filters.push({ publishPosts: { some: scheduledDueWhere(now) } });
  }
  if (!askedOnly && queues.has('metrics')) filters.push({ publishPosts: { some: dueMetricsWhere(now) } });
  return filters;
}


/** Whose work a pick looks at: customers with a running subscription, plans we gave away (or that are overdue), or everyone. */
type PlanGroup = 'PAYING' | 'GIVEN' | 'ANY';
const PLAN_GROUPS: Record<PlanGroup, Prisma.WorkspaceWhereInput> = { PAYING: PAYING_WORKSPACE, GIVEN: GIVEN_WORKSPACE, ANY: {} };

/**
 * Workspaces that have any ready work, least recently served first (never served goes first), one page at
 * a time. One indexed query with EXISTS filters, so the cost does not grow with the number of ready rows, and
 * paging means no workspace is ever out of reach (the old scan read at most 1000 workspaces per kind, in no
 * order, so with more than that some were never served).
 */
export async function workspacesWithWork(prisma: PrismaClient, queues: ReadonlySet<WorkerQueue> = new Set(WORKER_QUEUES),
  page: { take?: number; skip?: number; askedOnly?: boolean; plans?: PlanGroup } = {}) {
  // Only look for work this process takes.
  const OR = readyWorkFilters(queues, new Date(), page.askedOnly);
  if (!OR.length) return [];
  return prisma.workspace.findMany({
    // A workspace being deleted does no more work.
    where: { ...RUNNABLE_WORKSPACE, OR, ...PLAN_GROUPS[page.plans ?? 'ANY'] },
    select: { id: true, planTier: true, subscriptionStatus: true, createdAt: true, lastServedAt: true },
    orderBy: [{ lastServedAt: { sort: 'asc', nulls: 'first' } }, { id: 'asc' }],
    take: page.take ?? scanBatch(), skip: page.skip ?? 0,
  });
}

/**
 * Jobs each workspace runs right now according to the database (analysis and render leases), across every
 * process: job ID to its kind.
 */
async function runningJobIdsFor(prisma: PrismaClient, workspaceIds: readonly string[]) {
  const now = new Date();
  const fresh = new Date(now.getTime() - RENDER_LEASE_MS);
  const workspaceId = { in: [...workspaceIds] };
  const select = { id: true, workspaceId: true } as const;
  const [analyses, renders, versionRenders, liveWindows] = await Promise.all([
    prisma.channelVideo.findMany({ where: { workspaceId, analysisStartedAt: { not: null }, nextAutomationAttemptAt: { gt: now } }, select }),
    // A lease set in the future is a clip waiting for its replay or its next try (render-clip.ts), not a
    // render: it holds no job slot. A minute of slack covers clocks that differ between processes.
    prisma.clipJob.findMany({ where: { workspaceId, executionStatus: 'RUNNING', renderLeaseAt: { gt: fresh, lte: new Date(now.getTime() + 60_000) } }, select }),
    prisma.clipVersion.findMany({ where: { workspaceId, renderStatus: 'RUNNING', updatedAt: { gt: fresh, lte: new Date(now.getTime() + 60_000) } }, select }),
    // A live window under lease: keyed by its broadcast, the subject the task reserved, so it is counted once.
    prisma.liveWindow.findMany({ where: { workspaceId, status: 'RUNNING', leaseUntil: { gt: now } }, select: { sourceId: true, workspaceId: true } }),
  ]);
  const byWorkspace = new Map<string, Map<string, TaskKind>>(workspaceIds.map((id) => [id, new Map<string, TaskKind>()]));
  for (const row of analyses) byWorkspace.get(row.workspaceId)?.set(row.id, 'ANALYZE');
  for (const row of [...renders, ...versionRenders]) byWorkspace.get(row.workspaceId)?.set(row.id, 'RENDER');
  for (const row of liveWindows) byWorkspace.get(row.workspaceId)?.set(row.sourceId, 'LIVE_ANALYZE');
  return byWorkspace;
}

async function runningJobIds(prisma: PrismaClient, workspaceId: string) {
  return (await runningJobIdsFor(prisma, [workspaceId])).get(workspaceId)!;
}

/**
 * How long a workspace's turn lasts (`WORKER_TURN_MS`, default 1500). Between counting a workspace's running
 * jobs and the picked task's own database claim there are a few queries; another replica must not count in
 * that gap, or two replicas could both see a free slot and run one job more than the plan allows.
 */
export function turnMs() {
  const value = Number(process.env['WORKER_TURN_MS'] ?? 1500);
  return Number.isFinite(value) && value >= 0 && value <= 60_000 ? value : 1500;
}
/** The `lastServedAt` this process last wrote per workspace: holding it lets this process keep its turn. */
const turnTokens = new Map<string, number>();

/**
 * Take a workspace's turn across every worker replica: an atomic compare-and-set on `lastServedAt`, which
 * succeeds only if nobody else served the workspace in the last `turnMs`, or if the last write was this
 * process's own. While the turn is held, the job count read next cannot be raced by another replica.
 */
export async function takeTurn(prisma: PrismaClient, workspaceId: string, now = new Date()) {
  const mine = turnTokens.get(workspaceId);
  const taken = await prisma.workspace.updateMany({
    where: { id: workspaceId, OR: [
      { lastServedAt: null }, { lastServedAt: { lt: new Date(now.getTime() - turnMs()) } },
      ...(mine !== undefined ? [{ lastServedAt: new Date(mine) }] : []),
    ] },
    data: { lastServedAt: now },
  });
  if (taken.count) turnTokens.set(workspaceId, now.getTime());
  else turnTokens.delete(workspaceId);
  return taken.count > 0;
}

export interface RunningCounts { total: number; ANALYZE: number; RENDER: number }

/** Database jobs plus this process's reserved tasks, in total and per capped kind; a job in both is counted once. */
function countRunning(dbJobs: ReadonlyMap<string, TaskKind>, workspaceId: string): RunningCounts {
  const running = new Map(dbJobs);
  for (const [id, kind] of inFlight.get(workspaceId) ?? []) running.set(id, kind);
  const counts: RunningCounts = { total: running.size, ANALYZE: 0, RENDER: 0 };
  for (const kind of running.values()) {
    const capped = cappedKind(kind);
    if (capped) counts[capped]++;
  }
  return counts;
}

/** The per-kind cap a task falls under: a live window is an analysis (one at a time per workspace). */
function cappedKind(kind: TaskKind): CappedWorkKind | null {
  if (kind === 'ANALYZE' || kind === 'LIVE_ANALYZE') return 'ANALYZE';
  return kind === 'RENDER' ? 'RENDER' : null;
}

/**
 * Whether a workspace may start another job of `kind`: under its plan's total `workerConcurrency` and, for
 * analysis and renders, under that kind's cap (planKindCaps). Publish and metrics tasks count toward the total only.
 */
export function hasRoomFor(kind: TaskKind, running: RunningCounts, plan: { workerConcurrency: number }) {
  if (running.total >= plan.workerConcurrency) return false;
  const caps = planKindCaps(plan);
  const capped = cappedKind(kind);
  return capped ? running[capped] < caps[capped] : true;
}

/**
 * How much earlier than its `lastServedAt` a workspace's turn counts when workspaces on one scan page compete
 * (`PLAN_TURN_HEADSTART_MS` × the plan's PLAN_PRIORITY_BOOST): Enterprise 18 min, Pro 9 min, Starter 3 min, Free none.
 * Bounded, so a smaller plan that has waited longer than that still goes first.
 */
export const PLAN_TURN_HEADSTART_MS = 60 * 60_000;

/** A page of workspaces in turn order: never served first, then by `lastServedAt` less the plan's headstart. */
export function orderByPlanTurn<T extends { id: string; planTier: string; lastServedAt: Date | null; subscriptionStatus?: string }>(workspaces: readonly T[]): T[] {
  // While a payment is failing there is no headstart.
  const boostOf = (w: T) => (w.subscriptionStatus === 'PAST_DUE' ? 0 : planPriorityBoost(w.planTier));
  const turnAt = (w: T) => w.lastServedAt === null ? Number.NEGATIVE_INFINITY : w.lastServedAt.getTime() - boostOf(w) * PLAN_TURN_HEADSTART_MS;
  return [...workspaces].sort((a, b) => {
    const diff = turnAt(a) - turnAt(b);
    if (diff !== 0 && !Number.isNaN(diff)) return diff;
    // Both never served: paid plans first, then the database order (id).
    return boostOf(b) - boostOf(a) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  });
}

/**
 * Jobs people asked for that may start in a row before the automatic work gets a pick. Without a limit, a steady
 * stream of pasted videos would keep watched channels waiting for good. Analyses are counted on their own: they are the
 * long jobs, and clips being made must not hand the next analysis to a watched channel while a person waits for theirs.
 */
export const ASKED_IN_A_ROW = 3;
let askedInARow = 0;
let askedAnalysesInARow = 0;
/** Other jobs people asked for, taken in a row by a slot that could have started an analysis. */
let analysisPassedOver = 0;

/**
 * Jobs of paying customers that may start in a row before the next pick goes to someone else. Paying customers go first;
 * Free work still moves on a busy day. Recording checks are counted on their own, so clips being made do not hand the
 * next long check to someone else. Plans we gave away have the same limit after paying customers.
 */
export const PAID_IN_A_ROW = 4;
let givenInARow = 0;
const payingInARow = { checks: 0, others: 0 };
const isCheck = (kind: TaskKind) => cappedKind(kind) === 'ANALYZE';

/** Test hook: forget what was picked before. */
export function resetAskedTurns() {
  askedInARow = 0;
  askedAnalysesInARow = 0;
  analysisPassedOver = 0;
  givenInARow = 0;
  payingInARow.checks = 0;
  payingInARow.others = 0;
}

/**
 * Pick the next task. A paying customer's work comes first, what they asked for before what their channels brought in,
 * PAID_IN_A_ROW at most before someone else's turn. A new stream of a paying customer so never waits behind the videos
 * Free workspaces pasted.
 *
 * Then, for everyone else: work a person is waiting for (readyWorkFilters, askedOnly) comes before recordings found by
 * watching a channel, in every workspace. After ASKED_IN_A_ROW of those the automatic work has one pick, of anything but an
 * analysis; an automatic analysis has its pick after ASKED_IN_A_ROW analyses people asked for. A slot that made
 * ASKED_IN_A_ROW other jobs instead of an analysis starts one next: one a person asked for, else an automatic one.
 *
 * Within each, plans we gave away are picked first, PAID_IN_A_ROW at most before everyone's turn comes.
 *
 * Then fair scheduling: workspaces take turns (least recently served first, paid plans with
 * a small headstart: orderByPlanTurn), each runs at most its plan's `workerConcurrency` jobs at once, of
 * which at most one analysis and the plan's render cap (planKindCaps), and inside a workspace publishing comes
 * before rendering (an edited version before new clips), which comes before starting a new analysis.
 *
 * The returned task is already reserved in this process (call `releaseTask` when it ends): the plan cap
 * is re-checked and the subject reserved synchronously after the last await, so the slots of one
 * process never exceed the cap or pick the same subject. Each task's own atomic database claim (lease
 * or compare-and-set) is the guard across processes.
 */
export async function nextTask({ prisma, storage, analyzer, queues: wanted = new Set(WORKER_QUEUES), payingChecksOnly }: PoolDeps): Promise<PoolTask | null> {
  // While posting is paused this process takes no publish work at all: a held post would otherwise be picked
  // first on every loop, return at once, and spin the slot without sleeping.
  const queues = wanted.has('publish') && await postingPaused(prisma)
    ? new Set([...wanted].filter((queue) => queue !== 'publish')) : wanted;
  const batch = scanBatch();
  if (payingChecksOnly) return queues.has('analysis') ? pickPaying(new Set(['analysis'])) : null;
  // Figures for posts are no reason to go ahead of anyone.
  const paying = await pickPaying(new Set([...queues].filter((queue) =>
    queue !== 'metrics' && (queue === 'analysis' ? payingInARow.checks : payingInARow.others) < PAID_IN_A_ROW)));
  if (paying) {
    if (paying.kind !== 'PUBLISH') payingInARow[isCheck(paying.kind) ? 'checks' : 'others']++;
    return paying;
  }
  const task = await pickInTurn();
  if (task && task.kind !== 'PUBLISH') payingInARow[isCheck(task.kind) ? 'checks' : 'others'] = 0;
  return task;

  async function pickPaying(queues: ReadonlySet<WorkerQueue>) {
    if (!queues.size) return null;
    return await pickFrom(true, 'PAYING', queues) ?? await pickFrom(false, 'PAYING', queues);
  }

  async function pickInTurn(): Promise<PoolTask | null> {
  if (askedAnalysesInARow >= ASKED_IN_A_ROW && queues.has('analysis')) {
    askedAnalysesInARow = 0;
    analysisPassedOver = 0;
    const task = await pickPaidFirst(false, new Set(['analysis']));
    if (task) return task;
  }
  if (analysisPassedOver >= ASKED_IN_A_ROW && queues.has('analysis')) {
    analysisPassedOver = 0;
    const asked = await pickPaidFirst(true, new Set(['analysis']));
    if (asked) askedAnalysesInARow++;
    const task = asked ?? await pickPaidFirst(false, new Set(['analysis']));
    if (task) return task;
  }
  if (askedInARow >= ASKED_IN_A_ROW) {
    askedInARow = 0;
    const task = await pickPaidFirst(false, new Set([...queues].filter((queue) => queue !== 'analysis')));
    if (task) return task;
  }
  const asked = await pickPaidFirst(true, queues);
  if (asked) {
    // Posts are seconds of network work: they do not use up the automatic work's turn.
    if (asked.kind !== 'PUBLISH') askedInARow++;
    if (asked.kind === 'ANALYZE') {
      askedAnalysesInARow++;
      analysisPassedOver = 0;
    } else if (asked.kind !== 'PUBLISH' && queues.has('analysis')) analysisPassedOver++;
    return asked;
  }
  return pickPaidFirst(false, queues);
  }

  async function pickPaidFirst(askedOnly: boolean, queues: ReadonlySet<WorkerQueue>): Promise<PoolTask | null> {
    if (givenInARow < PAID_IN_A_ROW) {
      const given = await pickFrom(askedOnly, 'GIVEN', queues);
      if (given) {
        if (given.kind !== 'PUBLISH') givenInARow++;
        return given;
      }
    }
    const any = await pickFrom(askedOnly, 'ANY', queues);
    if (any) givenInARow = 0;
    return any;
  }

  async function pickFrom(askedOnly: boolean, plans: PlanGroup, queues: ReadonlySet<WorkerQueue>): Promise<PoolTask | null> {
    for (let page = 0; page < MAX_SCAN_PAGES; page++) {
      const workspaces = await workspacesWithWork(prisma, queues, { take: batch, skip: page * batch, askedOnly, plans });
      const task = await pickFromPage(workspaces, askedOnly, plans, queues);
      if (task || workspaces.length < batch) return task;
    }
    return null;
  }

  async function pickFromPage(workspaces: Awaited<ReturnType<typeof workspacesWithWork>>, askedOnly: boolean, plans: PlanGroup, queues: ReadonlySet<WorkerQueue>): Promise<PoolTask | null> {
  if (!workspaces.length) return null;
  const takes = (kind: TaskKind) => queues.has(QUEUE_OF[kind]);
  const ids = workspaces.map((workspace) => workspace.id);
  // One query per kind for the whole page instead of several per workspace.
  const [runningByWorkspace, scheduledRows] = await Promise.all([
    runningJobIdsFor(prisma, ids),
    takes('PUBLISH') ? prisma.publishPost.findMany({ where: { workspaceId: { in: ids }, ...scheduledDueWhere(new Date()) },
      distinct: ['workspaceId'], select: { workspaceId: true } }) : Promise.resolve([] as { workspaceId: string }[]),
  ]);
  const hasScheduled = new Set(scheduledRows.map((row) => row.workspaceId));
  for (const workspace of orderByPlanTurn(workspaces)) {
    // Past due beyond the grace period runs at Free concurrency (see billing-period.ts).
    const { plan, restricted } = await effectivePlan(prisma, workspace);
    // An unpaid plan has no head start: it waits with Free.
    if (plans !== 'ANY' && restricted) continue;
    // A time a person picked comes first, whatever Autopilot is set to. Posting is short network work, so
    // a due post does not wait behind the plan's job limit (a long recording analysis would hold it for
    // many minutes on plans that run one job at a time).
    const due = takes('PUBLISH') && hasScheduled.has(workspace.id)
      ? (await dueScheduledPosts(prisma, workspace.id, 5)).find(row => !claimedSubjects.has(row.id)) : undefined;
    if (due) {
      reserve(workspace.id, due.id, 'PUBLISH');
      await prisma.workspace.updateMany({ where: { id: workspace.id }, data: { lastServedAt: new Date() } });
      return { workspaceId: workspace.id, kind: 'PUBLISH', subjectId: due.id, run: () => publishClipPost(prisma, due.id, workspace.id, false, true) };
    }
    const running = countRunning(runningByWorkspace.get(workspace.id) ?? new Map(), workspace.id);
    if (running.total >= plan.workerConcurrency) continue;
    const pick = async (): Promise<Omit<PoolTask, 'workspaceId'> | null> => {
      if (!askedOnly && takes('PUBLISH') && await autoPublishAllowed(prisma, workspace.id)) {
        // Autopilot approves clips whose review window has passed, so they post without waiting for the next tick.
        await autoApproveClips(prisma, workspace.id);
        const post = (await readyPosts(prisma, workspace.id, 5)).find(row => !claimedSubjects.has(row.id));
        if (post) return { kind: 'PUBLISH', subjectId: post.id, run: () => publishClipPost(prisma, post.id, workspace.id) };
      }
      if (takes('RENDER') && hasRoomFor('RENDER', running, plan)) {
        // An edited version first: the person who made it is waiting for that one clip.
        const version = (await readyVersions(prisma, workspace.id, 5)).find(row => !claimedSubjects.has(row.id));
        if (version) return { kind: 'RENDER', subjectId: version.id, run: () => renderClipVersion(prisma, version.id, storage) };
        const clip = (await readyClips(prisma, workspace.id, 5, undefined, askedOnly)).find(row => !claimedSubjects.has(row.id));
        if (clip) return { kind: 'RENDER', subjectId: clip.id, run: () => renderStoredClip(prisma, clip, storage) };
      }
      if (takes('ANALYZE') && hasRoomFor('ANALYZE', running, plan)) {
        // A live window first: its clips are time-sensitive, and a finished recording can wait a few minutes.
        if (!askedOnly && liveClippingConfig().enabled) {
          const live = (await readyLiveSources(prisma, workspace.id, 5)).find(row => !claimedSubjects.has(row.id));
          if (live) return { kind: 'LIVE_ANALYZE', subjectId: live.id, run: () => analyzeLiveWindow(prisma, live.id, storage, analyzer) };
        }
        const source = (await readySources(prisma, workspace.id, 5, askedOnly || !plan.watching)).find(row => !claimedSubjects.has(row.id));
        if (source) return { kind: 'ANALYZE', subjectId: source.id, run: () => analyzeSource(prisma, source.id, storage, analyzer) };
      }
      if (askedOnly || !takes('METRICS')) return null;
      // 24 h and 72 h engagement snapshots: cheap, and never ahead of producing clips.
      const post = (await dueMetricPosts(prisma, workspace.id, 5)).find(row => !claimedSubjects.has(row.id));
      if (post) {
        return { kind: 'METRICS', subjectId: post.id, run: async () => {
          // Claim the snapshot first so two workers never fetch the same post.
          if (!await claimDueMetricPost(prisma, post.id)) return null;
          return refreshPostMetrics(prisma, post.id, true);
        } };
      }
      return null;
    };
    const task = await pick();
    if (!task) continue;
    // Take the workspace's turn across replicas first (atomic), then a fresh database view, then check and
    // reserve with no await in between. The task's own claim follows within the turn.
    if (!await takeTurn(prisma, workspace.id)) continue;
    const dbRunning = await runningJobIds(prisma, workspace.id);
    if (claimedSubjects.has(task.subjectId) || !hasRoomFor(task.kind, countRunning(dbRunning, workspace.id), plan)) continue;
    reserve(workspace.id, task.subjectId, task.kind);
    return { ...task, workspaceId: workspace.id };
  }
  return null;
  }
}

/** Temporary work directories older than this are left over from a crashed or killed worker. */
export const STALE_TMP_MS = 6 * 3600_000;
const TMP_PREFIXES = ['clip-network-', 'clip-analysis-', 'clip-import-'];

/** Remove stale `clip-network-*` and `clip-analysis-*` work directories. Returns how many were removed. */
export async function sweepStaleTempDirs(root = tmpdir(), maxAgeMs = STALE_TMP_MS, now = Date.now()) {
  let removed = 0;
  for (const name of await readdir(root).catch(() => [] as string[])) {
    if (!TMP_PREFIXES.some((prefix) => name.startsWith(prefix))) continue;
    const path = join(root, name);
    try {
      const info = await stat(path);
      // Only directories: the worker's heartbeat file shares the prefix.
      if (!info.isDirectory() || now - info.mtimeMs < maxAgeMs) continue;
      await rm(path, { recursive: true, force: true });
      removed++;
    } catch {
      // Removed concurrently, or not ours to remove.
    }
  }
  return removed;
}

export interface WorkerPoolHandle {
  /** Stop picking tasks and wait for running ones, at most `deadlineMs` (default 60 s). Resolves false if it stopped waiting. */
  (deadlineMs?: number): Promise<boolean>;
  /** Tasks this pool is running right now. */
  activeTasks: () => number;
  /** New work exists (work-notify.ts): idle slots look for it now instead of after their poll interval. */
  wake: () => void;
}

/** How often the pool reports that it is alive, with its active task count. */
export const POOL_HEARTBEAT_MS = 60_000;
/**
 * How long stopping waits for running tasks: just inside the 10-minute stop_grace_period of the worker service
 * (docker-compose.prod.yml), so renders and posts in flight can finish during a deploy. Analyses still running at
 * the deadline are handed back without counting as a failure (releaseRunningAnalyses); other leases expire and
 * another worker retries them.
 */
export const SHUTDOWN_DEADLINE_MS = 9 * 60_000;

/**
 * Run `concurrency` task slots until stopped. Every task claims its own row atomically (lease or status
 * compare-and-set), so several worker processes can share the same database safely.
 */
/**
 * The queues of a process's quick lane, or null when it has none. With two or more slots and analysis next to
 * renders or posts, one slot leaves analysis out: an analysis can run for an hour, and with every slot on one a
 * finished clip waited that long for its render.
 */
export function quickLaneQueues(queues: ReadonlySet<WorkerQueue>, concurrency: number): ReadonlySet<WorkerQueue> | null {
  if (concurrency < 2 || !queues.has('analysis') || !(queues.has('render') || queues.has('publish'))) return null;
  return new Set([...queues].filter((queue) => queue !== 'analysis'));
}

/**
 * When the extra place for paying customers is open (`WORKER_PAID_LANE`, or the switch in the admin): `on` while the hosted
 * service turns speech into text, `always`, or `off`.
 */
export function payingLaneMode(env: NodeJS.ProcessEnv = process.env): 'on' | 'always' | 'off' {
  const value = (env['WORKER_PAID_LANE'] ?? '').trim().toLowerCase();
  return value === 'always' ? 'always' : ['off', 'false', '0', 'no'].includes(value) ? 'off' : 'on';
}

/** Whether this worker can keep a place for paying customers, beside its other slots. */
export const hasPayingLane = (queues: ReadonlySet<WorkerQueue>, concurrency: number) => concurrency >= 2 && queues.has('analysis');

/**
 * By default the place is open only while the hosted service turns speech into text. Two checks that both do it on this
 * processor slow each other down far more than twofold (scanThreadBudget), so waiting for a turn is then usually the faster
 * way; staff can still choose `always`. Read each time: the switch and the key can change while the worker runs.
 */
export function payingLaneOpen() {
  const mode = payingLaneMode();
  return mode === 'always' || (mode === 'on' && !!hostedTranscriptionOrNull() && !hostedTranscriptionPaused());
}

/** The work that writes no new video. */
export const withoutMaking = (queues: ReadonlySet<WorkerQueue>): ReadonlySet<WorkerQueue> =>
  new Set([...queues].filter((queue) => queue !== 'analysis' && queue !== 'render'));

export function startWorkerPool(deps: PoolDeps & {
  concurrency: number; idleMs?: number; log?: (event: Record<string, unknown>) => void;
  onHeartbeat?: (activeTasks: number) => Promise<void>; heartbeatMs?: number;
}): WorkerPoolHandle {
  let stopping = false;
  let active = 0;
  // Every idle slot sleeps with its own waker, so stopping wakes all of them.
  const wakers = new Set<() => void>();
  const sleep = (ms: number) => new Promise<void>(resolve => {
    const wake = () => { clearTimeout(timer); wakers.delete(wake); resolve(); };
    const timer = setTimeout(wake, ms);
    wakers.add(wake);
  });
  const beat = () => {
    void deps.onHeartbeat?.(active).catch((error: unknown) => console.error('Worker heartbeat failed', logSafeError(error)));
  };
  const heartbeat = deps.onHeartbeat ? setInterval(beat, deps.heartbeatMs ?? POOL_HEARTBEAT_MS) : undefined;
  heartbeat?.unref();
  beat();
  const queues = deps.queues ?? new Set(WORKER_QUEUES);
  const slotQueues = quickLaneQueues(queues, deps.concurrency);
  const payingLane = hasPayingLane(queues, deps.concurrency);
  const slot = async (index: number) => {
    const forPaying = index >= Math.max(1, deps.concurrency);
    // Slot 0 can be the quick lane: it never starts a recording analysis, so renders and posts never wait for hours
    // behind analyses that took every slot.
    const slotDeps = forPaying ? { ...deps, queues: new Set<WorkerQueue>(['analysis']), payingChecksOnly: true }
      : index === 0 && slotQueues ? { ...deps, queues: slotQueues } : deps;
    while (!stopping) {
      let task: PoolTask | null = null;
      try {
        // With the disk almost full, or clip making paused by staff, nothing new is made; posts, metrics and clean-up go on.
        const making = !(forPaying && !payingLaneOpen()) && !await diskTooFullForClips() && !await clipMakingPaused(deps.prisma);
        task = making ? await nextTask(slotDeps) : forPaying ? null : await nextTask({ ...slotDeps, queues: withoutMaking(queues) });
      } catch (error) {
        console.error('Worker could not pick a task', logSafeError(error));
      }
      if (!task && !forPaying && deps.helper && active === 0 && !stopping) {
        // Idle: help another worker's long analysis instead of waiting.
        const helped = await deps.helper().catch((error: unknown) => { console.error('Scan helper failed', logSafeError(error)); return 0; });
        if (helped) {
          deps.log?.({ event: 'SCAN_WINDOWS_HELPED', slot: index, windows: helped });
          continue;
        }
      }
      if (!task) {
        // Jittered (75-125 %), so the idle slots of many replicas do not all poll the database at the same moment.
        if (!stopping) await sleep((deps.idleMs ?? 5000) * (0.75 + Math.random() * 0.5));
        continue;
      }
      active++;
      const started = Date.now();
      try {
        await task.run();
        recordDuration(`task.${task.kind}`, Date.now() - started);
        deps.log?.({ event: 'TASK_DONE', slot: index, kind: task.kind, workspaceId: task.workspaceId, ms: Date.now() - started });
      } catch (error) {
        // Failures are timed apart, so a slow timeout shows up instead of hiding behind fast successes.
        recordDuration(`task.${task.kind}.failed`, Date.now() - started);
        console.error('Worker task failed', task.kind, task.subjectId, logSafeError(error));
      } finally {
        active--;
        releaseTask(task);
      }
    }
  };
  const slots = Array.from({ length: Math.max(1, deps.concurrency) + (payingLane ? 1 : 0) }, (_, index) => slot(index));
  const stop = async (deadlineMs = SHUTDOWN_DEADLINE_MS) => {
    stopping = true;
    if (heartbeat) clearInterval(heartbeat);
    for (const wake of [...wakers]) wake();
    let timer: NodeJS.Timeout | undefined;
    const finished = await Promise.race([
      Promise.all(slots).then(() => true),
      new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(false), deadlineMs); timer.unref(); }),
    ]);
    clearTimeout(timer);
    return finished;
  };
  return Object.assign(stop, { activeTasks: () => active, wake: () => { if (!stopping) for (const wake of [...wakers]) wake(); } });
}
