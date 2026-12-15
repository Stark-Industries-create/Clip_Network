import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdirSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { prismaClientFor } from '../db.js';
import { buildServer } from '../server.js';
import { publishClipPost, releaseHeldPosts } from '../engines/distribution/publish-clip.js';
import { autoApproveClips } from '../engines/distribution/pipeline.js';
import { dispatchSocialPublish } from '../integrations/publishing.js';
import type { S3StorageConfig } from '../integrations/storage.js';
import { nextTask, releaseTask } from '../services/worker-pool.js';
import { PAUSED_MESSAGE, PAUSED_RETRY_MESSAGE, postingPaused, resetPostingPauseCache, setPostingPause } from '../services/posting-pause.js';
import { encodeDirectCredential } from '../integrations/direct-social.js';

// Posting runs in test mode (simulated); the spy shows whether anything was sent at all.
vi.mock('../integrations/publishing.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../integrations/publishing.js')>();
  return { ...actual, dispatchSocialPublish: vi.fn(actual.dispatchSocialPublish) };
});
const dispatch = vi.mocked(dispatchSocialPublish);

const DB_PATH = join(process.cwd(), 'data', 'test-posting-pause.db');
const DB_URL = `file:${DB_PATH.replace(/\\/g, '/')}`;
const storage: S3StorageConfig = { endpoint: 'https://storage.example', bucket: 'media', accessKeyId: 'k', secretAccessKey: 's', region: 'us-east-1' };
const UNCONFIRMED = 'The platform did not confirm this post. Check the account before retrying.';

describe('Global posting pause', () => {
  let prisma: PrismaClient;
  let app: ReturnType<typeof buildServer>;
  let owner: Record<string, string>;
  let admin: Record<string, string>;
  let workspaceId: string;
  let creatorId: string;

  async function register(name: string, email: string) {
    const res = await app.inject({ method: 'POST', url: '/api/v1/auth/register', payload: {
      name, email, password: 'Password123', workspaceName: `${name} home`, termsAccepted: true,
    } });
    expect(res.statusCode, res.body).toBe(201);
    return res.json().data as { token: string; user: { id: string }; workspace: { id: string } };
  }

  async function routedClip(title: string) {
    const res = await app.inject({ method: 'POST', url: '/api/v1/clips/ingest', headers: owner, payload: {
      creatorId, sourceUrl: 'https://www.twitch.tv/videos/9', title, startSec: 0, endSec: 30,
      transcriptText: 'a clean clip about the launch window opening today.',
    } });
    expect(res.statusCode, res.body).toBe(201);
    const clipId = res.json().data.clip.id as string;
    const posts = await prisma.publishPost.findMany({ where: { clipJobId: clipId } });
    return { clipId, postIds: posts.map((p) => p.id) };
  }

  const setPause = (paused: boolean, reason?: string) =>
    app.inject({ method: 'PUT', url: '/api/v1/admin/posting-pause', headers: admin, payload: { paused, ...(reason ? { reason } : {}) } });

  /** A finished clip and one post on it, made directly (for states the routes do not reach). */
  async function clipWithPost(clip: Record<string, unknown>, account: { id: string; platform: string }) {
    const job = await prisma.clipJob.create({ data: {
      workspaceId, creatorId, sourceUrl: 'u', title: 'Direct', startSec: 0, endSec: 30, durationSec: 30, transcript: 'x',
      executionStatus: 'COMPLETED', approvalStatus: 'AWAITING_APPROVAL', compliancePassed: true, complianceScore: 95, complianceReportJson: '{}',
      layout: 'CENTER_CROP_9_16', captionStyle: 'CLEAN_MINIMAL', assScript: '', ...clip,
    } });
    return prisma.publishPost.create({ data: {
      workspaceId, clipJobId: job.id, socialAccountId: account.id, idempotencyKey: `p-${job.id}`, platform: account.platform,
      captionText: 'Launch day', status: 'AWAITING_APPROVAL',
    } });
  }

  beforeAll(async () => {
    vi.stubEnv('ENCRYPTION_MASTER_KEY', 'a'.repeat(64));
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
    app = buildServer(prisma);
    await app.ready();

    const staff = await register('Staff', 'staff@pause.test');
    await prisma.user.update({ where: { id: staff.user.id }, data: { systemRole: 'SUPER_ADMIN', emailVerifiedAt: new Date() } });
    admin = { authorization: `Bearer ${staff.token}` };
    const reg = await register('Owner', 'owner@pause.test');
    owner = { authorization: `Bearer ${reg.token}` };
    workspaceId = reg.workspace.id;
    await prisma.workspace.update({ where: { id: workspaceId }, data: { monthlyClipLimit: 1000, planTier: 'PRO' } });
    const creator = await app.inject({ method: 'POST', url: '/api/v1/creators', headers: owner, payload: {
      handle: 'pausy', displayName: 'Pausy', platform: 'TWITCH', channelUrl: 'https://www.twitch.tv/pausy',
    } });
    creatorId = creator.json().data.id;
    for (const platform of ['INSTAGRAM_REELS', 'YOUTUBE_SHORTS'] as const) {
      const account = await app.inject({ method: 'POST', url: '/api/v1/social-accounts', headers: owner, payload: {
        platform, accountName: `Pausy ${platform}`, accountHandle: `@pausy_${platform.toLowerCase()}`,
      } });
      expect(account.statusCode).toBe(201);
      const route = await app.inject({ method: 'POST', url: '/api/v1/routes', headers: owner,
        payload: { creatorId, socialAccountId: account.json().data.id, minComplianceScore: 0 } });
      expect(route.statusCode).toBe(201);
    }
  });

  beforeEach(() => {
    dispatch.mockClear();
    resetPostingPauseCache();
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    await setPause(false);
    await app?.close();
    await prisma?.$disconnect();
    rmSync(DB_PATH, { force: true });
  });

  it('only staff can see or change the switch, and every change is audited', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/v1/admin/posting-pause', headers: owner })).statusCode).toBe(403);
    expect((await app.inject({ method: 'PUT', url: '/api/v1/admin/posting-pause', headers: owner, payload: { paused: true } })).statusCode).toBe(403);
    expect((await app.inject({ method: 'PUT', url: '/api/v1/admin/posting-pause', headers: admin, payload: { paused: 'yes' } })).statusCode).toBe(400);

    const initial = await app.inject({ method: 'GET', url: '/api/v1/admin/posting-pause', headers: admin });
    expect(initial.json().data).toMatchObject({ paused: false, reason: null });

    const paused = await setPause(true, 'Deploying');
    expect(paused.statusCode).toBe(200);
    expect(paused.json().data).toMatchObject({ paused: true, reason: 'Deploying' });
    const automation = await app.inject({ method: 'GET', url: '/api/v1/workspace/automation', headers: owner });
    expect(automation.json().data.postingPaused).toBe(true);

    await setPause(false);
    const audits = await prisma.auditLog.findMany({ where: { entityType: 'PostingPause' }, orderBy: { createdAt: 'asc' } });
    expect(audits.map((a) => a.action)).toEqual(['ADMIN_POSTING_PAUSED', 'ADMIN_POSTING_RESUMED']);
    expect((await prisma.postingPause.findUniqueOrThrow({ where: { id: 'global' } })).reason).toBeNull();
  });

  it('holds an approved clip: nothing is sent, nothing fails, and it posts once posting resumes', async () => {
    const { clipId, postIds } = await routedClip('Held while paused');
    await setPause(true);

    const approve = await app.inject({ method: 'POST', url: `/api/v1/clips/${clipId}/decision`, headers: owner, payload: { decision: 'APPROVED' } });
    expect(approve.statusCode).toBe(200);
    expect(approve.json().data.publishedPosts).toEqual([]);
    expect(approve.json().data.heldPosts).toHaveLength(2);
    expect(dispatch).not.toHaveBeenCalled();

    const held = await prisma.publishPost.findMany({ where: { id: { in: postIds } } });
    for (const post of held) {
      expect(post.status).toBe('SCHEDULED');
      expect(post.errorMessage).toBe(PAUSED_MESSAGE);
      expect(post.publishAttempts).toBe(0);
    }
    expect(await prisma.publishAttempt.count({ where: { postId: { in: postIds } } })).toBe(0);

    // "Post now" says why it did not go out, and still sends nothing.
    const now = await app.inject({ method: 'POST', url: `/api/v1/publish-queue/${postIds[0]}/publish`, headers: owner });
    expect(now.statusCode).toBe(409);
    expect(now.json().error).toBe(PAUSED_MESSAGE);

    // The worker's scheduled run is held too, and the worker takes no posting work at all.
    const run = await publishClipPost(prisma, postIds[0]!, workspaceId, false, true);
    expect(run).toMatchObject({ dispatched: false, paused: true });
    const task = await nextTask({ prisma, storage, queues: new Set(['publish']) });
    if (task) releaseTask(task);
    expect(task).toBeNull();
    expect(dispatch).not.toHaveBeenCalled();

    await setPause(false);
    resetPostingPauseCache();
    const resumed = await nextTask({ prisma, storage, queues: new Set(['publish']) });
    expect(resumed?.kind).toBe('PUBLISH');
    if (resumed) {
      await resumed.run();
      releaseTask(resumed);
    }
    expect(dispatch).toHaveBeenCalledTimes(1);
    const posted = await prisma.publishPost.findUniqueOrThrow({ where: { id: resumed!.subjectId } });
    expect(posted.status).toBe('PUBLISHED_SANDBOX');
  });

  it('never puts a post that may already be live on the schedule', async () => {
    const { clipId, postIds } = await routedClip('Maybe live');
    await prisma.clipJob.update({ where: { id: clipId }, data: { approvalStatus: 'APPROVED' } });
    await prisma.publishPost.update({ where: { id: postIds[0]! }, data: { status: 'FAILED', errorMessage: UNCONFIRMED } });
    await setPause(true);

    await publishClipPost(prisma, postIds[0]!, workspaceId);
    const post = await prisma.publishPost.findUniqueOrThrow({ where: { id: postIds[0]! } });
    expect(post.status).toBe('FAILED');
    expect(post.errorMessage).toBe(UNCONFIRMED);
    expect(dispatch).not.toHaveBeenCalled();
    await setPause(false);
  });

  it('tells a person to try again later when the post is not one the pause holds', async () => {
    const { clipId, postIds } = await routedClip('Retry later');
    await prisma.clipJob.update({ where: { id: clipId }, data: { approvalStatus: 'APPROVED' } });
    await prisma.publishPost.update({ where: { id: postIds[0]! }, data: { status: 'FAILED', errorMessage: 'Upload failed.' } });
    await setPause(true);

    const now = await app.inject({ method: 'POST', url: `/api/v1/publish-queue/${postIds[0]}/publish`, headers: owner });
    expect(now.statusCode).toBe(409);
    expect(now.json().error).toBe(PAUSED_RETRY_MESSAGE);
    // Nothing is saved on the post.
    expect((await prisma.publishPost.findUniqueOrThrow({ where: { id: postIds[0]! } })).errorMessage).toBe('Upload failed.');

    const adminRetry = await app.inject({ method: 'POST', url: `/api/v1/admin/publish-posts/${postIds[0]}/retry`, headers: admin });
    expect(adminRetry.statusCode).toBe(409);
    const jobRetry = await app.inject({ method: 'POST', url: `/api/v1/admin/jobs/POST/${postIds[0]}/retry`, headers: admin });
    expect(jobRetry.statusCode).toBe(409);
    expect(dispatch).not.toHaveBeenCalled();
    await setPause(false);
  });

  it('leaves a TikTok inbox post for a person to send, without promising it goes out on resume', async () => {
    const account = await prisma.socialAccount.create({ data: {
      workspaceId, platform: 'TIKTOK', accountName: 'tt', accountHandle: '@tt', integrationMode: 'LIVE_OAUTH', directAccountId: 'open-1',
      visibility: 'public', encryptedToken: encodeDirectCredential({ provider: 'tiktok', id: 'open1', accessToken: 't', refreshToken: 'r', expiresAt: Date.now() + 86_400_000 }),
    } });
    const post = await clipWithPost({ approvalStatus: 'APPROVED' }, account);
    await setPause(true);
    const result = await publishClipPost(prisma, post.id, workspaceId);
    expect(result?.dispatched).toBe(false);
    expect(result?.post.errorMessage).not.toBe(PAUSED_MESSAGE);
    expect((await prisma.publishPost.findUniqueOrThrow({ where: { id: post.id } })).status).toBe('AWAITING_APPROVAL');
    await setPause(false);
  });

  it('holds an automatic post on a clip nobody approved and sends it once posting resumes', async () => {
    const reels = await prisma.socialAccount.findFirstOrThrow({ where: { workspaceId, platform: 'INSTAGRAM_REELS' } });
    await prisma.socialAccount.update({ where: { id: reels.id }, data: { autoPublishApproved: true } });
    const post = await clipWithPost({ campaignAutoPublish: true, campaignEvaluatedAt: new Date() }, reels);
    await setPause(true);

    const held = await publishClipPost(prisma, post.id, workspaceId);
    expect(held).toMatchObject({ dispatched: false, paused: true });
    const waiting = await prisma.publishPost.findUniqueOrThrow({ where: { id: post.id } });
    expect(waiting).toMatchObject({ status: 'AWAITING_APPROVAL', errorMessage: PAUSED_MESSAGE, publishAttempts: 0 });
    expect((await app.inject({ method: 'GET', url: '/api/v1/admin/posting-pause', headers: admin })).json().data.waiting).toBeGreaterThan(0);

    await setPause(false);
    await vi.waitFor(async () => {
      expect((await prisma.publishPost.findUniqueOrThrow({ where: { id: post.id } })).status).toBe('PUBLISHED_SANDBOX');
    }, { timeout: 5000 });
    await prisma.socialAccount.update({ where: { id: reels.id }, data: { autoPublishApproved: false } });
  });

  it('keeps the pause note on held posts when posting is paused again part-way through the release', async () => {
    const reels = await prisma.socialAccount.findFirstOrThrow({ where: { workspaceId, platform: 'INSTAGRAM_REELS' } });
    await prisma.socialAccount.update({ where: { id: reels.id }, data: { autoPublishApproved: true } });
    const first = await clipWithPost({ campaignAutoPublish: true, campaignEvaluatedAt: new Date() }, reels);
    const second = await clipWithPost({ campaignAutoPublish: true, campaignEvaluatedAt: new Date() }, reels);
    await setPause(true);
    await publishClipPost(prisma, first.id, workspaceId);
    await publishClipPost(prisma, second.id, workspaceId);
    const staffId = (await prisma.user.findFirstOrThrow({ where: { email: 'staff@pause.test' } })).id;
    await setPostingPause(prisma, false, null, staffId);

    // Staff pause again while the first post is being tried.
    const released = await releaseHeldPosts(prisma, async (postId, ws) => {
      await setPostingPause(prisma, true, 'Again', staffId);
      return publishClipPost(prisma, postId, ws);
    });
    expect(released).toBe(0);
    for (const id of [first.id, second.id]) {
      expect(await prisma.publishPost.findUniqueOrThrow({ where: { id } })).toMatchObject({ status: 'AWAITING_APPROVAL', errorMessage: PAUSED_MESSAGE });
    }

    // The next resume (or worker upkeep tick) sends both.
    await setPostingPause(prisma, false, null, staffId);
    expect(await releaseHeldPosts(prisma, (postId, ws) => publishClipPost(prisma, postId, ws), 500, workspaceId)).toBe(2);
    for (const id of [first.id, second.id]) {
      expect((await prisma.publishPost.findUniqueOrThrow({ where: { id } })).status).toBe('PUBLISHED_SANDBOX');
    }
    await prisma.socialAccount.update({ where: { id: reels.id }, data: { autoPublishApproved: false } });
  });

  it('Autopilot approves nothing while paused', async () => {
    const { clipId } = await routedClip('Autopilot waits');
    await prisma.workspace.update({ where: { id: workspaceId }, data: { autoApproveAfterHours: 0 } });
    await setPause(true);
    expect(await autoApproveClips(prisma, workspaceId)).toEqual([]);
    expect((await prisma.clipJob.findUniqueOrThrow({ where: { id: clipId } })).approvalStatus).toBe('AWAITING_APPROVAL');
    await setPause(false);
    await prisma.workspace.update({ where: { id: workspaceId }, data: { autoApproveAfterHours: null } });
  });

  it('counts as paused when the switch cannot be read', async () => {
    const broken = { postingPause: { findUnique: () => Promise.reject(new Error('database down')) } } as unknown as PrismaClient;
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await postingPaused(broken)).toBe(true);
    spy.mockRestore();
  });
});
