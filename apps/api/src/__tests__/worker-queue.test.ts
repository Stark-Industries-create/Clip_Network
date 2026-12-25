import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdirSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { prismaClientFor } from '../db.js';
import type { S3StorageConfig } from '../integrations/storage.js';
import { PAID_IN_A_ROW, nextTask, releaseTask, takeTurn, workspacesWithWork, type PoolTask, resetAskedTurns } from '../services/worker-pool.js';
import { releaseRunningRenders, renderStoredClip, RENDER_LEASE_MS, MAX_RENDER_ATTEMPTS } from '../engines/editing/render-clip.js';
import { queueAdvice, queueMetrics } from '../services/queue-metrics.js';
import { percentile, recordStages, resetStageSamples, stageSummary } from '../services/stage-stats.js';
import { ANALYSIS_AUDIO_FORMAT, downloadAudioRanges, parseAudioSource, planByteRanges, rangeUrl } from '../engines/editing/fast-audio.js';
import { audioContextFor } from '../engines/editing/speech-timing.js';
import { videoEncoderArgs } from '@clip-network/clip-engine';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';

/**
 * Scale-out safety of the worker queue: several replicas share one database. A "replica" here is a fresh copy
 * of the worker-pool module (its own in-process reservations and turn tokens), as a second process would have.
 */
const DB_PATH = join(process.cwd(), 'data', 'test-worker-queue.db');
const DB_URL = `file:${DB_PATH.replace(/\\/g, '/')}`;
const storage: S3StorageConfig = { endpoint: 'https://storage.example', bucket: 'media', accessKeyId: 'k', secretAccessKey: 's', region: 'us-east-1' };
const clipFields = { layout: 'CENTER_CROP_9_16', captionStyle: 'CLEAN_MINIMAL', assScript: '', compliancePassed: true,
  complianceScore: 90, complianceReportJson: '{}' };

describe('Worker queue across replicas', () => {
  let prisma: PrismaClient;
  const held: PoolTask[] = [];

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

  afterEach(async () => {
    vi.restoreAllMocks();
    delete process.env['WORKER_SCAN_BATCH'];
    for (const task of held.splice(0)) releaseTask(task);
    // Each test starts from an empty queue.
    await prisma.clipJob.updateMany({ data: { executionStatus: 'COMPLETED' } });
  });

  afterAll(async () => {
    await prisma?.$disconnect();
    rmSync(DB_PATH, { force: true });
  });

  let seq = 0;
  async function workspaceWithClips(name: string, planTier = 'FREE', clips = 1, lastServedAt: Date | null = null) {
    seq += 1;
    const workspace = await prisma.workspace.create({ data: { name, slug: `${name}-${seq}-${Date.now()}`, planTier, lastServedAt } });
    const creator = await prisma.creatorAccount.create({
      data: { workspaceId: workspace.id, handle: `${name}${seq}`, displayName: name, platform: 'TWITCH', channelUrl: `https://www.twitch.tv/${name}${seq}` },
    });
    const made = [];
    for (let i = 0; i < clips; i++) {
      made.push(await prisma.clipJob.create({
        data: { workspaceId: workspace.id, creatorId: creator.id, sourceUrl: 'https://www.twitch.tv/videos/1', title: `${name}-${i}`,
          startSec: i * 30, endSec: i * 30 + 20, durationSec: 20, transcript: 'x', automationSourceKey: 'k', executionStatus: 'QUEUED',
          createdAt: new Date(Date.now() - (clips - i) * 1000), ...clipFields },
      }));
    }
    return { workspace, creator, clips: made };
  }

  /** A second worker process: the same code with its own in-memory state. */
  async function replica() {
    vi.resetModules();
    return await import('../services/worker-pool.js');
  }

  it('lets exactly one of two racing replicas take a workspace turn', async () => {
    const { workspace } = await workspaceWithClips('turn');
    const [a, b] = [await replica(), await replica()];
    const results = await Promise.all([a.takeTurn(prisma, workspace.id), b.takeTurn(prisma, workspace.id)]);
    expect(results.filter(Boolean)).toHaveLength(1);
    // The holder keeps its turn; the other waits until the turn has passed.
    const holder = results[0] ? a : b;
    const other = results[0] ? b : a;
    expect(await holder.takeTurn(prisma, workspace.id)).toBe(true);
    expect(await other.takeTurn(prisma, workspace.id)).toBe(false);
    expect(await other.takeTurn(prisma, workspace.id, new Date(Date.now() + 60_000))).toBe(true);
  });

  it('never runs more jobs than the plan allows across replicas (FREE: one), and never the same clip twice', async () => {
    const { workspace } = await workspaceWithClips('global-cap', 'FREE', 3);
    const replicas = await Promise.all([replica(), replica(), replica()]);
    // At once, and one after another (a replica picked but has not claimed yet: the gap the turn guards).
    const together = (await Promise.all(replicas.map((pool) => pool.nextTask({ prisma, storage })))).filter((task) => task !== null);
    const later = [];
    for (const pool of await Promise.all([replica(), replica()])) later.push(await pool.nextTask({ prisma, storage }));
    const tasks = [...together, ...later.filter((task) => task !== null)];
    const mine = tasks.filter((task) => task.workspaceId === workspace.id);
    expect(mine).toHaveLength(1);
    expect(new Set(tasks.map((task) => task.subjectId)).size).toBe(tasks.length);
  });

  it('lets two concurrent render claims of one clip produce exactly one claim', async () => {
    const { clips: [clip] } = await workspaceWithClips('claim');
    // The winner hangs on storage while the other claims; then storage fails and the winner puts the clip back.
    let fail: (error: Error) => void = () => {};
    const gate = new Promise<Response>((_, reject) => { fail = reject; });
    gate.catch(() => undefined);
    vi.spyOn(globalThis, 'fetch').mockImplementation(() => gate);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const renders = [renderStoredClip(prisma, clip!, storage), renderStoredClip(prisma, clip!, storage)];
    // The loser returns at once (no claim) while the winner is still rendering.
    expect(await Promise.race(renders)).toBeNull();
    fail(new Error('offline'));
    await Promise.allSettled(renders);
    const row = await prisma.clipJob.findUniqueOrThrow({ where: { id: clip!.id } });
    expect(row.renderAttempts).toBe(1);
  });

  it('hands a render cut off by a stopping worker back without using up a try', async () => {
    const { clips: [clip] } = await workspaceWithClips('cut-off');
    await prisma.clipJob.update({ where: { id: clip!.id }, data: { renderAttempts: 2 } });
    let fail: (error: Error) => void = () => {};
    const gate = new Promise<Response>((_, reject) => { fail = reject; });
    gate.catch(() => undefined);
    let entered!: () => void;
    const running = new Promise<void>((resolve) => { entered = resolve; });
    vi.spyOn(globalThis, 'fetch').mockImplementation(() => { entered(); return gate; });
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const render = renderStoredClip(prisma, clip!, storage);
    await running;
    expect((await prisma.clipJob.findUniqueOrThrow({ where: { id: clip!.id } })).renderAttempts).toBe(3);
    expect(await releaseRunningRenders()).toBe(1);
    const back = { executionStatus: 'QUEUED', renderAttempts: 2, renderLeaseAt: null };
    expect(await prisma.clipJob.findUniqueOrThrow({ where: { id: clip!.id } })).toMatchObject(back);
    // The cut-off render ending late changes nothing.
    fail(new Error('offline'));
    await render;
    expect(await prisma.clipJob.findUniqueOrThrow({ where: { id: clip!.id } })).toMatchObject(back);
    expect(await releaseRunningRenders()).toBe(0);
  });

  it('reclaims a render whose lease went stale, but not a live one or one out of attempts', async () => {
    const stale = await workspaceWithClips('stale', 'PRO');
    const live = await workspaceWithClips('live', 'PRO');
    const spent = await workspaceWithClips('spent', 'PRO');
    const old = new Date(Date.now() - RENDER_LEASE_MS - 60_000);
    await prisma.clipJob.update({ where: { id: stale.clips[0]!.id }, data: { executionStatus: 'RUNNING', renderLeaseAt: old, renderAttempts: 1 } });
    await prisma.clipJob.update({ where: { id: live.clips[0]!.id }, data: { executionStatus: 'RUNNING', renderLeaseAt: new Date(), renderAttempts: 1 } });
    await prisma.clipJob.update({ where: { id: spent.clips[0]!.id }, data: { executionStatus: 'RUNNING', renderLeaseAt: old, renderAttempts: MAX_RENDER_ATTEMPTS } });
    const ids = (await workspacesWithWork(prisma, new Set(['render']))).map((w) => w.id);
    expect(ids).toContain(stale.workspace.id);
    expect(ids).not.toContain(live.workspace.id);
    expect(ids).not.toContain(spent.workspace.id);
    const subjects: string[] = [];
    for (let i = 0; i < 10; i++) {
      const task = await nextTask({ prisma, storage, queues: new Set(['render']) });
      if (!task) break;
      held.push(task);
      subjects.push(task.subjectId);
    }
    expect(subjects).toContain(stale.clips[0]!.id);
    expect(subjects).not.toContain(live.clips[0]!.id);
    expect(subjects).not.toContain(spent.clips[0]!.id);
  });

  it('serves workspaces in turns: a big backlog cannot starve small ones', async () => {
    resetAskedTurns();
    const big = await workspaceWithClips('big', 'ENTERPRISE', 6);
    const small1 = await workspaceWithClips('small1', 'FREE', 1);
    const small2 = await workspaceWithClips('small2', 'FREE', 1);
    const order: string[] = [];
    for (let i = 0; i < 2 * (PAID_IN_A_ROW + 1); i++) {
      const task = await nextTask({ prisma, storage, queues: new Set(['render']) });
      if (!task) break;
      order.push(task.workspaceId);
      // The render finishes, so plan limits do not decide the order.
      await prisma.clipJob.update({ where: { id: task.subjectId }, data: { executionStatus: 'COMPLETED' } });
      releaseTask(task);
    }
    // The paying workspace goes first, but Free gets every fifth pick: both small ones are served before its last clip.
    const bigTurns = Array<string>(PAID_IN_A_ROW).fill(big.workspace.id);
    expect(order.slice(0, PAID_IN_A_ROW)).toEqual(bigTurns);
    expect(order[PAID_IN_A_ROW]).not.toBe(big.workspace.id);
    expect(order).toEqual(expect.arrayContaining([small1.workspace.id, small2.workspace.id]));
  });

  it('pages past workspaces at their job limit, so none is out of reach', async () => {
    process.env['WORKER_SCAN_BATCH'] = '10';
    const full = [];
    for (let i = 0; i < 12; i++) {
      // Served long ago (first in line), but each already runs its one FREE job.
      const at = await workspaceWithClips(`full${i}`, 'FREE', 2, new Date(Date.now() - 3_600_000 + i));
      await prisma.clipJob.update({ where: { id: at.clips[0]!.id }, data: { executionStatus: 'RUNNING', renderLeaseAt: new Date() } });
      full.push(at);
    }
    const waiting = await workspaceWithClips('behind', 'FREE', 1, new Date(Date.now() - 10_000));
    const task = await nextTask({ prisma, storage, queues: new Set(['render']) });
    expect(task).toMatchObject({ workspaceId: waiting.workspace.id });
    held.push(task!);
  });

  it('reports queue depth, oldest wait and advice', async () => {
    const { clips } = await workspaceWithClips('metrics', 'PRO', 2);
    // A wait starts when the clip was queued (its last change), not when it was first made.
    await prisma.clipJob.update({ where: { id: clips[0]!.id }, data: { createdAt: new Date(Date.now() - 90 * 3_600_000), updatedAt: new Date(Date.now() - 60_000) } });
    await prisma.workerHeartbeat.upsert({ where: { id: 'test-worker' }, update: { seenAt: new Date(), activeTasks: 2 },
      create: { id: 'test-worker', seenAt: new Date(), activeTasks: 2 } });
    const metrics = await queueMetrics(prisma);
    expect(metrics.waiting.render.count).toBeGreaterThanOrEqual(2);
    expect(metrics.waiting.render.oldestWaitSec).toBeGreaterThanOrEqual(60);
    expect(metrics.waiting.render.oldestWaitSec).toBeLessThan(3_600);
    expect(metrics.workers.replicas).toBeGreaterThanOrEqual(1);
    expect(queueAdvice(0, 0, 0)).toMatch(/stopped/);
    expect(queueAdvice(20 * 60, 5, 2)).toMatch(/Check the server CPU first/);
    expect(queueAdvice(30, 5, 2)).toBe('Healthy.');
    resetStageSamples();
    recordStages('render', { download: 100, transcribe: 300 });
    recordStages('render', { download: 200, transcribe: 100 });
    expect(stageSummary()['render.download']).toEqual({ n: 2, p50: 100, p95: 200 });
    expect(percentile([], 50)).toBeNull();
  });
});

describe('Fast analysis audio', () => {
  const lines = (url: string, overrides: Partial<Record<'format' | 'protocol' | 'ext' | 'size', string>> = {}) =>
    [overrides.format ?? '139', overrides.protocol ?? 'https', overrides.ext ?? 'm4a', overrides.size ?? '121499323', url];

  it('uses only direct HTTPS media on YouTube\'s CDN with a known size', () => {
    const cdn = 'https://rr1---sn-abc.googlevideo.com/videoplayback?expire=1&itag=139';
    expect(parseAudioSource(lines(cdn))).toMatchObject({ formatId: '139', ext: 'm4a', sizeBytes: 121499323 });
    expect(parseAudioSource(lines(cdn, { protocol: 'm3u8_native' }))).toBeNull();
    expect(parseAudioSource(lines(cdn, { size: 'null' }))).toBeNull();
    expect(parseAudioSource(lines('https://evil.example/videoplayback'))).toBeNull();
    expect(parseAudioSource(lines('http://rr1.googlevideo.com/videoplayback'))).toBeNull();
    expect(parseAudioSource(['null', 'null', 'null', 'null', 'null'])).toBeNull();
    expect(ANALYSIS_AUDIO_FORMAT.startsWith('139/249/')).toBe(true);
  });

  it('splits a file into 10 MB ranges and asks googlevideo for them by query', () => {
    expect(planByteRanges(25, 10)).toEqual([{ from: 0, to: 9 }, { from: 10, to: 19 }, { from: 20, to: 24 }]);
    expect(planByteRanges(0)).toEqual([]);
    expect(rangeUrl('https://a.googlevideo.com/videoplayback?itag=139', 0, 9)).toBe('https://a.googlevideo.com/videoplayback?itag=139&range=0-9');
  });

  it('writes every range at its offset, retries a failed range, and refuses short ones', async () => {
    const data = Buffer.from(Array.from({ length: 2500 }, (_, i) => i % 251));
    let failures = 1;
    const fetchImpl = (async (input: string | URL | Request) => {
      const [from, to] = new URL(String(input)).searchParams.get('range')!.split('-').map(Number);
      if (from === 1000 && failures-- > 0) return new Response(null, { status: 503 });
      return new Response(data.subarray(from!, to! + 1));
    }) as typeof fetch;
    const dir = await mkdtemp(join(tmpdir(), 'fast-audio-'));
    try {
      const source = { formatId: '139', protocol: 'https', ext: 'm4a', sizeBytes: data.length, url: 'https://a.googlevideo.com/v?itag=139' };
      // 500-byte pieces through a small file; the range at 1000 fails once and is retried.
      await downloadAudioRanges(source, join(dir, 'a.m4a'), { connections: 4, fetchImpl, pieceBytes: 500 });
      expect(failures).toBe(-1);
      expect(Buffer.compare(await readFile(join(dir, 'a.m4a')), data)).toBe(0);
      const short = (async () => new Response(data.subarray(0, 10))) as typeof fetch;
      await expect(downloadAudioRanges(source, join(dir, 'b.m4a'), { fetchImpl: short })).rejects.toThrow('short');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('sizes whisper\'s audio context to the speech interval', () => {
    expect(audioContextFor(2)).toBe(192);
    expect(audioContextFor(18.06)).toBe(1024);
    expect(audioContextFor(40)).toBe(1500);
  });

  it('picks the video encoder from the environment, CPU by default', () => {
    expect(videoEncoderArgs('libx264').slice(0, 4)).toEqual(['-c:v', 'libx264', '-preset', 'veryfast']);
    // Reels-safe H.264: High@4.1, capped bitrate, two-second keyframes.
    expect(videoEncoderArgs('libx264').join(' ')).toContain('-maxrate 8M -bufsize 16M -profile:v high -level:v 4.1 -g 60 -pix_fmt yuv420p');
    expect(videoEncoderArgs('h264_nvenc')[1]).toBe('h264_nvenc');
    expect(videoEncoderArgs('h264_qsv')[1]).toBe('h264_qsv');
  });
});

describe('Quick lane', () => {
  it('keeps one slot off analysis when a process with two or more slots also renders or posts', async () => {
    const { quickLaneQueues, parseWorkerQueues } = await import('../services/worker-pool.js');
    const all = parseWorkerQueues(undefined);
    expect([...quickLaneQueues(all, 2)!].sort()).toEqual(['metrics', 'publish', 'render', 'upkeep']);
    expect(quickLaneQueues(all, 1)).toBeNull();
    expect(quickLaneQueues(parseWorkerQueues('analysis'), 4)).toBeNull();
    expect(quickLaneQueues(parseWorkerQueues('render'), 4)).toBeNull();
  });
});
