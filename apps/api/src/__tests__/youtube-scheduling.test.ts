import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdirSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { buildServer } from '../server.js';
import { encodeDirectCredential } from '../integrations/direct-social.js';
import { getDirectVideoStatus, setYouTubeThumbnail, submitDirectVideo, updateYouTubeSchedule } from '../integrations/direct-video.js';
import { dueScheduledPosts, publishClipPost, reconcileSubmittedPosts } from '../engines/distribution/publish-clip.js';

const DB_PATH = join(process.cwd(), 'data', 'test-youtube-scheduling.db');
const DB_URL = `file:${DB_PATH.replace(/\\/g, '/')}`;
const MIN = 60_000;
const credential = { provider: 'youtube' as const, id: 'channel', accessToken: 'access', refreshToken: 'refresh', expiresAt: Date.now() + 24 * 3600_000 };

/** A YouTube (and storage) stand-in: records every request; answers like the real APIs. */
function fakeYouTube() {
  const calls: { method: string; url: string; body: string }[] = [];
  const state = { videoStatus: { uploadStatus: 'processed', privacyStatus: 'private', publishAt: '2030-01-01T00:00:00.000Z' } as Record<string, string>, thumbnail: 200 };
  const fetcher = vi.fn(async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    calls.push({ method, url, body: typeof init?.body === 'string' ? init.body : '' });
    if (url.startsWith('https://storage.example/')) {
      const jpeg = url.includes('.jpg');
      return new Response(jpeg ? 'jpegbytes' : 'video', { headers: { 'content-length': jpeg ? '9' : '5' } });
    }
    if (method === 'POST' && url.startsWith('https://www.googleapis.com/upload/youtube/v3/videos')) {
      return new Response('{}', { headers: { location: 'https://www.googleapis.com/upload/youtube/v3/videos?upload_id=abc' } });
    }
    if (method === 'PUT' && url.includes('upload_id=abc')) return Response.json({ id: 'yt123' });
    if (url.startsWith('https://www.googleapis.com/upload/youtube/v3/thumbnails/set')) return new Response('{}', { status: state.thumbnail });
    if (method === 'GET' && url.startsWith('https://www.googleapis.com/youtube/v3/videos?part=status')) return Response.json({ items: [{ status: state.videoStatus }] });
    if (method === 'PUT' && url === 'https://www.googleapis.com/youtube/v3/videos?part=status') return Response.json({ id: 'yt123' });
    return new Response('unexpected', { status: 500 });
  });
  return { calls, state, fetcher };
}

describe('YouTube native scheduling and thumbnails', () => {
  let prisma: PrismaClient;
  let app: ReturnType<typeof buildServer>;
  let owner: Record<string, string>;
  let workspaceId: string;
  let creatorId: string;
  let youtube: ReturnType<typeof fakeYouTube>;

  async function account(handle: string, visibility = 'public') {
    return prisma.socialAccount.create({ data: {
      workspaceId, platform: 'YOUTUBE_SHORTS', accountName: handle, accountHandle: handle, integrationMode: 'LIVE_OAUTH',
      directAccountId: handle, visibility, encryptedToken: encodeDirectCredential(credential),
    } });
  }
  async function scheduledPost(socialAccountId: string, at: Date) {
    const clip = await prisma.clipJob.create({ data: {
      workspaceId, creatorId, sourceUrl: 'u', title: 'Launch', startSec: 0, endSec: 30, durationSec: 30, transcript: 'x',
      executionStatus: 'COMPLETED', approvalStatus: 'APPROVED', compliancePassed: true, complianceScore: 95, complianceReportJson: '{}',
      layout: 'CENTER_CROP_9_16', captionStyle: 'CLEAN_MINIMAL', assScript: '', outputMp4Path: `workspaces/${workspaceId}/clips/c.mp4`,
      thumbnailKey: `workspaces/${workspaceId}/clips/c.jpg`, campaignEvaluatedAt: new Date(),
    } });
    return prisma.publishPost.create({ data: {
      workspaceId, clipJobId: clip.id, socialAccountId, idempotencyKey: `yt-${clip.id}`, platform: 'YOUTUBE_SHORTS',
      captionText: 'Launch day #shorts', status: 'SCHEDULED', scheduledFor: at,
    } });
  }

  beforeAll(async () => {
    vi.stubEnv('ENCRYPTION_MASTER_KEY', 'a'.repeat(64));
    vi.stubEnv('S3_ENDPOINT', 'https://storage.example');
    vi.stubEnv('S3_BUCKET', 'media');
    vi.stubEnv('S3_ACCESS_KEY_ID', 'k');
    vi.stubEnv('S3_SECRET_ACCESS_KEY', 's');
    rmSync(DB_PATH, { force: true });
    const prismaCli = createRequire(import.meta.url).resolve('prisma/build/index.js');
    const schema = fileURLToPath(new URL('../../prisma/schema.prisma', import.meta.url));
    const sql = execFileSync(process.execPath, [prismaCli, 'migrate', 'diff', '--from-empty', '--to-schema-datamodel', schema, '--script'],
      { encoding: 'utf8', env: { ...process.env, DATABASE_URL: DB_URL } });
    mkdirSync(dirname(DB_PATH), { recursive: true });
    const database = new DatabaseSync(DB_PATH);
    try { database.exec(sql); } finally { database.close(); }
    prisma = new PrismaClient({ datasources: { db: { url: DB_URL } } });
    await prisma.$connect();
    app = buildServer(prisma);
    await app.ready();
    const reg = await app.inject({ method: 'POST', url: '/api/v1/auth/register', payload: {
      name: 'Tube Owner', email: 'owner@tube.test', password: 'Password123', workspaceName: 'Tube Studio', termsAccepted: true,
    } });
    workspaceId = reg.json().data.workspace.id;
    owner = { authorization: `Bearer ${reg.json().data.token}`, 'x-workspace-id': workspaceId };
    creatorId = (await prisma.creatorAccount.create({ data: {
      workspaceId, handle: 'tube', displayName: 'Tube', platform: 'YOUTUBE', channelUrl: 'https://www.youtube.com/@tube',
    } })).id;
  });

  beforeEach(() => {
    youtube = fakeYouTube();
    vi.stubGlobal('fetch', youtube.fetcher);
  });

  afterAll(async () => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    await app?.close();
    await prisma?.$disconnect();
    rmSync(DB_PATH, { force: true });
  });

  it('uploads a scheduled Short ahead of time as private with a publish time and sets its thumbnail', async () => {
    const main = await account('@main');
    const unlisted = await account('@unlisted', 'unlisted');
    const now = Date.now();
    const inAnHour = await scheduledPost(main.id, new Date(now + 60 * MIN));
    const tooSoon = await scheduledPost(main.id, new Date(now + 10 * MIN));
    const tomorrow = await scheduledPost(main.id, new Date(now + 24 * 60 * MIN));
    const notPublic = await scheduledPost(unlisted.id, new Date(now + 60 * MIN));

    // Only the post an hour ahead on a public account is picked early; the others wait for their time.
    const due = (await dueScheduledPosts(prisma, workspaceId)).map((row) => row.id);
    expect(due).toContain(inAnHour.id);
    expect(due).not.toContain(tooSoon.id);
    expect(due).not.toContain(tomorrow.id);
    expect(due).not.toContain(notPublic.id);
    // The worker's run for a post not yet due and not eligible does nothing.
    expect((await publishClipPost(prisma, tooSoon.id, workspaceId, false, true))?.dispatched).toBe(false);

    const result = await publishClipPost(prisma, inAnHour.id, workspaceId, false, true);
    expect(result?.dispatched).toBe(true);
    const start = youtube.calls.find((call) => call.method === 'POST' && call.url.includes('/upload/youtube/v3/videos'))!;
    expect(JSON.parse(start.body).status).toMatchObject({ privacyStatus: 'private', publishAt: inAnHour.scheduledFor!.toISOString(), selfDeclaredMadeForKids: false });
    expect(youtube.calls.some((call) => call.url.includes('/thumbnails/set?videoId=yt123'))).toBe(true);
    const saved = await prisma.publishPost.findUniqueOrThrow({ where: { id: inAnHour.id } });
    expect(saved).toMatchObject({ status: 'SUBMITTED', externalPostId: 'yt123', directProvider: 'youtube', errorMessage: null });
    expect(saved.scheduledFor?.toISOString()).toBe(inAnHour.scheduledFor!.toISOString());

    // Processed but still waiting for its time: not marked as posted.
    youtube.state.videoStatus = { uploadStatus: 'processed', privacyStatus: 'private', publishAt: saved.scheduledFor!.toISOString() };
    await reconcileSubmittedPosts(prisma, workspaceId);
    expect((await prisma.publishPost.findUniqueOrThrow({ where: { id: inAnHour.id } })).status).toBe('SUBMITTED');
    // The calendar can still move it.
    const calendar = await app.inject({ method: 'GET', url: `/api/v1/calendar?from=${new Date(now).toISOString()}&to=${new Date(now + 2 * 24 * 60 * MIN).toISOString()}`, headers: owner });
    expect(calendar.json().data.find((item: { id: string }) => item.id === inAnHour.id)).toMatchObject({ editable: true, onYouTube: true });

    // Moved: YouTube gets the new time; the caption can no longer change here.
    const later = new Date(now + 3 * 60 * MIN).toISOString();
    const moved = await app.inject({ method: 'PATCH', url: `/api/v1/publish-queue/${inAnHour.id}`, headers: owner, payload: { scheduledFor: later } });
    expect(moved.statusCode).toBe(200);
    const update = youtube.calls.find((call) => call.method === 'PUT' && call.url.endsWith('/youtube/v3/videos?part=status'))!;
    expect(JSON.parse(update.body)).toMatchObject({ id: 'yt123', status: { privacyStatus: 'private', publishAt: later } });
    expect((await prisma.publishPost.findUniqueOrThrow({ where: { id: inAnHour.id } })).scheduledFor?.toISOString()).toBe(later);
    const caption = await app.inject({ method: 'PATCH', url: `/api/v1/publish-queue/${inAnHour.id}`, headers: owner, payload: { captionText: 'New words' } });
    expect(caption.json().error).toBe('This Short is already on YouTube. Change its title and description in YouTube Studio.');
    const soon = await app.inject({ method: 'PATCH', url: `/api/v1/publish-queue/${inAnHour.id}`, headers: owner,
      payload: { scheduledFor: new Date(now + 5 * MIN).toISOString() } });
    expect(soon.json().error).toMatch(/^This post is already on YouTube waiting to go live\. Pick a time at least 20 minutes ahead/);

    // Cancelled: kept private on YouTube, so it never goes live.
    const cancelled = await app.inject({ method: 'POST', url: `/api/v1/publish-queue/${inAnHour.id}/cancel`, headers: owner });
    expect(cancelled.statusCode).toBe(200);
    const unscheduled = youtube.calls.filter((call) => call.method === 'PUT' && call.url.endsWith('/youtube/v3/videos?part=status')).at(-1)!;
    expect(JSON.parse(unscheduled.body).status).toEqual({ privacyStatus: 'private', selfDeclaredMadeForKids: false });
    expect(await prisma.publishPost.findUniqueOrThrow({ where: { id: inAnHour.id } }))
      .toMatchObject({ status: 'CANCELLED', errorMessage: 'Uploaded, but kept private on YouTube: it will not go live.' });
  });

  it('notes a refused thumbnail without failing the post, and reads YouTube status correctly', async () => {
    youtube.state.thumbnail = 403;
    expect(await setYouTubeThumbnail(credential, 'yt123', 'https://storage.example/media/a.jpg')).toBe('REFUSED');
    const main = await account('@second');
    const post = await scheduledPost(main.id, new Date(Date.now() - MIN));
    const result = await publishClipPost(prisma, post.id, workspaceId, false, true);
    expect(result?.post.status).toBe('SUBMITTED');
    // Due now, so it goes out as a normal public upload.
    const start = youtube.calls.find((call) => call.method === 'POST' && call.url.includes('/upload/youtube/v3/videos'))!;
    expect(JSON.parse(start.body).status).toEqual({ privacyStatus: 'public', selfDeclaredMadeForKids: false });
    expect(await prisma.publishAttempt.findFirst({ where: { postId: post.id } }))
      .toMatchObject({ outcome: 'SUBMITTED', errorCode: 'THUMBNAIL_NOT_ALLOWED' });

    youtube.state.videoStatus = { uploadStatus: 'processed', privacyStatus: 'public' };
    expect(await getDirectVideoStatus(credential, 'yt123')).toBe('published');
    youtube.state.videoStatus = { uploadStatus: 'processed', privacyStatus: 'private', publishAt: '2030-01-01T00:00:00Z' };
    expect(await getDirectVideoStatus(credential, 'yt123')).toBe('pending');
    youtube.state.videoStatus = { uploadStatus: 'rejected', privacyStatus: 'private' };
    expect(await getDirectVideoStatus(credential, 'yt123')).toBe('failed');
    await updateYouTubeSchedule(credential, 'yt123', null);
    await expect(submitDirectVideo(credential, 'https://storage.example/media/v.mp4', 'Caption', 'public', { publishAt: new Date('2030-01-01T00:00:00Z') }))
      .resolves.toBe('yt123');
  });
});
