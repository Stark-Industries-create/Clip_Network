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
import type { AnalysisOutcome } from '../engines/editing/recording-analysis.js';
import { analyzeSource, releaseRunningAnalyses, sharedAnalysis } from '../engines/editing/source-automation.js';
import { LONGEST_PART_SEC } from '../engines/editing/run-parts.js';
import { resumePlanHolds } from '../engines/distribution/pipeline.js';
import { ASKED_IN_A_ROW, nextTask, parseWorkerQueues, releaseTask, resetAskedTurns, startWorkerPool, WORKER_QUEUES } from '../services/worker-pool.js';
import { SAAS_PLANS } from '@clip-network/shared';
import { encodeDirectCredential } from '../integrations/direct-social.js';
import { dueMetricPosts, refreshPostMetrics, refreshStaleMetrics } from '../engines/distribution/post-metrics.js';

const DB_PATH = join(process.cwd(), 'data', 'test-worker-pool.db');
const DB_URL = `file:${DB_PATH.replace(/\\/g, '/')}`;
const storage: S3StorageConfig = { endpoint: 'https://storage.example', bucket: 'media', accessKeyId: 'k', secretAccessKey: 's', region: 'us-east-1' };

describe('Worker pool, plan limits and caption-first clips', () => {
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

  afterEach(() => vi.restoreAllMocks());

  afterAll(async () => {
    await prisma?.$disconnect();
    rmSync(DB_PATH, { force: true });
  });

  const clipFields = { layout: 'CENTER_CROP_9_16', captionStyle: 'CLEAN_MINIMAL', assScript: '', compliancePassed: true,
    complianceScore: 90, complianceReportJson: '{}' };

  async function workspaceWithClip(name: string, planTier = 'FREE', lastServedAt: Date | null = null) {
    const workspace = await prisma.workspace.create({ data: { name, slug: `${name}-${Date.now()}`, planTier, lastServedAt } });
    const creator = await prisma.creatorAccount.create({
      data: { workspaceId: workspace.id, handle: name, displayName: name, platform: 'TWITCH', channelUrl: `https://www.twitch.tv/${name}` },
    });
    const clip = await prisma.clipJob.create({
      data: { workspaceId: workspace.id, creatorId: creator.id, sourceUrl: 'https://www.twitch.tv/videos/1', title: name,
        startSec: 0, endSec: 20, durationSec: 20, transcript: 'x', automationSourceKey: 'k', executionStatus: 'QUEUED', ...clipFields },
    });
    return { workspace, creator, clip };
  }

  it('serves the least recently served workspace first and respects plan concurrency', async () => {
    const busy = await workspaceWithClip('busy', 'FREE', new Date(Date.now() - 60_000));
    const waiting = await workspaceWithClip('waiting', 'FREE', null);
    const first = await nextTask({ prisma, storage });
    expect(first).toMatchObject({ workspaceId: waiting.workspace.id, kind: 'RENDER', subjectId: waiting.clip.id });

    // FREE allows one job at a time: a fresh RUNNING render blocks that workspace until it finishes.
    await prisma.clipJob.update({ where: { id: waiting.clip.id }, data: { executionStatus: 'RUNNING' } });
    await prisma.clipJob.create({ data: { workspaceId: waiting.workspace.id, creatorId: waiting.creator.id, sourceUrl: 'u', title: 't',
      startSec: 30, endSec: 50, durationSec: 20, transcript: 'x', automationSourceKey: 'k', executionStatus: 'QUEUED', ...clipFields } });
    const second = await nextTask({ prisma, storage });
    expect(second).toMatchObject({ workspaceId: busy.workspace.id, subjectId: busy.clip.id });

    await prisma.clipJob.updateMany({ where: { workspaceId: { in: [busy.workspace.id, waiting.workspace.id] } }, data: { executionStatus: 'COMPLETED' } });
    expect(await nextTask({ prisma, storage })).toBeNull();
    releaseTask(first!);
    releaseTask(second!);
  });

  it('posts a scheduled post on time even while the plan job limit is used by a render', async () => {
    const { workspace, creator, clip } = await workspaceWithClip('ontime', 'FREE', null);
    // The one job FREE allows is busy rendering.
    await prisma.clipJob.update({ where: { id: clip.id }, data: { executionStatus: 'RUNNING' } });
    const done = await prisma.clipJob.create({ data: { workspaceId: workspace.id, creatorId: creator.id, sourceUrl: 'u', title: 'ready',
      startSec: 0, endSec: 20, durationSec: 20, transcript: 'x', executionStatus: 'COMPLETED', approvalStatus: 'APPROVED', ...clipFields } });
    const account = await prisma.socialAccount.create({ data: { workspaceId: workspace.id, platform: 'X', accountName: 'On time', accountHandle: '@ontime' } });
    const post = await prisma.publishPost.create({ data: { workspaceId: workspace.id, clipJobId: done.id, socialAccountId: account.id,
      platform: 'X', idempotencyKey: `ontime-${done.id}`, captionText: 'On time', status: 'SCHEDULED', scheduledFor: new Date(Date.now() - 1000) } });
    const task = await nextTask({ prisma, storage });
    expect(task).toMatchObject({ workspaceId: workspace.id, kind: 'PUBLISH', subjectId: post.id });
    releaseTask(task!);
    await prisma.publishPost.update({ where: { id: post.id }, data: { status: 'CANCELLED' } });
    await prisma.clipJob.update({ where: { id: clip.id }, data: { executionStatus: 'COMPLETED' } });
  });

  it('picks a workspace whose only post is in the YouTube upload-ahead window', async () => {
    const { workspace, creator, clip } = await workspaceWithClip('ahead', 'FREE', null);
    await prisma.clipJob.update({ where: { id: clip.id }, data: { executionStatus: 'COMPLETED' } });
    const done = await prisma.clipJob.create({ data: { workspaceId: workspace.id, creatorId: creator.id, sourceUrl: 'u', title: 'ahead',
      startSec: 0, endSec: 20, durationSec: 20, transcript: 'x', executionStatus: 'COMPLETED', approvalStatus: 'APPROVED', ...clipFields } });
    const account = await prisma.socialAccount.create({ data: { workspaceId: workspace.id, platform: 'YOUTUBE_SHORTS', accountName: 'Ahead',
      accountHandle: '@ahead', directAccountId: 'yt-ahead', visibility: 'public' } });
    // An hour away: too early to post, but inside the window YouTube is given the video to publish itself.
    const post = await prisma.publishPost.create({ data: { workspaceId: workspace.id, clipJobId: done.id, socialAccountId: account.id,
      platform: 'YOUTUBE_SHORTS', idempotencyKey: `ahead-${done.id}`, captionText: 'Ahead', status: 'SCHEDULED', scheduledFor: new Date(Date.now() + 60 * 60_000) } });
    const task = await nextTask({ prisma, storage });
    expect(task).toMatchObject({ workspaceId: workspace.id, kind: 'PUBLISH', subjectId: post.id });
    releaseTask(task!);
    await prisma.publishPost.update({ where: { id: post.id }, data: { status: 'CANCELLED' } });
  });

  it('never lets slots of one process exceed the plan cap or pick the same subject', async () => {
    const { workspace, creator } = await workspaceWithClip('racer', 'FREE', null);
    await prisma.clipJob.create({ data: { workspaceId: workspace.id, creatorId: creator.id, sourceUrl: 'u', title: 't2',
      startSec: 30, endSec: 50, durationSec: 20, transcript: 'x', automationSourceKey: 'k', executionStatus: 'QUEUED', ...clipFields } });
    // Three slots ask at once; FREE runs one job at a time, so at most one task for this workspace.
    const tasks = (await Promise.all([nextTask({ prisma, storage }), nextTask({ prisma, storage }), nextTask({ prisma, storage })]))
      .filter((task) => task !== null);
    try {
      const mine = tasks.filter((task) => task.workspaceId === workspace.id);
      expect(mine).toHaveLength(1);
      expect(new Set(tasks.map((task) => task.subjectId)).size).toBe(tasks.length);
    } finally {
      for (const task of tasks) releaseTask(task);
      await prisma.clipJob.updateMany({ where: { workspaceId: workspace.id }, data: { executionStatus: 'COMPLETED' } });
    }
  });

  async function youtubeSource(planTier = 'PRO') {
    const workspace = await prisma.workspace.create({ data: { name: 'yt', slug: `yt-${Date.now()}-${Math.random()}`, planTier, monthlyClipLimit: 50 } });
    const creator = await prisma.creatorAccount.create({
      data: { workspaceId: workspace.id, handle: `h${Date.now()}${Math.random()}`, displayName: 'NASA', platform: 'YOUTUBE', channelUrl: 'https://www.youtube.com/@NASA' },
    });
    const source = await prisma.channelVideo.create({
      data: { workspaceId: workspace.id, creatorId: creator.id, externalVideoId: 'odcqeJnboxQ', title: 'Space Station Live',
        videoUrl: 'https://www.youtube.com/watch?v=odcqeJnboxQ', durationSec: 0, detectionStatus: 'DETECTED' },
    });
    return { workspace, creator, source };
  }

  it('runs one recording analysis at a time per workspace, even when the plan allows more jobs', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 404 }));
    const { workspace, creator } = await youtubeSource('PRO');
    // youtubeSource already queued one recording; add a second in the same workspace.
    await prisma.channelVideo.create({ data: { workspaceId: workspace.id, creatorId: creator.id, externalVideoId: 'secondVideo',
      title: 'Second', videoUrl: 'https://www.youtube.com/watch?v=secondVideo', durationSec: 0, detectionStatus: 'DETECTED' } });
    let started = 0;
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const analyzer = vi.fn(async (): Promise<AnalysisOutcome> => {
      started++;
      await gate;
      return { status: 'NOT_READY', reason: 'test' };
    });
    const stop = startWorkerPool({ prisma, storage, analyzer, concurrency: 2, idleMs: 20 });
    try {
      // Pro allows two jobs at once, but only one of them an analysis (planKindCaps): the second recording waits.
      await vi.waitFor(() => expect(started).toBe(1), { timeout: 5000, interval: 25 });
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(started).toBe(1);
      // Once the first analysis ends, the second starts.
      release();
      await vi.waitFor(() => expect(started).toBe(2), { timeout: 5000, interval: 25 });
    } finally {
      release();
      await stop();
    }
  });

  it('hands an analysis cut off by a stopping worker back without counting it as a failure', async () => {
    const { source } = await youtubeSource();
    // Its own recording: the hung run below keeps holding it, and the later tests share the default one.
    await prisma.channelVideo.update({ where: { id: source.id }, data: {
      automationFailures: 2, externalVideoId: 'stoppedRun01', videoUrl: 'https://www.youtube.com/watch?v=stoppedRun01',
    } });
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(null, { status: 404 }));
    let entered!: () => void;
    const running = new Promise<void>((resolve) => { entered = resolve; });
    // An analysis that never ends on its own, like a long recording when a deploy stops the worker.
    const analyzer = vi.fn(async (): Promise<AnalysisOutcome> => { entered(); return new Promise<AnalysisOutcome>(() => undefined); });
    void analyzeSource(prisma, source.id, storage, analyzer);
    await running;
    // The claim counted the attempt.
    expect((await prisma.channelVideo.findUniqueOrThrow({ where: { id: source.id } })).automationFailures).toBe(3);
    expect(await releaseRunningAnalyses()).toBe(1);
    const after = await prisma.channelVideo.findUniqueOrThrow({ where: { id: source.id } });
    expect(after).toMatchObject({ automationFailures: 2, analysisStartedAt: null, detectionStatus: 'DETECTED' });
    expect(after.nextAutomationAttemptAt!.getTime()).toBeLessThanOrEqual(Date.now());
    expect(await releaseRunningAnalyses()).toBe(0);
  });

  it('creates section-rendered clips from caption-first analysis, charging recorded time and storing cost', async () => {
    const { workspace, source } = await youtubeSource();
    const cues = [
      { startSec: 96.4, endSec: 100.6, text: 'So how does nutritional biochemistry come into the mix?' },
      { startSec: 100.8, endSec: 118, text: 'Well, nutrition is more than what you eat, because the biochemistry of energy and vision matters.' },
    ];
    const highlight = { startSec: 96.15, endSec: 118.35, transcript: cues.map(c => c.text).join(' '), rank: 30, contentType: 'CONVERSATION',
      cues: cues.map(c => ({ ...c, startSec: c.startSec - 96.15, endSec: c.endSec - 96.15 })) };
    const manifest = { durationSec: 426, cues, mediaUrl: source.videoUrl, highlights: [highlight] };
    let stored = false;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => stored ? Response.json(manifest) : new Response(null, { status: 404 }));
    const cost = { transcriptSource: 'CAPTIONS', recordingSec: 426, wallSec: 95, audioBytes: 6_800_000, whisperAudioSec: 62, captionWords: 1313, candidatesRefined: 1 };
    const analyzer = vi.fn(async (): Promise<AnalysisOutcome> => { stored = true; return { status: 'READY', cost: cost as never }; });

    expect(await analyzeSource(prisma, source.id, storage, analyzer)).toBe(true);
    expect(analyzer).toHaveBeenCalledWith(expect.objectContaining({ platform: 'YOUTUBE', maxRecordingSec: LONGEST_PART_SEC }), storage, expect.any(String));
    const clips = await prisma.clipJob.findMany({ where: { sourceVideoId: source.id } });
    expect(clips).toHaveLength(1);
    expect(clips[0]).toMatchObject({ sourceSectionUrl: source.videoUrl, sourceOffsetSec: 95, startSec: 96.15, executionStatus: 'QUEUED' });
    const after = await prisma.channelVideo.findUniqueOrThrow({ where: { id: source.id } });
    expect(after).toMatchObject({ detectionStatus: 'PROCESSING', analysisStartedAt: null });
    expect(JSON.parse(after.analysisCostJson)).toMatchObject({ transcriptSource: 'CAPTIONS', whisperAudioSec: 62 });
    expect((await prisma.workspace.findUniqueOrThrow({ where: { id: workspace.id } })).analysisSecondsUsed).toBe(426);
    // The transcript it used and why the moment was picked are kept.
    expect(await prisma.transcript.findUniqueOrThrow({ where: { channelVideoId: source.id } }))
      .toMatchObject({ workspaceId: workspace.id, cueCount: 2, durationSec: 426, objectKey: expect.stringMatching(/^shared\/recordings\/youtube\/.+\/transcript\.json$/) });
    const picked = await prisma.highlight.findUniqueOrThrow({ where: { clipId: clips[0]!.id } });
    expect(picked).toMatchObject({ channelVideoId: source.id, startSec: 96.15, category: 'OTHER', rankedBy: 'RULES' });
    expect(JSON.parse(picked.scoresJson)).toMatchObject({ duration: expect.any(Number) });
    // Its creative signals, and the choice itself, are logged for ranking later (Phase 1: no behaviour change).
    expect(JSON.parse(picked.creativeSignalsJson!)).toMatchObject({
      v: 1, hookType: expect.any(String), category: 'OTHER', layout: clips[0]!.layout, durationSec: expect.any(Number),
      pacingWps: expect.any(Number), signalSources: expect.arrayContaining(['transcript']),
    });
    // The quota fits every candidate, so nothing is sampled: chosen with probability 1, ranked by Total Value.
    const [decision] = await prisma.rankDecision.findMany({ where: { clipId: clips[0]!.id } });
    expect(decision).toMatchObject({ stage: 'CHOOSE', policyVersion: 'total-value-v1', propensity: 1, explored: false });
    expect(JSON.parse(decision!.featuresJson)).toMatchObject({ ruleTotal: picked.totalScore, engagementFrom: 'RULES', totalValue: { value: decision!.predictedValue } });
    // Queue priority is the Total Value plus the plan's boost (Pro +0.15); the logged decision keeps the plain value.
    expect((await prisma.clipJob.findUniqueOrThrow({ where: { id: clips[0]!.id } })).priority).toBeCloseTo(decision!.predictedValue + 0.15, 10);

    // A second attempt cannot create another clip or charge again.
    expect(await analyzeSource(prisma, source.id, storage, analyzer)).toBe(false);
    expect(analyzer).toHaveBeenCalledTimes(1);
  });

  it('points the recording at the transcript of the part it analysed, not the whole recording', async () => {
    const { source } = await youtubeSource();
    await prisma.channelVideo.update({ where: { id: source.id }, data: { segmentStartSec: 90, segmentEndSec: 300 } });
    const cues = [
      { startSec: 96.4, endSec: 100.6, text: 'So how does nutritional biochemistry come into the mix?' },
      { startSec: 100.8, endSec: 118, text: 'Well, nutrition is more than what you eat, because the biochemistry of energy and vision matters.' },
    ];
    const manifest = { durationSec: 426, cues, mediaUrl: source.videoUrl, highlights: [] };
    let stored = false;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => stored ? Response.json(manifest) : new Response(null, { status: 404 }));
    const analyzer = vi.fn(async (): Promise<AnalysisOutcome> => { stored = true; return { status: 'READY', cost: { transcriptSource: 'CAPTIONS', recordingSec: 210 } as never }; });
    await analyzeSource(prisma, source.id, storage, analyzer);
    const row = await prisma.transcript.findUnique({ where: { channelVideoId: source.id } });
    expect(row?.objectKey).toMatch(/_90-300\/auto\/transcript\.json$/);
  });

  it('keeps an analysis from an older engine as the answer until remaking it succeeds', async () => {
    const manifest = { durationSec: 300, cues: [{ startSec: 1, endSec: 3, text: 'Old but working.' }] };
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json(manifest));
    const key = { platform: 'YOUTUBE', externalVideoId: 'stale-engine-video', spokenLanguage: 'en' };
    await prisma.recordingAnalysis.create({ data: { ...key, status: 'READY', durationSec: 300, manifestKey: 'old/transcript.json', costJson: '{"recordingSec":300}' } });
    const request = { platform: 'YOUTUBE', externalVideoId: key.externalVideoId, spokenLanguage: 'en', videoUrl: 'https://youtu.be/x', title: 't', maxRecordingSec: 3600 };

    // Remaking it fails: the older analysis is still served, and the row stays usable.
    const failing = vi.fn(async (): Promise<AnalysisOutcome> => { throw new Error('whisper crashed'); });
    const kept = await sharedAnalysis(prisma, storage, failing, request as never);
    expect(failing).toHaveBeenCalledTimes(1);
    expect(kept).toMatchObject({ status: 'READY', cacheHit: true, manifest: { durationSec: 300 } });
    expect(await prisma.recordingAnalysis.findFirstOrThrow({ where: key })).toMatchObject({ status: 'READY', costJson: '{"recordingSec":300}' });

    // Remaking it succeeds: the new analysis is stored with the current engine version and reused from then on.
    const working = vi.fn(async (): Promise<AnalysisOutcome> => ({ status: 'READY', cost: { recordingSec: 300 } as never }));
    expect(await sharedAnalysis(prisma, storage, working, request as never)).toMatchObject({ status: 'READY', cacheHit: false });
    expect(JSON.parse((await prisma.recordingAnalysis.findFirstOrThrow({ where: key })).costJson)).toMatchObject({ engineVersion: expect.any(Number) });
    expect(await sharedAnalysis(prisma, storage, working, request as never)).toMatchObject({ status: 'READY', cacheHit: true });
    expect(working).toHaveBeenCalledTimes(1);
  });

  it('charges analysis hours only if they still fit and only while this worker holds the lease', async () => {
    const cues = [{ startSec: 10, endSec: 30, text: 'Well, this matters because the whole result depends on it.' }];
    const highlight = { startSec: 10, endSec: 30, transcript: cues[0]!.text, rank: 30, contentType: 'CONVERSATION',
      cues: cues.map(c => ({ ...c, startSec: c.startSec - 10, endSec: c.endSec - 10 })) };
    const cost = { transcriptSource: 'CAPTIONS', recordingSec: 426 };
    const limitSec = SAAS_PLANS.PRO.monthlyAnalysisHours * 3600;

    // Another recording used the hours while this one was analyzed: no charge, held for the plan.
    const raced = await youtubeSource('PRO');
    let stored = false;
    const manifest = { durationSec: 426, cues, mediaUrl: raced.source.videoUrl, highlights: [highlight] };
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => stored ? Response.json(manifest) : new Response(null, { status: 404 }));
    await analyzeSource(prisma, raced.source.id, storage, vi.fn(async (): Promise<AnalysisOutcome> => {
      await prisma.workspace.update({ where: { id: raced.workspace.id }, data: { analysisSecondsUsed: limitSec - 100 } });
      stored = true;
      return { status: 'READY', cost: cost as never };
    }));
    expect((await prisma.workspace.findUniqueOrThrow({ where: { id: raced.workspace.id } })).analysisSecondsUsed).toBe(limitSec - 100);
    expect(await prisma.channelVideo.findUniqueOrThrow({ where: { id: raced.source.id } })).toMatchObject({ detectionStatus: 'SKIPPED', planHold: 'ANALYSIS_HOURS' });
    expect(await prisma.clipJob.count({ where: { sourceVideoId: raced.source.id } })).toBe(0);

    // The lease expired and another worker took the recording over: this worker charges and writes nothing.
    const lost = await youtubeSource('PRO');
    stored = false;
    await analyzeSource(prisma, lost.source.id, storage, vi.fn(async (): Promise<AnalysisOutcome> => {
      await prisma.channelVideo.update({ where: { id: lost.source.id }, data: { analysisStartedAt: new Date(Date.now() + 1000) } });
      stored = true;
      return { status: 'READY', cost: cost as never };
    }));
    expect((await prisma.workspace.findUniqueOrThrow({ where: { id: lost.workspace.id } })).analysisSecondsUsed).toBe(0);
    expect(await prisma.clipJob.count({ where: { sourceVideoId: lost.source.id } })).toBe(0);
  });

  it('creates a moment listed twice once instead of failing the recording on a duplicate clip ID', async () => {
    const { workspace, source } = await youtubeSource('PRO');
    const cues = [{ startSec: 10, endSec: 30, text: 'Well, this matters because the whole result depends on it.' }];
    const highlight = { startSec: 10, endSec: 30, transcript: cues[0]!.text, rank: 30, contentType: 'CONVERSATION',
      cues: cues.map(c => ({ ...c, startSec: c.startSec - 10, endSec: c.endSec - 10 })) };
    const manifest = { durationSec: 426, cues, mediaUrl: source.videoUrl, highlights: [highlight, highlight] };
    let stored = false;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => stored ? Response.json(manifest) : new Response(null, { status: 404 }));
    await analyzeSource(prisma, source.id, storage, vi.fn(async (): Promise<AnalysisOutcome> => {
      stored = true;
      return { status: 'READY', cost: { transcriptSource: 'CAPTIONS', recordingSec: 426 } as never };
    }));
    const clips = await prisma.clipJob.findMany({ where: { sourceVideoId: source.id } });
    expect(clips).toHaveLength(1);
    expect(await prisma.channelVideo.findUniqueOrThrow({ where: { id: source.id } })).toMatchObject({ detectionStatus: 'PROCESSING', clipJobId: clips[0]!.id });
    expect((await prisma.workspace.findUniqueOrThrow({ where: { id: workspace.id } })).clipsUsedThisPeriod).toBe(1);
  });

  it('makes clips in the style picked for that run, over the creator defaults', async () => {
    const { source } = await youtubeSource('PRO');
    await prisma.channelVideo.update({ where: { id: source.id }, data: {
      runStyleJson: JSON.stringify({ layout: 'CENTER_CROP_9_16', captionStyle: 'CLEAN_MINIMAL', enableSfx: false }),
    } });
    const cues = [{ startSec: 10, endSec: 30, text: 'Well, this matters because the whole result depends on it.' }];
    const highlight = { startSec: 10, endSec: 30, transcript: cues[0]!.text, rank: 30, contentType: 'CONVERSATION',
      cues: cues.map(c => ({ ...c, startSec: c.startSec - 10, endSec: c.endSec - 10 })) };
    const manifest = { durationSec: 426, cues, mediaUrl: source.videoUrl, highlights: [highlight] };
    let stored = false;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => stored ? Response.json(manifest) : new Response(null, { status: 404 }));
    await analyzeSource(prisma, source.id, storage, vi.fn(async (): Promise<AnalysisOutcome> => {
      stored = true;
      return { status: 'READY', cost: { transcriptSource: 'CAPTIONS', recordingSec: 426 } as never };
    }));
    expect(await prisma.clipJob.findFirstOrThrow({ where: { sourceVideoId: source.id } }))
      .toMatchObject({ layout: 'CENTER_CROP_9_16', captionStyle: 'CLEAN_MINIMAL', enableSfx: false, sfxCuesJson: '[]' });
  });

  it('holds the rest of a recording when the clip limit runs out partway, and clips it after an upgrade', async () => {
    const { workspace, source } = await youtubeSource('FREE');
    // Pasted by hand: Free makes the clips of such a video itself, and leaves those found on a channel as moments.
    await prisma.channelVideo.update({ where: { id: source.id }, data: { detectionSource: 'PASTED_REPLAY' } });
    await prisma.workspace.update({ where: { id: workspace.id }, data: { monthlyClipLimit: 10, clipsUsedThisPeriod: 9 } });
    const cues = [
      { startSec: 10, endSec: 30, text: 'Well, this matters because the whole result depends on it.' },
      { startSec: 100, endSec: 120, text: 'And here is the second point, which changes how the result reads.' },
    ];
    const highlights = cues.map((cue, index) => ({ startSec: cue.startSec, endSec: cue.endSec, transcript: cue.text, rank: 30 - index,
      contentType: 'CONVERSATION', cues: [{ ...cue, startSec: 0, endSec: cue.endSec - cue.startSec }] }));
    // Two moments fit the clip budget (one per 10 minutes) of a 20-minute recording.
    const manifest = { durationSec: 1300, cues, mediaUrl: source.videoUrl, highlights };
    let stored = false;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => stored ? Response.json(manifest) : new Response(null, { status: 404 }));
    const analyzer = vi.fn(async (): Promise<AnalysisOutcome> => {
      stored = true;
      return { status: 'READY', cost: { transcriptSource: 'CAPTIONS', recordingSec: 1300 } as never };
    });
    await analyzeSource(prisma, source.id, storage, analyzer);
    expect(await prisma.clipJob.count({ where: { sourceVideoId: source.id } })).toBe(1);
    expect(await prisma.channelVideo.findUniqueOrThrow({ where: { id: source.id } })).toMatchObject({
      detectionStatus: 'SKIPPED', planHold: 'CLIP_QUOTA', clipJobId: null,
      automationError: 'The monthly clip limit is used up. Upgrade to unlock 1 more clip from this recording; it continues automatically.',
    });

    // An upgrade makes room: the hold resumes and the second moment gets its clip, without a duplicate of the first.
    await prisma.workspace.update({ where: { id: workspace.id }, data: { planTier: 'STARTER', monthlyClipLimit: 100 } });
    expect(await resumePlanHolds(prisma, workspace.id)).toBe(1);
    await analyzeSource(prisma, source.id, storage, analyzer);
    expect(await prisma.clipJob.count({ where: { sourceVideoId: source.id } })).toBe(2);
    expect(await prisma.channelVideo.findUniqueOrThrow({ where: { id: source.id } })).toMatchObject({ detectionStatus: 'PROCESSING', planHold: null });
    // Its length was charged by the first run only.
    expect((await prisma.workspace.findUniqueOrThrow({ where: { id: workspace.id } })).analysisSecondsUsed).toBe(1300);
    expect((await prisma.workspace.findUniqueOrThrow({ where: { id: workspace.id } })).clipsUsedThisPeriod).toBe(11);
  });

  it('clips the part of a too-long recording the plan allows and stops when monthly analysis hours run out', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 404 }));
    const long = await youtubeSource('FREE');
    const tooLong = vi.fn(async (): Promise<AnalysisOutcome> => ({ status: 'TOO_LONG', durationSec: 3 * 3600 }));
    await analyzeSource(prisma, long.source.id, storage, tooLong);
    // No chat was captured, so the first hour (what Free clips at a time) is clipped on the next pass.
    expect(await prisma.channelVideo.findUniqueOrThrow({ where: { id: long.source.id } })).toMatchObject({
      planHold: null, segmentStartSec: 0, segmentEndSec: 3600,
      automationError: 'This recording is 3.0 hours long. Your plan clips an hour at a time, so its busiest part comes first.',
    });

    const spent = await youtubeSource('FREE');
    await prisma.workspace.update({ where: { id: spent.workspace.id }, data: { analysisSecondsUsed: 2 * 3600 } });
    const never = vi.fn();
    await analyzeSource(prisma, spent.source.id, storage, never);
    expect(never).not.toHaveBeenCalled();
    expect(await prisma.channelVideo.findUniqueOrThrow({ where: { id: spent.source.id } })).toMatchObject({
      detectionStatus: 'SKIPPED', planHold: 'ANALYSIS_HOURS',
      automationError: "This plan's 2 hours of recording analysis are used up for this month. Upgrade to continue.",
    });

    // With the month's clips used up, nothing is analyzed (and no analysis hours are charged) until there is room.
    const full = await youtubeSource('STARTER');
    await prisma.workspace.update({ where: { id: full.workspace.id }, data: { clipsUsedThisPeriod: 10, monthlyClipLimit: 10 } });
    const notCalled = vi.fn();
    await analyzeSource(prisma, full.source.id, storage, notCalled);
    expect(notCalled).not.toHaveBeenCalled();
    expect(await prisma.channelVideo.findUniqueOrThrow({ where: { id: full.source.id } })).toMatchObject({ detectionStatus: 'SKIPPED', planHold: 'CLIP_QUOTA' });
    expect((await prisma.workspace.findUniqueOrThrow({ where: { id: full.workspace.id } })).analysisSecondsUsed).toBe(0);
  });

  it('analyzes a recording once for all workspaces and lets each choose under its own rules, charging each', async () => {
    const make = async (name: string, banned: string[]) => {
      const workspace = await prisma.workspace.create({ data: { name, slug: `${name}-${Date.now()}-${Math.random()}`, planTier: 'PRO', monthlyClipLimit: 50 } });
      const creator = await prisma.creatorAccount.create({ data: {
        workspaceId: workspace.id, handle: `${name}${Math.random()}`, displayName: name, platform: 'YOUTUBE',
        channelUrl: 'https://www.youtube.com/@Shared', bannedKeywordsJson: JSON.stringify(banned),
      } });
      const source = await prisma.channelVideo.create({ data: {
        workspaceId: workspace.id, creatorId: creator.id, externalVideoId: 'sharedVid01', title: 'Shared stream',
        videoUrl: 'https://www.youtube.com/watch?v=sharedVid01', durationSec: 0, detectionStatus: 'DETECTED',
      } });
      return { workspace, source };
    };
    const agencyA = await make('agencyA', []);
    const agencyB = await make('agencyB', ['casino']);
    const clipAt = (startSec: number, text: string, rank: number) => ({
      startSec, endSec: startSec + 20, transcript: text, rank, contentType: 'COMMENTARY',
      cues: [{ startSec: 0, endSec: 20, text }],
    });
    const manifest = {
      durationSec: 600, mediaUrl: 'https://www.youtube.com/watch?v=sharedVid01',
      cues: [{ startSec: 100, endSec: 120, text: 'The casino jackpot moment was unreal for everyone watching.' },
        { startSec: 300, endSec: 320, text: 'The rocket landing finally worked after years of failed attempts.' }],
      highlights: [clipAt(100, 'The casino jackpot moment was unreal for everyone watching.', 95),
        clipAt(300, 'The rocket landing finally worked after years of failed attempts.', 80)],
    };
    const stored = new Set<string>();
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const path = new URL(String(input)).pathname;
      return stored.has(path) ? Response.json(manifest) : new Response(null, { status: 404 });
    });
    const analyzer = vi.fn(async (request: { requiredTopics: readonly string[]; bannedKeywords: readonly string[]; candidatePool?: number },
      _storage: unknown, prefix: string): Promise<AnalysisOutcome> => {
      // The shared run sees no workspace's rules and asks for a wider pool.
      expect(request).toMatchObject({ requiredTopics: [], bannedKeywords: [], candidatePool: 3 });
      expect(prefix).toBe('shared/recordings/youtube/sharedVid01/auto');
      stored.add(`/media/${prefix}/transcript.json`);
      return { status: 'READY', cost: { transcriptSource: 'CAPTIONS', recordingSec: 600 } as never };
    });

    await analyzeSource(prisma, agencyA.source.id, storage, analyzer as never);
    await analyzeSource(prisma, agencyB.source.id, storage, analyzer as never);
    expect(analyzer).toHaveBeenCalledTimes(1);

    const clipsOf = (sourceId: string) => prisma.clipJob.findMany({ where: { sourceVideoId: sourceId }, select: { startSec: true } });
    expect(await clipsOf(agencyA.source.id)).toEqual(expect.arrayContaining([{ startSec: 100 }, { startSec: 300 }]));
    // Agency B bans "casino", so it gets only the other shared moment.
    expect(await clipsOf(agencyB.source.id)).toEqual([{ startSec: 300 }]);
    for (const agency of [agencyA, agencyB]) {
      expect((await prisma.workspace.findUniqueOrThrow({ where: { id: agency.workspace.id } })).analysisSecondsUsed).toBe(600);
    }
    const costB = JSON.parse((await prisma.channelVideo.findUniqueOrThrow({ where: { id: agencyB.source.id } })).analysisCostJson);
    expect(costB).toMatchObject({ cacheHit: true, transcriptSource: 'CAPTIONS' });
  });

  it('waits instead of analyzing twice while another worker holds the recording', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 404 }));
    const { source } = await youtubeSource('PRO');
    // Another worker holds a fresh lease on this recording.
    const held = { status: 'RUNNING', leaseUntil: new Date(Date.now() + 60_000) };
    await prisma.recordingAnalysis.upsert({
      where: { platform_externalVideoId_spokenLanguage: { platform: 'YOUTUBE', externalVideoId: source.externalVideoId, spokenLanguage: 'auto' } },
      create: { platform: 'YOUTUBE', externalVideoId: source.externalVideoId, spokenLanguage: 'auto', ...held },
      update: held,
    });
    const analyzer = vi.fn();
    await analyzeSource(prisma, source.id, storage, analyzer);
    expect(analyzer).not.toHaveBeenCalled();
    expect((await prisma.channelVideo.findUniqueOrThrow({ where: { id: source.id } })).automationError)
      .toBe("Analysis in progress. We'll check again shortly.");
    await prisma.recordingAnalysis.deleteMany({ where: { externalVideoId: source.externalVideoId } });
  });

  async function publishedPost(status: string, publishedAgoHours: number, extra: Record<string, unknown> = {}) {
    const { workspace, creator, clip } = await workspaceWithClip(`m${Math.random().toString(36).slice(2, 8)}`, 'PRO');
    const account = await prisma.socialAccount.create({ data: {
      workspaceId: workspace.id, platform: 'YOUTUBE_SHORTS', accountHandle: '@dest', accountName: 'Dest', ...(extra['account'] as object ?? {}),
    } });
    const post = await prisma.publishPost.create({ data: {
      workspaceId: workspace.id, clipJobId: clip.id, socialAccountId: account.id, idempotencyKey: `k-${Math.random()}`,
      platform: 'YOUTUBE_SHORTS', captionText: 'c', status, publishedAt: new Date(Date.now() - publishedAgoHours * 3600_000),
      ...(extra['post'] as object ?? {}),
    } });
    return { workspace, creator, post };
  }

  it('schedules platform metrics at 24 and 72 hours and never invents numbers for real posts', async () => {
    const tooSoon = await publishedPost('PUBLISHED_LIVE', 10, { post: { directProvider: 'youtube', externalPostId: 'vid' } });
    const due24 = await publishedPost('PUBLISHED_LIVE', 25, { post: { directProvider: 'youtube', externalPostId: 'vid' } });
    const due72 = await publishedPost('PUBLISHED_LIVE', 73, { post: { directProvider: 'youtube', externalPostId: 'vid', metricsStage: 1 } });
    expect(await dueMetricPosts(prisma, tooSoon.workspace.id)).toEqual([]);
    expect(await dueMetricPosts(prisma, due24.workspace.id)).toEqual([{ id: due24.post.id }]);
    expect(await dueMetricPosts(prisma, due72.workspace.id)).toEqual([{ id: due72.post.id }]);

    // A real YouTube post reads its numbers from the YouTube Data API and moves past its checkpoint.
    const credential = encodeDirectCredential({ provider: 'youtube', id: 'channel', accessToken: 'token', expiresAt: Date.now() + 3600_000 });
    await prisma.socialAccount.update({ where: { id: due24.post.socialAccountId }, data: { encryptedToken: credential } });
    // Counts from the Data API; shares, watch percentage and the retention curve from YouTube Analytics.
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('dimensions=elapsedVideoTimeRatio')) {
        return Response.json({ columnHeaders: [{ name: 'elapsedVideoTimeRatio' }, { name: 'audienceWatchRatio' }], rows: [[0.05, 0.9], [0.15, 0.7], [1, 0.3]] });
      }
      if (url.includes('youtubeanalytics')) {
        expect(url).toContain('filters=video%3D%3Dvid');
        return Response.json({ columnHeaders: [{ name: 'shares' }, { name: 'averageViewDuration' }, { name: 'averageViewPercentage' }], rows: [[9, 12, 60]] });
      }
      expect(url).toContain('youtube/v3/videos?part=statistics,status&id=vid');
      return Response.json({ items: [{ statistics: { viewCount: '1234', likeCount: '56', commentCount: '7' } }] });
    });
    expect(await refreshPostMetrics(prisma, due24.post.id, true)).toBe('LIVE');
    const live = await prisma.publishPost.findUniqueOrThrow({ where: { id: due24.post.id }, include: { metricSnapshots: true } });
    expect(live.metricsStage).toBe(1);
    expect(live.metricSnapshots).toEqual([expect.objectContaining({
      views: 1234, likes: 56, comments: 7, shares: 9, sharesReported: true, avgViewSec: 12, avgViewPct: 60,
      // 3 s of the 20 s clip is ratio 0.15 on the curve.
      hookHoldPct: 70, saves: null, stage: 1, metricsVersion: 2, sourceMode: 'LIVE_PLATFORM_API',
    })]);
    expect(JSON.parse(live.metricSnapshots[0]!.retentionJson!)).toMatchObject({ kind: 'curve', points: [[0.05, 0.9], [0.15, 0.7], [1, 0.3]] });

    // Without a direct connection there is no platform source: no snapshot, a clear reason instead.
    const indirect = await publishedPost('PUBLISHED_LIVE', 30, { post: { externalPostId: 'indirect-post-1' } });
    expect(await refreshPostMetrics(prisma, indirect.post.id)).toBe('UNSUPPORTED');
    const none = await prisma.publishPost.findUniqueOrThrow({ where: { id: indirect.post.id }, include: { metricSnapshots: true } });
    expect(none.metricSnapshots).toEqual([]);
    expect(none.metricsError).toBe("Stats aren't available for this account yet.");
  });

  it('refreshes dashboards lazily: posts checked in the last six hours are not fetched again', async () => {
    const fresh = await publishedPost('PUBLISHED_SANDBOX', 5);
    const first = await refreshStaleMetrics(prisma, fresh.workspace.id);
    expect(first).toMatchObject({ refreshed: 1, outcomes: { SIMULATED: 1 } });
    const second = await refreshStaleMetrics(prisma, fresh.workspace.id);
    expect(second.refreshed).toBe(0);
    await prisma.publishPost.update({ where: { id: fresh.post.id }, data: { metricsCheckedAt: new Date(Date.now() - 7 * 3600_000) } });
    expect((await refreshStaleMetrics(prisma, fresh.workspace.id)).refreshed).toBe(1);
  });

  it('takes only the work in its queues, so rendering can be scaled on its own', async () => {
    expect([...parseWorkerQueues(undefined)]).toEqual([...WORKER_QUEUES]);
    expect([...parseWorkerQueues(' Render , upkeep ')]).toEqual(['render', 'upkeep']);
    expect(() => parseWorkerQueues('render,gpu')).toThrow('WORKER_QUEUES has unknown queue(s): gpu. Use any of: publish, render, analysis, metrics, upkeep.');

    const { workspace, creator, clip } = await workspaceWithClip('split-queues', 'PRO', null);
    await prisma.creatorAccount.update({ where: { id: creator.id }, data: { autoMonitorEnabled: true } });
    await prisma.channelVideo.create({ data: {
      workspaceId: workspace.id, creatorId: creator.id, externalVideoId: 'split-1', title: 'Split', videoUrl: 'https://www.twitch.tv/videos/split-1',
    } });
    const taken: { workspaceId: string; subjectId: string }[] = [];
    try {
      // An analysis-only worker never picks a render, even though one is waiting.
      for (let i = 0; i < 50; i += 1) {
        const task = await nextTask({ prisma, storage, queues: new Set(['analysis']) });
        if (!task) break;
        taken.push(task);
        expect(task.kind).toBe('ANALYZE');
      }
      expect(taken.some((task) => task.workspaceId === workspace.id)).toBe(true);
      for (const task of taken.splice(0)) releaseTask(task);
      // A render-only worker picks the render and nothing else.
      for (let i = 0; i < 50; i += 1) {
        const task = await nextTask({ prisma, storage, queues: new Set(['render']) });
        if (!task) break;
        taken.push(task);
        expect(task.kind).toBe('RENDER');
      }
      expect(taken.some((task) => task.subjectId === clip.id)).toBe(true);
      for (const task of taken.splice(0)) releaseTask(task);
      // Nothing to do for a worker that only keeps the timers running.
      expect(await nextTask({ prisma, storage, queues: new Set(['upkeep']) })).toBeNull();
    } finally {
      for (const task of taken) releaseTask(task);
    }
  });

  it('serves a workspace whose subscription was cancelled, and not one being deleted', async () => {
    await prisma.workspace.updateMany({ data: { deletionScheduledAt: new Date() } });
    resetAskedTurns();
    const { workspace, clip } = await workspaceWithClip('cancelled-plan', 'FREE', null);
    await prisma.workspace.update({ where: { id: workspace.id }, data: { subscriptionStatus: 'CANCELLED' } });
    const task = await nextTask({ prisma, storage, queues: new Set(['render']) });
    expect(task).toMatchObject({ kind: 'RENDER', subjectId: clip.id });
    releaseTask(task!);
    await prisma.workspace.update({ where: { id: workspace.id }, data: { deletionScheduledAt: new Date() } });
    expect(await nextTask({ prisma, storage, queues: new Set(['render']) })).toBeNull();
    resetAskedTurns();
  });

  it('does not hand the next analysis to a watched channel because clips were made in between', async () => {
    await prisma.workspace.updateMany({ data: { deletionScheduledAt: new Date() } });
    resetAskedTurns();
    const recordingFor = async (name: string, planTier: string, requestedAt: Date | null) => {
      const at = await workspaceWithClip(name, planTier, requestedAt ? new Date(Date.now() - 10_000) : null);
      await prisma.clipJob.update({ where: { id: at.clip.id }, data: { executionStatus: 'COMPLETED' } });
      await prisma.creatorAccount.update({ where: { id: at.creator.id }, data: { autoMonitorEnabled: true } });
      return prisma.channelVideo.create({ data: { workspaceId: at.workspace.id, creatorId: at.creator.id, externalVideoId: `turn-${name}`, title: name, videoUrl: 'https://www.twitch.tv/videos/6', requestedAt } });
    };
    const watched = await recordingFor('turn-watched', 'STARTER', null);
    const asked: string[] = [];
    for (let i = 0; i < ASKED_IN_A_ROW + 1; i += 1) asked.push((await recordingFor(`turn-asked-${i}`, 'FREE', new Date())).id);
    for (let i = 0; i < ASKED_IN_A_ROW; i += 1) {
      const { workspace, clip } = await workspaceWithClip(`turn-edit-${i}`, 'FREE', new Date(Date.now() - 10_000));
      await prisma.clipVersion.create({ data: { workspaceId: workspace.id, clipId: clip.id, version: 2, durationSec: 20 } });
    }
    const taken: { workspaceId: string; subjectId: string; kind: string }[] = [];
    try {
      const take = async (queue: 'render' | 'analysis') => { taken.push((await nextTask({ prisma, storage, queues: new Set([queue]) }))!); };
      for (let i = 0; i < ASKED_IN_A_ROW; i += 1) await take('render');
      for (let i = 0; i < ASKED_IN_A_ROW + 2; i += 1) await take('analysis');
      const analyses = taken.filter((task) => task.kind === 'ANALYZE').map((task) => task.subjectId);
      expect(analyses[ASKED_IN_A_ROW]).toBe(watched.id);
      expect(analyses.filter((id) => id !== watched.id).sort()).toEqual([...asked].sort());
    } finally {
      for (const task of taken) if (task) releaseTask(task as never);
      await prisma.workspace.updateMany({ data: { deletionScheduledAt: new Date() } });
      resetAskedTurns();
    }
  });

  it('starts a watched channel\'s analysis even while clips people asked for never run out', async () => {
    await prisma.workspace.updateMany({ data: { deletionScheduledAt: new Date() } });
    resetAskedTurns();
    const at = await workspaceWithClip('steady-watched', 'STARTER', null);
    await prisma.clipJob.update({ where: { id: at.clip.id }, data: { executionStatus: 'COMPLETED' } });
    await prisma.creatorAccount.update({ where: { id: at.creator.id }, data: { autoMonitorEnabled: true } });
    const watched = await prisma.channelVideo.create({ data: { workspaceId: at.workspace.id, creatorId: at.creator.id, externalVideoId: 'steady-1', title: 'x', videoUrl: 'https://www.twitch.tv/videos/7' } });
    for (let i = 0; i < 2 * ASKED_IN_A_ROW + 2; i += 1) {
      const { workspace, clip } = await workspaceWithClip(`steady-edit-${i}`, 'FREE', new Date(Date.now() - 10_000));
      await prisma.clipVersion.create({ data: { workspaceId: workspace.id, clipId: clip.id, version: 2, durationSec: 20 } });
    }
    const taken: { workspaceId: string; subjectId: string }[] = [];
    try {
      for (let i = 0; i < ASKED_IN_A_ROW + 1; i += 1) taken.push((await nextTask({ prisma, storage, queues: new Set(['render', 'analysis']) }))!);
      expect(taken.map((task) => task.subjectId).indexOf(watched.id)).toBe(ASKED_IN_A_ROW);
    } finally {
      for (const task of taken) if (task) releaseTask(task as never);
      await prisma.workspace.updateMany({ data: { deletionScheduledAt: new Date() } });
      resetAskedTurns();
    }
  });

  it('takes what a person asked for before watched channels in every workspace, but never for good', async () => {
    resetAskedTurns();
    await prisma.workspace.updateMany({ data: { deletionScheduledAt: new Date() } });
    // Watched channel work that has waited longest.
    const watched = await workspaceWithClip('watched', 'FREE', null);
    // Edited versions in workspaces served a moment ago.
    const edited: string[] = [];
    for (let i = 0; i < ASKED_IN_A_ROW + 1; i += 1) {
      const { workspace, clip } = await workspaceWithClip(`edited-${i}`, 'FREE', new Date(Date.now() - 10_000 + i));
      const version = await prisma.clipVersion.create({ data: { workspaceId: workspace.id, clipId: clip.id, version: 2, durationSec: 20 } });
      edited.push(version.id);
    }
    const taken: { workspaceId: string; subjectId: string }[] = [];
    try {
      for (let i = 0; i < ASKED_IN_A_ROW + 2; i += 1) taken.push((await nextTask({ prisma, storage }))!);
      expect(taken.map((task) => task.subjectId)).toEqual([...edited.slice(0, ASKED_IN_A_ROW), watched.clip.id, edited[ASKED_IN_A_ROW]]);
    } finally {
      for (const task of taken) if (task) releaseTask(task);
    }

    // A pasted recording, and later its clips, go before a watched channel's recordings.
    await prisma.workspace.updateMany({ data: { deletionScheduledAt: new Date() } });
    resetAskedTurns();
    const found = await workspaceWithClip('found', 'FREE', null);
    const pasted = await workspaceWithClip('pasted', 'FREE', new Date(Date.now() - 10_000));
    await prisma.creatorAccount.updateMany({ where: { id: { in: [found.creator.id, pasted.creator.id] } }, data: { autoMonitorEnabled: true } });
    await prisma.clipJob.updateMany({ where: { id: { in: [found.clip.id, pasted.clip.id] } }, data: { executionStatus: 'COMPLETED' } });
    const recording = (at: typeof found, requestedAt: Date | null) => prisma.channelVideo.create({ data: {
      workspaceId: at.workspace.id, creatorId: at.creator.id, externalVideoId: `rec-${at.creator.id}`, title: 'Recording', videoUrl: 'https://www.twitch.tv/videos/5', requestedAt,
    } });
    await recording(found, null);
    const asked = await recording(pasted, new Date());
    const analysis = await nextTask({ prisma, storage });
    expect(analysis).toMatchObject({ kind: 'ANALYZE', subjectId: asked.id });
    releaseTask(analysis!);
    await prisma.clipJob.update({ where: { id: pasted.clip.id }, data: { executionStatus: 'QUEUED', sourceVideoId: asked.id } });
    const render = await nextTask({ prisma, storage });
    expect(render).toMatchObject({ kind: 'RENDER', subjectId: pasted.clip.id });
    releaseTask(render!);
    await prisma.workspace.updateMany({ where: { id: { in: [found.workspace.id, pasted.workspace.id] } }, data: { deletionScheduledAt: new Date() } });
    resetAskedTurns();
  });
});
