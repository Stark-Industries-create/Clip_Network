import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdirSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { prismaClientFor } from '../db.js';
import { buildServer } from '../server.js';

const DB_PATH = join(process.cwd(), 'data', 'test-post-clip.db');
const DB_URL = `file:${DB_PATH.replace(/\\/g, '/')}`;

describe('Post a clip to picked accounts', () => {
  let prisma: PrismaClient;
  let app: ReturnType<typeof buildServer>;
  let owner: Record<string, string>;
  let workspaceId: string;
  let creatorId: string;
  let shorts: string;
  let reels: string;

  async function clip(title: string) {
    const res = await app.inject({ method: 'POST', url: '/api/v1/clips/ingest', headers: owner, payload: {
      creatorId, sourceUrl: 'https://www.twitch.tv/videos/9', title, startSec: 0, endSec: 30,
      transcriptText: 'a clean clip about the launch window opening today.',
    } });
    expect(res.statusCode).toBe(201);
    return res.json().data.clip.id as string;
  }
  const post = (clipId: string, payload: Record<string, unknown>) =>
    app.inject({ method: 'POST', url: `/api/v1/clips/${clipId}/posts`, headers: owner, payload });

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
      name: 'Poster', email: 'owner@post-clip.test', password: 'Password123', workspaceName: 'Post Studio', termsAccepted: true,
    } });
    workspaceId = reg.json().data.workspace.id;
    owner = { authorization: `Bearer ${reg.json().data.token}`, 'x-workspace-id': workspaceId };
    await prisma.workspace.update({ where: { id: workspaceId }, data: { monthlyClipLimit: 1000, planTier: 'PRO' } });
    const creator = await app.inject({ method: 'POST', url: '/api/v1/creators', headers: owner, payload: {
      handle: 'poster', displayName: 'Poster', platform: 'TWITCH', channelUrl: 'https://www.twitch.tv/poster',
    } });
    creatorId = creator.json().data.id;
    const account = async (platform: string, handle: string) => (await app.inject({ method: 'POST', url: '/api/v1/social-accounts', headers: owner,
      payload: { platform, accountName: handle, accountHandle: handle } })).json().data.id as string;
    shorts = await account('YOUTUBE_SHORTS', '@post_shorts');
    reels = await account('INSTAGRAM_REELS', '@post_reels');
  });

  afterAll(async () => {
    await app?.close();
    await prisma?.$disconnect();
    rmSync(DB_PATH, { force: true });
  });

  it('readies posts on a clip in review without a posting rule, and they post when it is approved', async () => {
    const id = await clip('In review');
    expect(await prisma.publishPost.count({ where: { clipJobId: id } })).toBe(0);

    const res = await post(id, { socialAccountIds: [shorts, reels], captionText: 'Watch this' });
    expect(res.statusCode).toBe(201);
    expect(res.json().data).toMatchObject({ created: 2, skipped: 0, published: 0, waitingForApproval: true });
    const posts = await prisma.publishPost.findMany({ where: { clipJobId: id } });
    expect(posts.map((p) => p.status)).toEqual(['AWAITING_APPROVAL', 'AWAITING_APPROVAL']);
    expect(posts.every((p) => p.captionText === 'Watch this')).toBe(true);

    // Asking again adds nothing twice.
    expect((await post(id, { socialAccountIds: [shorts] })).json().data).toMatchObject({ created: 0, skipped: 1 });

    const decided = await app.inject({ method: 'POST', url: `/api/v1/clips/${id}/decision`, headers: owner, payload: { decision: 'APPROVED' } });
    expect(decided.statusCode).toBe(200);
    expect(decided.json().data.publishedPosts.length).toBe(2);
  });

  it('posts an approved clip at once, or schedules it, and can route the creator for later clips', async () => {
    const now = await clip('Approved now');
    await prisma.clipJob.update({ where: { id: now }, data: { approvalStatus: 'APPROVED' } });
    const sent = await post(now, { socialAccountIds: [shorts], alsoRouteFuture: true });
    expect(sent.json().data).toMatchObject({ created: 1, published: 1, routed: 1, waitingForApproval: false });
    expect(await prisma.creatorRouteRule.count({ where: { creatorId, socialAccountId: shorts, enabled: true } })).toBe(1);
    // A rule that already exists is not added again.
    expect((await post(await clip('Next'), { socialAccountIds: [shorts], alsoRouteFuture: true })).json().data.routed).toBe(0);

    const later = await clip('Approved later');
    await prisma.clipJob.update({ where: { id: later }, data: { approvalStatus: 'APPROVED' } });
    const at = new Date(Date.now() + 3 * 60 * 60_000).toISOString();
    const scheduled = await post(later, { socialAccountIds: [reels], scheduledFor: at });
    expect(scheduled.json().data).toMatchObject({ created: 1, published: 0, scheduledFor: at });
    expect(await prisma.publishPost.findFirst({ where: { clipJobId: later, socialAccountId: reels } })).toMatchObject({ status: 'SCHEDULED' });
  });

  it('gives each account its own title when no caption is written, with the hashtags its rule adds', async () => {
    const rule = await prisma.creatorRouteRule.findFirstOrThrow({ where: { creatorId, socialAccountId: shorts } });
    const patch = (hashtags: unknown) => app.inject({ method: 'PATCH', url: `/api/v1/routes/${rule.id}`, headers: owner, payload: { hashtags } });
    expect((await patch(['not a tag'])).statusCode).toBe(400);
    expect((await patch('#shorts')).statusCode).toBe(400);
    expect((await patch(['#shorts', '#Shorts', '#daily'])).json().data.hashtags).toEqual(['#shorts', '#daily']);
    // The caption layout can quote a line of the clip; an unknown placeholder is refused, and the layout is put back.
    const layout = (captionTemplate: unknown) => app.inject({ method: 'PATCH', url: `/api/v1/routes/${rule.id}`, headers: owner, payload: { captionTemplate } });
    expect((await layout('{hook} {caption}')).statusCode).toBe(400);
    expect((await layout('{hook}\n\n{quote}\n\n{tags}')).json().data.captionTemplate).toBe('{hook}\n\n{quote}\n\n{tags}');
    expect((await layout('{hook} {tags}')).json().data.captionTemplate).toBe('{hook} {tags}');
    await prisma.creatorRouteRule.update({ where: { id: rule.id }, data: { enabled: false } });

    const id = await clip('Launch window');
    expect((await post(id, { socialAccountIds: [shorts, reels] })).json().data).toMatchObject({ created: 2 });
    const captions = new Map((await prisma.publishPost.findMany({ where: { clipJobId: id } })).map((p) => [p.socialAccountId, p.captionText]));
    expect(new Set([...captions.values()].map((caption) => caption.split(' #')[0])).size).toBe(2);
    expect([...captions.values()].every((caption) => caption.includes('Launch window'))).toBe(true);
    expect(captions.get(shorts)).toContain('#shorts #daily');
    expect(captions.get(reels)).not.toContain('#shorts');

    // Nobody typed the creator's name into the title, so a banned one is never added.
    await prisma.creatorAccount.update({ where: { id: creatorId }, data: { bannedKeywordsJson: '["poster"]' } });
    const banned = await clip('Launch again');
    expect((await post(banned, { socialAccountIds: [shorts, reels] })).json().data).toMatchObject({ created: 2 });
    const plain = await prisma.publishPost.findMany({ where: { clipJobId: banned } });
    expect(plain.every((p) => p.captionText.startsWith('Launch again') && !/poster/i.test(p.captionText))).toBe(true);
    await prisma.creatorAccount.update({ where: { id: creatorId }, data: { bannedKeywordsJson: '[]' } });
  });

  it('shows the captions first, then posts exactly the words given for each account', async () => {
    const id = await clip('Preview me');
    const preview = (socialAccountIds: string[], headers = owner) =>
      app.inject({ method: 'POST', url: `/api/v1/clips/${id}/posts/preview`, headers, payload: { socialAccountIds } });
    const shown = (await preview([reels, shorts])).json().data.captions as Record<string, string>;
    expect(Object.keys(shown)).toEqual([reels, shorts]);
    expect(shown[reels]!.split(' #')[0]).toBe('Preview me');
    expect(shown[shorts]!.split(' #')[0]).not.toBe('Preview me');
    expect(await prisma.publishPost.count({ where: { clipJobId: id } })).toBe(0);
    expect((await preview([])).statusCode).toBe(400);

    expect((await post(id, { socialAccountIds: [reels, shorts], captions: { [reels]: ' ' } })).json().error).toBe('Write a title for every account.');
    // Words for one account only: the other gets an automatic caption.
    expect((await post(id, { socialAccountIds: [reels, shorts], captions: { [reels]: 'Mine #own' } })).json().data).toMatchObject({ created: 2 });
    const saved = new Map((await prisma.publishPost.findMany({ where: { clipJobId: id } })).map((p) => [p.socialAccountId, p.captionText]));
    expect(saved.get(reels)).toBe('Mine #own');
    expect(saved.get(shorts)).toContain('Preview me');
    // Nothing to write for accounts that already have the clip.
    expect((await preview([reels, shorts])).json().data.captions).toEqual({});

    const other = await app.inject({ method: 'POST', url: '/api/v1/auth/register', payload: {
      name: 'Other', email: 'other@post-clip.test', password: 'Password123', workspaceName: 'Other Studio', termsAccepted: true,
    } });
    expect((await preview([reels], { authorization: `Bearer ${other.json().data.token}` })).statusCode).toBe(404);
  });

  it('lists only the posts still on their way or failed when asked for the open ones', async () => {
    const id = await clip('Going out');
    await post(id, { socialAccountIds: [shorts, reels] });
    const rows = await prisma.publishPost.findMany({ where: { clipJobId: id } });
    const at = new Date(Date.now() + 3_600_000);
    await prisma.publishPost.update({ where: { id: rows[0]!.id }, data: { status: 'SCHEDULED', scheduledFor: at } });
    await prisma.publishPost.update({ where: { id: rows[1]!.id }, data: { status: 'CANCELLED' } });
    const open = async () => {
      const res = await app.inject({ method: 'GET', url: '/api/v1/publish-queue?open=1', headers: owner });
      expect(res.statusCode).toBe(200);
      return (res.json().data as { id: string; status: string; scheduledFor: string; accountHandle: string; clip: { id: string; title: string } }[])
        .filter((p) => p.clip.id === id);
    };
    const listed = await open();
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({ id: rows[0]!.id, status: 'SCHEDULED', scheduledFor: at.toISOString(), clip: { id, title: 'Going out' } });
    expect(listed[0]!.accountHandle).toBeTruthy();
    // Nothing secret comes along with it.
    expect(JSON.stringify(listed)).not.toContain('encryptedToken');
    await prisma.publishPost.update({ where: { id: rows[0]!.id }, data: { status: 'PUBLISHED' } });
    expect(await open()).toEqual([]);
  });

  it('posts again to an account whose post was cancelled, unless that post may be live', async () => {
    const cancel = (postId: string) => app.inject({ method: 'POST', url: `/api/v1/publish-queue/${postId}/cancel`, headers: owner });
    const id = await clip('Called off');
    await post(id, { socialAccountIds: [shorts, reels] });
    const rows = await prisma.publishPost.findMany({ where: { clipJobId: id } });
    const of = (accountId: string) => rows.find((p) => p.socialAccountId === accountId)!.id;
    // The upload to one account was never confirmed, so it may be live.
    const unconfirmed = 'The platform did not confirm this post. Check the account before retrying.';
    await prisma.publishPost.update({ where: { id: of(reels) }, data: { status: 'FAILED', errorMessage: unconfirmed } });
    await prisma.publishAttempt.create({ data: { workspaceId, postId: of(reels), outcome: 'UNCONFIRMED', startedAt: new Date(), finishedAt: new Date() } });
    for (const account of [shorts, reels]) expect((await cancel(of(account))).statusCode).toBe(200);
    // A second click says the same, not that the post went out.
    expect((await cancel(of(shorts))).statusCode).toBe(200);
    expect((await prisma.publishPost.findUniqueOrThrow({ where: { id: of(reels) } })).errorMessage).toBe(unconfirmed);

    expect((await post(id, { socialAccountIds: [shorts, reels] })).json().data).toMatchObject({ created: 1, skipped: 1 });
    const now = await prisma.publishPost.findMany({ where: { clipJobId: id } });
    expect(now.find((p) => p.socialAccountId === shorts)).toMatchObject({ status: 'AWAITING_APPROVAL' });
    expect(now.find((p) => p.socialAccountId === reels)).toMatchObject({ id: of(reels), status: 'CANCELLED' });
  });

  it('approving a clip whose accounts were picked with a time adds no other account', async () => {
    await prisma.creatorRouteRule.updateMany({ where: { creatorId, socialAccountId: shorts }, data: { enabled: false } });
    const id = await clip('Only Reels');
    const at = new Date(Date.now() + 3 * 3600_000).toISOString();
    await post(id, { socialAccountIds: [reels], scheduledFor: at });
    await prisma.creatorRouteRule.updateMany({ where: { creatorId, socialAccountId: shorts }, data: { enabled: true } });
    expect((await app.inject({ method: 'POST', url: `/api/v1/clips/${id}/decision`, headers: owner, payload: { decision: 'APPROVED' } })).statusCode).toBe(200);
    expect((await prisma.publishPost.findMany({ where: { clipJobId: id } })).map((p) => [p.socialAccountId, p.status])).toEqual([[reels, 'SCHEDULED']]);
    await prisma.creatorRouteRule.updateMany({ where: { creatorId, socialAccountId: shorts }, data: { enabled: false } });
  });

  it('a Stop that arrives after the clip is finished leaves the clip alone', async () => {
    const id = await clip('Just finished');
    const stop = (payload?: Record<string, unknown>) => app.inject({ method: 'POST', url: `/api/v1/clips/${id}/cancel`, headers: owner, ...(payload ? { payload } : {}) });
    expect((await stop({ onlyIfMaking: true })).statusCode).toBe(409);
    expect((await prisma.clipJob.findUniqueOrThrow({ where: { id } })).executionStatus).toBe('COMPLETED');
    expect((await stop()).statusCode).toBe(200);
  });

  it('shows a post held by YouTube until its time as scheduled on the video page', async () => {
    const id = await clip('Held');
    await post(id, { socialAccountIds: [shorts] });
    const video = await prisma.channelVideo.create({ data: { workspaceId, creatorId, externalVideoId: 'held-1', title: 'Held', videoUrl: 'https://www.twitch.tv/videos/91', durationSec: 60, detectionStatus: 'CLIPPED' } });
    await prisma.clipJob.update({ where: { id }, data: { sourceVideoId: video.id, approvalStatus: 'APPROVED' } });
    const held = { status: 'SUBMITTED', directProvider: 'youtube', externalPostId: 'yt-held' };
    const status = async (scheduledFor: Date) => {
      await prisma.publishPost.updateMany({ where: { clipJobId: id }, data: { ...held, scheduledFor } });
      return (await app.inject({ method: 'GET', url: `/api/v1/monitor/videos/${video.id}/details`, headers: owner })).json().data.clips[0].publishPosts[0];
    };
    const shown = await status(new Date(Date.now() + 3600_000));
    expect(shown).toMatchObject({ status: 'SCHEDULED', accountHandle: '@post_shorts' });
    expect(shown).not.toHaveProperty('externalPostId');
    expect(await status(new Date(Date.now() - 1000))).toMatchObject({ status: 'SUBMITTED' });
  });

  it('refuses what cannot be posted', async () => {
    const id = await clip('Checks');
    expect((await post(id, { socialAccountIds: [] })).json().error).toBe('Pick at least one account.');
    expect((await post(id, { socialAccountIds: ['missing'] })).statusCode).toBe(404);
    expect((await post(id, { socialAccountIds: [shorts], scheduledFor: '2001-01-01T00:00:00.000Z' })).statusCode).toBe(400);
    await prisma.socialAccount.update({ where: { id: reels }, data: { status: 'NEEDS_RECONNECT' } });
    expect((await post(id, { socialAccountIds: [reels] })).json().error).toBe('Sign in to @post_reels again before posting to it.');
    await prisma.socialAccount.update({ where: { id: reels }, data: { status: 'CONNECTED' } });
    await prisma.clipJob.update({ where: { id }, data: { approvalStatus: 'REJECTED' } });
    expect((await post(id, { socialAccountIds: [shorts] })).statusCode).toBe(409);
    expect((await app.inject({ method: 'POST', url: '/api/v1/clips/nope/posts', headers: owner, payload: { socialAccountIds: [shorts] } })).statusCode).toBe(404);
  });
});
