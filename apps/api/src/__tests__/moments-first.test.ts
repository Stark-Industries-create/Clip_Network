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
import { analyzeSource, cancelClip, clipMoment, readyPosts, readySources, reclaimMoment, REQUESTED_ATTEMPT_AT, waitsForRequest } from '../engines/editing/source-automation.js';
import { evaluateClipCampaigns } from '../engines/campaign/service.js';
import { dueScheduledPosts } from '../engines/distribution/publish-clip.js';
import { renderStoredClip } from '../engines/editing/render-clip.js';
import { nextDiscoveryCursor, videoKind } from '../engines/editing/channel-monitor.js';
import { refreshMissingPictures } from '../engines/editing/recording-pictures.js';
import type { RecordingInfo, RecordingLink } from '../engines/editing/recording-sources.js';
import { formatTabCursors, parseTabCursors, youTubeVideoKind } from '../engines/editing/youtube-source.js';
import { workspacesWithWork } from '../services/worker-pool.js';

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

  it('posts to accounts picked by hand that have no posting rule, and refuses accounts that cannot post', async () => {
    const { workspace, source, account } = await analysedVideo('MOMENTS');
    const [first, second] = await prisma.highlight.findMany({ where: { channelVideoId: source.id }, orderBy: { startSec: 'asc' } });
    const add = (handle: string, status = 'CONNECTED') => prisma.socialAccount.create({
      data: { workspaceId: workspace.id, platform: 'YOUTUBE_SHORTS', accountName: handle, accountHandle: `@${handle}-${workspace.id}`, integrationMode: 'SANDBOX_SIMULATED', status },
    });
    const extra = await add('extra');
    const signedOut = await add('out', 'NEEDS_RECONNECT');
    const clip = (highlightId: string, accountIds: string[]) => clipMoment(prisma, { workspaceId: workspace.id, highlightId, post: true, accountIds });
    expect(await clip(first!.id, [account.id, extra.id])).toMatchObject({ ok: true, created: true, posts: 2 });
    const posts = await prisma.publishPost.findMany({ where: { clipJobId: first!.id } });
    expect(posts.map((post) => post.socialAccountId).sort()).toEqual([account.id, extra.id].sort());
    expect(await clip(second!.id, [signedOut.id])).toMatchObject({ ok: false, status: 409 });
    expect(await clip(second!.id, ['not-mine'])).toMatchObject({ ok: false, status: 404 });
    expect((await prisma.workspace.findUniqueOrThrow({ where: { id: workspace.id } })).clipsUsedThisPeriod).toBe(1);
  });

  it.each(['QUEUED', 'RUNNING'])('stops a %s clip: the moment is back, the clip is not counted, and it can be clipped again', async (state) => {
    const { workspace, source, account } = await analysedVideo('MOMENTS');
    const [picked] = await prisma.highlight.findMany({ where: { channelVideoId: source.id }, orderBy: { startSec: 'asc' } });
    const request = { workspaceId: workspace.id, highlightId: picked!.id, post: true, accountIds: [account.id] };
    await clipMoment(prisma, request);
    const clip = await prisma.clipJob.update({ where: { id: picked!.id }, data: { executionStatus: state, ...(state === 'RUNNING' ? { renderLeaseAt: new Date() } : {}) } });
    expect(await cancelClip(prisma, clip, 'someone')).toMatchObject({ backToMoments: true, clip: { executionStatus: 'CANCELLED', archivedAt: expect.any(Date), quotaChargedAt: null } });
    expect((await prisma.highlight.findUniqueOrThrow({ where: { id: picked!.id } })).clipId).toBeNull();
    expect((await prisma.workspace.findUniqueOrThrow({ where: { id: workspace.id } })).clipsUsedThisPeriod).toBe(0);
    expect((await prisma.publishPost.findMany({ where: { clipJobId: clip.id } })).map((post) => post.status)).toEqual(['BLOCKED']);
    expect(await prisma.channelVideo.findUniqueOrThrow({ where: { id: source.id } })).toMatchObject({ detectionStatus: 'MOMENTS_READY', clipJobId: null });
    // A worker that read the clip while it was still queued does not start it any more.
    expect(await renderStoredClip(prisma, { ...clip, executionStatus: 'QUEUED' }, storage)).toBeNull();
    // Stopping it twice changes nothing more.
    expect(await cancelClip(prisma, clip, 'someone')).toBeNull();

    expect(await clipMoment(prisma, request)).toMatchObject({ ok: true, created: true, posts: 1, clipId: clip.id });
    const again = await prisma.clipJob.findUniqueOrThrow({ where: { id: clip.id }, include: { publishPosts: true } });
    expect(again).toMatchObject({ executionStatus: 'QUEUED', approvalStatus: 'APPROVED', archivedAt: null, renderLeaseAt: null });
    expect(again.publishPosts.map((post) => post.status)).toEqual(['SCHEDULED']);
    expect((await prisma.workspace.findUniqueOrThrow({ where: { id: workspace.id } })).clipsUsedThisPeriod).toBe(1);
  });

  it.each([
    ['approves it once it passes its campaigns', null, 'APPROVED', 'SCHEDULED', 1],
    ['waits for a person when something needs a look', 'The sound is very quiet.', 'NEEDS_REVIEW', 'AWAITING_APPROVAL', 0],
  ])('"Clip & post" after the render: %s', async (_name, qualityIssue, approvalStatus, postStatus, due) => {
    const { workspace, source, account } = await analysedVideo('MOMENTS');
    const [picked] = await prisma.highlight.findMany({ where: { channelVideoId: source.id }, orderBy: { startSec: 'asc' } });
    await clipMoment(prisma, { workspaceId: workspace.id, highlightId: picked!.id, post: true, accountIds: [account.id] });
    // What a finished render leaves (render-clip.ts): in review, with the approval given ahead kept in approvedAt.
    await prisma.clipJob.update({ where: { id: picked!.id }, data: {
      executionStatus: 'COMPLETED', completedAt: new Date(), outputMp4Path: 'clip.mp4', approvalStatus: 'AWAITING_APPROVAL', qualityIssue, campaignEvaluatedAt: null,
    } });
    // Nothing goes out before the check.
    expect(await dueScheduledPosts(prisma, workspace.id)).toEqual([]);
    await evaluateClipCampaigns(prisma, picked!.id);
    const clip = await prisma.clipJob.findUniqueOrThrow({ where: { id: picked!.id }, include: { publishPosts: true } });
    expect(clip.approvalStatus).toBe(approvalStatus);
    expect(clip.publishPosts.map((post) => post.status)).toEqual([postStatus]);
    expect(await dueScheduledPosts(prisma, workspace.id)).toHaveLength(due);
  });

  it('sends posts added while the clip was made when its check passes, each at its own time and never early', async () => {
    const { workspace, source, account } = await analysedVideo('MOMENTS');
    await prisma.workspace.update({ where: { id: workspace.id }, data: { autoPublishEnabled: true } });
    const [picked] = await prisma.highlight.findMany({ where: { channelVideoId: source.id }, orderBy: { startSec: 'asc' } });
    await clipMoment(prisma, { workspaceId: workspace.id, highlightId: picked!.id, post: true, accountIds: [account.id] });
    const friday = new Date(Date.now() + 48 * 3600_000);
    const add = async (handle: string, scheduledFor: Date | null) => {
      const added = await prisma.socialAccount.create({ data: { workspaceId: workspace.id, platform: 'X', accountName: handle, accountHandle: `@${handle}-${workspace.id}`,
        integrationMode: 'SANDBOX_SIMULATED', autoPublishApproved: true } });
      return (await prisma.publishPost.create({ data: { workspaceId: workspace.id, clipJobId: picked!.id, socialAccountId: added.id, platform: 'X', captionText: 'x',
        idempotencyKey: `${handle}-${picked!.id}`, status: 'AWAITING_APPROVAL', scheduledFor, executionMode: 'SANDBOX_SIMULATED' } })).id;
    };
    const later = await add('later', friday);
    const soon = await add('soon', null);
    await prisma.clipJob.update({ where: { id: picked!.id }, data: {
      executionStatus: 'COMPLETED', completedAt: new Date(), outputMp4Path: 'clip.mp4', approvalStatus: 'AWAITING_APPROVAL', campaignEvaluatedAt: null,
    } });
    await evaluateClipCampaigns(prisma, picked!.id);
    expect(await prisma.publishPost.findUniqueOrThrow({ where: { id: later } })).toMatchObject({ status: 'SCHEDULED', scheduledFor: friday });
    const due = (await dueScheduledPosts(prisma, workspace.id)).map((post) => post.id);
    expect(due).toContain(soon);
    expect(due).not.toContain(later);
    // Autopilot leaves a post with a later time alone, whatever state it is in.
    await prisma.publishPost.updateMany({ where: { id: { in: [later, soon] } }, data: { status: 'AWAITING_APPROVAL' } });
    expect((await readyPosts(prisma, workspace.id)).map((post) => post.id)).toEqual([soon]);
  });

  it('retrying a stopped clip takes its moment again, so it cannot be made twice', async () => {
    const { workspace, source } = await analysedVideo('MOMENTS');
    const [picked] = await prisma.highlight.findMany({ where: { channelVideoId: source.id }, orderBy: { startSec: 'asc' } });
    await clipMoment(prisma, { workspaceId: workspace.id, highlightId: picked!.id });
    const clip = await prisma.clipJob.findUniqueOrThrow({ where: { id: picked!.id } });
    const stopped = await cancelClip(prisma, clip, 'someone');
    await prisma.$transaction((tx) => reclaimMoment(tx, stopped!.clip));
    expect((await prisma.clipJob.findUniqueOrThrow({ where: { id: clip.id } })).archivedAt).toBeNull();
    expect(await prisma.highlight.findUniqueOrThrow({ where: { id: clip.id } })).toMatchObject({ clipId: clip.id });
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

  it('gives a recording the platform does not return all its tries, further apart each time, and says so at the end', async () => {
    counter += 1;
    const stamp = `${Date.now()}${counter}`;
    const workspace = await prisma.workspace.create({ data: { name: 'u', slug: `u-${stamp}`, clipMode: 'MOMENTS' } });
    const creator = await prisma.creatorAccount.create({
      data: { workspaceId: workspace.id, handle: `u${stamp}`, displayName: 'Streamer', platform: 'YOUTUBE', channelUrl: 'https://www.youtube.com/@u' },
    });
    const source = await prisma.channelVideo.create({
      data: { workspaceId: workspace.id, creatorId: creator.id, externalVideoId: `u${stamp}`, title: 'Not returned',
        videoUrl: `https://www.youtube.com/watch?v=u${stamp}`, detectionStatus: 'DETECTED', automationFailures: 4 },
    });
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(null, { status: 404 }));
    const analyzer = vi.fn(async (): Promise<AnalysisOutcome> =>
      ({ status: 'NOT_READY', reason: 'The recording is not available yet.', unreachable: true }));
    const before = Date.now();
    await analyzeSource(prisma, source.id, storage, analyzer);
    const fifth = await prisma.channelVideo.findUniqueOrThrow({ where: { id: source.id } });
    expect(fifth).toMatchObject({ detectionStatus: 'DETECTED', automationFailures: 5 });
    expect(fifth.nextAutomationAttemptAt!.getTime()).toBeGreaterThanOrEqual(before + 159 * 60_000);
    // Five answers are not five crashes: the last try runs, and the reason is the platform's.
    await prisma.channelVideo.update({ where: { id: source.id }, data: { nextAutomationAttemptAt: new Date(Date.now() - 1000) } });
    await analyzeSource(prisma, source.id, storage, analyzer);
    expect(analyzer).toHaveBeenCalledTimes(2);
    const last = await prisma.channelVideo.findUniqueOrThrow({ where: { id: source.id } });
    expect(last).toMatchObject({ detectionStatus: 'SKIPPED', automationFailures: 6 });
    expect(last.automationError).toMatch(/^The platform did not return this recording/);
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

  it('analyses only what a person asked for while the creator\'s automatic clipping is off, through every retry', async () => {
    counter += 1;
    const stamp = `${Date.now()}${counter}`;
    const workspace = await prisma.workspace.create({ data: { name: 'o', slug: `o-${stamp}`, clipMode: 'MOMENTS' } });
    const creator = await prisma.creatorAccount.create({
      data: { workspaceId: workspace.id, handle: `o${stamp}`, displayName: 'Streamer', platform: 'TWITCH', channelUrl: 'https://www.twitch.tv/o', autoMonitorEnabled: false },
    });
    const video = (n: number, extra: object = {}) => prisma.channelVideo.create({
      data: { workspaceId: workspace.id, creatorId: creator.id, externalVideoId: `v${stamp}${n}`, title: `Stream ${n}`,
        videoUrl: `https://www.twitch.tv/videos/${2_700_000_000 + n}`, detectionStatus: 'DETECTED', ...extra },
    });
    const left = await video(1);
    const analyzer = vi.fn(async (): Promise<AnalysisOutcome> => ({ status: 'NOT_READY', reason: 'Not yet.' }));
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(null, { status: 404 }));
    const withWork = async () => (await workspacesWithWork(prisma, new Set(['analysis']))).map((row) => row.id);

    expect(waitsForRequest({ ...left, creator })).toBe(true);
    expect(await readySources(prisma, workspace.id)).toEqual([]);
    expect(await withWork()).not.toContain(workspace.id);
    expect(await analyzeSource(prisma, left.id, storage, analyzer)).toBe(false);
    expect(analyzer).not.toHaveBeenCalled();

    const asked = await video(2, { nextAutomationAttemptAt: REQUESTED_ATTEMPT_AT, requestedAt: new Date() });
    expect(waitsForRequest({ ...asked, creator })).toBe(false);
    expect(await withWork()).toContain(workspace.id);
    expect((await readySources(prisma, workspace.id)).map((row) => row.id)).toEqual([asked.id]);
    expect(await analyzeSource(prisma, asked.id, storage, analyzer)).toBe(true);
    expect(analyzer).toHaveBeenCalledOnce();

    // Not ready on the first try: its next turn comes although automatic clipping is still off.
    expect(await readySources(prisma, workspace.id)).toEqual([]);
    await prisma.channelVideo.update({ where: { id: asked.id }, data: { nextAutomationAttemptAt: new Date(Date.now() - 1000) } });
    expect((await readySources(prisma, workspace.id)).map((row) => row.id)).toEqual([asked.id]);
    expect(await analyzeSource(prisma, asked.id, storage, analyzer)).toBe(true);
  });

  it('looks up a recording\'s picture until the platform has made it', async () => {
    counter += 1;
    const stamp = `${Date.now()}${counter}`;
    const workspace = await prisma.workspace.create({ data: { name: 'p', slug: `p-${stamp}` } });
    const creator = await prisma.creatorAccount.create({
      data: { workspaceId: workspace.id, handle: `p${stamp}`, displayName: 'Streamer', platform: 'TWITCH', channelUrl: 'https://www.twitch.tv/p' },
    });
    // The recordings of the tests above have no picture either.
    await prisma.channelVideo.updateMany({ data: { thumbnailUrl: 'https://example.com/a.jpg' } });
    const video = (id: number, extra: object = {}) => prisma.channelVideo.create({
      data: { workspaceId: workspace.id, creatorId: creator.id, externalVideoId: `v${id}`, title: 'Stream', videoUrl: `https://www.twitch.tv/videos/${id}`, detectionStatus: 'SKIPPED', ...extra },
    });
    const missing = await video(2_600_000_001);
    const placeholder = await video(2_600_000_002, { thumbnailUrl: 'https://vod-secure.twitch.tv/_404/404_processing_320x180.png' });
    await video(2_600_000_003, { detectionStatus: 'LIVE' });
    await video(2_600_000_004, { publishedAt: new Date(Date.now() - 90 * 86_400_000) });
    const picture = async (id: string) => (await prisma.channelVideo.findUniqueOrThrow({ where: { id } })).thumbnailUrl;
    const now = Date.now();

    const notYet = vi.fn(async (link: RecordingLink) => {
      if (link.videoUrl.endsWith('1')) throw new Error('gone');
      return { thumbnailUrl: null } as RecordingInfo;
    });
    expect(await refreshMissingPictures(prisma, notYet, now)).toBe(0);
    expect(notYet).toHaveBeenCalledTimes(2);
    // Not asked again at once, but a few hours later.
    expect(await refreshMissingPictures(prisma, notYet, now + 60_000)).toBe(0);
    expect(notYet).toHaveBeenCalledTimes(2);
    const made = vi.fn(async () => ({ thumbnailUrl: 'https://static-cdn.jtvnw.net/real.jpg' }) as RecordingInfo);
    expect(await refreshMissingPictures(prisma, made, now + 4 * 3_600_000)).toBe(2);
    expect(await picture(missing.id)).toBe('https://static-cdn.jtvnw.net/real.jpg');
    expect(await picture(placeholder.id)).toBe('https://static-cdn.jtvnw.net/real.jpg');
  });
});
