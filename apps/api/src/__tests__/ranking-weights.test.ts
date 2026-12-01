import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdirSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { prismaClientFor } from '../db.js';
import {
  blend, credibilityK, DEFAULT_K, evaluateHoldout, fitHierarchy, fitRidge, MIN_HOLDOUT, predict, solve, spearman, zeroModel, type Example,
} from '../services/ranking-fit.js';
import { loadLearnedModel, MIN_GLOBAL_OUTCOMES, runRankingFit, shadowPrediction } from '../services/ranking-weights.js';

const DAY = 86_400_000;
const NOW = new Date('2026-12-01T00:00:00Z');

/** Deterministic pseudo-random numbers in [0, 1). */
function rng(seed: number) {
  let s = seed;
  return () => { s = (s * 1103515245 + 12345) % 2 ** 31; return s / 2 ** 31; };
}

function example(over: Partial<Example> & Pick<Example, 'scores' | 'reward'>): Example {
  return { ruleScore: 50, weight: 1, kind: 'OUTCOME', workspaceId: 'w', creatorId: 'c', at: new Date(NOW.getTime() - 100 * DAY), ...over };
}

describe('Ranking fit math', () => {
  it('solves a linear system', () => {
    expect(solve([[2, 1], [1, 3]], [3, 5]).map((x) => Math.round(x * 1e9) / 1e9)).toEqual([0.8, 1.4]);
    expect(() => solve([[1, 2], [2, 4]], [1, 2])).toThrow(RangeError);
  });

  it('recovers known weights from enough data', () => {
    const random = rng(7);
    const examples = Array.from({ length: 300 }, () => {
      const hook = random() * 100;
      const emotion = random() * 100;
      return example({ scores: { hook, emotion }, reward: 0.1 + 0.8 * hook / 100 - 0.4 * emotion / 100 });
    });
    const model = fitRidge(examples, 0.001);
    expect(model.weights.hook).toBeCloseTo(0.8, 2);
    expect(model.weights.emotion).toBeCloseTo(-0.4, 2);
    expect(predict(model, { hook: 100, emotion: 0 })).toBeCloseTo(0.9, 1);
  });

  it('pulls a fit toward its prior when data is thin, and blends by credibility', () => {
    const prior = { ...zeroModel(), weights: { ...zeroModel().weights, hook: 1 } };
    const few = [example({ scores: { hook: 90 }, reward: -0.5 }), example({ scores: { hook: 10 }, reward: 0.5 })];
    // Two contrary labels barely move a fit that is pulled toward a hook weight of 1.
    expect(fitRidge(few, 2, prior).weights.hook).toBeGreaterThan(0.6);
    expect(blend(prior, zeroModel(), 0.25).weights.hook).toBe(0.25);
  });

  it('estimates how much groups really differ (the credibility constant K)', () => {
    const same = new Map([['a', [0.1, -0.1, 0.2, -0.2]], ['b', [0.15, -0.15, 0.1, -0.1]]]);
    expect(credibilityK(same)).toBe(200);
    const apart = new Map([['a', [1, 1.1, 0.9, 1]], ['b', [-1, -0.9, -1.1, -1]], ['c', [0, 0.1, -0.1, 0]]]);
    expect(credibilityK(apart)).toBeLessThan(1.5);
    expect(credibilityK(new Map([['a', [1]]]))).toBe(DEFAULT_K);
  });

  it('ranks with Spearman, handling ties and degenerate input', () => {
    expect(spearman([1, 2, 3, 4], [10, 20, 30, 40])).toBeCloseTo(1, 10);
    expect(spearman([1, 2, 3, 4], [4, 3, 2, 1])).toBeCloseTo(-1, 10);
    expect(spearman([1, 1, 2, 3], [1, 2, 3, 4])).toBeGreaterThan(0.9);
    expect(spearman([1, 2], [1, 2])).toBeNull();
    expect(spearman([5, 5, 5], [1, 2, 3])).toBeNull();
  });

  it('gives a creator with few labels a model close to its workspace, and one with many its own', () => {
    const random = rng(11);
    const label = (creatorId: string, sign: number) => {
      const hook = random() * 100;
      return example({ creatorId, scores: { hook }, reward: sign * (hook / 100 - 0.5) + (random() - 0.5) * 0.05 });
    };
    // Most of the workspace rewards strong hooks; one creator's audience punishes them.
    const examples = [
      ...Array.from({ length: 120 }, () => label('typical', 1)),
      ...Array.from({ length: 4 }, () => label('newcomer', -1)),
      ...Array.from({ length: 120 }, () => label('contrarian', -1)),
    ];
    const fits = fitHierarchy(examples);
    const hookOf = (id: string) => fits.find((f) => f.scopeId === id)!.model.weights.hook;
    const workspace = fits.find((f) => f.scope === 'WORKSPACE')!;
    expect(hookOf('typical')).toBeGreaterThan(0.5);
    expect(hookOf('contrarian')).toBeLessThan(-0.5);
    // Four contrary labels do not flip the newcomer away from its workspace.
    expect(Math.abs(hookOf('newcomer') - workspace.model.weights.hook)).toBeLessThan(0.3);
    expect(fits.find((f) => f.scopeId === 'newcomer')!.z).toBeLessThan(fits.find((f) => f.scopeId === 'contrarian')!.z);
  });

  it('passes the holdout only when learned beats the rules on recent outcomes it was not fitted on', () => {
    const random = rng(3);
    const examples = Array.from({ length: 160 }, (_, i) => {
      const hook = random() * 100;
      const reward = hook / 100 + (random() - 0.5) * 0.2;
      return example({ scores: { hook }, reward, ruleScore: random() * 100, at: new Date(NOW.getTime() - (i % 120) * DAY) });
    });
    const scopes = [{ scope: 'GLOBAL' as const, scopeId: '' }];
    const result = evaluateHoldout(examples, NOW, scopes).get('GLOBAL:')!;
    expect(result.n).toBeGreaterThanOrEqual(MIN_HOLDOUT);
    expect(result.learned!).toBeGreaterThan(0.8);
    expect(result.passed).toBe(true);
    // When the rule total already ranks outcomes perfectly, learning cannot beat it.
    const perfectRules = examples.map((e) => ({ ...e, ruleScore: e.reward }));
    expect(evaluateHoldout(perfectRules, NOW, scopes).get('GLOBAL:')!.passed).toBe(false);
    // Review labels are never scored on the holdout.
    const reviews = examples.map((e) => ({ ...e, kind: 'REVIEW' as const }));
    expect(evaluateHoldout(reviews, NOW, scopes).get('GLOBAL:')).toMatchObject({ n: 0, passed: false });
  });

  it('logs nothing without weights, and a rounded prediction with them', () => {
    expect(shadowPrediction(null, { hook: 80 })).toBeNull();
    const model = { ...zeroModel(), intercept: 0.1, weights: { ...zeroModel().weights, hook: 0.5 } };
    expect(shadowPrediction({ model, scope: 'GLOBAL', eligible: false, policyVersion: 'ridge-v1' }, { hook: 80 }))
      .toEqual({ value: 0.5, scope: 'GLOBAL', eligible: false, policyVersion: 'ridge-v1' });
  });
});

const DB_PATH = join(process.cwd(), 'data', 'test-ranking-weights.db');
const DB_URL = `file:${DB_PATH.replace(/\\/g, '/')}`;

describe('Ranking weights job', () => {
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

  afterAll(async () => {
    await prisma?.$disconnect();
    rmSync(DB_PATH, { force: true });
  });

  /** A creator whose clips get more views the stronger their hook; the rule total is noise. */
  async function publishedHistory(posts: number) {
    const random = rng(5);
    const workspace = await prisma.workspace.create({ data: { name: 'w', slug: `w-${Math.random()}`, planTier: 'PRO' } });
    const creator = await prisma.creatorAccount.create({
      data: { workspaceId: workspace.id, handle: 'c', displayName: 'c', platform: 'TWITCH', channelUrl: 'https://www.twitch.tv/c' },
    });
    const account = await prisma.socialAccount.create({ data: { workspaceId: workspace.id, platform: 'YOUTUBE_SHORTS', accountHandle: '@d', accountName: 'D' } });
    const video = await prisma.channelVideo.create({ data: {
      workspaceId: workspace.id, creatorId: creator.id, externalVideoId: `v${Math.random()}`, videoUrl: 'https://www.twitch.tv/videos/1', title: 'v',
    } });
    for (let i = 0; i < posts; i++) {
      const hook = Math.round(random() * 100);
      const publishedAt = new Date(NOW.getTime() - (150 - i * (140 / posts)) * DAY);
      const clip = await prisma.clipJob.create({ data: {
        workspaceId: workspace.id, creatorId: creator.id, sourceUrl: 'https://www.twitch.tv/videos/1', title: `c${i}`, startSec: i, endSec: i + 30,
        durationSec: 30, transcript: 'x', layout: 'CENTER_CROP_9_16', captionStyle: 'CLEAN_MINIMAL', assScript: '', compliancePassed: true,
        complianceScore: 90, complianceReportJson: '{}',
      } });
      await prisma.highlight.create({ data: {
        workspaceId: workspace.id, channelVideoId: video.id, clipId: clip.id, startSec: i, endSec: i + 30,
        scoresJson: JSON.stringify({ hook }), totalScore: Math.round(random() * 100),
      } });
      const post = await prisma.publishPost.create({ data: {
        workspaceId: workspace.id, clipJobId: clip.id, socialAccountId: account.id, idempotencyKey: `k-${Math.random()}`, platform: 'YOUTUBE_SHORTS',
        captionText: 'c', status: 'PUBLISHED_LIVE', directProvider: 'youtube', externalPostId: `p${i}`, publishedAt,
      } });
      const views = Math.round(1000 * Math.exp(hook / 30) * (0.9 + random() * 0.2));
      await prisma.postMetricSnapshot.create({ data: {
        workspaceId: workspace.id, publishPostId: post.id, sourceMode: 'LIVE_PLATFORM_API', stage: 3, metricsVersion: 2, capturedAt: new Date(publishedAt.getTime() + 7 * DAY),
        views, likes: Math.round(views / 20), comments: Math.round(views / 200), shares: 0, sharesReported: false,
      } });
    }
    return { workspace, creator };
  }

  it('writes nothing until there are enough measured outcomes', async () => {
    await publishedHistory(MIN_GLOBAL_OUTCOMES);
    // The first five posts have no baseline yet, so this history yields fewer outcomes than the minimum.
    expect(await runRankingFit(prisma, NOW)).toMatchObject({ status: 'NOT_ENOUGH_DATA' });
    expect(await prisma.rankingWeights.count()).toBe(0);
  });

  it('fits global, workspace and creator weights, skips a recent refit and counts passing refits', async () => {
    const { workspace, creator } = await publishedHistory(80);
    const first = await runRankingFit(prisma, NOW);
    expect(first).toMatchObject({ status: 'FITTED', scopes: expect.any(Number) });
    const creatorRow = await prisma.rankingWeights.findUniqueOrThrow({ where: { scope_scopeId_platform: { scope: 'CREATOR', scopeId: creator.id, platform: '' } } });
    expect(creatorRow).toMatchObject({ workspaceId: workspace.id, policyVersion: 'ridge-v1' });
    expect(JSON.parse(creatorRow.weightsJson).weights.hook).toBeGreaterThan(0);
    const holdout = JSON.parse(creatorRow.holdoutJson);
    expect(holdout).toMatchObject({ passed: true });
    expect(holdout.learned).toBeGreaterThan(holdout.rules ?? 0);
    expect(creatorRow.passStreak).toBe(1);

    expect(await runRankingFit(prisma, new Date(NOW.getTime() + 3_600_000))).toEqual({ status: 'RECENT' });
    await runRankingFit(prisma, new Date(NOW.getTime() + 7 * 3_600_000));
    const learned = await loadLearnedModel(prisma, workspace.id, creator.id, new Date(NOW.getTime() + 7 * 3_600_000));
    expect(learned).toMatchObject({ scope: 'CREATOR', eligible: true, policyVersion: 'ridge-v1' });
    // A creator with no row of its own falls back to the workspace's weights.
    expect(await loadLearnedModel(prisma, workspace.id, 'someone-else', NOW)).toMatchObject({ scope: 'WORKSPACE' });
    // Weights nobody refitted for two weeks are ignored.
    expect(await loadLearnedModel(prisma, workspace.id, creator.id, new Date(NOW.getTime() + 30 * DAY))).toBeNull();
  });
});
