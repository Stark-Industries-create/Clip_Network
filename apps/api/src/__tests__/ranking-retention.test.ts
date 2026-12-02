import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdirSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { prismaClientFor } from '../db.js';
import { pruneRankingData } from '../services/ranking-retention.js';

const DB_PATH = join(process.cwd(), 'data', 'test-ranking-retention.db');
const DB_URL = `file:${DB_PATH.replace(/\\/g, '/')}`;
const NOW = new Date('2026-12-01T00:00:00Z');
const daysAgo = (days: number) => new Date(NOW.getTime() - days * 86_400_000);

describe('Ranking data retention', () => {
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

  beforeEach(async () => {
    await prisma.rankingWeights.deleteMany({});
    await prisma.workspace.deleteMany({});
  });

  afterAll(async () => {
    await prisma?.$disconnect();
    rmSync(DB_PATH, { force: true });
  });

  /** A workspace with one clip and one post, ranking decisions and snapshots at the given ages (days). */
  async function workspaceWithHistory(name: string, ages: number[]) {
    const workspace = await prisma.workspace.create({ data: { name, slug: `${name}-${Math.random()}` } });
    const creator = await prisma.creatorAccount.create({
      data: { workspaceId: workspace.id, handle: name, displayName: name, platform: 'TWITCH', channelUrl: `https://www.twitch.tv/${name}` },
    });
    const clip = await prisma.clipJob.create({ data: {
      workspaceId: workspace.id, creatorId: creator.id, sourceUrl: 'u', title: name, startSec: 0, endSec: 20, durationSec: 20, transcript: 'x',
      layout: 'CENTER_CROP_9_16', captionStyle: 'CLEAN_MINIMAL', assScript: '', compliancePassed: true, complianceScore: 90, complianceReportJson: '{}',
    } });
    const account = await prisma.socialAccount.create({ data: {
      workspaceId: workspace.id, platform: 'YOUTUBE_SHORTS', accountName: name, accountHandle: name,
    } });
    const post = await prisma.publishPost.create({ data: {
      workspaceId: workspace.id, clipJobId: clip.id, socialAccountId: account.id, platform: 'YOUTUBE_SHORTS', captionText: 'c', idempotencyKey: `${name}-post`,
    } });
    for (const age of ages) {
      await prisma.rankDecision.create({ data: { workspaceId: workspace.id, clipId: clip.id, stage: 'CHOOSE', policyVersion: 'v', predictedValue: 0.5, createdAt: daysAgo(age) } });
      await prisma.postMetricSnapshot.create({ data: { workspaceId: workspace.id, publishPostId: post.id, views: age, capturedAt: daysAgo(age) } });
    }
    return { workspace, clip, post };
  }

  const fit = (workspaceId: string | null, fittedAt: Date, scope = 'WORKSPACE', scopeId = workspaceId ?? '') => prisma.rankingWeights.create({ data: {
    scope, scopeId, workspaceId, weightsJson: '{}', n: 10, k: 20, z: 0.3, policyVersion: 'learned-v1', fittedAt,
  } });

  it('deletes rows over 90 days old only where the workspace was fitted after them', async () => {
    const { workspace } = await workspaceWithHistory('fitted', [200, 150, 120, 95, 60, 10]);
    await fit(workspace.id, daysAgo(1));
    const result = await pruneRankingData(prisma, NOW);
    // Over 90 days: 200, 150, 120 and 95 days old. The newest snapshot of the post (10 days) is never in range anyway.
    expect(result).toEqual({ workspaces: 1, rankDecisions: 4, metricSnapshots: 4 });
    const left = await prisma.rankDecision.findMany({ where: { workspaceId: workspace.id }, orderBy: { createdAt: 'asc' } });
    expect(left.map((row) => row.createdAt)).toEqual([daysAgo(60), daysAgo(10)]);
    expect((await prisma.postMetricSnapshot.findMany({ where: { workspaceId: workspace.id } })).map((row) => row.views).sort((a, b) => a - b)).toEqual([10, 60]);
  });

  it('never deletes rows newer than the last fit, even when they are over 90 days old', async () => {
    const { workspace } = await workspaceWithHistory('stale-fit', [200, 150, 120, 95, 30]);
    // Last fitted 130 days ago: only rows older than that fit may go.
    await fit(workspace.id, daysAgo(130));
    const result = await pruneRankingData(prisma, NOW);
    expect(result).toMatchObject({ rankDecisions: 2, metricSnapshots: 2 });
    const left = await prisma.rankDecision.findMany({ where: { workspaceId: workspace.id }, orderBy: { createdAt: 'asc' } });
    expect(left.map((row) => row.createdAt)).toEqual([daysAgo(120), daysAgo(95), daysAgo(30)]);
  });

  it('keeps everything in a workspace that was never fitted, and other workspaces are untouched', async () => {
    const never = await workspaceWithHistory('never', [300, 200]);
    const other = await workspaceWithHistory('other', [300, 10]);
    // A global fit and another workspace's fit do not count for this workspace.
    await fit(null, daysAgo(1), 'GLOBAL', '');
    await fit(other.workspace.id, daysAgo(1));
    await pruneRankingData(prisma, NOW);
    expect(await prisma.rankDecision.count({ where: { workspaceId: never.workspace.id } })).toBe(2);
    expect(await prisma.postMetricSnapshot.count({ where: { workspaceId: never.workspace.id } })).toBe(2);
    expect(await prisma.rankDecision.count({ where: { workspaceId: other.workspace.id } })).toBe(1);
  });

  it("counts a creator-scope fit of the workspace and always keeps a post's newest and outcome snapshots", async () => {
    const { workspace, post } = await workspaceWithHistory('creator-fit', []);
    // Only old snapshots: the newest (100 days) is what the app shows; the 7-day live one is the fit's outcome label.
    await prisma.postMetricSnapshot.createMany({ data: [
      { workspaceId: workspace.id, publishPostId: post.id, views: 1, capturedAt: daysAgo(400), stage: 1, sourceMode: 'LIVE_PLATFORM_API' },
      { workspaceId: workspace.id, publishPostId: post.id, views: 3, capturedAt: daysAgo(390), stage: 3, sourceMode: 'LIVE_PLATFORM_API' },
      { workspaceId: workspace.id, publishPostId: post.id, views: 2, capturedAt: daysAgo(395), stage: 2, sourceMode: 'LIVE_PLATFORM_API' },
      { workspaceId: workspace.id, publishPostId: post.id, views: 4, capturedAt: daysAgo(100) },
    ] });
    await fit(workspace.id, daysAgo(2), 'CREATOR', 'creator-1');
    const result = await pruneRankingData(prisma, NOW);
    expect(result.metricSnapshots).toBe(2);
    const left = await prisma.postMetricSnapshot.findMany({ where: { publishPostId: post.id } });
    expect(left.map((row) => row.views).sort((a, b) => a - b)).toEqual([3, 4]);
    // A second run has nothing more to do.
    expect(await pruneRankingData(prisma, NOW)).toEqual({ workspaces: 0, rankDecisions: 0, metricSnapshots: 0 });
  });
});
