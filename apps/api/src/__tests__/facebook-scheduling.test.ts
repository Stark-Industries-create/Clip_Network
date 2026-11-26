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
import { dueScheduledPosts, publishClipPost, reconcileSubmittedPosts } from '../engines/distribution/publish-clip.js';

const DB_PATH = join(process.cwd(), 'data', 'test-facebook-scheduling.db');
const DB_URL = `file:${DB_PATH.replace(/\\/g, '/')}`;
const MIN = 60_000;
const credential = { provider: 'facebook' as const, id: 'page1', accessToken: 'page-token', expiresAt: Date.now() + 24 * 3600_000 };

/** A Facebook Graph API (and storage) stand-in: records every request; answers like the real API. */
function fakeFacebook() {
  const calls: { method: string; url: string; body: URLSearchParams | null }[] = [];
  const state = { publishStatus: 'scheduled' };
  const fetcher = vi.fn(async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    calls.push({ method, url, body: init?.body instanceof URLSearchParams ? init.body : null });
    const body = init?.body instanceof URLSearchParams ? init.body : null;
    if (url.endsWith('/page1/video_reels') && body?.get('upload_phase') === 'start') {
      return Response.json({ video_id: 'fb555', upload_url: 'https://rupload.facebook.com/video-upload/v23.0/fb555' });
    }
    if (url.startsWith('https://rupload.facebook.com/')) return Response.json({ success: true });
    if (url.endsWith('/page1/video_reels') && body?.get('upload_phase') === 'finish') return Response.json({ success: true });
    if (method === 'GET' && url.includes('/fb555?fields=status')) {
      return Response.json({ status: { video_status: 'ready', publishing_phase: { status: 'complete', publish_status: state.publishStatus } } });
    }
    if (url.endsWith('/fb555') && (method === 'POST' || method === 'DELETE')) return Response.json({ success: true });
    return new Response('unexpected', { status: 500 });
  });
  return { calls, state, fetcher };
}

describe('Facebook native scheduling', () => {
  let prisma: PrismaClient;
  let app: ReturnType<typeof buildServer>;
  let owner: Record<string, string>;
  let workspaceId: string;
  let creatorId: string;
  let facebook: ReturnType<typeof fakeFacebook>;

  async function page(handle: string) {
    return prisma.socialAccount.create({ data: {
      workspaceId, platform: 'FACEBOOK_REELS', accountName: handle, accountHandle: handle, integrationMode: 'LIVE_OAUTH',
      directAccountId: handle, visibility: 'public', encryptedToken: encodeDirectCredential(credential),
    } });
  }
  async function scheduledPost(socialAccountId: string, at: Date) {
    const clip = await prisma.clipJob.create({ data: {
      workspaceId, creatorId, sourceUrl: 'u', title: 'Launch', startSec: 0, endSec: 30, durationSec: 30, transcript: 'x',
      executionStatus: 'COMPLETED', approvalStatus: 'APPROVED', compliancePassed: true, complianceScore: 95, complianceReportJson: '{}',
      layout: 'CENTER_CROP_9_16', captionStyle: 'CLEAN_MINIMAL', assScript: '', outputMp4Path: `workspaces/${workspaceId}/clips/c.mp4`,
      campaignEvaluatedAt: new Date(),
    } });
    return prisma.publishPost.create({ data: {
      workspaceId, clipJobId: clip.id, socialAccountId, idempotencyKey: `fb-${clip.id}`, platform: 'FACEBOOK_REELS',
      captionText: 'Launch day', status: 'SCHEDULED', scheduledFor: at,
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
      name: 'Page Owner', email: 'owner@page.test', password: 'Password123', workspaceName: 'Page Studio', termsAccepted: true,
    } });
    workspaceId = reg.json().data.workspace.id;
    owner = { authorization: `Bearer ${reg.json().data.token}`, 'x-workspace-id': workspaceId };
    creatorId = (await prisma.creatorAccount.create({ data: {
      workspaceId, handle: 'page', displayName: 'Page', platform: 'YOUTUBE', channelUrl: 'https://www.youtube.com/@page',
    } })).id;
  });

  beforeEach(() => {
    facebook = fakeFacebook();
    vi.stubGlobal('fetch', facebook.fetcher);
  });

  afterAll(async () => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    await app?.close();
    await prisma?.$disconnect();
    rmSync(DB_PATH, { force: true });
  });

  it('uploads a scheduled Reel ahead of time for Facebook to publish, moves it and removes it', async () => {
    const main = await page('My Page');
    const now = Date.now();
    const inAnHour = await scheduledPost(main.id, new Date(now + 60 * MIN));
    const tooSoon = await scheduledPost(main.id, new Date(now + 10 * MIN));
    const nextWeek = await scheduledPost(main.id, new Date(now + 7 * 24 * 60 * MIN));
    const due = (await dueScheduledPosts(prisma, workspaceId)).map((row) => row.id);
    expect(due).toContain(inAnHour.id);
    expect(due).not.toContain(tooSoon.id);
    expect(due).not.toContain(nextWeek.id);

    const result = await publishClipPost(prisma, inAnHour.id, workspaceId, false, true);
    expect(result?.dispatched).toBe(true);
    const finish = facebook.calls.find((call) => call.body?.get('upload_phase') === 'finish')!;
    expect(finish.body?.get('video_state')).toBe('SCHEDULED');
    expect(finish.body?.get('scheduled_publish_time')).toBe(String(Math.floor(inAnHour.scheduledFor!.getTime() / 1000)));
    const saved = await prisma.publishPost.findUniqueOrThrow({ where: { id: inAnHour.id } });
    expect(saved).toMatchObject({ status: 'SUBMITTED', externalPostId: 'fb555', directProvider: 'facebook', errorMessage: null });

    // Waiting on Facebook: not counted as posted yet; the calendar can still move it.
    await reconcileSubmittedPosts(prisma, workspaceId);
    expect((await prisma.publishPost.findUniqueOrThrow({ where: { id: inAnHour.id } })).status).toBe('SUBMITTED');
    const calendar = await app.inject({ method: 'GET', url: `/api/v1/calendar?from=${new Date(now).toISOString()}&to=${new Date(now + 2 * 24 * 60 * MIN).toISOString()}`, headers: owner });
    expect(calendar.json().data.find((item: { id: string }) => item.id === inAnHour.id)).toMatchObject({ editable: true, onYouTube: false, heldBy: 'Facebook' });

    const later = new Date(now + 3 * 60 * MIN);
    const moved = await app.inject({ method: 'PATCH', url: `/api/v1/publish-queue/${inAnHour.id}`, headers: owner, payload: { scheduledFor: later.toISOString() } });
    expect(moved.statusCode).toBe(200);
    const update = facebook.calls.find((call) => call.method === 'POST' && call.url === 'https://graph.facebook.com/v23.0/fb555')!;
    expect(update.body?.get('scheduled_publish_time')).toBe(String(Math.floor(later.getTime() / 1000)));
    const caption = await app.inject({ method: 'PATCH', url: `/api/v1/publish-queue/${inAnHour.id}`, headers: owner, payload: { captionText: 'New words' } });
    expect(caption.json().error).toBe('This Reel is already on Facebook. Change its description in Meta Business Suite.');

    // Cancelled: the unpublished Reel is deleted, so it never goes live.
    const cancelled = await app.inject({ method: 'POST', url: `/api/v1/publish-queue/${inAnHour.id}/cancel`, headers: owner });
    expect(cancelled.statusCode).toBe(200);
    expect(facebook.calls.some((call) => call.method === 'DELETE' && call.url === 'https://graph.facebook.com/v23.0/fb555')).toBe(true);
    expect(await prisma.publishPost.findUniqueOrThrow({ where: { id: inAnHour.id } }))
      .toMatchObject({ status: 'CANCELLED', errorMessage: 'Removed from Facebook before it went live.' });
  });

  it('posts at once when the time has come, as before', async () => {
    const main = await page('Second Page');
    const post = await scheduledPost(main.id, new Date(Date.now() - MIN));
    const result = await publishClipPost(prisma, post.id, workspaceId, false, true);
    expect(result?.post.status).toBe('SUBMITTED');
    const finish = facebook.calls.find((call) => call.body?.get('upload_phase') === 'finish')!;
    expect(finish.body?.get('video_state')).toBe('PUBLISHED');
    expect(finish.body?.has('scheduled_publish_time')).toBe(false);
  });
});
