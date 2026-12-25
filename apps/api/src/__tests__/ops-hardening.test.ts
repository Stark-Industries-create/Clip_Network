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
import { isAllowedSourceUrl } from '../auth.js';
import { isCreatorPlatformUrl } from '../integrations/source-connector.js';
import { listObjects, type S3StorageConfig, type StoredObject } from '../integrations/storage.js';
import { MEDIA_REMOVED_PREFIX, retentionDaysFromEnv, runMediaRetentionPass, type RetentionStorage } from '../services/media-retention.js';
import { diskTooFullForClips, storageRefusal } from '../services/storage-limit.js';
import { withoutMaking } from '../services/worker-pool.js';
import { pingIfHealthy } from '../services/uptime-ping.js';
import { assertProductionConfig } from '../production-config.js';

const DB_PATH = join(process.cwd(), 'data', 'test-ops-hardening.db');
const DB_URL = `file:${DB_PATH.replace(/\\/g, '/')}`;
const DAY = 86_400_000;

/** Object storage in memory, with the age of each object. */
function fakeStorage(now: number) {
  const objects = new Map<string, StoredObject>();
  const put = (key: string, ageDays = 0, size = 100) => objects.set(key, { key, lastModified: new Date(now - ageDays * DAY), size });
  const storage: RetentionStorage = {
    list: async (prefix) => [...objects.values()].filter((o) => o.key.startsWith(prefix)),
    delete: async (key) => { objects.delete(key); },
  };
  return { objects, put, storage };
}

describe('Ops hardening: retention, export, uptime, source allowlist', () => {
  let prisma: PrismaClient;
  let app: ReturnType<typeof buildServer>;

  async function register(email: string) {
    const res = await app.inject({ method: 'POST', url: '/api/v1/auth/register', payload: {
      name: email.split('@')[0], email, password: 'Password123', workspaceName: `${email} studio`, termsAccepted: true,
    } });
    const data = res.json().data;
    return { userId: data.user.id as string, workspaceId: data.workspace.id as string, headers: { authorization: `Bearer ${data.token}` } };
  }

  async function clip(workspaceId: string, creatorId: string, data: Record<string, unknown>) {
    return prisma.clipJob.create({ data: {
      workspaceId, creatorId, sourceUrl: 'https://www.twitch.tv/videos/1', title: 'Moment', startSec: 0, endSec: 30, durationSec: 30,
      transcript: 'words', layout: 'FULL', captionStyle: 'HIGH_ENERGY', assScript: '', compliancePassed: true, complianceScore: 90,
      complianceReportJson: '{}', executionStatus: 'COMPLETED', ...data,
    } });
  }

  beforeAll(async () => {
    vi.stubEnv('ENCRYPTION_MASTER_KEY', 'a'.repeat(64));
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
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    await app?.close();
    await prisma?.$disconnect();
    rmSync(DB_PATH, { force: true });
  });

  it('removes expired media, keeps current and posted media, marks rows and is idempotent', async () => {
    const pro = await register('retention-pro@example.test');
    const free = await register('retention-free@example.test');
    await prisma.workspace.update({ where: { id: pro.workspaceId }, data: { planTier: 'PRO' } });
    await prisma.workspace.update({ where: { id: free.workspaceId }, data: { planTier: 'FREE' } });
    const creatorPro = await prisma.creatorAccount.create({ data: { workspaceId: pro.workspaceId, handle: 'pro', displayName: 'Pro', platform: 'TWITCH', channelUrl: 'https://www.twitch.tv/pro' } });
    const creatorFree = await prisma.creatorAccount.create({ data: { workspaceId: free.workspaceId, handle: 'free', displayName: 'Free', platform: 'TWITCH', channelUrl: 'https://www.twitch.tv/free' } });
    const social = await prisma.socialAccount.create({ data: { workspaceId: pro.workspaceId, platform: 'TIKTOK', accountName: 'Pro', accountHandle: 'pro' } });
    const key = (ws: string, id: string, name: string) => `workspaces/${ws}/clips/${id}.${name}`;

    const now = Date.now();
    const { objects, put, storage } = fakeStorage(now);

    // A rejected clip: everything under its prefix goes.
    const rejected = await clip(pro.workspaceId, creatorPro.id, { approvalStatus: 'REJECTED' });
    await prisma.clipJob.update({ where: { id: rejected.id }, data: {
      outputMp4Path: key(pro.workspaceId, rejected.id, 'a.mp4'), thumbnailKey: key(pro.workspaceId, rejected.id, 'a.jpg') } });
    await prisma.editorFrame.create({ data: { workspaceId: pro.workspaceId, clipId: rejected.id, frameKey: `f-${rejected.id}`, atSec: 1, status: 'DONE',
      objectKey: key(pro.workspaceId, rejected.id, 'editor-frame-1.jpg') } });
    for (const name of ['a.mp4', 'a.jpg', 'editor-frame-1.jpg', 'source.mp4']) put(key(pro.workspaceId, rejected.id, name));

    // A rejected clip that was posted anyway: kept.
    const postedRejected = await clip(pro.workspaceId, creatorPro.id, { approvalStatus: 'REJECTED', outputMp4Path: 'placeholder' });
    await prisma.clipJob.update({ where: { id: postedRejected.id }, data: { outputMp4Path: key(pro.workspaceId, postedRejected.id, 'b.mp4') } });
    put(key(pro.workspaceId, postedRejected.id, 'b.mp4'));
    await prisma.publishPost.create({ data: { workspaceId: pro.workspaceId, clipJobId: postedRejected.id, socialAccountId: social.id,
      idempotencyKey: `p-${postedRejected.id}`, platform: 'TIKTOK', captionText: 'x', status: 'PUBLISHED_LIVE' } });

    // Three versions: v1 superseded (removed), v2 posted (kept), v3 current (kept).
    const versioned = await clip(pro.workspaceId, creatorPro.id, { approvalStatus: 'AWAITING_APPROVAL', currentVersion: 3 });
    await prisma.clipJob.update({ where: { id: versioned.id }, data: { outputMp4Path: key(pro.workspaceId, versioned.id, 'v3.mp4') } });
    for (const version of [1, 2, 3]) {
      await prisma.clipVersion.create({ data: { workspaceId: pro.workspaceId, clipId: versioned.id, version, renderStatus: 'COMPLETED', durationSec: 30,
        outputKey: key(pro.workspaceId, versioned.id, `v${version}.mp4`), thumbnailKey: key(pro.workspaceId, versioned.id, `v${version}.jpg`) } });
      put(key(pro.workspaceId, versioned.id, `v${version}.mp4`));
      put(key(pro.workspaceId, versioned.id, `v${version}.jpg`));
    }
    await prisma.publishPost.create({ data: { workspaceId: pro.workspaceId, clipJobId: versioned.id, socialAccountId: social.id,
      idempotencyKey: `p-${versioned.id}`, platform: 'TIKTOK', captionText: 'x', status: 'PUBLISHED_LIVE', clipVersion: 2 } });

    // Free workspace: one never-approved clip (removed at 90 days), one approved clip (kept).
    const unapproved = await clip(free.workspaceId, creatorFree.id, { approvalStatus: 'AWAITING_APPROVAL' });
    await prisma.clipJob.update({ where: { id: unapproved.id }, data: { outputMp4Path: key(free.workspaceId, unapproved.id, 'u.mp4') } });
    put(key(free.workspaceId, unapproved.id, 'u.mp4'));
    const approved = await clip(free.workspaceId, creatorFree.id, { approvalStatus: 'APPROVED', approvedAt: new Date() });
    await prisma.clipJob.update({ where: { id: approved.id }, data: { outputMp4Path: key(free.workspaceId, approved.id, 'ok.mp4') } });
    put(key(free.workspaceId, approved.id, 'ok.mp4'));

    // Cached sources: in "now" time, so the pass at +40 days sees them as 40+ days old except the fresh ones.
    put('shared/sections/abc/0-30000.mp4');
    put('shared/sections/abc/captions/v1-0-30000-base.bin-auto.json');
    put('shared/recordings/youtube/vid/auto/windows/0.json');
    put('shared/recordings/youtube/vid/auto/progress.json');
    put('shared/recordings/youtube/vid/auto/transcript.json');
    put('shared/sections/fresh/0-1000.mp4', -38); // written 2 days before the pass

    const log = vi.fn();
    const first = await runMediaRetentionPass(prisma, storage, { now: new Date(now + 40 * DAY), log, batchSize: 50 });
    expect(first).toMatchObject({ rejectedClips: 1, supersededVersions: 1, freeClips: 0, sourceObjects: 3, failed: 0 });
    expect(log).toHaveBeenCalledWith(expect.objectContaining({ event: 'MEDIA_RETENTION', rejectedClipIds: [rejected.id] }));

    expect([...objects.keys()].filter((k) => k.includes(rejected.id))).toEqual([]);
    const rejectedRow = await prisma.clipJob.findUniqueOrThrow({ where: { id: rejected.id } });
    expect(rejectedRow).toMatchObject({ outputMp4Path: null, thumbnailKey: null });
    expect(rejectedRow.errorMessage?.startsWith(MEDIA_REMOVED_PREFIX)).toBe(true);
    expect(await prisma.editorFrame.count({ where: { clipId: rejected.id } })).toBe(0);

    expect(objects.has(key(pro.workspaceId, postedRejected.id, 'b.mp4'))).toBe(true);
    expect((await prisma.clipJob.findUniqueOrThrow({ where: { id: postedRejected.id } })).outputMp4Path).not.toBeNull();

    expect(objects.has(key(pro.workspaceId, versioned.id, 'v1.mp4'))).toBe(false);
    expect(objects.has(key(pro.workspaceId, versioned.id, 'v1.jpg'))).toBe(false);
    for (const kept of ['v2.mp4', 'v2.jpg', 'v3.mp4', 'v3.jpg']) expect(objects.has(key(pro.workspaceId, versioned.id, kept))).toBe(true);
    const versions = await prisma.clipVersion.findMany({ where: { clipId: versioned.id }, orderBy: { version: 'asc' } });
    expect(versions.map((v) => v.outputKey === null)).toEqual([true, false, false]);
    expect((await prisma.clipJob.findUniqueOrThrow({ where: { id: versioned.id } })).outputMp4Path).toBe(key(pro.workspaceId, versioned.id, 'v3.mp4'));

    expect(objects.has('shared/sections/abc/0-30000.mp4')).toBe(false);
    expect(objects.has('shared/recordings/youtube/vid/auto/windows/0.json')).toBe(false);
    expect(objects.has('shared/recordings/youtube/vid/auto/progress.json')).toBe(false);
    expect(objects.has('shared/recordings/youtube/vid/auto/transcript.json')).toBe(true);
    expect(objects.has('shared/sections/abc/captions/v1-0-30000-base.bin-auto.json')).toBe(true);
    expect(objects.has('shared/sections/fresh/0-1000.mp4')).toBe(true);
    expect(objects.has(key(free.workspaceId, unapproved.id, 'u.mp4'))).toBe(true);

    // Same day again: nothing more to do.
    const again = await runMediaRetentionPass(prisma, storage, { now: new Date(now + 40 * DAY), batchSize: 50 });
    expect(again).toMatchObject({ rejectedClips: 0, supersededVersions: 0, freeClips: 0, sourceObjects: 0, objectsDeleted: 0 });

    // 100 days on: the Free workspace's never-approved clip goes; its approved one stays.
    const later = await runMediaRetentionPass(prisma, storage, { now: new Date(now + 100 * DAY), batchSize: 50 });
    expect(later.freeClips).toBe(1);
    expect(objects.has(key(free.workspaceId, unapproved.id, 'u.mp4'))).toBe(false);
    expect(objects.has(key(free.workspaceId, approved.id, 'ok.mp4'))).toBe(true);
    expect((await prisma.clipJob.findUniqueOrThrow({ where: { id: unapproved.id } })).errorMessage).toMatch(/^Media removed on .*Free plan/);
  });

  it('removes uploaded originals nobody works with, and keeps the ones in use', async () => {
    const now = Date.parse('2027-03-01T00:00:00Z');
    const { objects, put, storage } = fakeStorage(now);
    const owner = await register('uploads-owner@example.test');
    const creator = await prisma.creatorAccount.create({ data: { workspaceId: owner.workspaceId, handle: 'uploads', displayName: 'Uploads', platform: 'UPLOAD', channelUrl: '' } });
    const video = (id: string, detectionStatus: string) => prisma.channelVideo.create({ data: {
      id, workspaceId: owner.workspaceId, creatorId: creator.id, externalVideoId: id, videoUrl: `upload:${id}`, title: id,
      durationSec: 60, publishedAt: new Date(now - 60 * DAY), detectedAt: new Date(now - 60 * DAY), detectionSource: 'UPLOAD', detectionStatus,
    } });
    await video('done', 'CLIPPED');
    await video('edited', 'CLIPPED');
    await video('waiting', 'DETECTED');
    await video('picking', 'MOMENTS_READY');
    const key = (id: string, file = 'source.mp4') => `workspaces/${owner.workspaceId}/sources/${creator.id}/${id}/${file}`;
    const made = await clip(owner.workspaceId, creator.id, { title: 'Edited lately' });
    await prisma.clipJob.update({ where: { id: made.id }, data: { sourceVideoId: null, automationSourceKey: key('edited'), updatedAt: new Date(now - DAY) } });
    for (const id of ['done', 'edited', 'waiting', 'picking']) put(key(id), 40, 1000);
    put(key('done', 'transcript.json'), 40);
    put(key('fresh'), 5);

    // Not before the announced day.
    const early = await runMediaRetentionPass(prisma, storage, { now: new Date('2027-01-24T00:00:00Z'), batchSize: 50 });
    expect(early.uploadObjects).toBe(0);
    const pass = await runMediaRetentionPass(prisma, storage, { now: new Date(now), batchSize: 50 });
    expect(pass).toMatchObject({ uploadObjects: 1, failed: 0 });
    expect([...objects.keys()].sort()).toEqual([key('done', 'transcript.json'), key('edited'), key('fresh'), key('waiting'), key('picking')].sort());
  });

  it('refuses an upload past the plan\'s storage or onto a nearly full disk', async () => {
    const GB = 1024 ** 3;
    const { workspaceId } = await register('storage-owner@example.test');
    const config = {} as S3StorageConfig;
    const list = async (_config: S3StorageConfig, prefix: string) => {
      expect(prefix).toBe(`workspaces/${workspaceId}/`);
      return [{ key: 'a', lastModified: new Date(), size: 4 * GB }];
    };
    const roomy = async () => ({ free: 40 * GB, total: 200 * GB });
    expect(await storageRefusal(prisma, config, workspaceId, GB, { list, disk: roomy })).toBeNull();
    expect(await storageRefusal(prisma, config, workspaceId, GB + 1, { list, disk: roomy }))
      .toMatchObject({ status: 402, body: { errorCode: 'PLAN_LIMIT_REACHED', error: expect.stringContaining('4.0 GB of the 5 GB on Free') } });
    await prisma.workspace.update({ where: { id: workspaceId }, data: { planTier: 'STARTER', subscriptionStatus: 'ACTIVE' } });
    expect(await storageRefusal(prisma, config, workspaceId, 2 * GB, { list, disk: roomy })).toBeNull();
    expect(await storageRefusal(prisma, config, workspaceId, 1, { list, disk: async () => ({ free: 9 * GB, total: 200 * GB }) })).toMatchObject({ status: 503 });
    expect(await diskTooFullForClips(async () => ({ free: 9 * GB, total: 200 * GB }))).toBe(false);
    expect(await diskTooFullForClips(async () => ({ free: 4 * GB, total: 200 * GB }))).toBe(true);
    const down = async () => { throw new Error('storage down'); };
    vi.spyOn(console, 'error').mockImplementationOnce(() => undefined);
    expect(await storageRefusal(prisma, config, workspaceId, 1, { list: down, disk: roomy })).toMatchObject({ status: 503 });
    // A disk that cannot be read never stops anyone.
    expect(await diskTooFullForClips(async () => null)).toBe(false);
    expect([...withoutMaking(new Set(['publish', 'render', 'analysis', 'metrics']))]).toEqual(['publish', 'metrics']);
  });

  it('reads retention days from the environment, with defaults', () => {
    expect(retentionDaysFromEnv({})).toEqual({ rejected: 30, superseded: 30, sources: 7, freeUnapproved: 90, uploads: 30 });
    expect(retentionDaysFromEnv({ MEDIA_RETENTION_SOURCE_DAYS: '3', MEDIA_RETENTION_REJECTED_DAYS: '0', MEDIA_RETENTION_SUPERSEDED_DAYS: 'x' }))
      .toEqual({ rejected: 0, superseded: 30, sources: 3, freeUnapproved: 90, uploads: 30 });
  });

  it('lists storage objects with their age and size', async () => {
    const config: S3StorageConfig = { endpoint: 'https://storage.example', bucket: 'media', accessKeyId: 'k', secretAccessKey: 's', region: 'auto' };
    const fetcher = (async () => new Response('<ListBucketResult><Contents><Key>shared/sections/a/0-1.mp4</Key>' +
      '<LastModified>2026-01-02T03:04:05.000Z</LastModified><Size>1234</Size></Contents><IsTruncated>false</IsTruncated></ListBucketResult>')) as typeof fetch;
    expect(await listObjects(config, 'shared/', fetcher)).toEqual([
      { key: 'shared/sections/a/0-1.mp4', lastModified: new Date('2026-01-02T03:04:05.000Z'), size: 1234 },
    ]);
  });

  it('exports a person\'s data as a JSON download without secrets, rate limited', async () => {
    const owner = await register('export-owner@example.test');
    const creator = await prisma.creatorAccount.create({ data: { workspaceId: owner.workspaceId, handle: 'exp', displayName: 'Exp', platform: 'TWITCH', channelUrl: 'https://www.twitch.tv/exp' } });
    await prisma.socialAccount.create({ data: { workspaceId: owner.workspaceId, platform: 'TIKTOK', accountName: 'Exp', accountHandle: 'exp', encryptedToken: 'SECRET-SOCIAL-TOKEN' } });
    await clip(owner.workspaceId, creator.id, { title: 'Exported moment' });

    const res = await app.inject({ method: 'GET', url: '/api/v1/account/export', headers: owner.headers });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-disposition']).toMatch(/^attachment; filename="clip-network-data-\d{4}-\d{2}-\d{2}\.json"$/);
    expect(res.headers['cache-control']).toBe('no-store');
    const body = res.json();
    expect(body.profile.email).toBe('export-owner@example.test');
    expect(body.workspaces).toHaveLength(1);
    expect(body.workspaces[0].clips[0]).toMatchObject({ title: 'Exported moment', hasVideo: false });
    expect(body.workspaces[0].creators[0].handle).toBe('exp');
    for (const secret of ['passwordHash', 'tokenHash', 'keyHash', 'encryptedToken', 'SECRET-SOCIAL-TOKEN', 'totp', 'assScript']) {
      expect(res.body).not.toContain(secret);
    }
    expect(await prisma.auditLog.count({ where: { action: 'ACCOUNT_DATA_EXPORTED', userId: owner.userId } })).toBe(1);

    expect((await app.inject({ method: 'GET', url: '/api/v1/account/export' })).statusCode).toBe(401);
    const statuses: number[] = [];
    for (let i = 0; i < 5; i += 1) statuses.push((await app.inject({ method: 'GET', url: '/api/v1/account/export', headers: owner.headers })).statusCode);
    expect(statuses.at(-1)).toBe(429);
  });

  it('pings the uptime monitor only while the loop and database are healthy', async () => {
    const fetcher = vi.fn(async () => new Response('OK')) as unknown as typeof fetch;
    const healthyDb = { $queryRaw: (async () => [1]) as never };
    const downDb = { $queryRaw: (async () => { throw new Error('down'); }) as never };
    const base = { url: 'https://hc-ping.example/abc', fetcher, maxAgeMs: 600_000 };
    expect(await pingIfHealthy({ ...base, prisma: healthyDb, heartbeatAgeMs: async () => 5_000 })).toBe('PINGED');
    expect(await pingIfHealthy({ ...base, prisma: healthyDb, heartbeatAgeMs: async () => 900_000 })).toBe('LOOP_STALE');
    expect(await pingIfHealthy({ ...base, prisma: healthyDb, heartbeatAgeMs: async () => null })).toBe('LOOP_STALE');
    expect(await pingIfHealthy({ ...base, prisma: downDb, heartbeatAgeMs: async () => 5_000 })).toBe('DATABASE_DOWN');
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('warns loudly (without failing) when production has no error monitor DSN', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const env = { NODE_ENV: 'production', DATABASE_URL: 'postgresql://db/x', ENCRYPTION_MASTER_KEY: '3f9c1e7a5b2d4086c1e9a7f35b0d2c4e8a6f1d3b5c7e9024f6a8c0e2b4d6f8a1',
      PUBLIC_APP_URL: 'https://app.example.test', S3_ENDPOINT: 'https://media.example.test', S3_BUCKET: 'b', S3_ACCESS_KEY_ID: 'k', S3_SECRET_ACCESS_KEY: 's' };
    expect(() => assertProductionConfig('worker', env)).not.toThrow();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('ERROR_MONITOR_DSN is not set'));
    warn.mockClear();
    assertProductionConfig('worker', { ...env, ERROR_MONITOR_DSN: 'https://k@o0.ingest.sentry.io/1' });
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it('allows recording downloads only from platform hosts and the configured object store', () => {
    const storageHosts = ['abc.r2.cloudflarestorage.com'];
    for (const url of ['https://www.youtube.com/watch?v=dQw4w9WgXcQ', 'https://youtu.be/dQw4w9WgXcQ', 'https://www.twitch.tv/videos/1',
      'https://kick.com/x/videos/1', 'https://abc.r2.cloudflarestorage.com/media/k.mp4']) {
      expect(isAllowedSourceUrl(url, storageHosts)).toBe(true);
    }
    for (const url of ['http://www.youtube.com/watch?v=x', 'https://169.254.169.254/latest', 'https://evil.example/youtube.com',
      'https://youtube.com.evil.example/', 'https://user:pw@www.twitch.tv/', 'https://www.twitch.tv:8443/', 'https://localhost/', 'not a url']) {
      expect(isAllowedSourceUrl(url, storageHosts)).toBe(false);
    }
    expect(isCreatorPlatformUrl('TWITCH', 'https://www.twitch.tv/name')).toBe(true);
    expect(isCreatorPlatformUrl('TWITCH', 'https://www.youtube.com/@name')).toBe(false);
  });
});
