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
import { NOT_AUTOMATIC_MESSAGE } from '../engines/editing/source-automation.js';
import { failureDetail, JOB_KINDS, JOB_STATES, listJobs } from '../services/admin-jobs.js';

const DB_PATH = join(process.cwd(), 'data', 'test-admin-jobs.db');
const DB_URL = `file:${DB_PATH.replace(/\\/g, '/')}`;

type Job = { kind: string; id: string; state: string; progress: string; canRetry: boolean; canCancel: boolean; note: string | null };

describe('Admin job dashboard', () => {
  let prisma: PrismaClient;
  let app: ReturnType<typeof buildServer>;
  let admin: Record<string, string>;
  let owner: Record<string, string>;
  let workspaceId: string;
  let creatorId: string;

  const list = async (query = '') => {
    const res = await app.inject({ method: 'GET', url: `/api/v1/admin/jobs${query}`, headers: admin });
    expect(res.statusCode).toBe(200);
    return res.json().data as { jobs: Job[]; counts: Record<string, number>; byKind: Record<string, Record<string, number>> };
  };
  const find = async (id: string) => (await list()).jobs.find((job) => job.id === id)!;
  const act = (kind: string, id: string, action: string) =>
    app.inject({ method: 'POST', url: `/api/v1/admin/jobs/${kind}/${id}/${action}`, headers: admin });

  async function clip(title: string) {
    const res = await app.inject({ method: 'POST', url: '/api/v1/clips/ingest', headers: owner, payload: {
      creatorId, sourceUrl: 'https://www.twitch.tv/videos/9', title, startSec: 0, endSec: 30,
      transcriptText: 'a clean clip about the launch window opening today.',
    } });
    expect(res.statusCode).toBe(201);
    return res.json().data.clip.id as string;
  }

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
      name: 'Jobs Owner', email: 'owner@jobs.test', password: 'Password123', workspaceName: 'Jobs Studio', termsAccepted: true,
    } });
    workspaceId = reg.json().data.workspace.id;
    owner = { authorization: `Bearer ${reg.json().data.token}`, 'x-workspace-id': workspaceId };
    await prisma.workspace.update({ where: { id: workspaceId }, data: { monthlyClipLimit: 1000, planTier: 'PRO' } });
    const adminReg = await app.inject({ method: 'POST', url: '/api/v1/auth/register', payload: {
      name: 'Support', email: 'support@jobs.test', password: 'Password123', workspaceName: 'Support', termsAccepted: true,
    } });
    await prisma.user.update({ where: { id: adminReg.json().data.user.id }, data: { systemRole: 'SUPER_ADMIN', emailVerifiedAt: new Date() } });
    admin = { authorization: `Bearer ${adminReg.json().data.token}` };
    const creator = await app.inject({ method: 'POST', url: '/api/v1/creators', headers: owner, payload: {
      handle: 'jobber', displayName: 'Jobber', platform: 'TWITCH', channelUrl: 'https://www.twitch.tv/jobber',
    } });
    creatorId = creator.json().data.id;
  });

  afterAll(async () => {
    await app?.close();
    await prisma?.$disconnect();
    rmSync(DB_PATH, { force: true });
  });

  it('shows what the program said when a clip failed, without signed link parameters', () => {
    const plain = 'Could not download this section of the recording. Check that it is still available.';
    const said = "yt-dlp: ERROR: [youtube] AITUq3aW_8w: Unable to download API page: ('Connection aborted.', RemoteDisconnected('Remote end closed connection without response'))";
    const logs = JSON.stringify(['Rendering clip', 'Attempt 1 failed: ' + plain + ' (' + said + '). Trying again in 5 minutes.',
      'Rendering failed: ' + plain + ' (' + said + ')']);
    expect(failureDetail(logs, plain)).toBe(said);
    expect(failureDetail(JSON.stringify(['Rendering failed: x (ffmpeg: https://s3.example/a.mp4?X-Amz-Signature=abc not found)']), 'x'))
      .toBe('ffmpeg: https://s3.example/a.mp4 not found');
    expect(failureDetail(JSON.stringify(['Rendered']), plain)).toBeNull();
    expect(failureDetail('not json', plain)).toBeNull();
  });

  it('is for support staff only and checks its filters', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/v1/admin/jobs', headers: owner })).statusCode).toBe(403);
    expect((await app.inject({ method: 'POST', url: '/api/v1/admin/jobs/RENDER/x/retry', headers: owner })).statusCode).toBe(403);
    expect((await app.inject({ method: 'GET', url: '/api/v1/admin/jobs?state=SLEEPING', headers: admin })).statusCode).toBe(400);
    expect((await act('RENDER', 'x', 'explode')).statusCode).toBe(404);
    expect((await act('RENDER', 'missing', 'retry')).json().error).toBe('That job no longer exists.');
  });

  it('retries and cancels automatic renders and gives the monthly clip back on cancel', async () => {
    const id = await clip('Queued render');
    await prisma.clipJob.update({ where: { id }, data: {
      automationSourceKey: 'sources/x', executionStatus: 'QUEUED', outputMp4Path: null, quotaChargedAt: new Date(),
    } });
    await prisma.workspace.update({ where: { id: workspaceId }, data: { clipsUsedThisPeriod: 5 } });
    expect(await find(id)).toMatchObject({ kind: 'RENDER', state: 'WAITING', canCancel: true, canRetry: false });

    const cancel = await act('RENDER', id, 'cancel');
    expect(cancel.statusCode).toBe(200);
    expect(await prisma.clipJob.findUnique({ where: { id } })).toMatchObject({ executionStatus: 'CANCELLED', errorMessage: 'Cancelled by support.' });
    expect((await prisma.workspace.findUnique({ where: { id: workspaceId } }))?.clipsUsedThisPeriod).toBe(4);
    expect(await prisma.auditLog.findFirst({ where: { action: 'ADMIN_JOB_CANCELLED', entityId: id } })).not.toBeNull();
    // Cancelling twice is refused, not repeated.
    expect((await act('RENDER', id, 'cancel')).statusCode).toBe(409);

    expect((await find(id)).canRetry).toBe(true);
    expect((await act('RENDER', id, 'retry')).json().data.detail).toBe('Queued again');
    expect(await prisma.clipJob.findUnique({ where: { id } })).toMatchObject({ executionStatus: 'QUEUED', renderAttempts: 0, errorMessage: null });
    expect((await prisma.workspace.findUnique({ where: { id: workspaceId } }))?.clipsUsedThisPeriod).toBe(5);

    // A render a worker holds right now cannot be cancelled.
    await prisma.clipJob.update({ where: { id }, data: { executionStatus: 'RUNNING', renderLeaseAt: new Date(), renderAttempts: 1 } });
    expect(await find(id)).toMatchObject({ state: 'RUNNING', progress: 'Rendering (try 1 of 3)', canCancel: false });
    expect((await act('RENDER', id, 'cancel')).json().error).toBe('It is running now and cannot be stopped.');

    // A live clip waiting for its replay (lease in the future) is on hold, not queued, and is not cancellable.
    await prisma.clipJob.update({ where: { id }, data: { renderLeaseAt: new Date(Date.now() + 7 * 60_000) } });
    expect(await find(id)).toMatchObject({ state: 'HELD', progress: 'Made live; waiting for the platform to finish the replay', canCancel: false });

    // A clip whose recording was deleted would fail the same way again, so no retry is offered.
    await prisma.clipJob.update({ where: { id }, data: { executionStatus: 'FAILED', renderLeaseAt: null, errorMessage: 'Could not download this section of the recording.',
      executionLogsJson: JSON.stringify(['Rendering failed: Could not download this section of the recording. (yt-dlp: ERROR: [twitch:vod] 1: Video 1 does not exist)']) } });
    expect(await find(id)).toMatchObject({ state: 'FAILED', canRetry: false, error: 'The recording was deleted or is no longer public, so this clip cannot be made.' });

    // A clip made by hand is retried from its own page.
    const manual = await clip('Hand made');
    await prisma.clipJob.update({ where: { id: manual }, data: { executionStatus: 'FAILED', errorMessage: 'Bad source' } });
    expect(await find(manual)).toMatchObject({ state: 'FAILED', canRetry: false, note: 'A clip made by hand is retried from its clip page.' });
    expect((await act('RENDER', manual, 'retry')).statusCode).toBe(409);
  });

  it('retries failed recordings and stops waiting ones, never running ones', async () => {
    const make = (externalVideoId: string, data: Record<string, unknown>) => prisma.channelVideo.create({ data: {
      workspaceId, creatorId, externalVideoId, title: externalVideoId, videoUrl: `https://www.twitch.tv/videos/${externalVideoId}`, ...data,
    } });
    const failed = await make('failed', { detectionStatus: 'SKIPPED', automationError: 'Could not download.' });
    const waiting = await make('waiting', { requestedAt: new Date() });
    const running = await make('running', { analysisStartedAt: new Date(), nextAutomationAttemptAt: new Date(Date.now() + 60_000) });
    const held = await make('held', { detectionStatus: 'SKIPPED', planHold: 'ANALYSIS_HOURS' });

    expect(await find(failed.id)).toMatchObject({ kind: 'ANALYSIS', state: 'FAILED', canRetry: true });
    // Left alone because the plan does not clip new videos by itself: nothing went wrong, and "Try again" must not queue it.
    const aside = await make('aside', { detectionStatus: 'SKIPPED', automationError: NOT_AUTOMATIC_MESSAGE });
    expect(await find(aside.id)).toMatchObject({ state: 'DONE', canRetry: false, error: null });
    expect(await find(waiting.id)).toMatchObject({ state: 'WAITING', canCancel: true });
    expect(await find(running.id)).toMatchObject({ state: 'RUNNING', canCancel: false });
    expect(await find(held.id)).toMatchObject({ state: 'HELD', canRetry: false, note: 'Upgrade the plan or raise its limits to continue.' });

    // A broadcast still live is waiting for its replay, not stuck finding moments, and support cannot cancel it.
    const live = await make('live', { detectionStatus: 'LIVE' });
    const finalizing = await make('finalizing', { detectionStatus: 'FINALIZING' });
    const checkedLive = await make('checked-live', { analysisStartedAt: new Date(Date.now() - 39 * 60_000),
      nextAutomationAttemptAt: new Date(Date.now() + 10 * 60_000), automationError: 'The broadcast is still live or processing.' });
    expect(await find(live.id)).toMatchObject({ state: 'HELD', progress: 'Live now; clipped once the broadcast ends', canCancel: false, canRetry: false });
    expect(await find(finalizing.id)).toMatchObject({ state: 'HELD', canCancel: false });
    expect((await find(checkedLive.id)).state).toBe('RETRYING');

    // Given up after five tries: trying again starts the count afresh, or the worker would stop it at once.
    await prisma.channelVideo.update({ where: { id: failed.id }, data: { automationFailures: 5 } });
    expect((await act('ANALYSIS', failed.id, 'retry')).statusCode).toBe(200);
    expect(await prisma.channelVideo.findUnique({ where: { id: failed.id } })).toMatchObject({ detectionStatus: 'DETECTED', automationError: null, automationFailures: 0 });
    expect((await act('ANALYSIS', waiting.id, 'cancel')).statusCode).toBe(200);
    expect(await prisma.channelVideo.findUnique({ where: { id: waiting.id } })).toMatchObject({ detectionStatus: 'SKIPPED', automationError: 'Stopped by support.' });
    expect((await act('ANALYSIS', running.id, 'cancel')).statusCode).toBe(409);
    expect((await act('ANALYSIS', held.id, 'retry')).statusCode).toBe(409);
  });

  it('handles new versions and posts, and filters by kind and state', async () => {
    const id = await clip('Versioned');
    const version = await prisma.clipVersion.create({ data: {
      workspaceId, clipId: id, version: 2, editSpecJson: '{}', renderStatus: 'FAILED', renderAttempts: 3, errorMessage: 'Out of memory', durationSec: 30,
    } });
    expect(await find(version.id)).toMatchObject({ kind: 'VERSION', state: 'FAILED', canRetry: true });
    expect((await act('VERSION', version.id, 'retry')).statusCode).toBe(200);
    expect(await prisma.clipVersion.findUnique({ where: { id: version.id } })).toMatchObject({ renderStatus: 'QUEUED', renderAttempts: 0 });
    expect((await act('VERSION', version.id, 'cancel')).statusCode).toBe(200);
    expect((await prisma.clipVersion.findUnique({ where: { id: version.id } }))?.renderStatus).toBe('CANCELLED');

    const account = await app.inject({ method: 'POST', url: '/api/v1/social-accounts', headers: owner, payload: {
      platform: 'YOUTUBE_SHORTS', accountName: 'Jobs Shorts', accountHandle: '@jobs_shorts',
    } });
    const post = await prisma.publishPost.create({ data: {
      workspaceId, clipJobId: id, socialAccountId: account.json().data.id, idempotencyKey: 'jobs-post-1', platform: 'YOUTUBE_SHORTS',
      captionText: 'Launch', status: 'SCHEDULED', scheduledFor: new Date('2030-01-01T10:00:00.000Z'),
    } });
    expect(await find(post.id)).toMatchObject({ kind: 'POST', state: 'HELD', progress: 'Posts at 2030-01-01 10:00 UTC', canCancel: true, canRetry: false });
    expect((await act('POST', post.id, 'cancel')).statusCode).toBe(200);
    expect((await prisma.publishPost.findUnique({ where: { id: post.id } }))?.status).toBe('CANCELLED');
    expect((await act('POST', post.id, 'retry')).json().error).toBe('It changed in the meantime. Refresh and try again.');

    const posts = await list('?kind=POST');
    expect(posts.jobs.every((job) => job.kind === 'POST')).toBe(true);
    const cancelled = await list('?state=CANCELLED');
    expect(cancelled.jobs.length).toBeGreaterThanOrEqual(2);
    expect(cancelled.jobs.every((job) => job.state === 'CANCELLED')).toBe(true);
    expect(cancelled.counts.CANCELLED).toBe(cancelled.jobs.length);
    // Per kind, the counts add up to the overall counts, and a kind filter keeps only that kind.
    const sum = Object.values(cancelled.byKind).reduce((n, states) => n + (states.CANCELLED ?? 0), 0);
    expect(sum).toBe(cancelled.counts.CANCELLED);
    expect(Object.keys(posts.byKind)).toEqual(['POST']);
  });

  it('puts every row in exactly one state, and the counts say the same as the rows', async () => {
    const now = Date.now();
    const soon = new Date(now + 10 * 60_000);
    const past = new Date(now - 60_000);
    const old = new Date(now - 3 * 86_400_000);
    const leaving = await prisma.workspace.create({ data: { name: 'Leaving', slug: 'leaving-jobs', deletionScheduledAt: soon } });
    const watchedChannel = await prisma.creatorAccount.create({ data: { workspaceId, handle: 'seen', displayName: 'Seen', platform: 'TWITCH', channelUrl: 'https://www.twitch.tv/seen', autoMonitorEnabled: true } });
    const leavingChannel = await prisma.creatorAccount.create({ data: { workspaceId: leaving.id, handle: 'left', displayName: 'Left', platform: 'TWITCH', channelUrl: 'https://www.twitch.tv/left', autoMonitorEnabled: true } });
    const parent = await clip('Matrix parent');
    let n = 0;
    const video = (data: Record<string, unknown>) => prisma.channelVideo.create({ data: {
      workspaceId, creatorId, externalVideoId: `matrix-${n += 1}`, title: `Matrix ${n}`, videoUrl: 'https://www.twitch.tv/videos/1', ...data,
    } as never });
    // Every status with every mix of the columns the rules read.
    const reasons = [null, 'Could not download.', 'Skipped. Use this video to clip it.', 'No moment stood out.', 'Stopped by support.', 'Uploading…', NOT_AUTOMATIC_MESSAGE];
    for (const detectionStatus of ['LIVE', 'FINALIZING', 'DETECTED', 'PROCESSING', 'MOMENTS_READY', 'CLIPPED', 'SKIPPED']) {
      for (const automationError of reasons) {
        for (const nextAutomationAttemptAt of [null, past, soon]) {
          for (const analysisStartedAt of [null, past]) await video({ detectionStatus, automationError, nextAutomationAttemptAt, analysisStartedAt });
        }
      }
    }
    for (const planHold of ['ANALYSIS_HOURS', 'MORE_CLIPS']) await video({ detectionStatus: 'SKIPPED', planHold, automationError: 'Limit reached.' });
    for (const automationError of ['Uploading…', 'Could not download.']) await video({ detectionStatus: 'SKIPPED', automationError, detectedAt: old });
    await video({ requestedAt: past });
    await video({ clipJobId: parent, automationError: 'x' });
    await video({ creatorId: watchedChannel.id });
    await video({ workspaceId: leaving.id, creatorId: leavingChannel.id });
    const busy = await video({ detectionStatus: 'PROCESSING' });

    const base = await prisma.clipJob.findUniqueOrThrow({ where: { id: parent } });
    const { id: _id, shareToken: _token, ...copy } = base;
    const job = (data: Record<string, unknown>) => prisma.clipJob.create({ data: { ...copy, title: 'Matrix clip', ...data } as never });
    for (const executionStatus of ['PENDING', 'QUEUED', 'RUNNING', 'FAILED', 'TIMED_OUT', 'CANCELLED', 'COMPLETED']) {
      for (const automationSourceKey of [null, 'sources/matrix']) {
        for (const renderLeaseAt of [null, old, new Date(now), soon]) {
          await job({ executionStatus, automationSourceKey, renderLeaseAt, renderAttempts: 1,
            executionLogsJson: JSON.stringify(renderLeaseAt === old ? ['Attempt 1 failed: x'] : ['Rendering clip']) });
        }
      }
    }
    await job({ workspaceId: leaving.id, creatorId: leavingChannel.id, executionStatus: 'QUEUED', automationSourceKey: 'sources/leaving' });
    await job({ executionStatus: 'QUEUED', automationSourceKey: 'sources/busy', sourceVideoId: busy.id });

    let version = 10;
    for (const renderStatus of ['QUEUED', 'RUNNING', 'FAILED', 'CANCELLED', 'COMPLETED']) {
      await prisma.clipVersion.create({ data: { workspaceId, clipId: parent, version: version += 1, editSpecJson: '{}', renderStatus, durationSec: 30 } });
    }
    const socialAccountId = (await prisma.socialAccount.findFirstOrThrow({ where: { workspaceId } })).id;
    for (const status of ['SCHEDULED', 'PUBLISHING', 'SUBMITTED', 'FAILED', 'CANCELLED', 'BLOCKED', 'PUBLISHED_LIVE']) {
      for (const scheduledFor of [null, past, soon]) {
        await prisma.publishPost.create({ data: { workspaceId, clipJobId: parent, socialAccountId, idempotencyKey: `matrix-${n += 1}`,
          platform: 'YOUTUBE_SHORTS', captionText: 'x', status, scheduledFor } });
      }
    }

    const every = async (filter: Parameters<typeof listJobs>[1]) => {
      const rows = [];
      for (let page = 1; ; page += 1) {
        const data = await listJobs(prisma, { ...filter, page }, now);
        rows.push(...data.jobs);
        if (page * data.pageSize >= data.total) return { rows, counts: data.counts, total: data.total };
      }
    };
    for (const kind of JOB_KINDS) {
      const all = await every({ kind });
      expect(new Set(all.rows.map((row) => row.id)).size, kind).toBe(all.rows.length);
      expect(all.rows.length, kind).toBe(all.total);
      for (const state of JOB_STATES) {
        const only = await every({ kind, state });
        // The database's answer holds only rows this program would call the same.
        expect(only.rows.filter((row) => row.state !== state).map((row) => `${row.title}: ${row.state} ${row.progress}`), `${kind} ${state}`).toEqual([]);
        expect(only.rows.length, `${kind} ${state}`).toBe(all.counts[state]);
        expect(all.rows.filter((row) => row.state === state).length, `${kind} ${state} of all`).toBe(all.counts[state]);
      }
    }
    // Nothing a person made is lost between the states: every recording is counted once.
    expect((await every({ kind: 'ANALYSIS' })).total).toBe(await prisma.channelVideo.count());
    const waiting = (await every({ kind: 'ANALYSIS', state: 'WAITING' })).rows.map((row) => row.since!);
    expect(waiting.length).toBeGreaterThan(0);
    expect(waiting).toEqual([...waiting].sort());
  });

  it('narrows by workspace, words and days, over every row', async () => {
    const all = await list('?kind=ANALYSIS');
    expect((await list(`?kind=ANALYSIS&workspaceId=${workspaceId}`)).counts.HELD).toBeLessThan(all.counts.HELD!);
    expect((await list('?q=leaving')).jobs.length).toBeGreaterThan(0);
    expect((await list('?q=no-such-words')).jobs).toEqual([]);
    expect((await list('?kind=ANALYSIS&state=FAILED&days=1')).counts.FAILED).toBe(all.counts.FAILED! - 1);
  });

  it('moves waiting work to the front, and nothing that is not waiting', async () => {
    const recording = await prisma.channelVideo.create({ data: { workspaceId, creatorId, externalVideoId: 'front', title: 'Front', videoUrl: 'https://www.twitch.tv/videos/front', requestedAt: new Date() } });
    await prisma.workspace.update({ where: { id: workspaceId }, data: { lastServedAt: new Date() } });
    expect((await act('ANALYSIS', recording.id, 'next')).json().data.detail).toBe('Next in line');
    expect((await prisma.workspace.findUniqueOrThrow({ where: { id: workspaceId } })).lastServedAt).toBeNull();
    expect((await prisma.channelVideo.findUniqueOrThrow({ where: { id: recording.id } })).nextAutomationAttemptAt!.getTime()).toBeLessThan(Date.now());
    expect(await prisma.auditLog.findFirst({ where: { action: 'ADMIN_JOB_MOVED_UP', entityId: recording.id } })).not.toBeNull();
    const failed = (await list('?kind=RENDER&state=FAILED')).jobs[0]!;
    expect((await act('RENDER', failed.id, 'next')).statusCode).toBe(409);
    const post = (await list('?kind=POST')).jobs[0]!;
    expect((await act('POST', post.id, 'next')).json().error).toBe('A post goes out at its own time.');
  });
});
