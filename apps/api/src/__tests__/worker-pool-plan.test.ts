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
import { analyzeSource } from '../engines/editing/source-automation.js';
import { hasRoomFor, nextTask, orderByPlanTurn, PLAN_TURN_HEADSTART_MS, PAID_IN_A_ROW, releaseTask, resetAskedTurns, type PoolTask } from '../services/worker-pool.js';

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
        title: 'Live', videoUrl: `https://www.youtube.com/watch?v=v-${planTier}`, durationSec: 0, detectionStatus: 'DETECTED' } });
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
