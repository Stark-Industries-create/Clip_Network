import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdirSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { prismaClientFor } from '../db.js';
import { repeatPosts } from '../engines/distribution/repeat-posts.js';

const DB_PATH = join(process.cwd(), 'data', `test-repeat-posts-${process.pid}.db`);
const DB_URL = `file:${DB_PATH.replace(/\\/g, '/')}`;

describe('repeat posts from the database', () => {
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

  async function setUp(slug: string) {
    const workspace = await prisma.workspace.create({ data: { name: slug, slug } });
    const video = async (handle: string, externalVideoId: string) => {
      const creator = await prisma.creatorAccount.create({ data: { workspaceId: workspace.id, handle, displayName: handle, platform: 'YOUTUBE', channelUrl: 'https://www.youtube.com/@x' } });
      return prisma.channelVideo.create({ data: { workspaceId: workspace.id, creatorId: creator.id, externalVideoId, title: 'Stream', videoUrl: 'https://www.youtube.com/watch?v=x' } });
    };
    const clip = (source: { id: string; creatorId: string }, startSec: number, endSec: number) => prisma.clipJob.create({ data: {
      workspaceId: workspace.id, creatorId: source.creatorId, sourceVideoId: source.id, sourceUrl: 'x', title: 't', startSec, endSec,
      durationSec: endSec - startSec, transcript: '', layout: 'x', captionStyle: 'x', assScript: '', compliancePassed: true, complianceScore: 90, complianceReportJson: '{}',
    } });
    const post = async (clipJobId: string, handle: string, status: string) => {
      const account = await prisma.socialAccount.create({ data: { workspaceId: workspace.id, platform: 'YOUTUBE_SHORTS', accountName: handle, accountHandle: `${handle}-${slug}`, integrationMode: 'SANDBOX_SIMULATED' } });
      await prisma.publishPost.create({ data: { workspaceId: workspace.id, clipJobId, socialAccountId: account.id, platform: 'YOUTUBE_SHORTS', captionText: 'x', idempotencyKey: `${clipJobId}-${handle}`, status, executionMode: 'SANDBOX_SIMULATED' } });
    };
    return { workspace, video, clip, post };
  }

  it('finds the same moment on another account, also under another creator, and nothing else', async () => {
    const { workspace, video, clip, post } = await setUp('one');
    const [first, again, other] = [await video('a', 'v1'), await video('b', 'v1'), await video('c', 'v2')];
    const target = await clip(first, 100, 130);
    await post((await clip(again, 102, 134)).id, '@same', 'PUBLISHED_LIVE');
    await post((await clip(first, 400, 430)).id, '@later-moment', 'PUBLISHED_LIVE');
    await post((await clip(other, 100, 130)).id, '@other-video', 'PUBLISHED_LIVE');
    // A copy that only waits for approval may never go out.
    await post((await clip(first, 101, 131)).id, '@undecided', 'AWAITING_APPROVAL');
    await post(target.id, '@own', 'SCHEDULED');
    await post(target.id, '@failed', 'FAILED');
    const found = (await repeatPosts(prisma, workspace.id, [target.id])).get(target.id)!;
    expect(found.map(({ handle, live }) => [handle, live]).sort()).toEqual([['@own-one', false], ['@same-one', true]]);
  });

  it("never reads another workspace's clips", async () => {
    const mine = await setUp('two');
    const theirs = await setUp('three');
    const target = await mine.clip(await mine.video('a', 'v9'), 0, 30);
    const copy = await theirs.clip(await theirs.video('a', 'v9'), 0, 30);
    await theirs.post(copy.id, '@theirs', 'PUBLISHED_LIVE');
    expect((await repeatPosts(prisma, mine.workspace.id, [target.id])).get(target.id)).toEqual([]);
    expect((await repeatPosts(prisma, mine.workspace.id, [copy.id])).size).toBe(0);
  });
});
