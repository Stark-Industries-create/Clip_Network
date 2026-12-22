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
import { postRow } from '../engines/distribution/analytics.js';

const DB_PATH = join(process.cwd(), 'data', 'test-analytics.db');
const DB_URL = `file:${DB_PATH.replace(/\\/g, '/')}`;

describe('Analytics filters, honest totals and CSV', () => {
  let prisma: PrismaClient;
  let app: ReturnType<typeof buildServer>;
  let owner: Record<string, string>;
  let workspaceId: string;
  const creators: Record<string, string> = {};
  const accounts: Record<string, string> = {};
  let campaignId: string;

  async function routedPosts(creator: string, title: string) {
    const res = await app.inject({ method: 'POST', url: '/api/v1/clips/ingest', headers: owner, payload: {
      creatorId: creators[creator], sourceUrl: 'https://www.twitch.tv/videos/9', title, startSec: 0, endSec: 30,
      transcriptText: 'a clean clip about the launch window opening today.',
    } });
    expect(res.statusCode).toBe(201);
    const clipId = res.json().data.clip.id as string;
    return { clipId, posts: await prisma.publishPost.findMany({ where: { clipJobId: clipId } }) };
  }

  /** Marks a post as posted on a day with numbers from the platform (or sample numbers for a test post). */
  async function posted(postId: string, day: string, numbers: { views: number; likes: number; shares?: number; watch?: number } | null, live = true) {
    await prisma.publishPost.update({ where: { id: postId }, data: {
      status: live ? 'PUBLISHED_LIVE' : 'PUBLISHED_SANDBOX', publishedAt: new Date(`${day}T12:00:00.000Z`),
    } });
    if (numbers) {
      await prisma.postMetricSnapshot.create({ data: {
        workspaceId, publishPostId: postId, sourceMode: live ? 'LIVE_PLATFORM_API' : 'SANDBOX_SIMULATED',
        views: numbers.views, likes: numbers.likes, comments: 1, shares: numbers.shares ?? 0,
        watchTimeAvgSec: numbers.watch ?? 0, completionRatePct: live ? 0 : 64,
      } });
    }
  }

  const get = async (query = '') => {
    const res = await app.inject({ method: 'GET', url: `/api/v1/analytics${query}`, headers: owner });
    expect(res.statusCode).toBe(200);
    return res.json().data;
  };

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
      name: 'Stats Owner', email: 'owner@stats.test', password: 'Password123', workspaceName: 'Stats Studio', termsAccepted: true,
    } });
    workspaceId = reg.json().data.workspace.id;
    owner = { authorization: `Bearer ${reg.json().data.token}`, 'x-workspace-id': workspaceId };
    await prisma.workspace.update({ where: { id: workspaceId }, data: { monthlyClipLimit: 1000, planTier: 'PRO' } });
    for (const handle of ['alpha', 'bravo']) {
      const creator = await app.inject({ method: 'POST', url: '/api/v1/creators', headers: owner, payload: {
        handle, displayName: handle === 'alpha' ? 'Alpha' : 'Bravo', platform: 'TWITCH', channelUrl: `https://www.twitch.tv/${handle}`,
      } });
      creators[handle] = creator.json().data.id;
    }
    for (const platform of ['FACEBOOK_REELS', 'YOUTUBE_SHORTS'] as const) {
      const account = await app.inject({ method: 'POST', url: '/api/v1/social-accounts', headers: owner, payload: {
        platform, accountName: `Stats ${platform}`, accountHandle: `@stats_${platform.toLowerCase()}`,
      } });
      accounts[platform] = account.json().data.id;
      for (const creator of Object.values(creators)) {
        await app.inject({ method: 'POST', url: '/api/v1/routes', headers: owner,
          payload: { creatorId: creator, socialAccountId: account.json().data.id, minComplianceScore: 0 } });
      }
    }
    campaignId = (await prisma.campaign.create({ data: { workspaceId, name: 'Launch week' } })).id;

    // Alpha: a Facebook post with platform numbers on Nov 10, a Shorts post with platform numbers on Nov 20.
    const a = await routedPosts('alpha', 'Alpha launch');
    await posted(a.posts.find((p) => p.platform === 'FACEBOOK_REELS')!.id, '2026-11-10', { views: 1000, likes: 100, shares: 10, watch: 12.5 });
    await posted(a.posts.find((p) => p.platform === 'YOUTUBE_SHORTS')!.id, '2026-11-20', { views: 500, likes: 50, shares: 0 });
    await prisma.complianceResult.create({ data: { workspaceId, clipId: a.clipId, campaignId, status: 'PASSED', score: 100, ruleSetVersion: 1 } });
    // Bravo: a test post with sample numbers, and a real post still waiting for its numbers.
    const b = await routedPosts('bravo', 'Bravo test');
    await posted(b.posts.find((p) => p.platform === 'FACEBOOK_REELS')!.id, '2026-11-12', { views: 99_999, likes: 9_999 }, false);
    await posted(b.posts.find((p) => p.platform === 'YOUTUBE_SHORTS')!.id, '2026-11-21', null);
  });

  afterAll(async () => {
    await app?.close();
    await prisma?.$disconnect();
    rmSync(DB_PATH, { force: true });
  });

  it('lists the newest counted posts, and leaves out a comparison it cannot make', async () => {
    const data = await get();
    expect(data.recentPosts.map((post: { views: number }) => post.views)).toEqual([500, 1000]);
    expect(data.recentPosts.every((post: { usual: unknown }) => post.usual === null)).toBe(true);
    expect(data.totals.avgHookHoldPct).toBeNull();
  });

  it('counts only platform numbers and shows unreported ones as missing, not zero', async () => {
    const data = await get();
    expect(data.totals).toMatchObject({
      totalViews: 1500, totalLikes: 150, totalShares: 10, avgWatchTimeSec: 12.5, avgCompletionRatePct: null,
      postsWithPlatformNumbers: 2, samplePostsCount: 1, waitingForNumbersCount: 1, publishedCount: 4,
    });
    expect(data.scope).toBe('MIXED_TELEMETRY');
    const shorts = data.topPosts.find((p: { platform: string; source: string }) => p.platform === 'YOUTUBE_SHORTS' && p.source === 'PLATFORM');
    // YouTube does not report shares or watch time; no platform reports completion.
    expect(shorts).toMatchObject({ views: 500, shares: null, watchTimeAvgSec: null, completionRatePct: null });
    const waiting = data.topPosts.find((p: { source: string }) => p.source === 'WAITING');
    expect(waiting).toMatchObject({ views: null, likes: null });
    // Sample rows are listed last and never feed the charts.
    expect(data.topPosts.at(-1).source).toBe('SAMPLE');
    expect(data.platformBreakdown.map((row: { platform: string }) => row.platform).sort()).toEqual(['FACEBOOK_REELS', 'YOUTUBE_SHORTS']);
    expect(data.platformBreakdown.find((row: { platform: string }) => row.platform === 'YOUTUBE_SHORTS').shares).toBeNull();
    expect(data.timeSeries).toEqual([
      { label: '2026-11-10', posts: 1, views: 1000, likes: 100, comments: expect.any(Number), shares: 10 },
      { label: '2026-11-20', posts: 1, views: 500, likes: 50, comments: expect.any(Number), shares: 0 },
    ]);
    expect(data.filterOptions.campaigns).toContainEqual({ id: campaignId, name: 'Launch week' });
  });

  it('gives one row per posting account and the time of each counted post', async () => {
    const data = await get();
    // Only posts with platform numbers count: the sample post and the post still waiting are left out.
    expect(data.accountBreakdown).toHaveLength(2);
    expect(data.accountBreakdown[0]).toMatchObject({ platform: 'FACEBOOK_REELS', posts: 1, views: 1000, likes: 100 });
    // Both posts are weeks old, so there is no this-week against last-week trend to show.
    expect(data.accountBreakdown.every((row: { weekChangePct: number | null }) => row.weekChangePct === null)).toBe(true);
    expect(data.postTimes).toEqual(expect.arrayContaining([
      { publishedAt: '2026-11-10T12:00:00.000Z', views: 1000 },
      { publishedAt: '2026-11-20T12:00:00.000Z', views: 500 },
    ]));
    expect(data.postTimes).toHaveLength(2);
  });

  it('filters by date, platform, creator, account and campaign', async () => {
    expect((await get('?from=2026-11-15&to=2026-11-20')).totals).toMatchObject({ totalViews: 500, publishedCount: 1 });
    // The end day is included whole.
    expect((await get('?to=2026-11-10')).totals.totalViews).toBe(1000);
    expect((await get('?platform=FACEBOOK_REELS')).totals).toMatchObject({ totalViews: 1000, samplePostsCount: 1 });
    expect((await get(`?accountId=${accounts.YOUTUBE_SHORTS}`)).totals).toMatchObject({ totalViews: 500, waitingForNumbersCount: 1 });
    const bravo = await get(`?creatorId=${creators.bravo}`);
    expect(bravo.totals).toMatchObject({ totalViews: null, totalClips: 1, samplePostsCount: 1 });
    expect(bravo.byCreator).toHaveLength(1);
    expect((await get(`?campaignId=${campaignId}`)).totals).toMatchObject({ totalViews: 1500, totalClips: 1, samplePostsCount: 0 });
    // Empty values mean no filter; bad ones are refused in plain words.
    expect((await get('?platform=&creatorId=')).totals.totalViews).toBe(1500);
    const backwards = await app.inject({ method: 'GET', url: '/api/v1/analytics?from=2026-11-20&to=2026-11-01', headers: owner });
    expect(backwards.statusCode).toBe(400);
    expect(backwards.json().error).toBe('The start date must be on or before the end date.');
    const other = await app.inject({ method: 'GET', url: '/api/v1/analytics?platform=MYSPACE', headers: owner });
    expect(other.statusCode).toBe(400);
  });

  it('exports one CSV row per published post with the same filters', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/analytics/export?from=2026-11-01&to=2026-11-30', headers: owner });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toContain('text/csv');
    expect(res.headers['content-disposition']).toMatch(/attachment; filename="clip-network-analytics-\d{4}-\d{2}-\d{2}\.csv"/);
    const lines = res.body.split('\r\n');
    expect(lines[0]).toBe('Posted (UTC),Clip,Creator,Platform,Account,Views,Likes,Comments,Shares,Average watch time (s),Watched to the end (%),Numbers from,Numbers checked (UTC)');
    expect(lines).toHaveLength(5);
    // A handle starting with @ is kept as text in spreadsheets.
    expect(lines[1]).toContain("Alpha launch,Alpha,Facebook Reels,'@stats_facebook_reels,1000,100,1,10,12.5,,Platform");
    // Sample numbers are left out of the export.
    const sample = lines.find((line: string) => line.includes('Test post'))!;
    expect(sample).not.toContain('99999');
    expect(sample).toContain(',,,,,,,Test post (sample numbers left out)');
    const shortsOnly = await app.inject({ method: 'GET', url: '/api/v1/analytics/export?platform=YOUTUBE_SHORTS', headers: owner });
    expect(shortsOnly.body.split('\r\n')).toHaveLength(3);
  });

  it('compares a new post with the account at the same age, whatever the date filter', async () => {
    const stage = (publishPostId: string, views: number) => prisma.postMetricSnapshot.create({ data: {
      workspaceId, publishPostId, sourceMode: 'LIVE_PLATFORM_API', stage: 1, views, hookHoldPct: 70,
    } });
    const ids: string[] = [];
    for (const [i, views] of [100, 200, 300, 500].entries()) {
      const { posts } = await routedPosts('alpha', `Usual ${i}`);
      const id = posts.find((p) => p.platform === 'YOUTUBE_SHORTS')!.id;
      await posted(id, `2026-12-0${i + 1}`, null);
      await stage(id, views);
      ids.push(id);
    }
    const data = await get('?from=2026-12-04&to=2026-12-04');
    expect(data.recentPosts).toHaveLength(1);
    expect(data.recentPosts[0]).toMatchObject({ postId: ids[3], usual: { hours: 24, views: 500, usualViews: 200, changePct: 150, comparedWith: 3 } });
    expect(data.totals.avgHookHoldPct).toBe(70);
  });
});

describe('postRow', () => {
  const post = (platform: string, snapshot: Record<string, unknown>) => ({
    id: 'p1', clipJobId: 'c1', status: 'PUBLISHED_LIVE', platform, publishedAt: null, metricsCheckedAt: null, metricsError: null,
    clipJob: { title: 'A clip', creator: { displayName: 'Creator' } }, socialAccount: { accountHandle: '@a' },
    metricSnapshots: [{
      sourceMode: 'LIVE_PLATFORM_API', views: 2000, likes: 10, comments: 1, shares: 9, watchTimeAvgSec: 0, completionRatePct: 0,
      metricsVersion: 1, sharesReported: true, avgViewPct: null, skipRatePct: null, ...snapshot,
    }],
  }) as unknown as Parameters<typeof postRow>[0];

  it('shows YouTube shares only when the newer fetcher read them from Analytics', () => {
    expect(postRow(post('YOUTUBE_SHORTS', {})).shares).toBeNull();
    expect(postRow(post('YOUTUBE_SHORTS', { metricsVersion: 2, sharesReported: false })).shares).toBeNull();
    expect(postRow(post('YOUTUBE_SHORTS', { metricsVersion: 2, sharesReported: true })).shares).toBe(9);
  });

  it('passes on how much was watched and the swipe-away rate, null when not reported', () => {
    expect(postRow(post('INSTAGRAM_REELS', { avgViewPct: 41.5, skipRatePct: 37 }))).toMatchObject({ avgViewPct: 41.5, skipRatePct: 37 });
    expect(postRow(post('TIKTOK', {}))).toMatchObject({ avgViewPct: null, skipRatePct: null });
  });
});
