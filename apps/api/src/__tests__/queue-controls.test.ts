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

const DB_PATH = join(process.cwd(), 'data', 'test-queue-controls.db');
const DB_URL = `file:${DB_PATH.replace(/\\/g, '/')}`;

describe('Queue controls and plan limits', () => {
  let prisma: PrismaClient;
  let app: ReturnType<typeof buildServer>;
  let owner: Record<string, string>;
  let other: Record<string, string>;
  let workspaceId: string;
  let creatorId: string;
  let serial = 0;

  async function register(email: string) {
    const res = await app.inject({ method: 'POST', url: '/api/v1/auth/register', payload: {
      name: 'Owner', email, password: 'Password123', workspaceName: `Studio ${email}`, termsAccepted: true,
    } });
    const id = res.json().data.workspace.id as string;
    return { id, headers: { authorization: `Bearer ${res.json().data.token}`, 'x-workspace-id': id } };
  }

  async function video(data: Record<string, unknown> = {}) {
    serial += 1;
    return prisma.channelVideo.create({ data: {
      workspaceId, creatorId, externalVideoId: `vid${String(serial).padStart(8, '0')}`, title: `Recording ${serial}`,
      videoUrl: `https://www.twitch.tv/videos/${serial}`, publishedAt: new Date(), detectionStatus: 'DETECTED', ...data,
    } });
  }
  const status = async (id: string) => (await prisma.channelVideo.findUniqueOrThrow({ where: { id } })).detectionStatus;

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
    const first = await register('owner@queue.test');
    workspaceId = first.id;
    owner = first.headers;
    other = (await register('other@queue.test')).headers;
    const creator = await app.inject({ method: 'POST', url: '/api/v1/creators', headers: owner, payload: {
      handle: 'queuer', displayName: 'Queuer', platform: 'TWITCH', channelUrl: 'https://www.twitch.tv/queuer',
    } });
    creatorId = creator.json().data.id;
  });

  afterAll(async () => {
    await app?.close();
    await prisma?.$disconnect();
    rmSync(DB_PATH, { force: true });
  });

  it('skips one waiting recording, but not one a worker is checking or another workspace\'s', async () => {
    const waiting = await video();
    const running = await video({ analysisStartedAt: new Date(), nextAutomationAttemptAt: new Date(Date.now() + 10 * 60_000) });
    const skip = (id: string, headers = owner) => app.inject({ method: 'POST', url: `/api/v1/monitor/videos/${id}/skip`, headers });

    expect((await skip(waiting.id, other)).statusCode).toBe(404);
    expect(await status(waiting.id)).toBe('DETECTED');
    expect((await skip(waiting.id)).statusCode).toBe(200);
    expect(await status(waiting.id)).toBe('SKIPPED');
    expect((await skip(running.id)).statusCode).toBe(409);
    expect(await status(running.id)).toBe('DETECTED');

    // "Find clips" puts a skipped recording back.
    const back = await app.inject({ method: 'POST', url: `/api/v1/monitor/videos/${waiting.id}/clip`, headers: owner });
    expect(back.statusCode).toBe(202);
    expect(await status(waiting.id)).toBe('DETECTED');
  });

  it('skips a recording held by the plan, so an upgrade does not clip it', async () => {
    const held = await video({ detectionStatus: 'SKIPPED', planHold: 'ANALYSIS_HOURS', automationError: 'Longer than the plan allows' });
    const more = await video({ detectionStatus: 'SKIPPED', planHold: 'MORE_MOMENTS' });
    expect((await app.inject({ method: 'POST', url: `/api/v1/monitor/videos/${held.id}/skip`, headers: owner })).statusCode).toBe(200);
    const after = await prisma.channelVideo.findUniqueOrThrow({ where: { id: held.id } });
    expect(after.planHold).toBeNull();
    expect(after.automationError).toMatch(/^Skipped/);
    expect((await app.inject({ method: 'POST', url: `/api/v1/monitor/videos/${more.id}/skip`, headers: owner })).statusCode).toBe(409);
  });

  it('clears a creator\'s whole queue and reports what is still running', async () => {
    const waiting = await video();
    const live = await video({ detectionStatus: 'LIVE' });
    const failedBefore = await video({ automationError: 'Could not check', nextAutomationAttemptAt: new Date(Date.now() - 1000), analysisStartedAt: new Date() });
    const done = await video({ detectionStatus: 'CLIPPED' });

    expect((await app.inject({ method: 'POST', url: `/api/v1/creators/${creatorId}/clear-queue`, headers: other })).statusCode).toBe(404);
    const res = await app.inject({ method: 'POST', url: `/api/v1/creators/${creatorId}/clear-queue`, headers: owner });
    expect(res.statusCode).toBe(200);
    expect(res.json().data.running).toBe(1);
    expect(await status(waiting.id)).toBe('SKIPPED');
    expect(await status(live.id)).toBe('SKIPPED');
    expect(await status(failedBefore.id)).toBe('SKIPPED');
    expect(await status(done.id)).toBe('CLIPPED');
  });

  it('lets only one of several parallel adds take the plan\'s last creator place', async () => {
    // Free allows 2 creators; one is already there.
    await prisma.workspace.update({ where: { id: workspaceId }, data: { planTier: 'FREE' } });
    const adds = await Promise.all(Array.from({ length: 5 }, (_, i) => app.inject({ method: 'POST', url: '/api/v1/creators', headers: owner, payload: {
      handle: `racer${i}`, displayName: `Racer ${i}`, platform: 'TWITCH', channelUrl: `https://www.twitch.tv/racer${i}`,
    } })));
    expect(adds.filter(res => res.statusCode === 201 || res.statusCode === 200)).toHaveLength(1);
    expect(adds.filter(res => res.statusCode === 402)).toHaveLength(4);
    expect(await prisma.creatorAccount.count({ where: { workspaceId, platform: { not: 'UPLOAD' } } })).toBe(2);
  });
});
