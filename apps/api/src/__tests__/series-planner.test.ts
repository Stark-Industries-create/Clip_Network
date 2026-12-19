import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdirSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { prismaClientFor } from '../db.js';
import { buildServer } from '../server.js';
import {
  endingHook, linkScore, partTitle, planSeries, seriesAutopilotEnabled, seriesPartWait, seriesSpacingMs, teaserLine, type SeriesMoment,
} from '../engines/discovery/series-planner.js';
import { planRecordingSeries, seriesCaption } from '../engines/editing/clip-series.js';
import { publishClipPost } from '../engines/distribution/publish-clip.js';

const HOUR = 3_600_000;

/** A three-hour podcast: a story told in three moments, an unrelated tangent in between, and gameplay. */
const PODCAST: SeriesMoment[] = [
  { id: 'bakery-1', startSec: 600, endSec: 660, category: 'STORY', title: 'I quit my job to open a bakery',
    transcript: 'So I quit my job at the bank to open a bakery. Everyone said the bakery would fail in a month. And then the oven broke on opening day.' },
  { id: 'crypto', startSec: 700, endSec: 760, category: 'HOT_TAKE',
    transcript: 'Honestly crypto wallets are a scam for most people. Keep your savings in an index fund and forget about tokens.' },
  { id: 'bakery-2', startSec: 820, endSec: 880, category: 'STORY',
    transcript: 'The oven broke on opening day, so we sold cold bread at the bakery. A food critic walked into the bakery that morning. What did she write?' },
  { id: 'bakery-3', startSec: 1000, endSec: 1060, category: 'STORY',
    transcript: 'The critic wrote that our cold bread was the best bread in town. The bakery had a line around the block for a year.' },
  { id: 'game', startSec: 5000, endSec: 5040, category: 'GAMEPLAY', transcript: '' },
];

describe('series planner', () => {
  it('groups the connected moments of a recording into one ordered series and leaves the rest single', () => {
    const series = planSeries(PODCAST);
    expect(series).toHaveLength(1);
    expect(series[0]!.parts.map((p) => p.momentId)).toEqual(['bakery-1', 'bakery-2', 'bakery-3']);
    expect(series[0]!.parts.map((p) => p.part)).toEqual([1, 2, 3]);
    expect(series[0]!.title).toBe('I quit my job to open a bakery');
    expect(series[0]!.parts.map((p) => p.title)).toEqual([
      'I quit my job to open a bakery (Part 1)', 'I quit my job to open a bakery (Part 2)', 'I quit my job to open a bakery (Part 3)',
    ]);
    expect(series[0]!.strength).toBeGreaterThan(0.2);
  });

  it('ends every part but the last on a reason to watch the next', () => {
    const [series] = planSeries(PODCAST);
    const [one, two, three] = series!.parts;
    expect(one!.ending).toBe('TURN');
    expect(two!.ending).toBe('QUESTION');
    expect(one!.teaser).toMatch(/^Part 2 is next: /);
    expect(two!.teaser).toMatch(/^Part 3 is next: /);
    expect(three!.teaser).toBeNull();
  });

  it('keeps the order of the recording whatever order the moments come in', () => {
    const shuffled = [PODCAST[3]!, PODCAST[0]!, PODCAST[4]!, PODCAST[2]!, PODCAST[1]!];
    expect(planSeries(shuffled)[0]!.parts.map((p) => p.momentId)).toEqual(['bakery-1', 'bakery-2', 'bakery-3']);
  });

  it('does not link moments that overlap, run backwards, sit too far apart, or share nothing but a category', () => {
    const [a, , b] = PODCAST;
    expect(linkScore(a!, b!)).toBeGreaterThan(0.2);
    expect(linkScore(b!, a!)).toBe(0);
    expect(linkScore(a!, { ...b!, startSec: 650 })).toBe(0);
    expect(linkScore(a!, { ...b!, startSec: 660 + 16 * 60, endSec: 660 + 17 * 60 })).toBe(0);
    expect(linkScore({ ...a!, transcript: 'apples' }, { ...b!, transcript: 'oranges' })).toBe(0);
  });

  it('links by shared topics when the words differ', () => {
    const a: SeriesMoment = { id: 'a', startSec: 0, endSec: 30, transcript: 'first part', topics: ['marathon', 'training'] };
    const b: SeriesMoment = { id: 'b', startSec: 40, endSec: 70, transcript: 'second bit', topics: ['marathon', 'training'] };
    expect(linkScore(a, b)).toBeGreaterThan(0.4);
  });

  it('caps a series at maxParts and drops series that are too short', () => {
    const story = Array.from({ length: 7 }, (_, i): SeriesMoment => ({
      id: `m${i}`, startSec: i * 100, endSec: i * 100 + 60, category: 'STORY',
      transcript: `The marathon training plan week ${i}: long runs, tempo runs and marathon recovery.`,
    }));
    const series = planSeries(story, { maxParts: 3 });
    expect(series.map((s) => s.parts.length)).toEqual([3, 3]);
    expect(planSeries(story.slice(0, 2), { minParts: 3 })).toEqual([]);
    expect(planSeries([story[0]!])).toEqual([]);
    expect(planSeries([])).toEqual([]);
  });

  it('reads how a part ends', () => {
    expect(endingHook('What happened next shocked everyone. Can you guess what she did?')).toBe('QUESTION');
    expect(endingHook('We thought it was over. But then the phone rang.')).toBe('TURN');
    expect(endingHook('And the number on the screen was')).toBe('UNFINISHED');
    expect(endingHook('That was the whole story.')).toBe('TEASER');
    expect(endingHook('')).toBe('TEASER');
  });

  it('writes part titles and teasers within 100 characters', () => {
    const long = 'A very long title that keeps going and going about a podcast conversation on many many subjects at once';
    const title = partTitle(long, 12);
    expect(title.length).toBeLessThanOrEqual(100);
    expect(title.endsWith('… (Part 12)')).toBe(true);
    expect(partTitle('Same story (part 2)', 3)).toBe('Same story (Part 3)');
    expect(teaserLine(2, { id: 'x', startSec: 0, endSec: 1, transcript: '' })).toBe('Part 2 is next.');
    expect(teaserLine(2, { id: 'x', startSec: 0, endSec: 1, transcript: `${'word '.repeat(40)}end.` }).length).toBeLessThanOrEqual(100);
  });

  it('keeps the title and adds the teaser to a caption once', () => {
    const caption = seriesCaption('Old line #podcast', 'Old line', 'Old line (Part 1)', 'Part 2 is next.');
    expect(caption).toBe('Old line (Part 1) #podcast\n\nPart 2 is next.');
    expect(seriesCaption(caption, 'Old line (Part 1)', 'Old line (Part 1)', 'Part 2 is next.')).toBe(caption);
  });
});

describe('series posting order', () => {
  const now = new Date('2026-12-19T12:00:00Z');
  const at = (h: number) => new Date(now.getTime() + h * HOUR);

  it('lets Part 1, and a part whose previous part will not post, go out now', () => {
    expect(seriesPartWait(null, now, 24 * HOUR)).toBeNull();
    for (const status of ['FAILED', 'CANCELLED', 'BLOCKED']) {
      expect(seriesPartWait({ status, publishedAt: null, scheduledFor: null }, now, 24 * HOUR)).toBeNull();
    }
  });

  it('waits the spacing after the previous part went live', () => {
    expect(seriesPartWait({ status: 'PUBLISHED_LIVE', publishedAt: at(-2), scheduledFor: null }, now, 24 * HOUR)).toEqual(at(22));
    expect(seriesPartWait({ status: 'PUBLISHED_LIVE', publishedAt: at(-30), scheduledFor: null }, now, 24 * HOUR)).toBeNull();
    // Uploaded now, live on the platform tomorrow: spaced from tomorrow.
    expect(seriesPartWait({ status: 'SUBMITTED', publishedAt: now, scheduledFor: at(20) }, now, 24 * HOUR)).toEqual(at(44));
  });

  it('never goes before a previous part that has not posted yet', () => {
    expect(seriesPartWait({ status: 'AWAITING_APPROVAL', publishedAt: null, scheduledFor: null }, now, 24 * HOUR)).toEqual(at(24));
    expect(seriesPartWait({ status: 'SCHEDULED', publishedAt: null, scheduledFor: at(5) }, now, 24 * HOUR)).toEqual(at(29));
    // No spacing still waits a little, then looks again.
    expect(seriesPartWait({ status: 'PUBLISHING', publishedAt: null, scheduledFor: null }, now, 0)).toEqual(at(0.25));
  });

  it('reads its switches from the environment', () => {
    expect(seriesSpacingMs({})).toBe(24 * HOUR);
    expect(seriesSpacingMs({ SERIES_PART_SPACING_HOURS: '6' })).toBe(6 * HOUR);
    expect(seriesSpacingMs({ SERIES_PART_SPACING_HOURS: 'soon' })).toBe(24 * HOUR);
    expect(seriesAutopilotEnabled({})).toBe(false);
    expect(seriesAutopilotEnabled({ SERIES_AUTOPILOT: 'true' })).toBe(true);
    expect(seriesAutopilotEnabled({ SERIES_AUTOPILOT: 'false' })).toBe(false);
  });
});

const DB_PATH = join(process.cwd(), 'data', 'test-series.db');
const DB_URL = `file:${DB_PATH.replace(/\\/g, '/')}`;

describe('series from a recording, posted in order', () => {
  let prisma: PrismaClient;
  let app: ReturnType<typeof buildServer>;
  let owner: Record<string, string>;
  let workspaceId: string;
  let creatorId: string;
  let videoId: string;
  const savedSpacing = process.env['SERIES_PART_SPACING_HOURS'];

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
      name: 'Series Owner', email: 'owner@series.test', password: 'Password123', workspaceName: 'Series Studio', termsAccepted: true,
    } });
    owner = { authorization: `Bearer ${reg.json().data.token}` };
    workspaceId = reg.json().data.workspace.id;
    await prisma.workspace.update({ where: { id: workspaceId }, data: { monthlyClipLimit: 1000, planTier: 'PRO' } });
    const creator = await app.inject({ method: 'POST', url: '/api/v1/creators', headers: owner, payload: {
      handle: 'bakecast', displayName: 'Bakecast', platform: 'TWITCH', channelUrl: 'https://www.twitch.tv/bakecast',
    } });
    creatorId = creator.json().data.id;
    const account = await app.inject({ method: 'POST', url: '/api/v1/social-accounts', headers: owner, payload: {
      platform: 'INSTAGRAM_REELS', accountName: 'Bakecast Reels', accountHandle: '@bakecast_reels',
    } });
    expect(account.statusCode).toBe(201);
    const route = await app.inject({ method: 'POST', url: '/api/v1/routes', headers: owner,
      payload: { creatorId, socialAccountId: account.json().data.id, minComplianceScore: 0, captionTemplate: '{hook} {tags}' } });
    expect(route.statusCode).toBe(201);
    const video = await prisma.channelVideo.create({ data: {
      workspaceId, creatorId, externalVideoId: 'vod-1', title: 'Bakecast episode 12', videoUrl: 'https://www.twitch.tv/videos/12', detectionStatus: 'CLIPPED',
    } });
    videoId = video.id;
    // Clips of the recording as analysis would have made them, each with a post waiting for approval.
    for (const moment of PODCAST.filter((m) => m.transcript)) {
      const res = await app.inject({ method: 'POST', url: '/api/v1/clips/ingest', headers: owner, payload: {
        creatorId, sourceUrl: 'https://www.twitch.tv/videos/12', title: moment.title ?? moment.id,
        startSec: moment.startSec, endSec: moment.endSec, transcriptText: moment.transcript,
      } });
      expect(res.statusCode).toBe(201);
      await prisma.clipJob.update({ where: { id: res.json().data.clip.id }, data: { sourceVideoId: videoId } });
    }
  });

  afterEach(() => {
    if (savedSpacing === undefined) delete process.env['SERIES_PART_SPACING_HOURS'];
    else process.env['SERIES_PART_SPACING_HOURS'] = savedSpacing;
  });

  afterAll(async () => {
    await app?.close();
    await prisma?.$disconnect();
    rmSync(DB_PATH, { force: true });
  });

  it('saves the series once, with part titles, teasers and captions', async () => {
    const res = await app.inject({ method: 'POST', url: `/api/v1/monitor/videos/${videoId}/series`, headers: owner });
    expect(res.statusCode).toBe(200);
    const [series] = res.json().data.series as { id: string; title: string; parts: { clipId: string; part: number }[] }[];
    expect(series!.parts.map((p) => p.part)).toEqual([1, 2, 3]);
    const clips = await prisma.clipJob.findMany({ where: { seriesId: series!.id }, orderBy: { seriesPart: 'asc' }, include: { publishPosts: true } });
    expect(clips.map((c) => c.title)).toEqual([1, 2, 3].map((n) => `I quit my job to open a bakery (Part ${n})`));
    expect(clips[0]!.seriesTeaser).toMatch(/^Part 2 is next/);
    expect(clips[2]!.seriesTeaser).toBeNull();
    expect(clips[0]!.publishPosts[0]!.captionText).toContain('I quit my job to open a bakery (Part 1)');
    expect(clips[0]!.publishPosts[0]!.captionText).toContain('Part 2 is next');
    const single = await prisma.clipJob.findFirstOrThrow({ where: { sourceVideoId: videoId, seriesId: null } });
    expect(single.transcript).toContain('crypto');
    // Running again groups nothing new.
    expect(await planRecordingSeries(prisma, workspaceId, videoId)).toEqual([]);
    expect(await prisma.clipSeries.count({ where: { workspaceId } })).toBe(1);

    const listed = await app.inject({ method: 'GET', url: '/api/v1/clips', headers: owner });
    const part2 = (listed.json().data as { id: string; seriesPart: number | null; series: { partCount: number } | null }[])
      .find((c) => c.id === clips[1]!.id);
    expect(part2).toMatchObject({ seriesPart: 2, series: { partCount: 3 } });
    const detail = await app.inject({ method: 'GET', url: `/api/v1/clips/${clips[1]!.id}`, headers: owner });
    expect((detail.json().data.series.clips as { seriesPart: number }[]).map((c) => c.seriesPart)).toEqual([1, 2, 3]);
  });

  it('posts the parts in order on each account, spaced apart', async () => {
    const clips = await prisma.clipJob.findMany({ where: { workspaceId, seriesId: { not: null } }, orderBy: { seriesPart: 'asc' }, include: { publishPosts: true } });
    const [one, two] = clips;
    // Part 2 approved first: it waits for Part 1 instead of going out.
    const approveTwo = await app.inject({ method: 'POST', url: `/api/v1/clips/${two!.id}/decision`, headers: owner, payload: { decision: 'APPROVED' } });
    expect(approveTwo.statusCode).toBe(200);
    const waiting = await prisma.publishPost.findUniqueOrThrow({ where: { id: two!.publishPosts[0]!.id } });
    expect(waiting.status).toBe('SCHEDULED');
    expect(waiting.errorMessage).toMatch(/^Posts after Part 1/);
    expect(waiting.scheduledFor!.getTime()).toBeGreaterThan(Date.now() + 23 * HOUR);
    expect(await prisma.publishAttempt.findFirst({ where: { postId: waiting.id } })).toMatchObject({ outcome: 'DEFERRED', errorCode: 'SERIES_ORDER' });

    const approveOne = await app.inject({ method: 'POST', url: `/api/v1/clips/${one!.id}/decision`, headers: owner, payload: { decision: 'APPROVED' } });
    expect(approveOne.statusCode).toBe(200);
    expect((await prisma.publishPost.findUniqueOrThrow({ where: { id: one!.publishPosts[0]!.id } })).status).toBe('PUBLISHED_SANDBOX');

    // Its time comes, but Part 1 went out moments ago: it waits a full day after Part 1.
    await prisma.publishPost.update({ where: { id: waiting.id }, data: { scheduledFor: new Date(Date.now() - 1000) } });
    expect((await publishClipPost(prisma, waiting.id, workspaceId, false, true))!.dispatched).toBe(false);
    expect((await prisma.publishPost.findUniqueOrThrow({ where: { id: waiting.id } })).scheduledFor!.getTime()).toBeGreaterThan(Date.now() + 23 * HOUR);

    // With no spacing set, it follows Part 1 at once.
    process.env['SERIES_PART_SPACING_HOURS'] = '0';
    await prisma.publishPost.update({ where: { id: waiting.id }, data: { scheduledFor: new Date(Date.now() - 1000) } });
    const result = await publishClipPost(prisma, waiting.id, workspaceId, false, true);
    expect(result).toMatchObject({ dispatched: true, post: { status: 'PUBLISHED_SANDBOX' } });
  });

  it('takes a series apart on request', async () => {
    const series = await prisma.clipSeries.findFirstOrThrow({ where: { workspaceId } });
    const res = await app.inject({ method: 'DELETE', url: `/api/v1/series/${series.id}`, headers: owner });
    expect(res.statusCode).toBe(200);
    expect(await prisma.clipJob.count({ where: { workspaceId, seriesId: { not: null } } })).toBe(0);
    expect((await app.inject({ method: 'DELETE', url: `/api/v1/series/${series.id}`, headers: owner })).statusCode).toBe(404);
  });
});
