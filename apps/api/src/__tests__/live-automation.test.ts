import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdirSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { SAAS_PLANS } from '@clip-network/shared';
import { prismaClientFor } from '../db.js';
import type { S3StorageConfig } from '../integrations/storage.js';
import type { AnalysisOutcome, AnalysisRequest } from '../engines/editing/recording-analysis.js';
import { analyzeSource } from '../engines/editing/source-automation.js';
import { analyzeLiveWindow, claimLiveWindow } from '../engines/editing/live-automation.js';
import { liveClippingConfig } from '../engines/editing/live-windows.js';
import { refreshSourceStatus } from '../engines/editing/render-clip.js';
import { scanWorkspaceChannels } from '../engines/editing/channel-monitor.js';
import type { LiveProbe } from '../engines/editing/live-fetch.js';

const DB_PATH = join(process.cwd(), 'data', `test-live-automation-${process.pid}.db`);
const DB_URL = `file:${DB_PATH.replace(/\\/g, '/')}`;
const storage: S3StorageConfig = { endpoint: 'https://storage.example', bucket: 'media', accessKeyId: 'k', secretAccessKey: 's', region: 'us-east-1' };
const config = { ...liveClippingConfig({ LIVE_CLIPPING: 'youtube' }) };

const A = 'Okay, this is the play that won the whole tournament, because nobody saw the flank coming at all.';
const B = 'Wait, listen, the reason this worked is simple: we saved the ultimate for the very last fight.';
const C = 'Honestly the funniest part was when the whole chat realised the boss had one hit point left.';
const line = (startSec: number, text: string) => ({ startSec, endSec: startSec + 24, text });
const moment = (startSec: number, text: string, rank: number) => ({
  startSec, endSec: startSec + 24, transcript: text, rank, contentType: 'CONVERSATION',
  cues: [{ startSec: 0, endSec: 24, text }],
});

describe('live clipping', () => {
  let prisma: PrismaClient;
  let stored: unknown = null;
  let counter = 0;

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
    delete process.env['LIVE_CLIPPING'];
  });

  afterAll(async () => {
    await prisma?.$disconnect();
    rmSync(DB_PATH, { force: true });
  });

  /** Storage as the analysis sees it: only the shared analysis written by the fake analyzer is readable. */
  function fakeStorage() {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) =>
      String(input).includes('shared/recordings') && stored ? Response.json(stored) : new Response(null, { status: 404 }));
  }

  async function liveSource(planTier = 'PRO') {
    counter += 1;
    const workspace = await prisma.workspace.create({ data: { name: `live${counter}`, slug: `live-${counter}-${Date.now()}`, planTier, monthlyClipLimit: 50 } });
    const creator = await prisma.creatorAccount.create({
      data: { workspaceId: workspace.id, handle: `yt${counter}${Date.now()}`, displayName: 'Streamer', platform: 'YOUTUBE', channelUrl: 'https://www.youtube.com/@streamer' },
    });
    const externalVideoId = `live${String(counter).padStart(7, '0')}`;
    const source = await prisma.channelVideo.create({
      data: { workspaceId: workspace.id, creatorId: creator.id, externalVideoId, title: 'IRL stream', kind: 'LIVE',
        videoUrl: `https://www.youtube.com/watch?v=${externalVideoId}`, durationSec: 0, detectionStatus: 'LIVE', liveClipping: true, liveStartedAt: new Date() },
    });
    return { workspace, creator, source };
  }

  const probeAt = (edgeSec: number): (() => Promise<LiveProbe>) => async () => ({ edgeSec, segmentSec: 2, dvrStartSec: 0, audioPlaylistUrl: 'https://example.invalid/p.m3u8', proxy: null });

  /** A fake analyzer for window 0: one moment it owns (300 s) and one owned by the next window (1150 s). */
  function windowAnalyzer(requests: AnalysisRequest[], during?: () => Promise<void>) {
    return vi.fn(async (request: AnalysisRequest): Promise<AnalysisOutcome> => {
      requests.push(request);
      await during?.();
      stored = { durationSec: 1400, mediaUrl: request.videoUrl, cues: [line(300, A), line(1150, B)],
        highlights: [moment(300, A, 60), moment(1150, B, 55)], segment: request.segment };
      return { status: 'READY', cost: { transcriptSource: 'WHISPER', recordingSec: 1200, wallSec: 60 } as never };
    });
  }

  it('clips a window while the stream is live, charges it once, and never ends the live state', async () => {
    fakeStorage();
    const { workspace, source } = await liveSource();
    const requests: AnalysisRequest[] = [];
    const analyzer = windowAnalyzer(requests);
    expect(await analyzeLiveWindow(prisma, source.id, storage, analyzer, { probe: probeAt(1400), config })).toBe(true);

    // The analyzer was asked for window 0 in live mode, under the live cache id.
    expect(requests[0]).toMatchObject({ segment: { startSec: 0, endSec: 1200 }, live: { edgeSec: 1400 } });
    expect(await prisma.recordingAnalysis.findFirstOrThrow({ where: { externalVideoId: { startsWith: `${source.externalVideoId}~live` } } }))
      .toMatchObject({ status: 'READY' });
    // Only the moment window 0 owns became a clip, marked with its window and queued for the live render path.
    const clips = await prisma.clipJob.findMany({ where: { sourceVideoId: source.id } });
    expect(clips).toHaveLength(1);
    expect(clips[0]).toMatchObject({ startSec: 300, liveWindowIndex: 0, executionStatus: 'QUEUED', sourceSectionUrl: source.videoUrl });
    expect(await prisma.liveWindow.findUniqueOrThrow({ where: { sourceId_index: { sourceId: source.id, index: 0 } } }))
      .toMatchObject({ status: 'DONE', chargedSec: 1200, clipsMade: 1, leaseUntil: null });
    expect(await prisma.channelVideo.findUniqueOrThrow({ where: { id: source.id } }))
      .toMatchObject({ detectionStatus: 'LIVE', clipJobId: null, liveCoveredSec: 1200, liveChargedSec: 1200 });
    expect(await prisma.workspace.findUniqueOrThrow({ where: { id: workspace.id } })).toMatchObject({ analysisSecondsUsed: 1200, clipsUsedThisPeriod: 1 });

    // The next window is not due before the edge has moved on by its new material (window 1 ends at 2280 s).
    const due = (await prisma.channelVideo.findUniqueOrThrow({ where: { id: source.id } })).nextAutomationAttemptAt!.getTime();
    expect(due - Date.now()).toBeGreaterThan((2280 - (1400 - 90)) * 1000 - 60_000);
    expect(await analyzeLiveWindow(prisma, source.id, storage, analyzer, { probe: probeAt(1400), config })).toBe(false);
    // Checked early anyway: the broadcast waits without a new analysis.
    await prisma.channelVideo.update({ where: { id: source.id }, data: { nextAutomationAttemptAt: null } });
    expect(await analyzeLiveWindow(prisma, source.id, storage, analyzer, { probe: probeAt(1400), config })).toBe(true);
    expect(analyzer).toHaveBeenCalledTimes(1);
    expect((await prisma.channelVideo.findUniqueOrThrow({ where: { id: source.id } })).nextAutomationAttemptAt!.getTime()).toBeGreaterThan(Date.now());

    // Repeating window 0 (a retry after a crash) makes no new clip and charges nothing more.
    await prisma.liveWindow.update({ where: { sourceId_index: { sourceId: source.id, index: 0 } }, data: { status: 'FAILED', attempts: 1 } });
    await prisma.channelVideo.update({ where: { id: source.id }, data: { nextAutomationAttemptAt: null } });
    await prisma.recordingAnalysis.deleteMany({});
    expect(await analyzeLiveWindow(prisma, source.id, storage, analyzer, { probe: probeAt(1400), config })).toBe(true);
    expect(await prisma.clipJob.count({ where: { sourceVideoId: source.id } })).toBe(1);
    expect(await prisma.workspace.findUniqueOrThrow({ where: { id: workspace.id } })).toMatchObject({ analysisSecondsUsed: 1200, clipsUsedThisPeriod: 1 });

    // A render finishing on the live broadcast leaves it live...
    const clip = clips[0]!;
    await prisma.clipJob.update({ where: { id: clip.id }, data: { executionStatus: 'COMPLETED' } });
    await prisma.$transaction((tx) => refreshSourceStatus(tx, clip, 'CLIPPED'));
    expect(await prisma.channelVideo.findUniqueOrThrow({ where: { id: source.id } })).toMatchObject({ detectionStatus: 'LIVE', clipJobId: null, allClipsReadyAt: null });

    // ...so the monitor still sees the stream end and queues the replay for its final pass.
    const discoverReplays = async () => [{ externalVideoId: source.externalVideoId, title: 'IRL stream', videoUrl: source.videoUrl,
      publishedAt: new Date(), streamStatus: 'REPLAY' as const, durationSec: 3600 }];
    await scanWorkspaceChannels({ prisma, workspaceId: workspace.id, discoverReplays });
    expect(await prisma.channelVideo.findUniqueOrThrow({ where: { id: source.id } }))
      .toMatchObject({ detectionStatus: 'DETECTED', kind: 'STREAM', clipJobId: null, nextAutomationAttemptAt: null });

    // Final pass on the replay: earlier clips stay, overlapping moments are dropped, and only the rest is charged.
    stored = null;
    const full = { durationSec: 3600, mediaUrl: source.videoUrl, cues: [line(298, A), line(2400, C)],
      highlights: [{ ...moment(298, A, 60), endSec: 326 }, moment(2400, C, 50)] };
    const finalPass = vi.fn(async (request: AnalysisRequest): Promise<AnalysisOutcome> => {
      expect(request.live).toBeUndefined();
      expect(request.firstPass).toBeFalsy();
      stored = full;
      return { status: 'READY', cost: { transcriptSource: 'WHISPER', recordingSec: 3600, wallSec: 300 } as never };
    });
    expect(await analyzeSource(prisma, source.id, storage, finalPass)).toBe(true);
    const all = await prisma.clipJob.findMany({ where: { sourceVideoId: source.id }, orderBy: { startSec: 'asc' } });
    expect(all.map((row) => [row.startSec, row.liveWindowIndex])).toEqual([[300, 0], [2400, null]]);
    expect((await prisma.workspace.findUniqueOrThrow({ where: { id: workspace.id } })).analysisSecondsUsed).toBe(1200 + 2400);
  });

  it('runs the final pass of a stream paid live even when the month has no hours left', async () => {
    fakeStorage();
    const { workspace, source } = await liveSource();
    const limitSec = SAAS_PLANS.PRO.monthlyAnalysisHours * 3600;
    await prisma.channelVideo.update({ where: { id: source.id }, data: { detectionStatus: 'DETECTED', liveChargedSec: 2400, liveCoveredSec: 2400 } });
    await prisma.workspace.update({ where: { id: workspace.id }, data: { analysisSecondsUsed: limitSec - 100 } });
    stored = null;
    const analyzer = vi.fn(async (): Promise<AnalysisOutcome> => {
      stored = { durationSec: 3600, mediaUrl: source.videoUrl, cues: [line(2400, C)], highlights: [moment(2400, C, 50)] };
      return { status: 'READY', cost: { transcriptSource: 'WHISPER', recordingSec: 3600, wallSec: 300 } as never };
    });
    expect(await analyzeSource(prisma, source.id, storage, analyzer)).toBe(true);
    expect(await prisma.clipJob.count({ where: { sourceVideoId: source.id } })).toBe(1);
    // The rest (1200 s) did not fit: the month is used up to its limit, never over it, and the replay is clipped anyway.
    expect((await prisma.workspace.findUniqueOrThrow({ where: { id: workspace.id } })).analysisSecondsUsed).toBe(limitSec);
    expect((await prisma.channelVideo.findUniqueOrThrow({ where: { id: source.id } })).detectionStatus).toBe('PROCESSING');
  });

  it('lets one of two concurrent claims hold a window, across replicas', async () => {
    const { workspace, source } = await liveSource();
    const window = { index: 3, startSec: 3240, endSec: 4440 };
    const claims = await Promise.all([
      claimLiveWindow(prisma, { workspaceId: workspace.id, sourceId: source.id, window }),
      claimLiveWindow(prisma, { workspaceId: workspace.id, sourceId: source.id, window }),
    ]);
    expect(claims.filter(Boolean)).toHaveLength(1);
    expect(await prisma.liveWindow.findUniqueOrThrow({ where: { sourceId_index: { sourceId: source.id, index: 3 } } }))
      .toMatchObject({ status: 'RUNNING', attempts: 1 });
    // Held while its lease runs; free again once it has run out.
    expect(await claimLiveWindow(prisma, { workspaceId: workspace.id, sourceId: source.id, window })).toBeNull();
    expect(await claimLiveWindow(prisma, { workspaceId: workspace.id, sourceId: source.id, window }, new Date(Date.now() + 4 * 60_000))).not.toBeNull();

    // Two workers picking the same broadcast at once: only one analyses it.
    fakeStorage();
    const requests: AnalysisRequest[] = [];
    const analyzer = windowAnalyzer(requests);
    const runs = await Promise.all([
      analyzeLiveWindow(prisma, source.id, storage, analyzer, { probe: probeAt(1400), config }),
      analyzeLiveWindow(prisma, source.id, storage, analyzer, { probe: probeAt(1400), config }),
    ]);
    expect(runs.sort()).toEqual([false, true]);
    expect(analyzer).toHaveBeenCalledTimes(1);
  });

  it('writes nothing when it lost the broadcast meanwhile (the stream ended, or another worker took over)', async () => {
    fakeStorage();
    const { workspace, source } = await liveSource();
    const requests: AnalysisRequest[] = [];
    // While the window is analysed, the monitor sees the stream end.
    const analyzer = windowAnalyzer(requests, async () => {
      await prisma.channelVideo.update({ where: { id: source.id }, data: { detectionStatus: 'DETECTED', nextAutomationAttemptAt: null } });
    });
    expect(await analyzeLiveWindow(prisma, source.id, storage, analyzer, { probe: probeAt(1400), config })).toBe(true);
    expect(await prisma.clipJob.count({ where: { sourceVideoId: source.id } })).toBe(0);
    expect(await prisma.workspace.findUniqueOrThrow({ where: { id: workspace.id } })).toMatchObject({ analysisSecondsUsed: 0, clipsUsedThisPeriod: 0 });
    expect(await prisma.channelVideo.findUniqueOrThrow({ where: { id: source.id } }))
      .toMatchObject({ detectionStatus: 'DETECTED', liveChargedSec: 0, liveCoveredSec: 0, nextAutomationAttemptAt: null });
    expect((await prisma.liveWindow.findUniqueOrThrow({ where: { sourceId_index: { sourceId: source.id, index: 0 } } })).status).not.toBe('DONE');
  });

  it('does nothing while LIVE_CLIPPING is off or for a broadcast not clipped live', async () => {
    const { source } = await liveSource();
    const analyzer = vi.fn();
    expect(await analyzeLiveWindow(prisma, source.id, storage, analyzer, { probe: probeAt(1400), config: { ...config, enabled: false } })).toBe(false);
    await prisma.channelVideo.update({ where: { id: source.id }, data: { liveClipping: false } });
    expect(await analyzeLiveWindow(prisma, source.id, storage, analyzer, { probe: probeAt(1400), config })).toBe(false);
    expect(analyzer).not.toHaveBeenCalled();
  });

  it('the monitor turns live clipping on for a paid plan when the server allows it, and never for Free', async () => {
    const listing = (id: string) => async () => [{ externalVideoId: id, title: 'Live', videoUrl: `https://www.youtube.com/watch?v=${id}`,
      publishedAt: new Date(), streamStatus: 'LIVE' as const }];
    process.env['LIVE_CLIPPING'] = 'youtube';
    for (const tier of ['PRO', 'FREE'] as const) {
      const { workspace } = await liveSource(tier);
      const id = `new${tier}${counter}`.slice(0, 11).padEnd(11, 'x');
      await scanWorkspaceChannels({ prisma, workspaceId: workspace.id, discoverReplays: listing(id),
        // On Free the channel is read when someone presses Scan.
        ...(tier === 'FREE' ? { userId: 'someone' } : {}) });
      const row = await prisma.channelVideo.findFirst({ where: { workspaceId: workspace.id, externalVideoId: id } });
      // Free does not follow a new broadcast at all; its replay is listed by a later Scan.
      if (tier === 'FREE') expect(row).toBeNull();
      else expect(row).toMatchObject({ detectionStatus: 'LIVE', liveClipping: true });
    }
    delete process.env['LIVE_CLIPPING'];
    const { workspace } = await liveSource('PRO');
    await scanWorkspaceChannels({ prisma, workspaceId: workspace.id, discoverReplays: listing('offxxxxxxxx') });
    expect((await prisma.channelVideo.findFirstOrThrow({ where: { workspaceId: workspace.id, externalVideoId: 'offxxxxxxxx' } })).liveClipping).toBe(false);
  });
});
