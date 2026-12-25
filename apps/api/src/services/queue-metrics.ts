import { hostname } from 'node:os';
import type { PrismaClient } from '@prisma/client';
import { MAX_RENDER_ATTEMPTS, RENDER_LEASE_MS } from '../engines/editing/render-clip.js';
import { ASKED_FOR, MAY_ANALYZE, RUNNABLE_WORKSPACE } from '../engines/editing/source-automation.js';
import { PAYING_WORKSPACE } from './paying.js';
import { percentile, stageSummary } from './stage-stats.js';

export { percentile, recordDuration, recordStages, resetStageSamples, stageSummary } from './stage-stats.js';

/**
 * Queue health for operators: how much work waits, how long the oldest item has waited, what runs, how many
 * workers report in, and how long each pipeline stage takes. Read on `GET /api/v1/admin/queue` and logged
 * by every worker as `QUEUE_METRICS` once a minute. Add worker replicas when `oldestWaitSec` keeps growing
 * while `workers.activeTasks` is at replicas x WORKER_CONCURRENCY (see PRODUCTION_DEPLOYMENT_GUIDE.md, "Scaling workers").
 */

const ageSec = (date: Date | null | undefined, now: Date) => (date ? Math.max(0, Math.round((now.getTime() - date.getTime()) / 1000)) : null);

const longest = (a: number | null, b: number | null) => (a === null ? b : b === null ? a : Math.max(a, b));

/** When the wait of a recording began: the last time it was found, asked for or free to be checked, up to `until`. */
export function waitingSince(row: { requestedAt: Date | null; readyAt: Date | null; detectedAt: Date }, until = new Date()) {
  const times = [row.detectedAt, row.readyAt, row.requestedAt].flatMap((at) => (at && at <= until ? [at.getTime()] : []));
  return times.length ? new Date(Math.max(...times)) : null;
}

/** A database snapshot of the work queues (every replica shares it). */
export async function queueMetrics(prisma: PrismaClient, now = new Date()) {
  const stale = new Date(now.getTime() - RENDER_LEASE_MS);
  const analysisWaiting = { clipJobId: null, detectionStatus: 'DETECTED', workspace: RUNNABLE_WORKSPACE, AND: [MAY_ANALYZE],
    OR: [{ nextAutomationAttemptAt: null }, { nextAutomationAttemptAt: { lte: now } }] };
  const renderWaiting = { automationSourceKey: { not: null }, workspace: RUNNABLE_WORKSPACE,
    OR: [{ executionStatus: 'QUEUED' }, { executionStatus: 'RUNNING', renderLeaseAt: { lt: stale }, renderAttempts: { lt: MAX_RENDER_ATTEMPTS } }] };
  const versionWaiting = { workspace: RUNNABLE_WORKSPACE, OR: [{ renderStatus: 'QUEUED' }, { renderStatus: 'RUNNING', updatedAt: { lt: stale }, renderAttempts: { lt: MAX_RENDER_ATTEMPTS } }] };
  const postsDue = { status: 'SCHEDULED', scheduledFor: { lte: now }, externalPostId: null, workspace: RUNNABLE_WORKSPACE };
  const hourAgo = new Date(now.getTime() - 3_600_000);
  const [
    analysisCount, askedCount, oldestAsked, oldestFound, analysisWorkspaces, renderCount, oldestRender, renderWorkspaces,
    versionCount, oldestVersion, postCount, oldestPost, payingWaiting,
    analysesRunning, rendersRunning, versionsRunning, heartbeats, rendersDone, analysesDone,
  ] = await Promise.all([
    prisma.channelVideo.count({ where: analysisWaiting }),
    prisma.channelVideo.count({ where: { ...analysisWaiting, AND: [ASKED_FOR] } }),
    // The wait of a recording someone asked for starts when they asked, not when it was found on the channel.
    prisma.channelVideo.findFirst({ where: { ...analysisWaiting, AND: [ASKED_FOR] }, orderBy: { requestedAt: 'asc' }, select: { requestedAt: true } }),
    prisma.channelVideo.findFirst({ where: { ...analysisWaiting, AND: [MAY_ANALYZE, { requestedAt: null }] }, orderBy: { detectedAt: 'asc' }, select: { detectedAt: true } }),
    prisma.channelVideo.findMany({ where: analysisWaiting, distinct: ['workspaceId'], select: { workspaceId: true }, take: 10_000 }),
    prisma.clipJob.count({ where: renderWaiting }),
    // Queued since its last change: a clip tried again days later has not waited all that time.
    prisma.clipJob.findFirst({ where: renderWaiting, orderBy: { updatedAt: 'asc' }, select: { updatedAt: true } }),
    prisma.clipJob.findMany({ where: renderWaiting, distinct: ['workspaceId'], select: { workspaceId: true }, take: 10_000 }),
    prisma.clipVersion.count({ where: versionWaiting }),
    prisma.clipVersion.findFirst({ where: versionWaiting, orderBy: { updatedAt: 'asc' }, select: { updatedAt: true } }),
    prisma.publishPost.count({ where: postsDue }),
    prisma.publishPost.findFirst({ where: postsDue, orderBy: { scheduledFor: 'asc' }, select: { scheduledFor: true } }),
    prisma.channelVideo.findMany({ where: { ...analysisWaiting, workspace: { ...RUNNABLE_WORKSPACE, ...PAYING_WORKSPACE } }, select: { requestedAt: true, readyAt: true, detectedAt: true }, take: 10_000 }),
    prisma.channelVideo.count({ where: { analysisStartedAt: { not: null }, nextAutomationAttemptAt: { gt: now } } }),
    prisma.clipJob.count({ where: { executionStatus: 'RUNNING', renderLeaseAt: { gt: stale, lte: new Date(now.getTime() + 60_000) } } }),
    prisma.clipVersion.count({ where: { renderStatus: 'RUNNING', updatedAt: { gt: stale, lte: new Date(now.getTime() + 60_000) } } }),
    prisma.workerHeartbeat.findMany({ where: { seenAt: { gt: new Date(now.getTime() - 5 * 60_000) } }, select: { id: true, activeTasks: true, stagesJson: true } }),
    prisma.clipJob.findMany({ where: { completedAt: { gt: hourAgo }, automationSourceKey: { not: null }, durationMs: { gt: 0 } }, select: { durationMs: true }, take: 2000 }),
    prisma.channelVideo.findMany({ where: { analysisFinishedAt: { gt: hourAgo }, analysisMs: { not: null } }, select: { analysisMs: true, realtimeFactor: true }, take: 2000 }),
  ]);
  const sortedRender = rendersDone.map((row) => row.durationMs).sort((a, b) => a - b);
  const sortedAnalysis = analysesDone.map((row) => row.analysisMs!).sort((a, b) => a - b);
  const factors = analysesDone.map((row) => row.realtimeFactor).filter((value): value is number => typeof value === 'number');
  const waiting = {
    analysis: { count: analysisCount, /** Of those, the ones a person asked for. */ asked: askedCount, oldestWaitSec: longest(ageSec(oldestAsked?.requestedAt, now), ageSec(oldestFound?.detectedAt, now)), workspaces: analysisWorkspaces.length },
    render: { count: renderCount, oldestWaitSec: ageSec(oldestRender?.updatedAt, now), workspaces: renderWorkspaces.length },
    versions: { count: versionCount, oldestWaitSec: ageSec(oldestVersion?.updatedAt, now) },
    scheduledPosts: { count: postCount, oldestWaitSec: ageSec(oldestPost?.scheduledFor, now) },
  };
  /** Recordings of paying customers, waiting for a check. */
  const paying = { count: payingWaiting.length,
    oldestWaitSec: payingWaiting.reduce<number | null>((oldest, row) => longest(oldest, ageSec(waitingSince(row, now), now)), null) };
  const oldestWaitSec = Math.max(0, ...Object.values(waiting).map((kind) => kind.oldestWaitSec ?? 0));
  const workers = { replicas: heartbeats.length, activeTasks: heartbeats.reduce((sum, row) => sum + row.activeTasks, 0) };
  return {
    at: now.toISOString(),
    waiting,
    paying,
    oldestWaitSec,
    running: { analysis: analysesRunning, render: rendersRunning, versions: versionsRunning },
    workers,
    lastHour: {
      renders: { count: sortedRender.length, p50Ms: percentile(sortedRender, 50), p95Ms: percentile(sortedRender, 95) },
      analyses: {
        count: sortedAnalysis.length, p50Ms: percentile(sortedAnalysis, 50), p95Ms: percentile(sortedAnalysis, 95),
        medianRealtimeFactor: percentile([...factors].sort((a, b) => a - b), 50),
      },
    },
    /** Per-stage times from every worker that reported in the last 5 minutes (their last ~200 runs each). */
    stages: mergeStageSummaries(heartbeats.map((row) => parseStages(row.stagesJson))),
    stagesByWorker: Object.fromEntries(heartbeats.map((row) => [row.id, parseStages(row.stagesJson)])),
    /** Plain advice from the numbers above. */
    advice: queueAdvice(oldestWaitSec, analysisCount + renderCount + versionCount, workers.replicas),
    /** Worker replicas that would clear the waiting work within QUEUE_TARGET_DRAIN_SEC: for an autoscaler. */
    scaling: suggestedReplicas({
      waitingAnalyses: analysisCount, waitingRenders: renderCount + versionCount,
      analysisP50Ms: percentile(sortedAnalysis, 50), renderP50Ms: percentile(sortedRender, 50),
      replicas: workers.replicas, activeTasks: workers.activeTasks,
      concurrency: Number(process.env['WORKER_CONCURRENCY'] ?? 2) || 2,
      targetDrainSec: Number(process.env['QUEUE_TARGET_DRAIN_SEC'] ?? 600) || 600,
    }),
  };
}

/** Typical task times until the last hour has measured some (8 vCPU worker, see the guide's sizing table). */
const DEFAULT_RENDER_MS = 60_000;
const DEFAULT_ANALYSIS_MS = 300_000;

/**
 * How many worker replicas would clear the waiting work within `targetDrainSec` (at least 60 s), from the queue
 * depth and the last hour's median task times. When replicas have free slots while work waits, the work is held
 * by plan limits, not capacity, so more replicas would not help and the current count is kept. Never fewer than
 * one, and never fewer for more waiting work. Pure, for tests and autoscalers.
 */
export function suggestedReplicas(input: {
  waitingAnalyses: number; waitingRenders: number; analysisP50Ms: number | null; renderP50Ms: number | null;
  replicas: number; activeTasks: number; concurrency: number; targetDrainSec: number;
}) {
  const concurrency = Math.max(1, Math.floor(input.concurrency));
  const target = Math.max(60, input.targetDrainSec);
  const waiting = input.waitingAnalyses + input.waitingRenders;
  const workSec = (input.waitingAnalyses * (input.analysisP50Ms ?? DEFAULT_ANALYSIS_MS)
    + input.waitingRenders * (input.renderP50Ms ?? DEFAULT_RENDER_MS)) / 1000;
  const slots = Math.max(input.activeTasks, Math.ceil(workSec / target));
  const forWork = Math.max(1, Math.ceil(slots / concurrency));
  if (waiting > 0 && input.replicas > 0 && input.activeTasks < input.replicas * concurrency) {
    return { replicas: input.replicas, reason: 'Replicas have free slots while work waits: plan limits hold it, not capacity.', workSec: Math.round(workSec) };
  }
  return { replicas: forWork, reason: waiting ? `About ${Math.round(workSec / 60)} worker-minutes wait.` : 'Nothing waits.', workSec: Math.round(workSec) };
}

/** When to add workers. Pure, for tests. */
export function queueAdvice(oldestWaitSec: number, waitingJobs: number, replicas: number) {
  if (!replicas) return 'No worker has reported in the last 5 minutes: clipping is stopped.';
  if (waitingJobs && oldestWaitSec > 15 * 60) return 'Work has waited over 15 minutes. Check the server CPU first: add a worker only if there is CPU to spare.';
  if (waitingJobs && oldestWaitSec > 5 * 60) return 'Work is building up. Look again in a few minutes.';
  return 'Healthy.';
}

type StageSummary = Record<string, { n: number; p50: number | null; p95: number | null }>;

/** Saves this worker's stage times on its heartbeat row, so the API (another process) can show them. */
export async function recordWorkerStages(prisma: PrismaClient, stages: StageSummary = stageSummary()) {
  const id = hostname().slice(0, 100) || 'worker';
  await prisma.workerHeartbeat.updateMany({ where: { id }, data: { stagesJson: JSON.stringify(stages) } });
}

function parseStages(json: string | null): StageSummary {
  if (!json) return {};
  try {
    const value = JSON.parse(json) as unknown;
    return value && typeof value === 'object' && !Array.isArray(value) ? value as StageSummary : {};
  } catch {
    return {};
  }
}

/**
 * One summary from many workers' summaries. Pure, for tests. p50 is the run-weighted mean of the workers'
 * medians and p95 the slowest worker's p95: close enough to size workers without shipping every sample.
 */
export function mergeStageSummaries(summaries: readonly StageSummary[]): StageSummary {
  const out: StageSummary = {};
  const names = [...new Set(summaries.flatMap((summary) => Object.keys(summary)))].sort();
  for (const name of names) {
    const rows = summaries.map((summary) => summary[name]).filter((row): row is StageSummary[string] => !!row && row.n > 0);
    const n = rows.reduce((sum, row) => sum + row.n, 0);
    const withP50 = rows.filter((row) => typeof row.p50 === 'number');
    const weight = withP50.reduce((sum, row) => sum + row.n, 0);
    const p95s = rows.map((row) => row.p95).filter((value): value is number => typeof value === 'number');
    out[name] = {
      n,
      p50: weight ? Math.round(withP50.reduce((sum, row) => sum + row.p50! * row.n, 0) / weight) : null,
      p95: p95s.length ? Math.max(...p95s) : null,
    };
  }
  return out;
}
