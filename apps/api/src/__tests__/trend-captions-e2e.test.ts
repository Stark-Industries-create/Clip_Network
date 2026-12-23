import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdirSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { prismaClientFor } from '../db.js';
import { creatorTrends, resetTrendSourceState } from '../engines/trends/trend-source.js';
import { ensureRoutePosts } from '../engines/distribution/publish-clip.js';
import { refreshWaitingCaptions, resetCaptionRefresh } from '../engines/trends/refresh-captions.js';
import type { FetchLike } from '../engines/trends/google-trends.js';
import { buildServer } from '../server.js';

const DB_PATH = join(process.cwd(), 'data', 'test-trend-captions.db');
const DB_URL = `file:${DB_PATH.replace(/\\/g, '/')}`;

/** Google Trends answers in the shape the live endpoints returned for "ishowspeed" (past week, YouTube Search). */
const EXPLORE = `)]}'\n${JSON.stringify({ widgets: [
  { id: 'TIMESERIES', token: 'ts', request: {} },
  { id: 'RELATED_QUERIES', token: 'rq-token', request: { restriction: { complexKeywordsRestriction: { keyword: [{ type: 'BROAD', value: 'ishowspeed' }] } }, keywordType: 'QUERY', language: 'en' } },
] })}`;
const RELATED = `)]}',\n${JSON.stringify({ default: { rankedList: [
  { rankedKeyword: [
    { query: 'ishowspeed gta', value: 100, formattedValue: '100' },
    { query: 'speed', value: 57, formattedValue: '57' },
    { query: 'ishowspeed china', value: 70, formattedValue: '70' },
  ] },
  { rankedKeyword: [
    { query: 'ishowspeed married', value: 2300, formattedValue: '+2,300%' },
    { query: 'ishowspeed speaking chinese', value: 1600, formattedValue: '+1,600%' },
    { query: 'ishowspeed mandarin', value: 900, formattedValue: '+900%' },
  ] },
] } })}`;

describe('Trend captions end to end', () => {
  let prisma: PrismaClient;
  let app: ReturnType<typeof buildServer>;
  const savedProvider = process.env['TRENDS_PROVIDER'];
  const savedRegion = process.env['TRENDS_REGION'];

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
    process.env['TRENDS_PROVIDER'] = 'google';
    process.env['TRENDS_REGION'] = '';
    resetTrendSourceState();
  });

  afterAll(async () => {
    if (savedProvider === undefined) delete process.env['TRENDS_PROVIDER']; else process.env['TRENDS_PROVIDER'] = savedProvider;
    if (savedRegion === undefined) delete process.env['TRENDS_REGION']; else process.env['TRENDS_REGION'] = savedRegion;
    await app?.close();
    await prisma?.$disconnect();
    rmSync(DB_PATH, { force: true });
  });

  it('fetches Google Trends once a week, caches it and puts fitting terms in post captions', async () => {
    const urls: string[] = [];
    const fetchImpl: FetchLike = async (url) => {
      urls.push(url);
      const headers = { get: (name: string) => (name === 'location' ? null : null), getSetCookie: () => (url.includes('/trends/?geo=') ? ['NID=1; Path=/'] : []) };
      if (url.includes('/api/explore')) return { ok: true, status: 200, text: async () => EXPLORE, headers };
      if (url.includes('/api/widgetdata/relatedsearches')) return { ok: true, status: 200, text: async () => RELATED, headers };
      return { ok: true, status: 200, text: async () => '<html></html>', headers };
    };
    const creator = { displayName: 'IShowSpeed', handle: 'IShowSpeed' };

    // 1. The worker's lookup: Google Trends through its three calls, stored for the week.
    const fetched = await creatorTrends(prisma, creator, { wait: true, fetchImpl });
    expect(fetched?.source).toBe('GOOGLE_TRENDS');
    expect(fetched?.terms.find((term) => term.query === 'ishowspeed speaking chinese')?.kind).toBe('RISING');
    expect(urls.some((url) => url.includes('token=rq-token'))).toBe(true);
    const rows = await prisma.searchTrendSnapshot.findMany();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ seed: 'ishowspeed', region: '', source: 'GOOGLE_TRENDS' });

    // 2. A second lookup the same week is served from the cache.
    const calls = urls.length;
    expect((await creatorTrends(prisma, creator, { wait: true, fetchImpl }))?.stale).toBe(false);
    expect(urls.length).toBe(calls);

    // 3. A clip routed to TikTok and X gets captions with the matching trend; the rumour term is never used.
    const workspace = await prisma.workspace.create({ data: { name: 'Trends test', slug: 'trends-test' } });
    const account = await prisma.creatorAccount.create({ data: {
      workspaceId: workspace.id, handle: 'IShowSpeed', displayName: 'IShowSpeed', platform: 'YOUTUBE', channelUrl: 'https://www.youtube.com/@IShowSpeed', tagsJson: '["ishowspeed"]',
    } });
    for (const platform of ['TIKTOK', 'X']) {
      const social = await prisma.socialAccount.create({ data: { workspaceId: workspace.id, platform, accountName: `Test ${platform}`, accountHandle: `test-${platform}` } });
      await prisma.creatorRouteRule.create({ data: { workspaceId: workspace.id, creatorId: account.id, socialAccountId: social.id } });
    }
    const clip = await prisma.clipJob.create({ data: {
      workspaceId: workspace.id, creatorId: account.id, sourceUrl: 'https://www.youtube.com/watch?v=test', title: 'Ni hao chat, I got this',
      startSec: 0, endSec: 30, durationSec: 30, transcript: 'okay chat I am speaking chinese now, is my mandarin good? married? no',
      layout: 'SPLIT_FACECAM_BOTTOM', captionStyle: 'HIGH_ENERGY', assScript: '', compliancePassed: true, complianceScore: 100,
      complianceReportJson: '{}', approvalStatus: 'AWAITING_APPROVAL',
    } });
    const created = await ensureRoutePosts(prisma, workspace.id, { clipIds: [clip.id] });
    expect(created).toHaveLength(2);
    const posts = await prisma.publishPost.findMany({ where: { clipJobId: clip.id }, orderBy: { platform: 'asc' } });
    for (const post of posts) {
      expect(post.captionText).toContain('Ni hao chat, I got this');
      expect(post.captionText).toContain('#ishowspeed');
      expect(post.captionText).toContain('#ishowspeedspeakingchinese');
      expect(post.captionText).not.toMatch(/married/i);
      expect(post.captionText).not.toMatch(/#speed\b/);
    }
    expect(posts.find((post) => post.platform === 'X')!.captionText.length).toBeLessThanOrEqual(280);
    // TikTok has room for the moment line under the hook.
    expect(posts.find((post) => post.platform === 'TIKTOK')!.captionText).toContain('\n');
  }, 60_000); // Google Trends calls are spaced 5 seconds apart, as in production.

  it('ranks title and hashtag choices for the clip page and applies a choice to posts not yet out', async () => {
    // Needs the week's trends cached by the test above.
    app = buildServer(prisma);
    await app.ready();
    const registered = await app.inject({ method: 'POST', url: '/api/v1/auth/register', payload: {
      name: 'Trend Owner', email: 'trend-owner@example.com', password: 'Password123', workspaceName: 'Trend Studio', termsAccepted: true,
    } });
    expect(registered.statusCode, registered.body).toBe(201);
    const { token, workspace } = registered.json().data as { token: string; workspace: { id: string } };
    const auth = { authorization: `Bearer ${token}` };
    const creator = await prisma.creatorAccount.create({ data: {
      workspaceId: workspace.id, handle: 'IShowSpeed', displayName: 'IShowSpeed', platform: 'YOUTUBE', channelUrl: 'https://www.youtube.com/@IShowSpeed', tagsJson: '["ishowspeed"]',
    } });
    const social = await prisma.socialAccount.create({ data: { workspaceId: workspace.id, platform: 'X', accountName: 'Test X', accountHandle: 'test-x' } });
    await prisma.creatorRouteRule.create({ data: { workspaceId: workspace.id, creatorId: creator.id, socialAccountId: social.id } });
    const clip = await prisma.clipJob.create({ data: {
      workspaceId: workspace.id, creatorId: creator.id, sourceUrl: 'https://www.youtube.com/watch?v=test2', title: 'Ni hao chat',
      startSec: 0, endSec: 30, durationSec: 30, transcript: 'speaking chinese and my mandarin is great, china is amazing',
      layout: 'SPLIT_FACECAM_BOTTOM', captionStyle: 'HIGH_ENERGY', assScript: '', compliancePassed: true, complianceScore: 100,
      complianceReportJson: '{}', approvalStatus: 'AWAITING_APPROVAL',
    } });
    await ensureRoutePosts(prisma, workspace.id, { clipIds: [clip.id] });

    const options = await app.inject({ method: 'GET', url: `/api/v1/clips/${clip.id}/caption-options`, headers: auth });
    expect(options.statusCode, options.body).toBe(200);
    const data = options.json().data as {
      titles: { text: string; score: number; trend: { query: string } | null }[]; hashtags: { tag: string; score: number }[];
      defaults: { title: string; hashtags: string[] }; trends: { status: string; source: string }; editablePosts: number; ownTags: string[];
    };
    expect(data.trends).toMatchObject({ status: 'READY', source: 'GOOGLE_TRENDS' });
    expect(data.titles.length).toBeGreaterThan(1);
    expect(data.titles.map((t) => t.score)).toEqual([...data.titles.map((t) => t.score)].sort((a, b) => b - a));
    expect(data.titles).toContainEqual(expect.objectContaining({ text: 'Ni hao chat', trend: null }));
    expect(data.defaults.title).toBe(data.titles[0]!.text);
    expect(data.defaults.hashtags).toEqual(data.hashtags.slice(0, 3).map((h) => h.tag));
    expect(data.hashtags.map((h) => h.tag)).not.toContain('#ishowspeedmarried');
    expect(data.ownTags).toEqual(['#ishowspeed']);
    expect(data.editablePosts).toBe(1);
    // The post made automatically already uses the top-rated hashtag.
    const [before] = await prisma.publishPost.findMany({ where: { clipJobId: clip.id } });
    expect(before!.captionText).toContain(data.hashtags[0]!.tag);

    // Pick the plain title and the second hashtag only.
    const chosen = data.hashtags[1]!.tag;
    const applied = await app.inject({ method: 'POST', url: `/api/v1/clips/${clip.id}/caption-options`, headers: auth,
      payload: { title: 'Ni hao chat', hashtags: [chosen] } });
    expect(applied.statusCode, applied.body).toBe(200);
    expect(applied.json().data).toEqual({ updated: 1, tooLong: [] });
    const [after] = await prisma.publishPost.findMany({ where: { clipJobId: clip.id } });
    expect(after!.captionText).toBe(`Ni hao chat #ishowspeed ${chosen}`);

    // With a second account, each can have its own: all varied at once, or one changed alone.
    const second = await prisma.socialAccount.create({ data: { workspaceId: workspace.id, platform: 'TIKTOK', accountName: 'Test T', accountHandle: 'test-t' } });
    await prisma.publishPost.create({ data: { workspaceId: workspace.id, clipJobId: clip.id, socialAccountId: second.id, platform: 'TIKTOK',
      idempotencyKey: `second-${clip.id}`, captionText: after!.captionText } });
    type Posts = { posts: { id: string; accountHandle: string; title: string | null; hashtags: string[]; keptTags: string[] }[]; current: { title: string | null } };
    const read = async () => (await app.inject({ method: 'GET', url: `/api/v1/clips/${clip.id}/caption-options`, headers: auth })).json().data as Posts;
    const send = (payload: Record<string, unknown>) => app.inject({ method: 'POST', url: `/api/v1/clips/${clip.id}/caption-options`, headers: auth, payload });
    expect((await read()).current.title).toBe('Ni hao chat');
    expect((await send({ vary: true })).json().data).toEqual({ updated: 2, tooLong: [] });
    const varied = await read();
    expect(varied.current.title).toBeNull();
    expect(varied.posts[0]!.title).toBe(data.titles[0]!.text);
    expect(varied.posts[1]!.title).not.toBe(varied.posts[0]!.title);
    expect(varied.posts.every((post) => post.keptTags.includes('#ishowspeed'))).toBe(true);
    expect((await send({ title: 'Ni hao chat', hashtags: [], postIds: [varied.posts[1]!.id] })).json().data).toEqual({ updated: 1, tooLong: [] });
    const single = await read();
    expect(single.posts[0]).toEqual(varied.posts[0]);
    expect(single.posts[1]).toMatchObject({ title: 'Ni hao chat', hashtags: [] });
    expect((await send({ title: 'Ni hao chat', hashtags: [], postIds: ['nope'] })).statusCode).toBe(409);
    expect((await send({ title: 'Ni hao chat', hashtags: [], postIds: [] })).statusCode).toBe(400);

    // Bad input and other workspaces' clips are refused.
    const bad = await app.inject({ method: 'POST', url: `/api/v1/clips/${clip.id}/caption-options`, headers: auth, payload: { title: 'x', hashtags: ['not a tag'] } });
    expect(bad.statusCode).toBe(400);
    const missing = await app.inject({ method: 'GET', url: '/api/v1/clips/nope/caption-options', headers: auth });
    expect(missing.statusCode).toBe(404);
  }, 60_000);

  it('rewrites old automatic captions of waiting posts, and none a person touched', async () => {
    const workspace = await prisma.workspace.create({ data: { name: 'Refresh', slug: 'caption-refresh' } });
    const creator = await prisma.creatorAccount.create({ data: {
      workspaceId: workspace.id, handle: 'IShowSpeed', displayName: 'IShowSpeed', platform: 'YOUTUBE', channelUrl: 'https://www.youtube.com/@IShowSpeed', tagsJson: '["ishowspeed"]',
    } });
    const account = async (handle: string, routed = true) => {
      const social = await prisma.socialAccount.create({ data: { workspaceId: workspace.id, platform: 'YOUTUBE_SHORTS', accountName: handle, accountHandle: handle } });
      if (routed) await prisma.creatorRouteRule.create({ data: { workspaceId: workspace.id, creatorId: creator.id, socialAccountId: social.id } });
      return social.id;
    };
    const accounts = { old: await account('old'), edited: await account('edited'), approved: await account('approved'), timed: await account('timed'), own: await account('own', false) };
    const clip = await prisma.clipJob.create({ data: {
      workspaceId: workspace.id, creatorId: creator.id, sourceUrl: 'https://www.youtube.com/watch?v=t3', title: 'Is my accent good?',
      startSec: 0, endSec: 30, durationSec: 30, transcript: 'I am speaking chinese now.', layout: 'SPLIT_FACECAM_BOTTOM', captionStyle: 'HIGH_ENERGY',
      assScript: '', compliancePassed: true, complianceScore: 100, complianceReportJson: '{}', approvalStatus: 'AWAITING_APPROVAL',
    } });
    const createdAt = new Date('2026-12-20T00:00:00Z');
    const post = async (key: keyof typeof accounts, status: string, extra = {}) => (await prisma.publishPost.create({ data: {
      workspaceId: workspace.id, clipJobId: clip.id, socialAccountId: accounts[key], platform: 'YOUTUBE_SHORTS', idempotencyKey: `r-${key}`,
      captionText: 'Is my accent good? #ishowspeed', status, createdAt, ...extra } })).id;
    const ids = { old: await post('old', 'AWAITING_APPROVAL'), edited: await post('edited', 'AWAITING_APPROVAL'), approved: await post('approved', 'SCHEDULED'),
      timed: await post('timed', 'AWAITING_APPROVAL', { scheduledFor: new Date('2027-01-01T00:00:00Z') }), own: await post('own', 'AWAITING_APPROVAL') };
    await prisma.auditLog.create({ data: { workspaceId: workspace.id, action: 'POST_UPDATED', entityType: 'PublishPost', entityId: ids.edited, details: JSON.stringify({ caption: true }) } });

    resetCaptionRefresh();
    expect(await refreshWaitingCaptions(prisma)).toBe(1);
    const caption = async (id: string) => (await prisma.publishPost.findUniqueOrThrow({ where: { id } })).captionText;
    const fresh = await caption(ids.old);
    expect(fresh).toContain('Is my accent good?');
    expect(fresh).toContain('#ishowspeedspeakingchinese');
    expect(new Set(fresh.match(/#\w+/g)).size).toBeGreaterThanOrEqual(10);
    for (const id of [ids.edited, ids.approved, ids.timed, ids.own]) expect(await caption(id)).toBe('Is my accent good? #ishowspeed');
    // Once per process, and nothing left to change after a restart.
    expect(await refreshWaitingCaptions(prisma)).toBe(0);
    resetCaptionRefresh();
    expect(await refreshWaitingCaptions(prisma)).toBe(0);
  }, 60_000);
});
