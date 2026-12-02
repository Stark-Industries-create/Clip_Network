import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdirSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { prismaClientFor } from '../db.js';
import { REVIEW_ORDER } from '../engines/editing/routes.js';
import { readyPosts } from '../engines/editing/source-automation.js';
import { PUBLISH_POLICY_VERSION } from '../engines/distribution/publish-clip.js';
import { remainingDailySlots } from '../engines/distribution/campaign-limits.js';
import { comparePolicies, estimate, evaluatePolicies, fitLine, targetProbabilities, type LoggedDecision } from '../services/policy-eval.js';

function rng(seed: number) {
  let s = seed;
  return () => { s = (s * 1103515245 + 12345) % 2 ** 31; return s / 2 ** 31; };
}

describe('Offline policy evaluation (pure)', () => {
  it('weighs logged rewards by target over logging probability, capping the weights', () => {
    const rows = [
      { reward: 1, logProb: 0.5, targetProb: 1, predicted: 0 },
      { reward: 0, logProb: 1, targetProb: 1, predicted: 0 },
      { reward: 2, logProb: 0.5, targetProb: 0, predicted: 0 },
    ];
    const e = estimate(rows);
    expect(e.n).toBe(3);
    expect(e.ips).toBeCloseTo((2 * 1 + 1 * 0 + 0) / 3, 4);
    expect(e.snips).toBeCloseTo(2 / 3, 4);
    // With a zero reward model, doubly robust equals IPS.
    expect(e.doublyRobust).toBeCloseTo(e.ips!, 4);
    expect(e.ess).toBeCloseTo((3 * 3) / 5, 4);
    expect(estimate([{ reward: 1, logProb: 0.001, targetProb: 1, predicted: 0 }]).ips).toBe(20);
    expect(estimate([])).toEqual({ n: 0, ips: null, snips: null, doublyRobust: null, ess: 0 });
    // A deterministic policy evaluated on its own deterministic log gives the plain mean, whatever the reward model.
    expect(estimate([{ reward: 3, logProb: 1, targetProb: 1, predicted: 1 }, { reward: 1, logProb: 1, targetProb: 1, predicted: 5 }]).doublyRobust).toBeCloseTo(2, 4);
  });

  it('fits the reward model and derives each policy from the logged batch', () => {
    expect(fitLine([0, 1, 2], [1, 3, 5])).toEqual({ a: 1, b: 2 });
    expect(fitLine([1, 1], [2, 4])).toEqual({ a: 3, b: 0 });
    const d = (batch: string, ruleScore: number, explored: boolean, slots = 1): LoggedDecision =>
      ({ batch, reward: 0, propensity: 0.5, explored, value: 0.5, ruleScore, slots });
    expect(targetProbabilities([d('a', 0.2, false), d('a', 0.9, true), d('b', 0.5, false, 2), d('b', 0.4, false, 2)]))
      .toEqual({ greedy: [1, 0, 1, 1], rules: [0, 1, 1, 1] });
  });

  it('compares live, greedy and rules-only on the same decisions', () => {
    const random = rng(4);
    const decisions: LoggedDecision[] = Array.from({ length: 200 }, (_, i) => {
      const value = random();
      // The rule score is noise; the live value predicts the reward.
      return { batch: `b${Math.floor(i / 2)}`, reward: value, propensity: 0.5 + 0.5 * random(), explored: random() < 0.1, value, ruleScore: random(), slots: 1 };
    });
    const result = comparePolicies(decisions);
    expect(result.live.n).toBe(200);
    expect(result.rulesOnly.coverage).toBeCloseTo(0.5, 2);
    expect(result.greedy.ess).toBeGreaterThan(50);
    expect(result.liveMinusRules).not.toBeNull();
    expect(comparePolicies([])).toMatchObject({ live: { n: 0, meanReward: null }, liveMinusRules: null });
  });
});

const DB_PATH = join(process.cwd(), 'data', 'test-phase3-completion.db');
const DB_URL = `file:${DB_PATH.replace(/\\/g, '/')}`;

describe('Review order, publish sampling and policy evaluation (database)', () => {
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

  async function setup(explorationLevel = 'OFF', maxPostsPerDay: number | null = 1) {
    const workspace = await prisma.workspace.create({ data: { name: 'w', slug: `w-${Math.random()}`, planTier: 'PRO', autoPublishEnabled: true, explorationLevel } });
    const creator = await prisma.creatorAccount.create({
      data: { workspaceId: workspace.id, handle: 'c', displayName: 'c', platform: 'TWITCH', channelUrl: 'https://www.twitch.tv/c', autoMonitorEnabled: true },
    });
    const account = await prisma.socialAccount.create({ data: {
      workspaceId: workspace.id, platform: 'YOUTUBE_SHORTS', accountHandle: '@d', accountName: 'D', autoPublishApproved: true,
    } });
    if (maxPostsPerDay !== null) {
      await prisma.campaign.create({ data: {
        workspaceId: workspace.id, name: 'Daily', status: 'ACTIVE', maxPostsPerDay, creators: { create: { creatorId: creator.id } },
      } });
    }
    const clip = (title: string, priority: number | null, extra: Record<string, unknown> = {}) => prisma.clipJob.create({ data: {
      workspaceId: workspace.id, creatorId: creator.id, sourceUrl: 'https://www.twitch.tv/videos/1', title, startSec: 0, endSec: 30, durationSec: 30,
      transcript: 'x', layout: 'CENTER_CROP_9_16', captionStyle: 'CLEAN_MINIMAL', assScript: '', compliancePassed: true, complianceScore: 90,
      complianceReportJson: '{}', automationSourceKey: 'k', executionStatus: 'COMPLETED', approvalStatus: 'APPROVED', priority, ...extra,
    } });
    const post = async (title: string, priority: number | null, extra: Record<string, unknown> = {}) => {
      const c = await clip(title, priority, extra);
      const p = await prisma.publishPost.create({ data: {
        workspaceId: workspace.id, clipJobId: c.id, socialAccountId: account.id, idempotencyKey: `k-${Math.random()}`, platform: 'YOUTUBE_SHORTS', captionText: 'c',
      } });
      return { clip: c, post: p };
    };
    return { workspace, creator, clip, post };
  }

  it('lists clips for review highest Total Value first, newest first among equals, unvalued last', async () => {
    const { workspace, clip } = await setup('OFF', null);
    await clip('low', 0.2);
    await clip('none', null);
    await clip('high', 0.9);
    await new Promise((r) => setTimeout(r, 5));
    await clip('low-newer', 0.2);
    const list = await prisma.clipJob.findMany({ where: { workspaceId: workspace.id }, orderBy: REVIEW_ORDER, select: { title: true } });
    expect(list.map((c) => c.title)).toEqual(['high', 'low-newer', 'low', 'none']);
  });

  it('gives the daily slot to the most valuable post when exploration is off, and logs the decision once', async () => {
    const { workspace, creator, post } = await setup('OFF', 1);
    const weak = await post('weak', 0.3);
    const strong = await post('strong', 0.8);
    expect(await remainingDailySlots(prisma, workspace.id, creator.id)).toBe(1);
    const ready = await readyPosts(prisma, workspace.id);
    expect(ready[0]).toEqual({ id: strong.post.id });
    expect(ready).toContainEqual({ id: weak.post.id });
    const decisions = await prisma.rankDecision.findMany({ where: { workspaceId: workspace.id, stage: 'PUBLISH' } });
    expect(decisions).toEqual([expect.objectContaining({
      clipId: strong.clip.id, policyVersion: PUBLISH_POLICY_VERSION, propensity: 1, explored: false, predictedValue: 0.8,
    })]);
    expect(JSON.parse(decisions[0]!.featuresJson)).toMatchObject({ postId: strong.post.id, slots: 1, candidates: 2, exploration: 'OFF' });
    await readyPosts(prisma, workspace.id);
    expect(await prisma.rankDecision.count({ where: { workspaceId: workspace.id, stage: 'PUBLISH' } })).toBe(1);
  });

  it('samples among close posts with exploration on, logging how likely the winner was, and never explores below the compliance floor', async () => {
    const { workspace, post } = await setup('NORMAL', 1);
    // Four close posts for one slot: the upper half (two) is sampled.
    await post('a', 0.61);
    await post('b', 0.6);
    await post('c', 0.59);
    await post('d', 0.58);
    const shaky = await post('shaky', 0.99, { complianceScore: 50 });
    const ready = await readyPosts(prisma, workspace.id, 10, new Date(), rng(9));
    // The low-compliance clip never takes the slot, whatever its value.
    expect(ready[0]!.id).not.toBe(shaky.post.id);
    expect(ready.at(-1)).toEqual({ id: shaky.post.id });
    const [decision] = await prisma.rankDecision.findMany({ where: { workspaceId: workspace.id, stage: 'PUBLISH' } });
    expect(decision!.propensity).toBeGreaterThan(0);
    expect(decision!.propensity).toBeLessThan(1);
  });

  it('posts in value order without logging when nothing competes for a slot', async () => {
    const { workspace, post } = await setup('NORMAL', null);
    const low = await post('low', 0.2);
    const high = await post('high', 0.7);
    expect(await readyPosts(prisma, workspace.id)).toEqual([{ id: high.post.id }, { id: low.post.id }]);
    expect(await prisma.rankDecision.count({ where: { workspaceId: workspace.id } })).toBe(0);
  });

  it('evaluates logged publishing decisions once their posts have measured outcomes', async () => {
    const { workspace } = await setup('OFF', 1);
    // A decision whose post has no measured outcome yet is counted but not evaluated.
    const result = await evaluatePolicies(prisma, { stage: 'PUBLISH', since: new Date(Date.now() - 86_400_000), workspaceId: workspace.id });
    expect(result).toMatchObject({ withOutcome: 0, live: { n: 0 } });
    const all = await evaluatePolicies(prisma, { stage: 'PUBLISH', since: new Date(Date.now() - 86_400_000) });
    expect(all.decisions).toBeGreaterThan(0);
    expect(all.withOutcome).toBe(0);
  });
});
