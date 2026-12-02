import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdirSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { engagementFromLearned, fatigueOf, thompsonOrder, totalValue } from '@clip-network/shared';
import { prismaClientFor } from '../db.js';
import { readyClips, readyPosts, RENDER_STARVATION_MS } from '../engines/editing/source-automation.js';

const DAY = 86_400_000;
const NOW = new Date('2026-12-01T12:00:00Z');

function rng(seed: number) {
  let s = seed;
  return () => { s = (s * 1103515245 + 12345) % 2 ** 31; return s / 2 ** 31; };
}

describe('Total Value', () => {
  it('combines engagement, platform fit, campaign value, penalty and fatigue', () => {
    expect(totalValue({ engagement: 0.8, durationFit: 100, campaign: 50, complianceScore: 100, fatigue: 0 }))
      .toEqual({ value: 0.9, engagement: 0.8, platformFit: 1, campaignValue: 0.1, penalty: 0, fatigue: 0 });
    // A poor length fit halves engagement at most; a compliance shortfall and fatigue subtract.
    expect(totalValue({ engagement: 0.8, durationFit: 0, complianceScore: 80, fatigue: 0.1 }).value).toBeCloseTo(0.4 - 0.1 - 0.1, 6);
    // Fatigue is capped, and engagement is kept within 0-1.
    expect(totalValue({ engagement: 2, complianceScore: 100, fatigue: 5 })).toMatchObject({ engagement: 1, fatigue: 0.3, value: 0.7 });
    expect(engagementFromLearned(0)).toBe(0.5);
    expect(engagementFromLearned(10)).toBeCloseTo(1, 6);
  });

  it('tires of a topic the creator posted lately, fading over days', () => {
    const candidate = { category: 'HOT_TAKE', topics: ['patch', 'nerf'] };
    const at = (daysAgo: number) => new Date(NOW.getTime() - daysAgo * DAY);
    expect(fatigueOf(candidate, [], NOW)).toBe(0);
    const yesterday = fatigueOf(candidate, [{ category: 'FUNNY', topics: ['nerf'], at: at(1) }], NOW);
    const lastWeek = fatigueOf(candidate, [{ category: 'FUNNY', topics: ['nerf'], at: at(7) }], NOW);
    expect(yesterday).toBeCloseTo(0.05 * Math.exp(-1 / 3), 6);
    expect(lastWeek).toBeLessThan(yesterday);
    // Same category counts too; older than the window, unrelated, or a catch-all category does not.
    expect(fatigueOf(candidate, [{ category: 'HOT_TAKE', topics: [], at: at(0) }], NOW)).toBeCloseTo(0.05, 6);
    expect(fatigueOf(candidate, [{ category: 'HOT_TAKE', topics: ['nerf'], at: at(20) }], NOW)).toBe(0);
    expect(fatigueOf(candidate, [{ category: 'STORY', topics: ['raid'], at: at(0) }], NOW)).toBe(0);
    expect(fatigueOf({ category: 'OTHER', topics: [] }, [{ category: 'OTHER', topics: [], at: at(0) }], NOW)).toBe(0);
  });

  it('orders by value without exploring when every candidate fits or exploration is off', () => {
    expect(thompsonOrder([0.2, 0.9, 0.5], 5, 0.08)).toEqual({ order: [1, 2, 0], propensities: [1, 1, 1], explored: [false, false, false] });
    expect(thompsonOrder([0.2, 0.9, 0.5], 1, 0)).toEqual({ order: [1, 2, 0], propensities: [0, 1, 0], explored: [false, false, false] });
  });

  it('samples among close candidates, logs how likely each was chosen, and never promotes the lower half', () => {
    // Two equal leaders for one slot: each is chosen about half the time.
    const tie = thompsonOrder([0.6, 0.6, 0.1, 0.05], 1, 0.05, rng(1), 2000);
    expect(tie.propensities[0]).toBeGreaterThan(0.4);
    expect(tie.propensities[1]).toBeGreaterThan(0.4);
    expect(tie.propensities[0]! + tie.propensities[1]!).toBeCloseTo(1, 6);
    // The lower half is never sampled into the slots.
    expect(tie.propensities[2]).toBe(0);
    expect(tie.order.slice(2)).toEqual([2, 3]);
    // A clear leader keeps its slot almost always.
    expect(thompsonOrder([0.9, 0.3, 0.2, 0.1], 1, 0.03, rng(2)).propensities[0]).toBe(1);
    // Over many recordings, a candidate the deterministic order would leave out is sometimes chosen, and flagged.
    const random = rng(3);
    const runs = Array.from({ length: 200 }, () => thompsonOrder([0.6, 0.58, 0.2, 0.1], 1, 0.05, random));
    const exploredRuns = runs.filter((r) => r.explored[1]);
    expect(exploredRuns.length).toBeGreaterThan(0);
    expect(exploredRuns.every((r) => r.order[0] === 1 && !r.explored[0])).toBe(true);
  });
});

const DB_PATH = join(process.cwd(), 'data', 'test-total-value.db');
const DB_URL = `file:${DB_PATH.replace(/\\/g, '/')}`;

describe('Total Value ordering of renders and posts', () => {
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

  async function workspaceWithCreator() {
    const workspace = await prisma.workspace.create({ data: { name: 'w', slug: `w-${Math.random()}`, planTier: 'PRO', autoPublishEnabled: true } });
    const creator = await prisma.creatorAccount.create({
      data: { workspaceId: workspace.id, handle: 'c', displayName: 'c', platform: 'TWITCH', channelUrl: 'https://www.twitch.tv/c', autoMonitorEnabled: true },
    });
    return { workspace, creator };
  }
  const clip = (workspaceId: string, creatorId: string, title: string, priority: number | null, createdAt: Date, extra: Record<string, unknown> = {}) =>
    prisma.clipJob.create({ data: {
      workspaceId, creatorId, sourceUrl: 'https://www.twitch.tv/videos/1', title, startSec: 0, endSec: 30, durationSec: 30, transcript: 'x',
      layout: 'CENTER_CROP_9_16', captionStyle: 'CLEAN_MINIMAL', assScript: '', compliancePassed: true, complianceScore: 90, complianceReportJson: '{}',
      automationSourceKey: 'k', executionStatus: 'QUEUED', priority, createdAt, ...extra,
    } });

  it('renders the most valuable clip first, clips without a value last, and anything waiting too long before all', async () => {
    const { workspace, creator } = await workspaceWithCreator();
    const fresh = new Date(NOW.getTime() - 60_000);
    await clip(workspace.id, creator.id, 'low', 0.2, fresh);
    await clip(workspace.id, creator.id, 'none', null, fresh);
    await clip(workspace.id, creator.id, 'high', 0.9, new Date(fresh.getTime() + 1000));
    const titles = async (take: number) => (await readyClips(prisma, workspace.id, take, NOW)).map((c) => c.title);
    expect(await titles(5)).toEqual(['high', 'low', 'none']);
    await clip(workspace.id, creator.id, 'starved', 0.01, new Date(NOW.getTime() - RENDER_STARVATION_MS - 1000));
    expect(await titles(2)).toEqual(['starved', 'high']);
  });

  it('posts the most valuable approved clip first', async () => {
    const { workspace, creator } = await workspaceWithCreator();
    const account = await prisma.socialAccount.create({ data: {
      workspaceId: workspace.id, platform: 'YOUTUBE_SHORTS', accountHandle: '@d', accountName: 'D', autoPublishApproved: true,
    } });
    const posted = async (title: string, priority: number | null) => {
      const c = await clip(workspace.id, creator.id, title, priority, NOW, { executionStatus: 'COMPLETED', approvalStatus: 'APPROVED' });
      return prisma.publishPost.create({ data: {
        workspaceId: workspace.id, clipJobId: c.id, socialAccountId: account.id, idempotencyKey: `k-${Math.random()}`, platform: 'YOUTUBE_SHORTS', captionText: 'c',
      } });
    };
    const low = await posted('low', 0.1);
    const high = await posted('high', 0.8);
    const unvalued = await posted('none', null);
    const ready = await readyPosts(prisma, workspace.id);
    expect(ready.map((p) => p.id)).toEqual([high.id, low.id, unvalued.id]);
  });
});
