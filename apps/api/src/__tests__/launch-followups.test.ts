import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdirSync, rmSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { hostname, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { prismaClientFor } from '../db.js';
import type { S3StorageConfig } from '../integrations/storage.js';
import { analysisMaxFailures, analysisRetryDelayMs, analyzeSource } from '../engines/editing/source-automation.js';
import { mergeStageSummaries, queueMetrics, recordWorkerStages } from '../services/queue-metrics.js';
import { downloadMp4Section, isYouTubeMediaUrl, parseMp4Index, pickFragments, sectionMuxArgs } from '../engines/editing/fast-section.js';
import { whisperDeviceArgs, whisperProcessPlan, whisperUsesGpu } from '../engines/editing/speech-timing.js';

/** Follow-ups to the launch work: analysis retry cap, stage times across workers, ranged sections, GPU whisper. */
const DB_PATH = join(process.cwd(), 'data', 'test-launch-followups.db');
const DB_URL = `file:${DB_PATH.replace(/\\/g, '/')}`;
const storage: S3StorageConfig = { endpoint: 'https://storage.example', bucket: 'media', accessKeyId: 'k', secretAccessKey: 's', region: 'us-east-1' };

describe('Analysis retries and stage times (database)', () => {
  let prisma: PrismaClient;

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

  afterEach(() => {
    vi.restoreAllMocks();
    delete process.env['ANALYSIS_MAX_FAILURES'];
  });

  afterAll(async () => {
    await prisma?.$disconnect();
    rmSync(DB_PATH, { force: true });
  });

  it('waits longer after each failed analysis and stops after the cap, until someone asks again', async () => {
    process.env['ANALYSIS_MAX_FAILURES'] = '3';
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    // Every storage read fails, so each analysis attempt ends in the error path.
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('storage down'));
    const workspace = await prisma.workspace.create({ data: { name: 'retry', slug: `retry-${Date.now()}` } });
    const creator = await prisma.creatorAccount.create({
      data: { workspaceId: workspace.id, handle: 'retry', displayName: 'Retry', platform: 'TWITCH', channelUrl: 'https://www.twitch.tv/retry' },
    });
    const video = await prisma.channelVideo.create({
      data: { workspaceId: workspace.id, creatorId: creator.id, externalVideoId: 'v1', title: 'Replay', videoUrl: 'https://www.twitch.tv/videos/1' },
    });
    const due = () => prisma.channelVideo.update({ where: { id: video.id }, data: { nextAutomationAttemptAt: null } });

    const started = Date.now();
    expect(await analyzeSource(prisma, video.id, storage)).toBe(true);
    let row = await prisma.channelVideo.findUniqueOrThrow({ where: { id: video.id } });
    expect(row.automationFailures).toBe(1);
    expect(row.detectionStatus).toBe('DETECTED');
    expect(row.nextAutomationAttemptAt!.getTime() - started).toBeGreaterThanOrEqual(10 * 60_000 - 1000);

    await due();
    await analyzeSource(prisma, video.id, storage);
    row = await prisma.channelVideo.findUniqueOrThrow({ where: { id: video.id } });
    expect(row.automationFailures).toBe(2);
    expect(row.nextAutomationAttemptAt!.getTime() - Date.now()).toBeGreaterThan(19 * 60_000);

    await due();
    await analyzeSource(prisma, video.id, storage);
    row = await prisma.channelVideo.findUniqueOrThrow({ where: { id: video.id } });
    expect(row.automationFailures).toBe(3);
    expect(row.detectionStatus).toBe('SKIPPED');
    expect(row.nextAutomationAttemptAt).toBeNull();
    expect(row.automationError).toMatch(/Stopped after 3 tries/);
    // Not picked up again by itself.
    expect(await analyzeSource(prisma, video.id, storage)).toBe(false);
  });

  it('counts an analysis attempt when it starts, so a recording that kills the worker stops after the cap', async () => {
    process.env['ANALYSIS_MAX_FAILURES'] = '3';
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const workspace = await prisma.workspace.create({ data: { name: 'crash', slug: `crash-${Date.now()}` } });
    const creator = await prisma.creatorAccount.create({
      data: { workspaceId: workspace.id, handle: 'crash', displayName: 'Crash', platform: 'TWITCH', channelUrl: 'https://www.twitch.tv/crash' },
    });
    const video = await prisma.channelVideo.create({
      data: { workspaceId: workspace.id, creatorId: creator.id, externalVideoId: 'c1', title: 'Replay', videoUrl: 'https://www.twitch.tv/videos/2' },
    });
    // While the attempt runs, the counter already includes it: a worker killed now leaves it counted.
    let duringAttempt = -1;
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      duringAttempt = (await prisma.channelVideo.findUniqueOrThrow({ where: { id: video.id } })).automationFailures;
      throw new Error('storage down');
    });
    await analyzeSource(prisma, video.id, storage);
    expect(duringAttempt).toBe(1);
    expect((await prisma.channelVideo.findUniqueOrThrow({ where: { id: video.id } })).automationFailures).toBe(1);

    // Three attempts that never finished (the lease simply ran out): the next claim stops the recording.
    await prisma.channelVideo.update({ where: { id: video.id }, data: { automationFailures: 3, nextAutomationAttemptAt: new Date(Date.now() - 1000),
      analysisStartedAt: new Date(Date.now() - 3_600_000) } });
    const fetchCalls = fetchMock.mock.calls.length;
    expect(await analyzeSource(prisma, video.id, storage)).toBe(true);
    const row = await prisma.channelVideo.findUniqueOrThrow({ where: { id: video.id } });
    expect(row.detectionStatus).toBe('SKIPPED');
    expect(row.automationFailures).toBe(3);
    expect(row.nextAutomationAttemptAt).toBeNull();
    expect(row.automationError).toMatch(/stopped responding.*Stopped after 3 tries/);
    expect(fetchMock.mock.calls.length).toBe(fetchCalls);
  });

  it('keeps each worker\'s stage times on its heartbeat and merges them for the admin view', async () => {
    const now = new Date();
    await prisma.workerHeartbeat.create({ data: { id: hostname().slice(0, 100) || 'worker', seenAt: now, activeTasks: 1 } });
    await prisma.workerHeartbeat.create({ data: { id: 'other-replica', seenAt: now, activeTasks: 0,
      stagesJson: JSON.stringify({ 'render.download': { n: 3, p50: 3000, p95: 9000 } }) } });
    await recordWorkerStages(prisma, { 'render.download': { n: 1, p50: 1000, p95: 1000 }, 'analysis.audio': { n: 2, p50: 6000, p95: 7000 } });
    const metrics = await queueMetrics(prisma);
    expect(metrics.stages['render.download']).toEqual({ n: 4, p50: 2500, p95: 9000 });
    expect(metrics.stages['analysis.audio']).toEqual({ n: 2, p50: 6000, p95: 7000 });
    expect(Object.keys(metrics.stagesByWorker)).toContain('other-replica');
  });
});

describe('Retry timing', () => {
  it('doubles from 10 minutes up to 6 hours, and reads the cap from the environment', () => {
    expect(analysisRetryDelayMs(1)).toBe(10 * 60_000);
    expect(analysisRetryDelayMs(2)).toBe(20 * 60_000);
    expect(analysisRetryDelayMs(4)).toBe(80 * 60_000);
    expect(analysisRetryDelayMs(20)).toBe(6 * 3_600_000);
    expect(analysisMaxFailures({})).toBe(5);
    expect(analysisMaxFailures({ ANALYSIS_MAX_FAILURES: '8' })).toBe(8);
    expect(analysisMaxFailures({ ANALYSIS_MAX_FAILURES: '0' })).toBe(5);
  });

  it('merges summaries with no runs or no medians', () => {
    expect(mergeStageSummaries([])).toEqual({});
    expect(mergeStageSummaries([{ a: { n: 0, p50: null, p95: null } }, {}])).toEqual({ a: { n: 0, p50: null, p95: null } });
  });
});

/** A fragmented MP4 header: ftyp, moov and a version-0 sidx with the given fragments (bytes, timescale ticks). */
function fakeMp4(fragments: { size: number; duration: number }[], timescale = 1000) {
  const box = (type: string, body: Buffer) => {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(8 + body.length, 0);
    head.write(type, 4, 'latin1');
    return Buffer.concat([head, body]);
  };
  const ftyp = box('ftyp', Buffer.from('dash\0\0\0\0iso6mp41', 'latin1'));
  const moov = box('moov', Buffer.alloc(40, 1));
  const sidxBody = Buffer.alloc(24 + fragments.length * 12);
  sidxBody.writeUInt32BE(0, 0); // version 0, flags
  sidxBody.writeUInt32BE(1, 4); // reference_ID
  sidxBody.writeUInt32BE(timescale, 8);
  sidxBody.writeUInt32BE(0, 12); // earliest presentation time
  sidxBody.writeUInt32BE(0, 16); // first offset
  sidxBody.writeUInt16BE(0, 20);
  sidxBody.writeUInt16BE(fragments.length, 22);
  fragments.forEach((fragment, i) => {
    sidxBody.writeUInt32BE(fragment.size, 24 + i * 12);
    sidxBody.writeUInt32BE(fragment.duration, 28 + i * 12);
    sidxBody.writeUInt32BE(0x90000000, 32 + i * 12);
  });
  const header = Buffer.concat([ftyp, moov]);
  const sidx = box('sidx', sidxBody);
  const media = Buffer.concat(fragments.map((fragment, i) => Buffer.alloc(fragment.size, 65 + i)));
  return { file: Buffer.concat([header, sidx, media]), headerEnd: header.length, mediaStart: header.length + sidx.length };
}

describe('Ranged YouTube sections', () => {
  const fragments = [{ size: 100, duration: 5000 }, { size: 200, duration: 5000 }, { size: 300, duration: 5000 }, { size: 400, duration: 5000 }];

  it('reads the fragment index and picks the fragments that cover the section', () => {
    const { file, headerEnd, mediaStart } = fakeMp4(fragments);
    const parsed = parseMp4Index(file);
    if (!('index' in parsed)) throw new Error('index expected');
    expect(parsed.index.headerEnd).toBe(headerEnd);
    expect(parsed.index.references.map((ref) => [ref.offset, ref.startSec])).toEqual([
      [mediaStart, 0], [mediaStart + 100, 5], [mediaStart + 300, 10], [mediaStart + 600, 15]]);
    expect(pickFragments(parsed.index.references, 6, 12)).toEqual({ from: mediaStart + 100, to: mediaStart + 599, startSec: 5 });
    expect(pickFragments(parsed.index.references, 25, 30)).toBeNull();
    // Only the start of the file: says how much more to read.
    expect(parseMp4Index(file.subarray(0, headerEnd + 10))).toEqual({ needBytes: mediaStart });
    // Media without an index is refused (the caller uses yt-dlp).
    const plain = Buffer.concat([file.subarray(0, headerEnd), Buffer.from([0, 0, 0, 8, 109, 100, 97, 116])]);
    expect(() => parseMp4Index(plain)).toThrow(/no fragment index/);
  });

  it('writes the header and only the needed fragments, fetched by range', async () => {
    const { file, headerEnd, mediaStart } = fakeMp4(fragments);
    const requested: string[] = [];
    const fetchImpl = (async (input: string | URL | Request) => {
      const range = new URL(String(input)).searchParams.get('range')!;
      requested.push(range);
      const [from, to] = range.split('-').map(Number) as [number, number];
      return new Response(file.subarray(from, to + 1));
    }) as typeof fetch;
    const dir = await mkdtemp(join(tmpdir(), 'section-'));
    try {
      const path = join(dir, 'v.mp4');
      const start = await downloadMp4Section('https://rr1.googlevideo.com/videoplayback?id=1', 6, 12, path, { fetchImpl });
      expect(start).toBe(5);
      const written = await readFile(path);
      expect(written.subarray(0, headerEnd)).toEqual(file.subarray(0, headerEnd));
      expect(written.subarray(headerEnd)).toEqual(file.subarray(mediaStart + 100, mediaStart + 600));
      expect(requested).toContain(`${mediaStart + 100}-${mediaStart + 599}`);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
    await expect(downloadMp4Section('https://www.twitch.tv/videos/1', 0, 5, 'x', { fetchImpl })).rejects.toThrow(/Not a YouTube/);
    expect(isYouTubeMediaUrl('http://rr1.googlevideo.com/x')).toBe(false);
  });

  it('cuts each partial file from its own start', () => {
    const args = sectionMuxArgs({ path: 'v.mp4', startSec: 100 }, { path: 'a.m4a', startSec: 102.5 }, 104, 136, 'source.mp4');
    expect(args.slice(args.indexOf('-ss'), args.indexOf('-ss') + 4)).toEqual(['-ss', '4.000', '-i', 'v.mp4']);
    expect(args.slice(args.lastIndexOf('-ss'), args.lastIndexOf('-ss') + 4)).toEqual(['-ss', '1.500', '-i', 'a.m4a']);
    expect(args).toContain('32.000');
  });
});

describe('Whisper on a GPU', () => {
  afterEach(() => {
    delete process.env['WHISPER_GPU'];
    delete process.env['WHISPER_GPU_PROCESSES'];
  });

  it('runs on the CPU unless WHISPER_GPU is set', () => {
    expect(whisperUsesGpu({})).toBe(false);
    expect(whisperDeviceArgs({})).toEqual(['-ng']);
    expect(whisperDeviceArgs({ WHISPER_GPU: '1' })).toEqual(['-nfa']);
    expect(whisperUsesGpu({ WHISPER_GPU: 'true' })).toBe(true);
  });

  it('shares one GPU between a few processes with a few threads each', () => {
    process.env['WHISPER_GPU'] = '1';
    expect(whisperProcessPlan(16)).toEqual({ processes: 2, threads: 4 });
    process.env['WHISPER_GPU_PROCESSES'] = '3';
    expect(whisperProcessPlan(6)).toEqual({ processes: 3, threads: 2 });
  });
});
