import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdirSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { PLAN_PRIORITY_BOOST, planKindCaps, planPriorityBoost, SAAS_PLANS } from '@clip-network/shared';
import { prismaClientFor } from '../db.js';
import type { S3StorageConfig } from '../integrations/storage.js';
import type { AnalysisOutcome } from '../engines/editing/recording-analysis.js';
import { noteHostedFailure, resetHostedPause } from '../integrations/hosted-transcription.js';
import { analyzeSource } from '../engines/editing/source-automation.js';
import { queueMetrics } from '../services/queue-metrics.js';
import { hasRoomFor, nextTask, orderByPlanTurn, PLAN_TURN_HEADSTART_MS, PAID_IN_A_ROW, releaseTask, resetAskedTurns, hasPayingLane, payingLaneOpen, startWorkerPool, type PoolTask } from '../services/worker-pool.js';

const DB_PATH = join(process.cwd(), 'data', 'test-worker-pool-plan.db');
const DB_URL = `file:${DB_PATH.replace(/\\/g, '/')}`;
const storage: S3StorageConfig = { endpoint: 'https://storage.example', bucket: 'media', accessKeyId: 'k', secretAccessKey: 's', region: 'us-east-1' };
const clipFields = { layout: 'CENTER_CROP_9_16', captionStyle: 'CLEAN_MINIMAL', assScript: '', compliancePassed: true,
  complianceScore: 90, complianceReportJson: '{}' };

describe('Plan-tier queue priority and per-kind job caps', () => {
  let prisma: PrismaClient;
  let taken: PoolTask[] = [];

  beforeAll(async () => {
    rmSync(DB_PATH, { force: true });
    const prismaCli = createRequire(import.meta.url).resolve('prisma/build/index.js');
    const schema = fileURLToPath(new URL('../../prisma/schema.prisma', import.meta.url));
    const sql = execFileSync(process.execPath, [prismaCli, 'migrate', 'diff', '--from-empty', '--to-schema', schema, '--script'],
      { encoding: 'utf8', env: { ...process.env, DATABASE_URL: DB_URL } });
    mkdirSync(dirname(DB_PATH), { recursive: true });
    const database = new DatabaseSync(DB_PATH);
    try { database.exec(sql); } finally { database.close(); }
    prisma = prismaClientFor(DB_URL);
    await prisma.$connect();
  });

  // Every test starts from an empty queue, so only its own workspaces compete.
  beforeEach(async () => {
    resetAskedTurns();
    await prisma.workspace.deleteMany({});
  });

  afterEach(() => {
    for (const task of taken) releaseTask(task);
    taken = [];
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await prisma?.$disconnect();
    rmSync(DB_PATH, { force: true });
  });

  async function workspace(name: string, planTier: string, lastServedAt: Date | null, work: { clips?: number; recordings?: number } = {}) {
    const row = await prisma.workspace.create({ data: { name, slug: `${name}-${Math.random()}`, planTier, lastServedAt } });
    const creator = await prisma.creatorAccount.create({
      data: { workspaceId: row.id, handle: name, displayName: name, platform: 'TWITCH', channelUrl: `https://www.twitch.tv/${name}` },
    });
    for (let i = 0; i < (work.clips ?? 0); i++) {
      await prisma.clipJob.create({ data: { workspaceId: row.id, creatorId: creator.id, sourceUrl: 'https://www.twitch.tv/videos/1', title: `${name}-${i}`,
        startSec: i * 30, endSec: i * 30 + 20, durationSec: 20, transcript: 'x', automationSourceKey: 'k', executionStatus: 'QUEUED', ...clipFields } });
    }
    for (let i = 0; i < (work.recordings ?? 0); i++) {
      await prisma.channelVideo.create({ data: { workspaceId: row.id, creatorId: creator.id, externalVideoId: `${name}-${i}`, title: `${name} ${i}`,
        videoUrl: `https://www.twitch.tv/videos/${name}-${i}` } });
    }
    return { workspace: row, creator };
  }

  const take = async (queues?: ReadonlySet<'render' | 'analysis'>) => {
    const task = await nextTask({ prisma, storage, ...(queues ? { queues } : {}) });
    if (task) taken.push(task);
    return task;
  };

  it('defines the plan boosts and per-kind caps', () => {
    expect(PLAN_PRIORITY_BOOST).toEqual({ FREE: 0, STARTER: 0.05, PRO: 0.15, ENTERPRISE: 0.3 });
    expect(planPriorityBoost('ENTERPRISE')).toBe(0.3);
    expect(planPriorityBoost('UNKNOWN')).toBe(0);
    expect(planPriorityBoost(null)).toBe(0);
    expect(planKindCaps(SAAS_PLANS.FREE)).toEqual({ ANALYZE: 1, RENDER: 1 });
    expect(planKindCaps(SAAS_PLANS.STARTER)).toEqual({ ANALYZE: 1, RENDER: 1 });
    expect(planKindCaps(SAAS_PLANS.PRO)).toEqual({ ANALYZE: 1, RENDER: 2 });
    expect(planKindCaps(SAAS_PLANS.ENTERPRISE)).toEqual({ ANALYZE: 1, RENDER: 4 });
  });

  it('checks room per kind on top of the plan total', () => {
    const pro = SAAS_PLANS.PRO;
    expect(hasRoomFor('ANALYZE', { total: 1, ANALYZE: 0, RENDER: 1 }, pro)).toBe(true);
    expect(hasRoomFor('ANALYZE', { total: 1, ANALYZE: 1, RENDER: 0 }, pro)).toBe(false);
    expect(hasRoomFor('RENDER', { total: 1, ANALYZE: 1, RENDER: 0 }, pro)).toBe(true);
    expect(hasRoomFor('RENDER', { total: 2, ANALYZE: 0, RENDER: 2 }, pro)).toBe(false);
    // Posting and metrics count toward the total only.
    expect(hasRoomFor('PUBLISH', { total: 1, ANALYZE: 1, RENDER: 0 }, pro)).toBe(true);
    expect(hasRoomFor('METRICS', { total: 2, ANALYZE: 1, RENDER: 1 }, pro)).toBe(false);
  });

  it('gives paid plans a bounded headstart in turn order', () => {
    const now = Date.now();
    const at = (msAgo: number | null) => msAgo === null ? null : new Date(now - msAgo);
    const order = orderByPlanTurn([
      { id: 'free-2m', planTier: 'FREE', lastServedAt: at(120_000) },
      { id: 'ent-1m', planTier: 'ENTERPRISE', lastServedAt: at(60_000) },
      { id: 'free-1h', planTier: 'FREE', lastServedAt: at(3_600_000) },
      { id: 'pro-new', planTier: 'PRO', lastServedAt: at(null) },
      { id: 'free-new', planTier: 'FREE', lastServedAt: at(null) },
    ]).map((w) => w.id);
    // Never served first (paid before free), then Enterprise's 18 min headstart puts it before a Free workspace served
    // a minute earlier, but never before one that has waited longer than the headstart.
    expect(PLAN_TURN_HEADSTART_MS * PLAN_PRIORITY_BOOST.ENTERPRISE).toBe(18 * 60_000);
    expect(order).toEqual(['pro-new', 'free-new', 'free-1h', 'ent-1m', 'free-2m']);
  });

  it('picks paying workspaces first, however long Free has waited, and still gives Free a turn', async () => {
    const now = Date.now();
    const free = await workspace('free', 'FREE', new Date(now - 24 * 3_600_000), { clips: 2 });
    const paid = [];
    for (let i = 0; i < PAID_IN_A_ROW + 1; i++) paid.push((await workspace(`starter${i}`, 'STARTER', new Date(now - 5_000 + i), { clips: 1 })).workspace.id);
    const order = [];
    for (let i = 0; i < PAID_IN_A_ROW + 2; i++) order.push((await take())?.workspaceId);
    expect(order).toEqual([...paid.slice(0, PAID_IN_A_ROW), free.workspace.id, paid[PAID_IN_A_ROW]]);
  });

  /** A customer with a running subscription, and a new stream found on their channel. */
  async function customer(name: string, recordings = 1) {
    const at = await workspace(name, 'STARTER', new Date(Date.now() - 10_000), { recordings });
    await prisma.workspace.update({ where: { id: at.workspace.id }, data: { billingSubscriptionId: `sub_${name}` } });
    await prisma.creatorAccount.update({ where: { id: at.creator.id }, data: { autoMonitorEnabled: true } });
    return at.workspace.id;
  }
  /** A workspace that pasted a video and has waited an hour. */
  async function pasted(name: string, planTier = 'FREE') {
    const hourAgo = new Date(Date.now() - 3_600_000);
    const at = await workspace(name, planTier, hourAgo, { recordings: 1 });
    await prisma.channelVideo.updateMany({ where: { workspaceId: at.workspace.id }, data: { requestedAt: hourAgo } });
    return at.workspace.id;
  }

  it('starts a paying customer\'s new stream before the videos others pasted, gifted plans included', async () => {
    const others = [await pasted('free0'), await pasted('gift', 'ENTERPRISE'), await pasted('free1')];
    const paying = await customer('paying');
    const order = [];
    for (let i = 0; i < 4; i++) order.push((await take(new Set(['analysis'])))?.workspaceId);
    expect(order[0]).toBe(paying);
    expect(order[1]).toBe(others[1]);
    expect([...order.slice(2)].sort()).toEqual([others[0], others[2]].sort());
  });

  it('still gives Free a check after PAID_IN_A_ROW of paying customers, whatever clips were made in between', async () => {
    for (let i = 0; i < PAID_IN_A_ROW + 1; i++) await customer(`busy${i}`);
    const free = await pasted('free');
    const renders = await workspace('renders', 'PRO', null, { clips: 1 });
    await prisma.workspace.update({ where: { id: renders.workspace.id }, data: { billingSubscriptionId: 'sub_renders' } });
    expect((await take(new Set(['render'])))?.workspaceId).toBe(renders.workspace.id);
    const order = [];
    for (let i = 0; i < PAID_IN_A_ROW + 2; i++) order.push((await take(new Set(['analysis'])))?.workspaceId);
    expect(order.indexOf(free)).toBe(PAID_IN_A_ROW);
  });

  it('keeps a slot for paying customers, open while speech is turned into text elsewhere unless staff choose otherwise', () => {
    const all = new Set(['analysis', 'render'] as const);
    expect(hasPayingLane(all, 2)).toBe(true);
    expect(hasPayingLane(all, 1)).toBe(false);
    expect(hasPayingLane(new Set(['render']), 2)).toBe(false);
    expect(payingLaneOpen()).toBe(false);
    vi.stubEnv('TRANSCRIPTION_API_URL', 'https://speech.example/v1');
    vi.stubEnv('TRANSCRIPTION_API_KEY', 'test');
    try {
      expect(payingLaneOpen()).toBe(true);
      vi.stubEnv('TRANSCRIPTION_ENABLED', 'off');
      expect(payingLaneOpen()).toBe(false);
      vi.stubEnv('WORKER_PAID_LANE', 'always');
      expect(payingLaneOpen()).toBe(true);
      vi.stubEnv('TRANSCRIPTION_ENABLED', 'on');
      vi.stubEnv('WORKER_PAID_LANE', 'off');
      expect(payingLaneOpen()).toBe(false);
      vi.stubEnv('WORKER_PAID_LANE', 'on');
      noteHostedFailure(new Error('down'));
      expect(payingLaneOpen()).toBe(false);
    } finally { resetHostedPause(); vi.unstubAllEnvs(); }
  });

  it('starts a paying customer\'s stream while a Free check runs, and never a Free or gifted one there', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 404 }));
    const free = [await pasted('long'), await pasted('next'), await pasted('gifted', 'PRO')];
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const analyzer = vi.fn(async (): Promise<AnalysisOutcome> => { await gate; return { status: 'NOT_READY', reason: 'test' }; });
    const running = async () => (await prisma.channelVideo.findMany({ where: { analysisStartedAt: { not: null } }, select: { workspaceId: true } })).map((row) => row.workspaceId);
    const pool = async (check: (stop: ReturnType<typeof startWorkerPool>) => Promise<void>) => {
      const stop = startWorkerPool({ prisma, storage, analyzer, concurrency: 2, idleMs: 20 });
      try { await check(stop); } finally { release(); await stop(); }
    };
    vi.stubEnv('TRANSCRIPTION_API_URL', 'https://speech.example/v1');
    vi.stubEnv('TRANSCRIPTION_API_KEY', 'test');
    try {
      await pool(async () => {
        await vi.waitFor(async () => expect(await running()).toHaveLength(1), { timeout: 5000, interval: 25 });
        await new Promise((resolve) => setTimeout(resolve, 300));
        // The place is free, and stays free: nobody who waits pays.
        expect(await running()).toHaveLength(1);
        expect(free).toContain((await running())[0]);
        const paying = await customer('arrives');
        await vi.waitFor(async () => expect(await running()).toContain(paying), { timeout: 5000, interval: 25 });
        expect(await running()).toHaveLength(2);
      });
    } finally { vi.unstubAllEnvs(); }
  });

  it('reports the wait of paying customers alone, from when a held or live recording could be checked', async () => {
    await pasted('free');
    await pasted('gift', 'ENTERPRISE');
    expect((await queueMetrics(prisma)).paying).toEqual({ count: 0, oldestWaitSec: null });
    const paying = await customer('waits');
    await prisma.channelVideo.updateMany({ where: { workspaceId: paying }, data: { detectedAt: new Date(Date.now() - 7_200_000), readyAt: new Date(Date.now() - 120_000) } });
    const { count, oldestWaitSec } = (await queueMetrics(prisma)).paying;
    expect(count).toBe(1);
    expect(oldestWaitSec).toBeGreaterThanOrEqual(120);
    expect(oldestWaitSec).toBeLessThan(180);
  });

  it('gives a plan whose payment lapsed no head start', async () => {
    const now = Date.now();
    const free = await workspace('free', 'FREE', new Date(now - 60_000), { clips: 1 });
    const lapsed = await workspace('lapsed', 'PRO', new Date(now - 5_000), { clips: 1 });
    await prisma.workspace.update({ where: { id: lapsed.workspace.id }, data: { subscriptionStatus: 'PAST_DUE' } });
    await prisma.subscriptionInvoice.create({ data: { workspaceId: lapsed.workspace.id, externalEventId: 'evt_lapsed', planTier: 'PRO', amountCents: 9900,
      status: 'FAILED', createdAt: new Date(now - 30 * 86_400_000) } });
    expect((await take())?.workspaceId).toBe(free.workspace.id);
    expect((await take())?.workspaceId).toBe(lapsed.workspace.id);
  });

  it('runs one analysis and up to the plan render cap per workspace (Pro)', async () => {
    const { workspace: pro } = await workspace('pro', 'PRO', null, { clips: 3, recordings: 2 });
    const first = await take();
    const second = await take();
    expect(first).toMatchObject({ workspaceId: pro.id, kind: 'RENDER' });
    // Pro's total is 2: the second job may be another render (renders come before analysis).
    expect(second).toMatchObject({ workspaceId: pro.id, kind: 'RENDER' });
    expect(await take()).toBeNull();

    // With one render finished there is room for one job: an analysis-only worker takes a recording...
    releaseTask(taken.shift()!);
    const analysis = await take(new Set(['analysis']));
    expect(analysis).toMatchObject({ workspaceId: pro.id, kind: 'ANALYZE' });
    // ...and once the other render finishes too, a second analysis still waits (one per workspace).
    releaseTask(taken.shift()!);
    expect(await take(new Set(['analysis']))).toBeNull();
    // A render fits next to the analysis.
    expect(await take(new Set(['render']))).toMatchObject({ workspaceId: pro.id, kind: 'RENDER' });
  });

  it('counts an analysis another replica holds (database lease) against the per-workspace analysis cap', async () => {
    const { workspace: pro } = await workspace('leased', 'PRO', null, { clips: 1, recordings: 2 });
    // Another worker process is analysing the first recording.
    const [held] = await prisma.channelVideo.findMany({ where: { workspaceId: pro.id }, orderBy: { externalVideoId: 'asc' } });
    await prisma.channelVideo.update({ where: { id: held!.id }, data: { analysisStartedAt: new Date(), nextAutomationAttemptAt: new Date(Date.now() + 60_000) } });
    expect(await take(new Set(['analysis']))).toBeNull();
    expect(await take()).toMatchObject({ workspaceId: pro.id, kind: 'RENDER' });
  });

  it('renders four at once on Enterprise and one at a time on Free', async () => {
    const { workspace: ent } = await workspace('ent4', 'ENTERPRISE', null, { clips: 5 });
    const renders: (PoolTask | null)[] = [];
    for (let i = 0; i < 5; i++) renders.push(await take(new Set(['render'])));
    expect(renders.slice(0, 4).every((task) => task?.workspaceId === ent.id && task.kind === 'RENDER')).toBe(true);
    expect(renders[4]).toBeNull();

    await prisma.workspace.deleteMany({});
    for (const task of taken) releaseTask(task);
    taken = [];
    const { workspace: free } = await workspace('free1', 'FREE', null, { clips: 2, recordings: 1 });
    expect(await take()).toMatchObject({ workspaceId: free.id, kind: 'RENDER' });
    expect(await take()).toBeNull();
  });

  it('stores queue priority as Total Value plus the plan boost', async () => {
    const run = async (planTier: string) => {
      const ws = await prisma.workspace.create({ data: { name: planTier, slug: `p-${planTier}-${Math.random()}`, planTier, monthlyClipLimit: 50 } });
      const creator = await prisma.creatorAccount.create({ data: { workspaceId: ws.id, handle: `h-${planTier}-${Math.random()}`, displayName: 'NASA',
        platform: 'YOUTUBE', channelUrl: 'https://www.youtube.com/@NASA' } });
      const source = await prisma.channelVideo.create({ data: { workspaceId: ws.id, creatorId: creator.id, externalVideoId: `v-${planTier}`,
        title: 'Live', videoUrl: `https://www.youtube.com/watch?v=v-${planTier}`, durationSec: 0, detectionStatus: 'DETECTED', detectionSource: 'PASTED_REPLAY' } });
      const cues = [{ startSec: 10, endSec: 30, text: 'Well, this matters because the whole result depends on it.' }];
      const highlight = { startSec: 10, endSec: 30, transcript: cues[0]!.text, rank: 30, contentType: 'CONVERSATION',
        cues: cues.map((c) => ({ ...c, startSec: c.startSec - 10, endSec: c.endSec - 10 })) };
      let stored = false;
      vi.spyOn(globalThis, 'fetch').mockImplementation(async () => stored
        ? Response.json({ durationSec: 426, cues, mediaUrl: source.videoUrl, highlights: [highlight] }) : new Response(null, { status: 404 }));
      await analyzeSource(prisma, source.id, storage, vi.fn(async (): Promise<AnalysisOutcome> => {
        stored = true;
        return { status: 'READY', cost: { transcriptSource: 'CAPTIONS', recordingSec: 426 } as never };
      }));
      vi.restoreAllMocks();
      const clip = await prisma.clipJob.findFirstOrThrow({ where: { sourceVideoId: source.id } });
      const decision = await prisma.rankDecision.findFirstOrThrow({ where: { clipId: clip.id, stage: 'CHOOSE' } });
      return clip.priority! - decision.predictedValue;
    };
    expect(await run('FREE')).toBeCloseTo(0, 10);
    expect(await run('STARTER')).toBeCloseTo(0.05, 10);
    expect(await run('ENTERPRISE')).toBeCloseTo(0.3, 10);
  });
});
