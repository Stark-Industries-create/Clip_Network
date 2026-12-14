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
import type { FetchLike } from '../engines/trends/google-trends.js';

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
});
