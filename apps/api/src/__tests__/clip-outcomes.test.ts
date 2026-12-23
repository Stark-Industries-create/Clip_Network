import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdirSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { prismaClientFor } from '../db.js';
import {
  fetchDirectMetrics, YOUTUBE_PRIVATE_NOTICE, YOUTUBE_SET_PRIVATE_NOTICE, parseInstagramOutcomes, parseXPlayback, parseXPublicMetrics, parseYouTubeAnalytics, parseYouTubeRetention, retentionAt,
} from '../integrations/post-metrics.js';
import { checkpointForAge, dueMetricPosts } from '../engines/distribution/post-metrics.js';
import { buildBaseline, MIN_BASELINE_POSTS, normalizedOutcome, outcomeValues, postOutcome } from '../services/clip-outcomes.js';

const HOUR = 3600_000;

describe('Platform outcome parsers', () => {
  it('reads YouTube Analytics totals and treats a report with no rows as not ready', () => {
    const body = {
      columnHeaders: [{ name: 'shares' }, { name: 'averageViewDuration' }, { name: 'averageViewPercentage' }],
      rows: [[12, 21, 74.26]],
    };
    expect(parseYouTubeAnalytics(body)).toEqual({ shares: 12, sharesReported: true, avgViewSec: 21, avgViewPct: 74.3 });
    expect(parseYouTubeAnalytics({ columnHeaders: body.columnHeaders, rows: [] })).toBeNull();
  });

  it('reads the YouTube retention curve and the share still watching at 3 seconds', () => {
    const body = {
      columnHeaders: [{ name: 'elapsedVideoTimeRatio' }, { name: 'audienceWatchRatio' }],
      rows: [[0.2, 0.6], [0.1, 1.3], [0.01, 0.95]],
    };
    const parsed = parseYouTubeRetention(body, 30);
    // Sorted, and rewatch ratios above 1 capped at 1. 3 s of a 30 s clip is ratio 0.1.
    expect(parsed?.retention).toEqual({ kind: 'curve', points: [[0.01, 0.95], [0.1, 1], [0.2, 0.6]] });
    expect(parsed?.hookHoldPct).toBe(100);
    expect(parseYouTubeRetention(body, null)?.hookHoldPct).toBeUndefined();
    expect(retentionAt([[0, 1], [0.5, 0.5]], 0.25)).toBe(0.75);
  });

  it('reads Instagram saves, reach, watch time and skip rate, leaving unreported ones out', () => {
    const body = { data: [
      { name: 'saved', values: [{ value: 9 }] }, { name: 'reach', values: [{ value: 800 }] },
      { name: 'ig_reels_avg_watch_time', values: [{ value: 7500 }] }, { name: 'reels_skip_rate', values: [{ value: 41.25 }] },
    ] };
    expect(parseInstagramOutcomes(body, 30)).toEqual({ saves: 9, reach: 800, avgViewSec: 7.5, avgViewPct: 25, skipRatePct: 41.3 });
    expect(parseInstagramOutcomes({ data: [{ name: 'saved', values: [{ value: 2 }] }] }, 30)).toEqual({ saves: 2 });
  });

  it('reads X bookmarks as saves and video quartiles as retention', () => {
    expect(parseXPublicMetrics({ data: { public_metrics: { impression_count: 500, like_count: 5, reply_count: 1, retweet_count: 2, quote_count: 1, bookmark_count: 4 } } }))
      .toEqual({ views: 500, likes: 5, comments: 1, shares: 3, sharesReported: true, saves: 4 });
    const playback = parseXPlayback({ includes: { media: [{ non_public_metrics: {
      playback_0_count: 200, playback_25_count: 150, playback_50_count: 100, playback_75_count: 60, playback_100_count: 40 } }] } });
    expect(playback?.retention?.points).toEqual([[0, 1], [0.25, 0.75], [0.5, 0.5], [0.75, 0.3], [1, 0.2]]);
    // 25 × (0.5 + 0.75 + 0.5 + 0.3 + 0.5 × 0.2) = 53.75
    expect(playback?.avgViewPct).toBe(53.8);
    expect(parseXPlayback({ includes: { media: [{}] } })).toBeNull();
  });

  afterEach(() => vi.restoreAllMocks());

  it('keeps YouTube Data API counts when Analytics is not authorized, with shares marked unreported', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => String(input).includes('youtubeanalytics')
      ? new Response('{}', { status: 403 })
      : Response.json({ items: [{ statistics: { viewCount: '900', likeCount: '30', commentCount: '4' } }] }));
    const metrics = await fetchDirectMetrics({ provider: 'youtube', id: 'c', accessToken: 't', expiresAt: Date.now() + HOUR }, 'vid', { durationSec: 30 });
    expect(metrics).toEqual({ views: 900, likes: 30, comments: 4, shares: 0, sharesReported: false });
  });

  it('says when YouTube keeps a video private that the account posts publicly', async () => {
    const video = (status: Record<string, string>) => Response.json({ items: [{ statistics: { viewCount: '0' }, status }] });
    const credential = { provider: 'youtube' as const, id: 'c', accessToken: 't', expiresAt: Date.now() + HOUR };
    const now = new Date('2026-12-20T12:00:00Z');
    const fetchWith = (status: Record<string, string>, expectPublic: boolean) => {
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => String(input).includes('youtubeanalytics')
        ? new Response('{}', { status: 403 }) : video(status));
      return fetchDirectMetrics(credential, 'vid', { expectPublic, now });
    };
    expect((await fetchWith({ privacyStatus: 'private' }, true))?.notice).toBe(YOUTUBE_PRIVATE_NOTICE);
    expect((await fetchWith({ privacyStatus: 'public' }, true))?.notice).toBeUndefined();
    // The account is set to post privately: still a video nobody can watch, said in other words.
    expect((await fetchWith({ privacyStatus: 'private' }, false))?.notice).toBe(YOUTUBE_SET_PRIVATE_NOTICE);
    expect((await fetchWith({ privacyStatus: 'public' }, false))?.notice).toBeUndefined();
    // Waiting for its own publish time.
    expect((await fetchWith({ privacyStatus: 'private', publishAt: '2026-12-21T12:00:00Z' }, true))?.notice).toBeUndefined();
    expect((await fetchWith({ privacyStatus: 'private', publishAt: '2026-12-19T12:00:00Z' }, true))?.notice).toBe(YOUTUBE_PRIVATE_NOTICE);
  });

  it('still returns Instagram counts when the outcome metrics request fails', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => String(input).includes('saved')
      ? new Response('{}', { status: 400 })
      : Response.json({ data: [{ name: 'views', values: [{ value: 100 }] }, { name: 'likes', values: [{ value: 7 }] }] }));
    const metrics = await fetchDirectMetrics({ provider: 'instagram', id: 'ig', accessToken: 't', expiresAt: Date.now() + HOUR }, 'media', { durationSec: 30 });
    expect(metrics).toEqual({ views: 100, likes: 7, comments: 0, shares: 0, sharesReported: true });
  });

  it('asks X for playback quartiles only while the post is younger than 30 days', async () => {
    const urls: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      urls.push(String(input));
      return Response.json({ data: { public_metrics: { impression_count: 10 } } });
    });
    const credential = { provider: 'x' as const, id: 'x', accessToken: 't', expiresAt: Date.now() + HOUR };
    await fetchDirectMetrics(credential, '1', { publishedAt: new Date(Date.now() - 31 * 24 * HOUR) });
    expect(urls.some((u) => u.includes('non_public_metrics'))).toBe(false);
    await fetchDirectMetrics(credential, '1', { publishedAt: new Date(Date.now() - 2 * 24 * HOUR) });
    expect(urls.some((u) => u.includes('non_public_metrics'))).toBe(true);
  });
});

describe('Normalized outcomes', () => {
  const typical = { views: 1000, likes: 50, comments: 5, shares: 10, saves: 4, avgViewPct: 50, hookHoldPct: 70, skipRatePct: 40 };

  it('turns counts into per-view rates and leaves out what the platform did not report', () => {
    expect(outcomeValues({ views: 200, likes: 10, comments: 2, shares: 0, sharesReported: false, saves: null, avgViewPct: 40 }))
      .toEqual({ views: 200, likeRate: 0.05, commentRate: 0.01, avgViewPct: 40 });
    expect(outcomeValues({ views: 0, likes: 0, comments: 0, shares: 0 })).toEqual({ views: 0 });
  });

  it('scores a typical post near 0, a better one above and a worse one below', () => {
    const baseline = buildBaseline(Array.from({ length: 10 }, () => outcomeValues(typical)), 'CREATOR');
    expect(normalizedOutcome(outcomeValues(typical), baseline).reward).toBeCloseTo(0, 6);
    // Three times the views with the same per-view engagement, watched longer and skipped less.
    const better = normalizedOutcome(outcomeValues({ ...typical, views: 3000, likes: 150, comments: 15, shares: 30, saves: 12, avgViewPct: 70, skipRatePct: 20 }), baseline);
    expect(better.reward).toBeGreaterThan(0.1);
    expect(better.parts.views).toBeGreaterThan(1);
    // A lower skip rate is a negative log ratio, which counts in the clip's favour.
    expect(better.parts.skipRatePct).toBeLessThan(0);
    const worse = normalizedOutcome(outcomeValues({ ...typical, views: 300, likes: 15, comments: 1, shares: 3, saves: 1, avgViewPct: 30, hookHoldPct: 40 }), baseline);
    expect(worse.reward).toBeLessThan(-0.1);
  });

  it('skips metrics the baseline reported too rarely, and gives no reward without a baseline', () => {
    const rows = Array.from({ length: 8 }, (_, i) => outcomeValues({ ...typical, saves: i < MIN_BASELINE_POSTS - 1 ? 4 : null }));
    const result = normalizedOutcome(outcomeValues(typical), buildBaseline(rows, 'CREATOR'));
    expect(result.parts.saveRate).toBeUndefined();
    expect(result.parts.views).toBeDefined();
    expect(normalizedOutcome(outcomeValues(typical), null)).toEqual({ reward: null, parts: {} });
  });

  it('places post ages on the 24 h, 72 h and 7 day checkpoints', () => {
    expect([10, 24, 71, 72, 167, 168, 400].map((h) => checkpointForAge(h * HOUR))).toEqual([0, 1, 1, 2, 2, 3, 3]);
  });
});

const DB_PATH = join(process.cwd(), 'data', 'test-clip-outcomes.db');
const DB_URL = `file:${DB_PATH.replace(/\\/g, '/')}`;

describe('Post outcomes from stored snapshots', () => {
  let prisma: PrismaClient;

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

  async function setup(name: string) {
    const workspace = await prisma.workspace.create({ data: { name, slug: `${name}-${Date.now()}`, planTier: 'PRO' } });
    const creator = (handle: string) => prisma.creatorAccount.create({
      data: { workspaceId: workspace.id, handle, displayName: handle, platform: 'TWITCH', channelUrl: `https://www.twitch.tv/${handle}` },
    });
    const account = await prisma.socialAccount.create({ data: { workspaceId: workspace.id, platform: 'YOUTUBE_SHORTS', accountHandle: '@d', accountName: 'D' } });
    let n = 0;
    async function post(creatorId: string, daysAgo: number, views: number | null, stage = 2) {
      const clip = await prisma.clipJob.create({ data: {
        workspaceId: workspace.id, creatorId, sourceUrl: 'https://www.twitch.tv/videos/1', title: `c${n}`, startSec: 0, endSec: 30, durationSec: 30,
        transcript: 'x', automationSourceKey: `k${n}`, layout: 'CENTER_CROP_9_16', captionStyle: 'CLEAN_MINIMAL', assScript: '',
        compliancePassed: true, complianceScore: 90, complianceReportJson: '{}',
      } });
      const published = await prisma.publishPost.create({ data: {
        workspaceId: workspace.id, clipJobId: clip.id, socialAccountId: account.id, idempotencyKey: `${name}-${n++}`, platform: 'YOUTUBE_SHORTS',
        captionText: 'c', status: 'PUBLISHED_LIVE', directProvider: 'youtube', externalPostId: `v${n}`, publishedAt: new Date(Date.now() - daysAgo * 24 * HOUR),
      } });
      if (views !== null) {
        await prisma.postMetricSnapshot.create({ data: {
          workspaceId: workspace.id, publishPostId: published.id, sourceMode: 'LIVE_PLATFORM_API', stage, metricsVersion: 2,
          views, likes: views / 20, comments: views / 200, shares: 0, sharesReported: false, avgViewPct: 50,
        } });
      }
      return published;
    }
    return { workspace, creator, post };
  }

  it('compares a post with the same creator\'s earlier posts at the same checkpoint', async () => {
    const { creator, post } = await setup('outcomes');
    const main = await creator('main');
    for (let i = 0; i < 6; i++) await post(main.id, 20 - i, 1000);
    // Ignored: a different checkpoint, and a post published after the one being scored.
    await post(main.id, 12, 50_000, 1);
    await post(main.id, 1, 50_000);
    const scored = await post(main.id, 5, 2000);
    const outcome = await postOutcome(prisma, scored.id);
    expect(outcome).toMatchObject({ stage: 2, baseline: { scope: 'CREATOR', n: 6 } });
    expect(outcome?.parts.views).toBeCloseTo(Math.log(2010 / 1010), 6);
    expect(outcome?.parts.likeRate).toBeCloseTo(0, 6);
    expect(outcome?.parts.shareRate).toBeUndefined();
    expect(outcome?.reward).toBeGreaterThan(0);
  });

  it('falls back to the workspace when the creator has too few posts, and returns null without a scheduled snapshot', async () => {
    const { creator, post } = await setup('fallback');
    const [veteran, newcomer] = [await creator('vet'), await creator('new')];
    for (let i = 0; i < 6; i++) await post(veteran.id, 20 - i, 1000);
    const first = await post(newcomer.id, 5, 500);
    expect(await postOutcome(prisma, first.id)).toMatchObject({ baseline: { scope: 'WORKSPACE', n: 6 } });
    const unmeasured = await post(newcomer.id, 4, null);
    expect(await postOutcome(prisma, unmeasured.id)).toBeNull();
  });

  it('schedules a 7 day snapshot after the 72 hour one, and nothing after that', async () => {
    const { workspace, creator, post } = await setup('seven');
    const c = await creator('seven');
    const due = await post(c.id, 8, null);
    await prisma.publishPost.update({ where: { id: due.id }, data: { metricsStage: 2 } });
    expect(await dueMetricPosts(prisma, workspace.id)).toEqual([{ id: due.id }]);
    await prisma.publishPost.update({ where: { id: due.id }, data: { metricsStage: 3 } });
    expect(await dueMetricPosts(prisma, workspace.id)).toEqual([]);
  });
});
