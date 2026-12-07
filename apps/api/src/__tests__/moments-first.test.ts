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
import { analyzeSource, clipMoment, readySources, REQUESTED_ATTEMPT_AT } from '../engines/editing/source-automation.js';
import { nextDiscoveryCursor, videoKind } from '../engines/editing/channel-monitor.js';
import { formatTabCursors, parseTabCursors, youTubeVideoKind } from '../engines/editing/youtube-source.js';

describe('moments first: video kinds and discovery cursors', () => {
  it('tells uploads, broadcasts, Shorts and live broadcasts apart', () => {
    expect(youTubeVideoKind('videos', 'not_live', 1610)).toBe('VIDEO');
    expect(youTubeVideoKind('videos', null, 45)).toBe('SHORT');
    expect(youTubeVideoKind('shorts', null, 1200)).toBe('SHORT');
    expect(youTubeVideoKind('streams', 'was_live', 20000)).toBe('STREAM');
    expect(youTubeVideoKind('streams', 'is_live')).toBe('LIVE');
    expect(youTubeVideoKind('videos', 'post_live')).toBe('LIVE');
    // The upload feed reports no kind: live state and length decide.
    expect(videoKind({ streamStatus: 'LIVE' })).toBe('LIVE');
    expect(videoKind({ durationSec: 59 })).toBe('SHORT');
    expect(videoKind({})).toBe('VIDEO');
    expect(videoKind({ kind: 'STREAM', durationSec: 30 })).toBe('STREAM');
  });

  it('keeps one cursor per tab and reads the old single cursor as the videos tab', () => {
    expect(parseTabCursors('aaaaaaaaaaa')).toEqual({ videos: 'aaaaaaaaaaa' });
    expect(parseTabCursors('videos=aaaaaaaaaaa,shorts=bbbbbbbbbbb,bogus=x')).toEqual({ videos: 'aaaaaaaaaaa', shorts: 'bbbbbbbbbbb' });
    expect(formatTabCursors({ streams: 'ccccccccccc', videos: 'aaaaaaaaaaa' })).toBe('videos=aaaaaaaaaaa,streams=ccccccccccc');
    expect(formatTabCursors({})).toBeNull();
    const at = new Date();
    const listed = [
      { externalVideoId: 'lllllllllll', title: 'live', videoUrl: '', publishedAt: at, streamStatus: 'LIVE' as const, discoveryTab: 'streams' as const },
      { externalVideoId: 'sssssssssss', title: 's', videoUrl: '', publishedAt: at, discoveryTab: 'shorts' as const },
      { externalVideoId: 'ddddddddddd', title: 'd', videoUrl: '', publishedAt: at, streamStatus: 'REPLAY' as const, discoveryTab: 'streams' as const },
    ];
    // A live broadcast is not a cursor (it is listed again once it ends); a tab that listed nothing keeps its cursor.
    expect(nextDiscoveryCursor('aaaaaaaaaaa', listed)).toBe('videos=aaaaaaaaaaa,streams=ddddddddddd,shorts=sssssssssss');
    // Listings without tabs (Twitch, Kick, the upload feed) keep the newest recording.
    expect(nextDiscoveryCursor('old', [{ externalVideoId: 'v1', title: '', videoUrl: '', publishedAt: at }], 'v1')).toBe('v1');
  });
});

const DB_PATH = join(process.cwd(), 'data', `test-moments-first-${process.pid}.db`);
const DB_URL = `file:${DB_PATH.replace(/\\/g, '/')}`;
const storage: S3StorageConfig = { endpoint: 'https://storage.example', bucket: 'media', accessKeyId: 'k', secretAccessKey: 's', region: 'us-east-1' };

describe('moments first: analysis keeps moments, a click renders one', () => {
  let prisma: PrismaClient;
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

  afterEach(() => vi.restoreAllMocks());

  afterAll(async () => {
    await prisma?.$disconnect();
    rmSync(DB_PATH, { force: true });
  });

  const A = 'Okay, this is the play that won the whole tournament, because nobody saw the flank coming at all.';
  const B = 'Wait, listen, the reason this worked is simple: we saved the ultimate for the very last fight.';
  const moment = (startSec: number, text: string, rank: number) => ({
    startSec, endSec: startSec + 24, transcript: text, rank, contentType: 'CONVERSATION',
    cues: [{ startSec: 0, endSec: 24, text }],
  });

  async function analysedVideo(clipMode: 'MOMENTS' | 'AUTOPILOT', monthlyClipLimit = 50, options: { requested?: boolean; partial?: boolean } = {}) {
    counter += 1;
    const stamp = `${Date.now()}${counter}`;
    const workspace = await prisma.workspace.create({ data: { name: 'm', slug: `m-${stamp}`, planTier: 'PRO', monthlyClipLimit, clipMode } });
    const creator = await prisma.creatorAccount.create({
      data: { workspaceId: workspace.id, handle: `m${stamp}`, displayName: 'Streamer', platform: 'TWITCH', channelUrl: 'https://www.twitch.tv/streamer' },
    });
    const account = await prisma.socialAccount.create({
      data: { workspaceId: workspace.id, platform: 'X', accountName: 'Test', accountHandle: `@m${stamp}`, integrationMode: 'SANDBOX_SIMULATED' },
    });
    await prisma.creatorRouteRule.create({ data: { workspaceId: workspace.id, creatorId: creator.id, socialAccountId: account.id } });
    const externalVideoId = String(2_900_000_000 + counter);
    const source = await prisma.channelVideo.create({
      data: { workspaceId: workspace.id, creatorId: creator.id, externalVideoId, title: 'Long stream',
        videoUrl: `https://www.twitch.tv/videos/${externalVideoId}`, durationSec: 0, detectionStatus: 'DETECTED', kind: 'STREAM',
        ...(options.requested ? { nextAutomationAttemptAt: REQUESTED_ATTEMPT_AT } : {}) },
    });
    const durationSec = 3 * 3600;
    const stored = { durationSec, mediaUrl: source.videoUrl, cues: [], highlights: [moment(3600, A, 50), moment(7200, B, 45)] };
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) =>
      String(input).includes('shared/recordings') ? Response.json(stored) : new Response(null, { status: 404 }));
    const analyzer = vi.fn(async (): Promise<AnalysisOutcome> =>
      ({ status: 'READY', cost: { transcriptSource: 'WHISPER', recordingSec: durationSec, wallSec: 60 } as never, ...(options.partial ? { partial: true } : {}) }));
    expect(await analyzeSource(prisma, source.id, storage, analyzer)).toBe(true);
    return { workspace, creator, account, source };
  }

  it('stores the moments without rendering or charging any clip', async () => {
    const { workspace, source } = await analysedVideo('MOMENTS');
    expect(await prisma.clipJob.count({ where: { sourceVideoId: source.id } })).toBe(0);
    const moments = await prisma.highlight.findMany({ where: { channelVideoId: source.id }, orderBy: { startSec: 'asc' } });
    expect(moments.map((row) => [row.startSec, row.clipId])).toEqual([[3600, null], [7200, null]]);
    expect(moments.every((row) => row.clipDataJson)).toBe(true);
    expect(await prisma.channelVideo.findUniqueOrThrow({ where: { id: source.id } }))
      .toMatchObject({ detectionStatus: 'MOMENTS_READY', clipJobId: null, analysisStartedAt: null });
    expect((await prisma.workspace.findUniqueOrThrow({ where: { id: workspace.id } })).clipsUsedThisPeriod).toBe(0);
  });

  it('renders only the moment that was picked, once, and charges one clip', async () => {
    const { workspace, source } = await analysedVideo('MOMENTS');
    const [picked, other] = await prisma.highlight.findMany({ where: { channelVideoId: source.id }, orderBy: { startSec: 'asc' } });
    const made = await clipMoment(prisma, { workspaceId: workspace.id, highlightId: picked!.id });
    expect(made).toMatchObject({ ok: true, created: true, posts: 1 });
    const clips = await prisma.clipJob.findMany({ where: { sourceVideoId: source.id }, include: { publishPosts: true } });
    expect(clips).toHaveLength(1);
    expect(clips[0]).toMatchObject({ startSec: 3600, executionStatus: 'QUEUED', approvalStatus: 'AWAITING_APPROVAL', automationSourceKey: expect.any(String) });
    expect(clips[0]!.publishPosts.map((post) => post.status)).toEqual(['AWAITING_APPROVAL']);
    expect((await prisma.highlight.findUniqueOrThrow({ where: { id: other!.id } })).clipId).toBeNull();
    expect((await prisma.workspace.findUniqueOrThrow({ where: { id: workspace.id } })).clipsUsedThisPeriod).toBe(1);
    expect(await prisma.rankDecision.count({ where: { clipId: made.ok ? made.clipId : '' } })).toBe(1);
    // A second click returns the same clip without charging again.
    expect(await clipMoment(prisma, { workspaceId: workspace.id, highlightId: picked!.id })).toMatchObject({ ok: true, created: false });
    expect((await prisma.workspace.findUniqueOrThrow({ where: { id: workspace.id } })).clipsUsedThisPeriod).toBe(1);
    // Another workspace cannot clip it.
    expect(await clipMoment(prisma, { workspaceId: 'someone-else', highlightId: other!.id })).toMatchObject({ ok: false, status: 404 });
  });

  it('with "Clip & post", approves the clip and schedules its posts for when the render is done', async () => {
    const { workspace, source, account } = await analysedVideo('MOMENTS');
    const [picked] = await prisma.highlight.findMany({ where: { channelVideoId: source.id }, orderBy: { startSec: 'asc' } });
    const later = new Date(Date.now() + 3 * 3600_000);
    expect(await clipMoment(prisma, { workspaceId: workspace.id, highlightId: picked!.id, post: true, accountIds: [account.id], scheduledFor: later }))
      .toMatchObject({ ok: true, created: true, posts: 1 });
    const clip = await prisma.clipJob.findFirstOrThrow({ where: { sourceVideoId: source.id }, include: { publishPosts: true } });
    expect(clip).toMatchObject({ approvalStatus: 'APPROVED', approvedAt: expect.any(Date), executionStatus: 'QUEUED' });
    expect(clip.publishPosts).toEqual([expect.objectContaining({ status: 'SCHEDULED', scheduledFor: later })]);
  });

  it('refuses a moment when the monthly clip limit is used up', async () => {
    const { workspace, source } = await analysedVideo('MOMENTS', 0);
    const [picked] = await prisma.highlight.findMany({ where: { channelVideoId: source.id } });
    expect(await clipMoment(prisma, { workspaceId: workspace.id, highlightId: picked!.id })).toMatchObject({ ok: false, status: 402 });
    expect(await prisma.clipJob.count({ where: { sourceVideoId: source.id } })).toBe(0);
    expect((await prisma.highlight.findUniqueOrThrow({ where: { id: picked!.id } })).clipId).toBeNull();
  });

  it('Autopilot still renders every moment at once', async () => {
    const { source } = await analysedVideo('AUTOPILOT');
    expect(await prisma.clipJob.count({ where: { sourceVideoId: source.id } })).toBe(2);
    expect(await prisma.highlight.count({ where: { channelVideoId: source.id, clipId: null } })).toBe(0);
    expect((await prisma.channelVideo.findUniqueOrThrow({ where: { id: source.id } })).detectionStatus).toBe('PROCESSING');
  });
  it('keeps a video asked for by hand at the front of the queue for the rest of its first pass', async () => {
    const { source } = await analysedVideo('MOMENTS', 50, { requested: true, partial: true });
    const after = await prisma.channelVideo.findUniqueOrThrow({ where: { id: source.id } });
    expect(after).toMatchObject({ detectionStatus: 'DETECTED', analysisStartedAt: null, nextAutomationAttemptAt: REQUESTED_ATTEMPT_AT });
    expect(await prisma.highlight.count({ where: { channelVideoId: source.id, clipId: null } })).toBe(2);
  });

  it('keeps checking the rest of a video when one of its first moments is clipped meanwhile', async () => {
    const { workspace, source } = await analysedVideo('MOMENTS', 50, { requested: true, partial: true });
    const [picked] = await prisma.highlight.findMany({ where: { channelVideoId: source.id }, orderBy: { startSec: 'asc' } });
    expect(await clipMoment(prisma, { workspaceId: workspace.id, highlightId: picked!.id })).toMatchObject({ ok: true, created: true });
    expect(await prisma.channelVideo.findUniqueOrThrow({ where: { id: source.id } })).toMatchObject({ detectionStatus: 'DETECTED', clipJobId: null });
    expect((await readySources(prisma, workspace.id)).map((row) => row.id)).toContain(source.id);
    // The full pass finds the same moments: the clipped one stays linked, the other is offered again.
    const analyzer = vi.fn(async (): Promise<AnalysisOutcome> =>
      ({ status: 'READY', cost: { transcriptSource: 'WHISPER', recordingSec: 3 * 3600, wallSec: 60 } as never }));
    expect(await analyzeSource(prisma, source.id, storage, analyzer)).toBe(true);
    expect((await prisma.channelVideo.findUniqueOrThrow({ where: { id: source.id } })).detectionStatus).toBe('MOMENTS_READY');
    const moments = await prisma.highlight.findMany({ where: { channelVideoId: source.id }, orderBy: { startSec: 'asc' } });
    expect(moments.map((row) => [row.startSec, row.clipId !== null])).toEqual([[3600, true], [7200, false]]);
  });

  it('keeps a recording waiting, never given up, while YouTube refuses the server itself', async () => {
    counter += 1;
    const stamp = `${Date.now()}${counter}`;
    const workspace = await prisma.workspace.create({ data: { name: 'b', slug: `b-${stamp}`, clipMode: 'MOMENTS' } });
    const creator = await prisma.creatorAccount.create({
      data: { workspaceId: workspace.id, handle: `b${stamp}`, displayName: 'Streamer', platform: 'YOUTUBE', channelUrl: 'https://www.youtube.com/@b' },
    });
    const source = await prisma.channelVideo.create({
      data: { workspaceId: workspace.id, creatorId: creator.id, externalVideoId: `b${stamp}`, title: 'Blocked',
        videoUrl: `https://www.youtube.com/watch?v=b${stamp}`, detectionStatus: 'DETECTED', automationFailures: 3 },
    });
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(null, { status: 404 }));
    const analyzer = vi.fn(async (): Promise<AnalysisOutcome> =>
      ({ status: 'NOT_READY', reason: 'YouTube is refusing downloads from this server.', unreachable: true, blocked: true }));
    const before = Date.now();
    expect(await analyzeSource(prisma, source.id, storage, analyzer)).toBe(true);
    const after = await prisma.channelVideo.findUniqueOrThrow({ where: { id: source.id } });
    // A miss that is the server's fault does not count against the recording: still waiting, the count unchanged.
    expect(after).toMatchObject({ detectionStatus: 'DETECTED', automationFailures: 3, analysisStartedAt: null,
      automationError: 'YouTube is refusing downloads from this server.' });
    expect(after.nextAutomationAttemptAt!.getTime()).toBeGreaterThanOrEqual(before + 29 * 60_000);
  });

  it('analyses a video asked for by hand ahead of the ones the channel check queued', async () => {
    counter += 1;
    const stamp = `${Date.now()}${counter}`;
    const workspace = await prisma.workspace.create({ data: { name: 'q', slug: `q-${stamp}`, clipMode: 'MOMENTS' } });
    const creator = await prisma.creatorAccount.create({
      data: { workspaceId: workspace.id, handle: `q${stamp}`, displayName: 'Streamer', platform: 'YOUTUBE', channelUrl: 'https://www.youtube.com/@q' },
    });
    const video = (n: number, extra: object = {}) => prisma.channelVideo.create({
      data: { workspaceId: workspace.id, creatorId: creator.id, externalVideoId: `q${stamp}${n}`, title: `Video ${n}`,
        videoUrl: `https://www.youtube.com/watch?v=q${stamp}${n}`, detectionStatus: 'DETECTED', detectedAt: new Date(Date.now() - (10 - n) * 60_000), ...extra },
    });
    const oldest = await video(1);
    const due = await video(2, { nextAutomationAttemptAt: new Date(Date.now() - 1000) });
    await video(3, { nextAutomationAttemptAt: new Date(Date.now() + 3600_000) });
    const asked = await video(4, { nextAutomationAttemptAt: REQUESTED_ATTEMPT_AT });
    expect((await readySources(prisma, workspace.id)).map((row) => row.id)).toEqual([asked.id, oldest.id, due.id]);
    expect((await readySources(prisma, workspace.id, 1)).map((row) => row.id)).toEqual([asked.id]);
  });
});
