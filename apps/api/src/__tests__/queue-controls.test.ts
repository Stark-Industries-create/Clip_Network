import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdirSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { SAAS_PLANS } from '@clip-network/shared';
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
    const requestedAt = async (id: string) => (await prisma.channelVideo.findUniqueOrThrow({ where: { id } })).requestedAt;
    expect(await requestedAt(waiting.id)).not.toBeNull();
    // Not one a worker is checking: that would start a second check beside it.
    const again = await app.inject({ method: 'POST', url: `/api/v1/monitor/videos/${running.id}/clip`, headers: owner });
    expect(again.statusCode).toBe(409);
    expect(await requestedAt(running.id)).toBeNull();
    // Skipping it takes the request back.
    expect((await skip(waiting.id)).statusCode).toBe(200);
    expect(await requestedAt(waiting.id)).toBeNull();
  });

  it('says a recording waits for a person while automatic clipping is off, until somebody asks for it', async () => {
    const waiting = await video();
    await prisma.creatorAccount.update({ where: { id: creatorId }, data: { autoMonitorEnabled: false } });
    const read = async () => {
      const [details, replay, pipeline] = await Promise.all([`/api/v1/monitor/videos/${waiting.id}/details`, `/api/v1/replays/${waiting.id}`, '/api/v1/pipeline/status']
        .map((url) => app.inject({ method: 'GET', url, headers: owner })));
      return [details!.json().data.video.waitsForRequest, replay!.json().data.video.waitsForRequest,
        (pipeline!.json().data.items as { videoId: string; stage: string }[]).find((item) => item.videoId === waiting.id)!.stage];
    };
    expect(await read()).toEqual([true, true, 'PAUSED']);
    expect((await app.inject({ method: 'POST', url: `/api/v1/monitor/videos/${waiting.id}/clip`, headers: owner })).statusCode).toBe(202);
    expect(await read()).toEqual([false, false, 'QUEUED']);
    await prisma.creatorAccount.update({ where: { id: creatorId }, data: { autoMonitorEnabled: true } });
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
    // One creator is already there: the adds that fit get a place, the four beyond them do not.
    const free = SAAS_PLANS.FREE.maxCreators - 1;
    await prisma.workspace.update({ where: { id: workspaceId }, data: { planTier: 'FREE' } });
    const adds = await Promise.all(Array.from({ length: free + 4 }, (_, i) => app.inject({ method: 'POST', url: '/api/v1/creators', headers: owner, payload: {
      handle: `racer${i}`, displayName: `Racer ${i}`, platform: 'TWITCH', channelUrl: `https://www.twitch.tv/racer${i}`,
    } })));
    expect(adds.filter(res => res.statusCode === 201 || res.statusCode === 200)).toHaveLength(free);
    expect(adds.filter(res => res.statusCode === 402)).toHaveLength(4);
    expect(await prisma.creatorAccount.count({ where: { workspaceId, platform: { not: 'UPLOAD' } } })).toBe(free + 1);
  });

  it('clips the plan\'s longest stretch of a recording that is too long, instead of holding it', async () => {
    const plan = await prisma.workspace.findUniqueOrThrow({ where: { id: workspaceId }, select: { planTier: true } });
    expect(plan.planTier).toBe('FREE');
    const long = await video({ detectionStatus: 'SKIPPED', planHold: 'RECORDING_LENGTH', durationSec: 5 * 3600, automationError: 'Too long' });
    const part = (id: string, payload: Record<string, unknown> = {}, headers = owner) =>
      app.inject({ method: 'POST', url: `/api/v1/monitor/videos/${id}/clip-part`, headers, payload });

    expect((await part(long.id, {}, other)).statusCode).toBe(404);
    const res = await part(long.id);
    expect(res.statusCode).toBe(202);
    const after = await prisma.channelVideo.findUniqueOrThrow({ where: { id: long.id } });
    expect(after.detectionStatus).toBe('DETECTED');
    expect(after.planHold).toBeNull();
    expect(after.segmentStartSec).toBe(0);
    expect(after.segmentEndSec! - after.segmentStartSec!).toBe(res.json().data.endSec - res.json().data.startSec);
    expect(after.segmentEndSec).toBeLessThan(5 * 3600);

    // A later start keeps the plan's length; a start past the end is refused; a recording that fits is told to use Find clips.
    const later = await video({ detectionStatus: 'SKIPPED', planHold: 'RECORDING_LENGTH', durationSec: 5 * 3600 });
    const fromLater = await part(later.id, { startSec: 4.5 * 3600 });
    expect(fromLater.statusCode).toBe(202);
    expect(fromLater.json().data.endSec).toBe(5 * 3600);
    const bad = await video({ detectionStatus: 'SKIPPED', planHold: 'RECORDING_LENGTH', durationSec: 5 * 3600 });
    expect((await part(bad.id, { startSec: 6 * 3600 })).statusCode).toBe(400);
    const short = await video({ detectionStatus: 'SKIPPED', durationSec: 600 });
    expect((await part(short.id)).statusCode).toBe(400);
  });

  it('pauses, resumes and clears the whole workspace queue', async () => {
    const waiting = await video();
    const pause = (paused: unknown) => app.inject({ method: 'POST', url: '/api/v1/monitor/pause', headers: owner, payload: { paused } });
    expect((await pause('yes')).statusCode).toBe(400);
    expect((await pause(true)).statusCode).toBe(200);
    expect(await prisma.creatorAccount.count({ where: { workspaceId, platform: { not: 'UPLOAD' }, autoMonitorEnabled: true } })).toBe(0);
    const status = await app.inject({ method: 'GET', url: '/api/v1/pipeline/status', headers: owner });
    expect(status.json().data.paused).toBe(true);
    expect((await pause(false)).statusCode).toBe(200);
    expect(await prisma.creatorAccount.count({ where: { workspaceId, platform: { not: 'UPLOAD' }, autoMonitorEnabled: false } })).toBe(0);

    const cleared = await app.inject({ method: 'POST', url: '/api/v1/monitor/clear-queue', headers: owner });
    expect(cleared.statusCode).toBe(200);
    expect(cleared.json().data.skipped).toBeGreaterThan(0);
    expect((await prisma.channelVideo.findUniqueOrThrow({ where: { id: waiting.id } })).detectionStatus).toBe('SKIPPED');
  });

  it('keeps a workspace posting pace between 1 and 50 posts a day, or none', async () => {
    const set = (maxPostsPerDay: unknown) => app.inject({ method: 'PATCH', url: '/api/v1/workspace/automation', headers: owner, payload: { maxPostsPerDay } });
    expect((await set(0)).statusCode).toBe(400);
    expect((await set(51)).statusCode).toBe(400);
    const ok = await set(3);
    expect(ok.statusCode).toBe(200);
    expect(ok.json().data.maxPostsPerDay).toBe(3);
    expect((await set(null)).json().data.maxPostsPerDay).toBeNull();
  });
});
