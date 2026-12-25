import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdirSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { clipCandidates } from '../admin-control-routes.js';
import { sha256Hex } from '../auth.js';
import { prismaClientFor } from '../db.js';
import { sendTransactionalEmail } from '../integrations/email.js';
import type { S3StorageConfig } from '../integrations/storage.js';
import { buildServer } from '../server.js';
import { clipMakingPaused, resetClipMakingPauseCache } from '../services/clip-making-pause.js';
import { ONLINE_WINDOW_MS, resetPresence } from '../services/presence.js';
import { postingPaused } from '../services/posting-pause.js';
import { startWorkerPool } from '../services/worker-pool.js';

// No email leaves the tests; each one says whether the provider took it.
vi.mock('../integrations/email.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../integrations/email.js')>();
  return { ...actual, sendTransactionalEmail: vi.fn(async () => ({ delivered: true })) };
});
const send = vi.mocked(sendTransactionalEmail);

const DB_PATH = join(process.cwd(), 'data', 'test-admin-controls.db');
const DB_URL = `file:${DB_PATH.replace(/\\/g, '/')}`;
const storage: S3StorageConfig = { endpoint: 'https://storage.example', bucket: 'media', accessKeyId: 'k', secretAccessKey: 's', region: 'us-east-1' };

describe('What staff can change by hand', () => {
  let prisma: PrismaClient;
  let app: ReturnType<typeof buildServer>;
  let owner: Record<string, string>;
  let ownerId: string;
  let admin: Record<string, string>;
  let workspaceId: string;
  let creatorId: string;

  const call = (method: 'GET' | 'POST' | 'PUT' | 'PATCH', path: string, payload?: Record<string, unknown>, headers = admin) =>
    app.inject({ method, url: `/api/v1/admin/${path}`, headers, ...(payload ? { payload } : {}) });
  const audited = (action: string) => prisma.auditLog.findFirst({ where: { action }, orderBy: { createdAt: 'desc' } });

  it('counts signed-in people who used the app in the last five minutes', async () => {
    const online = async () => (await call('GET', 'console/overview')).json().data.online;
    const settle = () => new Promise((resolve) => setTimeout(resolve, 150));
    await prisma.userPresence.deleteMany();
    resetPresence();
    await call('GET', 'console/overview');
    await app.inject({ method: 'GET', url: '/api/v1/notifications', headers: owner });
    await settle();
    expect(await online()).toEqual({ people: 2, staff: 1 });
    const list = (await call('GET', 'console/users?status=ONLINE')).json().data;
    expect(list.total).toBe(2);
    expect(list.items.every((row: { online: boolean }) => row.online)).toBe(true);
    expect((await call('GET', 'console/health')).json().data.online.people).toBe(2);

    // Gone for longer than the window: not online, and the person's page says when they were last here.
    const left = new Date(Date.now() - ONLINE_WINDOW_MS - 1_000);
    await prisma.userPresence.update({ where: { userId: ownerId }, data: { seenAt: left } });
    expect(await online()).toEqual({ people: 1, staff: 1 });
    const person = (await call('GET', `console/users/${ownerId}`)).json().data;
    expect(person).toMatchObject({ online: false, lastSeenAt: left.toISOString() });

    // Someone who is not signed in is nobody.
    await app.inject({ method: 'GET', url: '/api/v1/notifications', headers: { authorization: 'Bearer nope' } });
    await settle();
    expect((await online()).people).toBe(1);
  });

  async function register(name: string, email: string) {
    const res = await app.inject({ method: 'POST', url: '/api/v1/auth/register', payload: {
      name, email, password: 'Password123', workspaceName: `${name} home`, termsAccepted: true,
    } });
    expect(res.statusCode, res.body).toBe(201);
    return res.json().data as { token: string; user: { id: string }; workspace: { id: string } };
  }

  const clip = (data: Record<string, unknown> = {}) => prisma.clipJob.create({ data: {
    workspaceId, creatorId, sourceUrl: 'https://www.twitch.tv/videos/9', title: 'Launch window', startSec: 0, endSec: 30, durationSec: 30, transcript: 'x',
    executionStatus: 'COMPLETED', approvalStatus: 'AWAITING_APPROVAL', compliancePassed: true, complianceScore: 95, complianceReportJson: '{}',
    layout: 'CENTER_CROP_9_16', captionStyle: 'CLEAN_MINIMAL', assScript: '', ...data,
  } as never });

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
    const staff = await register('Staff', 'staff@controls.test');
    await prisma.user.update({ where: { id: staff.user.id }, data: { systemRole: 'SUPER_ADMIN', emailVerifiedAt: new Date() } });
    admin = { authorization: `Bearer ${staff.token}` };
    const reg = await register('Owner', 'owner@controls.test');
    ownerId = reg.user.id;
    workspaceId = reg.workspace.id;
    owner = { authorization: `Bearer ${reg.token}` };
    creatorId = (await prisma.creatorAccount.create({ data: {
      workspaceId, handle: 'ctl', displayName: 'Ctl', platform: 'TWITCH', channelUrl: 'https://www.twitch.tv/ctl',
    } })).id;
  });

  beforeEach(() => {
    send.mockClear();
    resetClipMakingPauseCache();
  });

  afterAll(async () => {
    await call('PUT', 'clip-making-pause', { paused: false });
    await app?.close();
    await prisma?.$disconnect();
    rmSync(DB_PATH, { force: true });
  });

  it('is for company admins only', async () => {
    for (const [method, path] of [
      ['GET', 'clip-making-pause'], ['PUT', 'clip-making-pause'], ['GET', 'watchlist'], ['GET', 'clips/lookup?q=abcdef'], ['POST', 'clips/x/remove'],
      ['POST', `workspaces/${workspaceId}/extra-clips`], ['POST', `users/${ownerId}/confirm-email`], ['POST', `users/${ownerId}/send-link/password-reset`],
    ] as const) {
      expect((await call(method, path, undefined, owner)).statusCode, path).toBe(403);
      expect((await call(method, path, undefined, {})).statusCode, path).toBe(401);
    }
  });

  it('pauses clip making: nothing new starts, waiting work keeps its place, and posting is not touched', async () => {
    const queued = await clip({ executionStatus: 'QUEUED', automationSourceKey: 'sources/pause', sourceUrl: 'not-a-link' });
    const servedAt = async () => (await prisma.workspace.findUniqueOrThrow({ where: { id: workspaceId } })).lastServedAt;
    expect((await call('PUT', 'clip-making-pause', { paused: 'yes' })).statusCode).toBe(400);
    const paused = await call('PUT', 'clip-making-pause', { paused: true, reason: 'Moving disks' });
    expect(paused.json().data).toMatchObject({ paused: true, reason: 'Moving disks', waiting: 1, running: 0 });
    const pool = startWorkerPool({ prisma, storage, concurrency: 1, idleMs: 20 });
    try {
      await new Promise((resolve) => setTimeout(resolve, 500));
      expect(await servedAt()).toBeNull();
    expect(await postingPaused(prisma)).toBe(false);
      expect((await prisma.clipJob.findUniqueOrThrow({ where: { id: queued.id } })).executionStatus).toBe('QUEUED');
      // The same worker takes it once clip making is back on.
      expect((await call('PUT', 'clip-making-pause', { paused: false })).json().data.paused).toBe(false);
      await vi.waitFor(async () => expect(await servedAt()).not.toBeNull(), { timeout: 5_000 });
    } finally {
      await pool();
      await call('PUT', 'clip-making-pause', { paused: true });
    }
    expect((await call('GET', 'console/health')).json().data.clipMakingPaused).toBe(true);
    expect((await audited('ADMIN_CLIP_MAKING_PAUSED'))?.entityId).toBe('clip-making');

    await call('PUT', 'clip-making-pause', { paused: false });
    await prisma.clipJob.delete({ where: { id: queued.id } });
  });

  it('goes on making clips when the switch cannot be read', async () => {
    const silent = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const broken = { postingPause: { findUnique: async () => { throw new Error('down'); } } };
    expect(await clipMakingPaused(broken as never)).toBe(false);
    silent.mockRestore();
  });

  it('gives extra clips for this month, and a plan change keeps them', async () => {
    for (const clips of [0, 1.5, 501, '5', undefined]) expect((await call('POST', `workspaces/${workspaceId}/extra-clips`, { clips })).statusCode).toBe(400);
    expect((await call('POST', 'workspaces/missing/extra-clips', { clips: 5 })).statusCode).toBe(404);
    const before = await prisma.workspace.findUniqueOrThrow({ where: { id: workspaceId } });
    const given = await call('POST', `workspaces/${workspaceId}/extra-clips`, { clips: 5, reason: 'Outage' });
    expect(given.json().data).toMatchObject({ clipLimit: before.monthlyClipLimit + 5, bonusClips: before.bonusClips + 5 });
    expect((await call('GET', `console/workspaces/${workspaceId}`)).json().data.bonusClips).toBe(before.bonusClips + 5);

    const starter = await call('PATCH', `workspaces/${workspaceId}/plan`, { planTier: 'STARTER', subscriptionStatus: 'ACTIVE' });
    expect(starter.statusCode, starter.body).toBe(200);
    const free = await call('PATCH', `workspaces/${workspaceId}/plan`, { planTier: 'FREE', subscriptionStatus: 'ACTIVE' });
    expect(free.json().data.monthlyClipLimit).toBe(before.monthlyClipLimit + 5);
    expect((await call('PATCH', 'workspaces/missing/plan', { planTier: 'FREE', subscriptionStatus: 'ACTIVE' })).statusCode).toBe(404);
    expect(await audited('ADMIN_EXTRA_CLIPS_GIVEN')).toMatchObject({ entityId: workspaceId });
  });

  it('finds a clip by any link to it and takes it down', async () => {
    expect(clipCandidates('https://app.example/c/AbC_123-xyz?t=5')).toContain('AbC_123-xyz');
    expect(clipCandidates('two words')).toEqual([]);
    const target = await clip({ shareToken: 'share_token_01' });
    for (const q of [target.id, 'https://app.example/s/share_token_01', `https://app.example/clips/${target.id}?tab=edit`]) {
      const res = await call('GET', `clips/lookup?q=${encodeURIComponent(q)}`);
      expect(res.json().data.clips.map((row: { id: string }) => row.id), q).toEqual([target.id]);
    }
    expect((await call('GET', 'clips/lookup?q=')).json().data.clips).toEqual([]);
    expect((await call('POST', `clips/${target.id}/remove`, { reason: 'Copyright' })).statusCode).toBe(200);
    expect((await call('GET', `clips/lookup?q=${target.id}`)).json().data.clips).toEqual([]);
    expect((await call('POST', `clips/${target.id}/remove`)).statusCode).toBe(404);
    expect(await audited('ADMIN_CLIP_REMOVED')).toMatchObject({ entityId: target.id, workspaceId });
  });

  it('sends account links that work, says when the email did not go out, and confirms an address by hand', async () => {
    expect((await call('POST', `users/${ownerId}/send-link/magic`)).statusCode).toBe(404);
    expect((await call('POST', `users/${ownerId}/send-link/password-reset`)).statusCode).toBe(200);
    const mail = send.mock.calls.at(-1)![0];
    expect(mail).toMatchObject({ to: 'owner@controls.test', kind: 'PASSWORD_RESET' });
    const token = new URL(mail.actionUrl!).searchParams.get('token')!;
    expect((await prisma.user.findUniqueOrThrow({ where: { id: ownerId } })).passwordResetToken).toBe(sha256Hex(token));
    // The link itself is never in the audit log.
    expect(JSON.stringify(await audited('ADMIN_PASSWORD_RESET_SENT'))).not.toContain(token);

    send.mockResolvedValueOnce({ delivered: false } as never);
    const failed = await call('POST', `users/${ownerId}/send-link/confirmation`);
    expect(failed.statusCode).toBe(502);
    expect(await audited('ADMIN_CONFIRMATION_LINK_SENT')).toBeNull();

    expect((await call('POST', `users/${ownerId}/confirm-email`)).statusCode).toBe(200);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: ownerId } })).emailVerifiedAt).not.toBeNull();
    expect((await call('POST', `users/${ownerId}/confirm-email`)).statusCode).toBe(409);
    expect((await call('POST', `users/${ownerId}/send-link/confirmation`)).statusCode).toBe(409);
  });
});
