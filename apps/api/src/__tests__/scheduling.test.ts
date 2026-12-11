import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdirSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { prismaClientFor } from '../db.js';
import { buildServer } from '../server.js';
import { dueScheduledPosts, MAX_PUBLISH_ATTEMPTS, publishClipPost, retryDelayMs } from '../engines/distribution/publish-clip.js';
import { dispatchSocialPublish } from '../integrations/publishing.js';

// Posting itself runs in test mode (simulated). Single tests swap in platform failures.
vi.mock('../integrations/publishing.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../integrations/publishing.js')>();
  return { ...actual, dispatchSocialPublish: vi.fn(actual.dispatchSocialPublish) };
});
const dispatch = vi.mocked(dispatchSocialPublish);

const DB_PATH = join(process.cwd(), 'data', 'test-scheduling.db');
const DB_URL = `file:${DB_PATH.replace(/\\/g, '/')}`;
const inHours = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString();

describe('Scheduling, retries and the calendar', () => {
  let prisma: PrismaClient;
  let app: ReturnType<typeof buildServer>;
  let owner: Record<string, string>;
  let workspaceId: string;
  let creatorId: string;
  let reelsId: string;
  let shortsId: string;

  async function teammate(role: string, email: string) {
    const reg = await app.inject({ method: 'POST', url: '/api/v1/auth/register', payload: {
      name: role, email, password: 'Password123', workspaceName: `${role} home`, termsAccepted: true,
    } });
    await prisma.workspaceMember.create({ data: { workspaceId, userId: reg.json().data.user.id, role } });
    return { authorization: `Bearer ${reg.json().data.token}`, 'x-workspace-id': workspaceId };
  }

  /** A finished clip routed to both accounts; returns the clip and its posts by platform. */
  async function routedClip(title: string) {
    const res = await app.inject({ method: 'POST', url: '/api/v1/clips/ingest', headers: owner, payload: {
      creatorId, sourceUrl: 'https://www.twitch.tv/videos/9', title, startSec: 0, endSec: 30,
      transcriptText: 'a clean clip about the launch window opening today.',
    } });
    expect(res.statusCode).toBe(201);
    const clipId = res.json().data.clip.id as string;
    const posts = await prisma.publishPost.findMany({ where: { clipJobId: clipId } });
    return {
      clipId,
      reels: posts.find((p) => p.platform === 'INSTAGRAM_REELS')?.id,
      shorts: posts.find((p) => p.platform === 'YOUTUBE_SHORTS')?.id,
    };
  }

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
    app = buildServer(prisma);
    await app.ready();
    const reg = await app.inject({ method: 'POST', url: '/api/v1/auth/register', payload: {
      name: 'Sched Owner', email: 'owner@sched.test', password: 'Password123', workspaceName: 'Schedule Studio', termsAccepted: true,
    } });
    owner = { authorization: `Bearer ${reg.json().data.token}` };
    workspaceId = reg.json().data.workspace.id;
    await prisma.workspace.update({ where: { id: workspaceId }, data: { monthlyClipLimit: 1000, planTier: 'PRO' } });
    const creator = await app.inject({ method: 'POST', url: '/api/v1/creators', headers: owner, payload: {
      handle: 'launchy', displayName: 'Launchy', platform: 'TWITCH', channelUrl: 'https://www.twitch.tv/launchy',
    } });
    creatorId = creator.json().data.id;
    for (const platform of ['INSTAGRAM_REELS', 'YOUTUBE_SHORTS'] as const) {
      const account = await app.inject({ method: 'POST', url: '/api/v1/social-accounts', headers: owner, payload: {
        platform, accountName: `Launchy ${platform}`, accountHandle: `@launchy_${platform.toLowerCase()}`,
      } });
      expect(account.statusCode).toBe(201);
      if (platform === 'INSTAGRAM_REELS') reelsId = account.json().data.id; else shortsId = account.json().data.id;
      const route = await app.inject({ method: 'POST', url: '/api/v1/routes', headers: owner,
        payload: { creatorId, socialAccountId: account.json().data.id, minComplianceScore: 0 } });
      expect(route.statusCode).toBe(201);
    }
  });

  afterAll(async () => {
    await app?.close();
    await prisma?.$disconnect();
    rmSync(DB_PATH, { force: true });
  });

  it('posts an approved clip at the chosen time, once, and records the attempt', async () => {
    const { clipId, reels } = await routedClip('Launch window');
    const past = await app.inject({ method: 'POST', url: `/api/v1/clips/${clipId}/decision`, headers: owner,
      payload: { decision: 'APPROVED', scheduledFor: new Date(Date.now() - 3_600_000).toISOString() } });
    expect(past.statusCode).toBe(400);
    expect(past.json().error).toBe('Pick a time in the future.');
    const rejectAt = await app.inject({ method: 'POST', url: `/api/v1/clips/${clipId}/decision`, headers: owner,
      payload: { decision: 'REJECTED', scheduledFor: inHours(2) } });
    expect(rejectAt.statusCode).toBe(400);

    const approve = await app.inject({ method: 'POST', url: `/api/v1/clips/${clipId}/decision`, headers: owner,
      payload: { decision: 'APPROVED', scheduledFor: inHours(2) } });
    expect(approve.statusCode).toBe(200);
    expect(approve.json().data.publishedPosts).toEqual([]);
    const scheduled = await prisma.publishPost.findUniqueOrThrow({ where: { id: reels! } });
    expect(scheduled.status).toBe('SCHEDULED');
    expect(await dueScheduledPosts(prisma, workspaceId)).toEqual([]);
    expect((await publishClipPost(prisma, reels!, workspaceId, false, true))!.dispatched).toBe(false);

    await prisma.publishPost.update({ where: { id: reels! }, data: { scheduledFor: new Date(Date.now() - 1000) } });
    expect((await dueScheduledPosts(prisma, workspaceId)).map((p) => p.id)).toContain(reels);
    const result = await publishClipPost(prisma, reels!, workspaceId, false, true);
    expect(result).toMatchObject({ dispatched: true, post: { status: 'PUBLISHED_SANDBOX', clipVersion: 1 } });
    const attempts = await prisma.publishAttempt.findMany({ where: { postId: reels! } });
    expect(attempts).toEqual([expect.objectContaining({ outcome: 'PUBLISHED', errorCode: null })]);
    expect((await prisma.socialAccount.findUniqueOrThrow({ where: { id: reelsId } })).lastPublishedAt).not.toBeNull();
    // Already out: never posted again.
    expect((await publishClipPost(prisma, reels!, workspaceId, false, true))!.dispatched).toBe(false);
    expect(await prisma.publishAttempt.count({ where: { postId: reels! } })).toBe(1);
  });

  it('keeps a time set during review and uses it on approval', async () => {
    const { clipId, shorts, reels } = await routedClip('Countdown');
    const at = inHours(5);
    const patch = await app.inject({ method: 'PATCH', url: `/api/v1/publish-queue/${shorts}`, headers: owner,
      payload: { scheduledFor: at, captionText: 'T-minus five hours #launch' } });
    expect(patch.statusCode).toBe(200);
    expect(patch.json().data).toMatchObject({ status: 'AWAITING_APPROVAL', captionText: 'T-minus five hours #launch' });
    const approve = await app.inject({ method: 'POST', url: `/api/v1/clips/${clipId}/decision`, headers: owner, payload: { decision: 'APPROVED' } });
    expect(approve.statusCode).toBe(200);
    expect(await prisma.publishPost.findUniqueOrThrow({ where: { id: shorts! } })).toMatchObject({ status: 'SCHEDULED', scheduledFor: new Date(at) });
    // The destination without a time posts at once.
    expect((await prisma.publishPost.findUniqueOrThrow({ where: { id: reels! } })).status).toBe('PUBLISHED_SANDBOX');

    const edited = await app.inject({ method: 'PATCH', url: `/api/v1/publish-queue/${reels}`, headers: owner, payload: { captionText: 'Too late' } });
    expect(edited.statusCode).toBe(409);
    const tooFar = await app.inject({ method: 'PATCH', url: `/api/v1/publish-queue/${shorts}`, headers: owner, payload: { scheduledFor: inHours(24 * 100) } });
    expect(tooFar.json().error).toBe('Pick a time within 90 days.');
    const cancel = await app.inject({ method: 'POST', url: `/api/v1/publish-queue/${shorts}/cancel`, headers: owner });
    expect(cancel.json().data.status).toBe('CANCELLED');
    expect((await app.inject({ method: 'POST', url: `/api/v1/publish-queue/${reels}/cancel`, headers: owner })).statusCode).toBe(409);
    expect(await prisma.auditLog.count({ where: { entityId: shorts!, action: { in: ['POST_UPDATED', 'POST_CANCELLED'] } } })).toBe(2);
  });

  it("keeps a destination's own time when the approval sets one for the rest", async () => {
    const { clipId, shorts, reels } = await routedClip('Two times');
    const own = inHours(30);
    await app.inject({ method: 'PATCH', url: `/api/v1/publish-queue/${shorts}`, headers: owner, payload: { scheduledFor: own } });
    const approval = inHours(4);
    await app.inject({ method: 'POST', url: `/api/v1/clips/${clipId}/decision`, headers: owner, payload: { decision: 'APPROVED', scheduledFor: approval } });
    expect((await prisma.publishPost.findUniqueOrThrow({ where: { id: shorts! } })).scheduledFor).toEqual(new Date(own));
    expect((await prisma.publishPost.findUniqueOrThrow({ where: { id: reels! } })).scheduledFor).toEqual(new Date(approval));
  });

  it('retries a post the platform certainly did not take, then gives up; never retries an uncertain one', async () => {
    const { clipId, reels, shorts } = await routedClip('Retry me');
    await prisma.clipJob.update({ where: { id: clipId }, data: { approvalStatus: 'APPROVED' } });
    dispatch.mockResolvedValueOnce({
      success: false, status: 'FAILED', executionMode: 'LIVE_OAUTH', retryable: true, errorCode: 'HTTP_429',
      errorMessage: 'The platform asked us to slow down. We\'ll try again shortly.',
    });
    const before = Date.now();
    const first = await publishClipPost(prisma, reels!, workspaceId);
    expect(first!.post).toMatchObject({ status: 'SCHEDULED', publishAttempts: 1 });
    expect(first!.post.errorMessage).toMatch(/^The platform asked us to slow down\. We'll try again shortly\. Trying again at \d\d:\d\d UTC\.$/);
    expect(first!.post.scheduledFor!.getTime() - before).toBeGreaterThanOrEqual(retryDelayMs(1) - 1000);
    expect(await prisma.publishAttempt.findFirst({ where: { postId: reels! } })).toMatchObject({ outcome: 'RETRY', errorCode: 'HTTP_429' });

    await prisma.publishPost.update({ where: { id: reels! }, data: { publishAttempts: MAX_PUBLISH_ATTEMPTS - 1, scheduledFor: new Date(Date.now() - 1000) } });
    dispatch.mockResolvedValueOnce({
      success: false, status: 'FAILED', executionMode: 'LIVE_OAUTH', retryable: true, errorCode: 'MEDIA_UPLOAD_FAILED',
      errorMessage: 'The platform could not accept the video.',
    });
    const last = await publishClipPost(prisma, reels!, workspaceId, false, true);
    expect(last!.post).toMatchObject({ status: 'FAILED', errorMessage: 'The platform could not accept the video. Gave up after 5 tries.' });

    dispatch.mockResolvedValueOnce({
      success: false, status: 'FAILED', executionMode: 'LIVE_OAUTH', needsReconciliation: true,
      errorMessage: 'Could not reach the platform. We\'ll try again.',
    });
    const uncertain = await publishClipPost(prisma, shorts!, workspaceId);
    expect(uncertain!.post).toMatchObject({ status: 'PUBLISHING', scheduledFor: null });
    expect(await prisma.publishAttempt.findFirst({ where: { postId: shorts! } })).toMatchObject({ outcome: 'UNCONFIRMED' });
  });

  it('holds posts to campaign platforms and daily limits', async () => {
    const campaign = await app.inject({ method: 'POST', url: '/api/v1/campaigns', headers: owner, payload: {
      name: 'Shorts only', status: 'ACTIVE', creatorIds: [creatorId], targetPlatforms: ['YOUTUBE_SHORTS'], maxPostsPerDay: 1,
    } });
    expect(campaign.statusCode).toBe(201);
    const campaignId = campaign.json().data.id as string;
    // Earlier tests already posted today; start the day count from zero.
    const earlier = new Date(Date.now() - 3 * 86_400_000);
    await prisma.publishPost.updateMany({ where: { workspaceId, status: { in: ['PUBLISHED_SANDBOX', 'PUBLISHING'] } }, data: { publishedAt: earlier, updatedAt: earlier } });

    const first = await routedClip('Only shorts one');
    expect(first.reels).toBeUndefined();
    expect(first.shorts).toBeDefined();
    const second = await routedClip('Only shorts two');
    for (const clip of [first, second]) await prisma.clipJob.update({ where: { id: clip.clipId }, data: { approvalStatus: 'APPROVED' } });
    expect((await publishClipPost(prisma, first.shorts!, workspaceId))!.post.status).toBe('PUBLISHED_SANDBOX');
    const held = await publishClipPost(prisma, second.shorts!, workspaceId);
    expect(held!.dispatched).toBe(false);
    expect(held!.post.status).toBe('SCHEDULED');
    expect(held!.post.errorMessage).toMatch(/^Waiting for \d{4}-\d\d-\d\d: the "Shorts only" campaign allows 1 post a day\.$/);
    expect(held!.post.scheduledFor!.getUTCHours()).toBe(0);
    expect(await prisma.publishAttempt.findFirst({ where: { postId: second.shorts! } })).toMatchObject({ outcome: 'DEFERRED', errorCode: 'CAMPAIGN_DAILY_LIMIT' });

    const from = new Date(Date.now() - 86_400_000).toISOString();
    const to = new Date(Date.now() + 3 * 86_400_000).toISOString();
    const calendar = await app.inject({ method: 'GET', url: `/api/v1/calendar?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}&campaignId=${campaignId}`, headers: owner });
    expect(calendar.statusCode).toBe(200);
    const items = calendar.json().data as { id: string; status: string; editable: boolean }[];
    const shown = new Map(items.map((i) => [i.id, [i.status, i.editable]]));
    expect(shown.get(first.shorts!)).toEqual(['PUBLISHED_SANDBOX', false]);
    expect(shown.get(second.shorts!)).toEqual(['SCHEDULED', true]);
    const byAccount = await app.inject({ method: 'GET', url: `/api/v1/calendar?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}&accountId=${reelsId}`, headers: owner });
    expect((byAccount.json().data as { account: { id: string } }[]).every((i) => i.account.id === reelsId)).toBe(true);
    const tooWide = await app.inject({ method: 'GET', url: `/api/v1/calendar?from=${encodeURIComponent(from)}&to=${encodeURIComponent(inHours(24 * 90))}`, headers: owner });
    expect(tooWide.statusCode).toBe(400);
    await prisma.campaign.update({ where: { id: campaignId }, data: { status: 'ENDED' } });
  });

  it('holds posts to the workspace posting pace, per platform', async () => {
    const earlier = new Date(Date.now() - 3 * 86_400_000);
    await prisma.publishPost.updateMany({ where: { workspaceId, status: { in: ['PUBLISHED_SANDBOX', 'PUBLISHING'] } }, data: { publishedAt: earlier, updatedAt: earlier } });
    await prisma.workspace.update({ where: { id: workspaceId }, data: { maxPostsPerDay: 1 } });
    try {
      const first = await routedClip('Paced one');
      const second = await routedClip('Paced two');
      for (const clip of [first, second]) await prisma.clipJob.update({ where: { id: clip.clipId }, data: { approvalStatus: 'APPROVED' } });
      expect((await publishClipPost(prisma, first.reels!, workspaceId))!.post.status).toBe('PUBLISHED_SANDBOX');
      // Another platform has its own count.
      expect((await publishClipPost(prisma, first.shorts!, workspaceId))!.post.status).toBe('PUBLISHED_SANDBOX');
      const held = await publishClipPost(prisma, second.reels!, workspaceId);
      expect(held!.dispatched).toBe(false);
      expect(held!.post.errorMessage).toMatch(/^Waiting for \d{4}-\d\d-\d\d: this workspace posts up to 1 post a day to each platform\.$/);
      expect(await prisma.publishAttempt.findFirst({ where: { postId: second.reels! } })).toMatchObject({ outcome: 'DEFERRED', errorCode: 'WORKSPACE_DAILY_LIMIT' });

      // A post the platform never confirmed may already be live: the limit never puts it on the schedule, where
      // the worker would post it again later with nobody checking.
      const third = await routedClip('Paced unconfirmed');
      await prisma.clipJob.update({ where: { id: third.clipId }, data: { approvalStatus: 'APPROVED' } });
      const unconfirmed = 'The platform did not confirm this post. Check the account before retrying.';
      await prisma.publishPost.update({ where: { id: third.reels! }, data: { status: 'FAILED', errorMessage: unconfirmed } });
      const kept = await publishClipPost(prisma, third.reels!, workspaceId);
      expect(kept!.dispatched).toBe(false);
      expect(kept!.post).toMatchObject({ status: 'FAILED', errorMessage: unconfirmed, scheduledFor: null });
    } finally {
      await prisma.workspace.update({ where: { id: workspaceId }, data: { maxPostsPerDay: null } });
    }
  });

  it('lets reviewers schedule but not editors, and manages default accounts', async () => {
    const { shorts } = await routedClip('Roles post');
    const operator = await teammate('OPERATOR', 'operator@sched.test');
    const editor = await teammate('EDITOR', 'editor@sched.test');
    expect((await app.inject({ method: 'PATCH', url: `/api/v1/publish-queue/${shorts}`, headers: editor, payload: { scheduledFor: inHours(3) } })).statusCode).toBe(403);
    expect((await app.inject({ method: 'PATCH', url: `/api/v1/publish-queue/${shorts}`, headers: operator, payload: { scheduledFor: inHours(3) } })).statusCode).toBe(200);

    const other = await app.inject({ method: 'POST', url: '/api/v1/social-accounts', headers: owner, payload: {
      platform: 'YOUTUBE_SHORTS', accountName: 'Second channel', accountHandle: '@second_channel',
    } });
    expect((await app.inject({ method: 'PATCH', url: `/api/v1/social-accounts/${shortsId}/default`, headers: owner, payload: { isDefault: true } })).statusCode).toBe(200);
    expect((await app.inject({ method: 'PATCH', url: `/api/v1/social-accounts/${other.json().data.id}/default`, headers: owner, payload: { isDefault: true } })).statusCode).toBe(200);
    const defaults = await prisma.socialAccount.findMany({ where: { workspaceId, platform: 'YOUTUBE_SHORTS', isDefault: true } });
    expect(defaults.map((a) => a.id)).toEqual([other.json().data.id]);
    // Accounts without a direct sign-in cannot be refreshed here.
    expect((await app.inject({ method: 'POST', url: `/api/v1/social-accounts/${shortsId}/refresh`, headers: owner })).statusCode).toBe(409);
  });
});
