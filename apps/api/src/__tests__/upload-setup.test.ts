import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdirSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { prismaClientFor } from '../db.js';
import { buildServer } from '../server.js';

const DB_PATH = join(process.cwd(), 'data', 'test-upload-setup.db');
const DB_URL = `file:${DB_PATH.replace(/\\/g, '/')}`;

describe('Uploading while the part to clip is chosen', () => {
  let prisma: PrismaClient;
  let app: ReturnType<typeof buildServer>;
  let owner: Record<string, string>;
  let workspaceId: string;
  const stored = new Map<string, number>();

  beforeAll(async () => {
    vi.stubEnv('S3_ENDPOINT', 'https://storage.example');
    vi.stubEnv('S3_BUCKET', 'media');
    vi.stubEnv('S3_ACCESS_KEY_ID', 'k');
    vi.stubEnv('S3_SECRET_ACCESS_KEY', 's');
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      const key = decodeURIComponent(url.pathname.replace(/^\/media\//, ''));
      if (url.origin !== 'https://storage.example') return new Response('unexpected', { status: 500 });
      if (init?.method === 'HEAD') return new Response(null, { status: stored.has(key) ? 200 : 404 });
      if (init?.method === 'DELETE') { stored.delete(key); return new Response(null, { status: 204 }); }
      return new Response('<ListBucketResult></ListBucketResult>');
    }));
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
      name: 'Upload Owner', email: 'owner@upload.test', password: 'Password123', workspaceName: 'Upload Studio', termsAccepted: true,
    } });
    workspaceId = reg.json().data.workspace.id;
    owner = { authorization: `Bearer ${reg.json().data.token}`, 'x-workspace-id': workspaceId };
  });

  afterAll(async () => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    await app?.close();
    await prisma?.$disconnect();
    rmSync(DB_PATH, { force: true });
  });

  const start = (durationSec: number, extra: object = { partLater: true }) => app.inject({ method: 'POST', url: '/api/v1/uploads', headers: owner,
    payload: { fileName: 'my_stream.mp4', bytes: 1000, durationSec, rightsConfirmed: true, ...extra } });
  const finish = (videoId: string, payload?: object) => app.inject({ method: 'POST', url: `/api/v1/uploads/${videoId}/complete`, headers: owner, ...(payload ? { payload } : {}) });
  const row = (id: string) => prisma.channelVideo.findUnique({ where: { id } });
  async function arrive(videoId: string) {
    const video = await row(videoId);
    const key = `workspaces/${workspaceId}/sources/${video!.creatorId}/${videoId}/source.mp4`;
    stored.set(key, 1000);
    return key;
  }

  it('says what the run costs as soon as the upload starts, and uses nothing yet', async () => {
    const res = await start(3600);
    expect(res.statusCode).toBe(201);
    const { videoId, plan } = res.json().data;
    expect(plan).toMatchObject({ verdict: 'OK', suggestedSegment: null, alreadyCharged: false });
    expect(plan.secondsLeft).toBeGreaterThanOrEqual(3600);
    expect(await row(videoId)).toMatchObject({ detectionStatus: 'SKIPPED', requestedAt: null });
    expect((await prisma.workspace.findUnique({ where: { id: workspaceId } }))?.analysisSecondsUsed).toBe(0);
  });

  it('clips only the chosen part, with the choices made meanwhile', async () => {
    const { videoId } = (await start(3600)).json().data;
    const wanted = { segment: { startSec: 600, endSec: 1500 }, spokenLanguage: 'es', style: { strategy: { mode: 'BEST', ask: 'the funniest moments' } } };
    // The file has not arrived: nothing starts.
    expect((await finish(videoId, wanted)).statusCode).toBe(409);
    await arrive(videoId);
    expect((await finish(videoId, wanted)).statusCode).toBe(202);
    const video = await row(videoId);
    expect(video).toMatchObject({ detectionStatus: 'DETECTED', segmentStartSec: 600, segmentEndSec: 1500, spokenLanguage: 'es' });
    expect(video?.runStyleJson).toContain('funniest');
    // Pressed twice: still one run, unchanged.
    expect((await finish(videoId, { segment: null })).statusCode).toBe(202);
    expect((await row(videoId))?.segmentStartSec).toBe(600);
  });

  it('refuses a part that is too short or not a part', async () => {
    const { videoId } = (await start(3600)).json().data;
    await arrive(videoId);
    expect((await finish(videoId, { segment: { startSec: 0, endSec: 20 } })).json().error).toBe('Pick at least 1 minute of the video.');
    expect((await finish(videoId, { segment: { startSec: 50, endSec: 10 } })).statusCode).toBe(400);
    expect((await finish(videoId, { segment: null, spokenLanguage: 'klingon' })).statusCode).toBe(400);
    expect((await row(videoId))?.detectionStatus).toBe('SKIPPED');
  });

  it('takes a video too long for the plan only when a part is chosen', async () => {
    // Without the choice (a page from before it existed) it is refused before anything is sent, as before.
    expect((await start(11 * 3600, {})).statusCode).toBe(402);
    const res = await start(11 * 3600);
    expect(res.statusCode).toBe(201);
    const { videoId, plan } = res.json().data;
    expect(plan.suggestedSegment).toEqual({ startSec: 0, endSec: plan.maxSegmentSec });
    await arrive(videoId);
    const whole = await finish(videoId, { segment: null });
    expect(whole.statusCode).toBe(422);
    expect(whole.json()).toMatchObject({ errorCode: 'NEEDS_SEGMENT', data: { suggestedSegment: plan.suggestedSegment } });
    expect((await finish(videoId, { segment: plan.suggestedSegment })).statusCode).toBe(202);
  });

  it('still clips the whole video for a page that sends no choice', async () => {
    const { videoId } = (await start(1800, {})).json().data;
    await arrive(videoId);
    expect((await finish(videoId)).statusCode).toBe(202);
    expect(await row(videoId)).toMatchObject({ detectionStatus: 'DETECTED', segmentStartSec: null });
  });

  it('cancels by removing the file, but never a video whose clips were asked for', async () => {
    const { videoId } = (await start(1800)).json().data;
    const key = await arrive(videoId);
    const stranger = await app.inject({ method: 'POST', url: '/api/v1/auth/register', payload: {
      name: 'Other', email: 'other@upload.test', password: 'Password123', workspaceName: 'Other', termsAccepted: true,
    } });
    const theirs = { authorization: `Bearer ${stranger.json().data.token}`, 'x-workspace-id': stranger.json().data.workspace.id };
    expect((await app.inject({ method: 'DELETE', url: `/api/v1/uploads/${videoId}`, headers: theirs })).statusCode).toBe(404);
    expect(stored.has(key)).toBe(true);
    expect((await app.inject({ method: 'DELETE', url: `/api/v1/uploads/${videoId}`, headers: owner })).statusCode).toBe(200);
    expect(stored.has(key)).toBe(false);
    expect(await row(videoId)).toBeNull();

    const kept = (await start(1800)).json().data.videoId;
    const keptKey = await arrive(kept);
    await finish(kept, { segment: null });
    expect((await app.inject({ method: 'DELETE', url: `/api/v1/uploads/${kept}`, headers: owner })).statusCode).toBe(404);
    expect(stored.has(keptKey)).toBe(true);
  });
});
