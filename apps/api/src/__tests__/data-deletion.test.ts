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
import { encodeDirectCredential } from '../integrations/direct-social.js';
import { deletePrefix, type S3StorageConfig } from '../integrations/storage.js';
import { revokeDirectCredential } from '../integrations/token-revoke.js';
import { purgeAccount, runDeletionPass } from '../services/data-deletion.js';
import { workspacesWithWork } from '../services/worker-pool.js';

const DB_PATH = join(process.cwd(), 'data', 'test-data-deletion.db');
const DB_URL = `file:${DB_PATH.replace(/\\/g, '/')}`;
const storage: S3StorageConfig = { endpoint: 'https://storage.example', bucket: 'media', accessKeyId: 'k', secretAccessKey: 's', region: 'auto' };
const DAY = 86_400_000;

/** A storage server in memory: listing by prefix (two keys per page) and deleting. Anything else is a platform's revoke endpoint. */
function fakeStorage(keys: string[]) {
  const objects = new Set(keys);
  const calls: string[] = [];
  const fetcher = (async (input: string | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    calls.push(`${init?.method ?? 'GET'} ${url.pathname}`);
    if (url.hostname === 'storage.example' && init?.method === 'DELETE') {
      objects.delete(decodeURIComponent(url.pathname.replace('/media/', '')));
      return new Response(null, { status: 204 });
    }
    if (url.hostname === 'storage.example') {
      const prefix = url.searchParams.get('prefix') ?? '';
      const all = [...objects].filter((key) => key.startsWith(prefix)).sort();
      const start = url.searchParams.get('continuation-token') ? 2 : 0;
      const page = all.slice(start, start + 2);
      const more = start === 0 && all.length > 2;
      return new Response(`<ListBucketResult>${page.map((key) => `<Contents><Key>${key}</Key></Contents>`).join('')}` +
        `<IsTruncated>${more}</IsTruncated>${more ? '<NextContinuationToken>next</NextContinuationToken>' : ''}</ListBucketResult>`);
    }
    return new Response('{}', { status: 200 });
  }) as typeof fetch;
  return { objects, calls, fetcher };
}

describe('Workspace and account deletion', () => {
  let prisma: PrismaClient;
  let app: ReturnType<typeof buildServer>;

  async function register(email: string, workspaceName: string) {
    const res = await app.inject({ method: 'POST', url: '/api/v1/auth/register', payload: {
      name: email.split('@')[0], email, password: 'Password123', workspaceName, termsAccepted: true,
    } });
    const data = res.json().data;
    return { userId: data.user.id as string, workspaceId: data.workspace.id as string, headers: { authorization: `Bearer ${data.token}` } };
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

  it('schedules, pauses and cancels a workspace deletion, owners only', async () => {
    const owner = await register('owner@delete.test', 'Doomed Studio');
    const admin = await register('admin@delete.test', 'Admin home');
    await prisma.workspaceMember.create({ data: { workspaceId: owner.workspaceId, userId: admin.userId, role: 'ADMIN' } });
    const adminHere = { ...admin.headers, 'x-workspace-id': owner.workspaceId };

    expect((await app.inject({ method: 'POST', url: '/api/v1/workspace/deletion', headers: adminHere, payload: { confirmName: 'Doomed Studio' } })).statusCode).toBe(403);
    const wrong = await app.inject({ method: 'POST', url: '/api/v1/workspace/deletion', headers: owner.headers, payload: { confirmName: 'doomed' } });
    expect(wrong.statusCode).toBe(400);
    expect(wrong.json().error).toBe('Type the workspace name exactly as shown to confirm.');

    // A queued render makes the workspace show up as having work, until deletion is asked for.
    const creator = await prisma.creatorAccount.create({ data: {
      workspaceId: owner.workspaceId, handle: 'doomed', displayName: 'Doomed', platform: 'TWITCH', channelUrl: 'https://www.twitch.tv/doomed', autoMonitorEnabled: true,
    } });
    await prisma.clipJob.create({ data: {
      workspaceId: owner.workspaceId, creatorId: creator.id, sourceUrl: 'u', title: 'Queued', startSec: 0, endSec: 20, durationSec: 20, transcript: 'x',
      automationSourceKey: 'k', executionStatus: 'QUEUED', layout: 'CENTER_CROP_9_16', captionStyle: 'CLEAN_MINIMAL', assScript: '',
      compliancePassed: true, complianceScore: 90, complianceReportJson: '{}',
    } });
    expect((await workspacesWithWork(prisma)).map((w) => w.id)).toContain(owner.workspaceId);

    const before = Date.now();
    const scheduled = await app.inject({ method: 'POST', url: '/api/v1/workspace/deletion', headers: owner.headers, payload: { confirmName: 'Doomed Studio' } });
    expect(scheduled.statusCode).toBe(200);
    const at = new Date(scheduled.json().data.deletionScheduledAt).getTime();
    expect(at - before).toBeGreaterThanOrEqual(14 * DAY - 5000);
    expect((await workspacesWithWork(prisma)).map((w) => w.id)).not.toContain(owner.workspaceId);
    expect((await app.inject({ method: 'POST', url: '/api/v1/workspace/deletion', headers: owner.headers, payload: { confirmName: 'Doomed Studio' } })).statusCode).toBe(409);
    // The signed-in workspace carries the date, for the banner.
    expect((await app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: owner.headers })).json().data.workspace.deletionScheduledAt).not.toBeNull();

    expect((await app.inject({ method: 'DELETE', url: '/api/v1/workspace/deletion', headers: owner.headers })).statusCode).toBe(200);
    expect((await workspacesWithWork(prisma)).map((w) => w.id)).toContain(owner.workspaceId);
    expect((await app.inject({ method: 'DELETE', url: '/api/v1/workspace/deletion', headers: owner.headers })).statusCode).toBe(409);
    const actions = (await prisma.auditLog.findMany({ where: { workspaceId: owner.workspaceId } })).map((row) => row.action);
    expect(actions).toEqual(expect.arrayContaining(['WORKSPACE_DELETION_REQUESTED', 'WORKSPACE_DELETION_CANCELLED']));
  });

  it('deletes a workspace for good: subscription, sign-ins, stored files, then its rows', async () => {
    const owner = await register('purge@delete.test', 'Purge Studio');
    const other = await register('neighbour@delete.test', 'Neighbour Studio');
    await prisma.workspace.update({ where: { id: owner.workspaceId }, data: { billingSubscriptionId: 'sub_123' } });
    await prisma.socialAccount.create({ data: {
      workspaceId: owner.workspaceId, platform: 'YOUTUBE_SHORTS', accountName: 'Purge', accountHandle: '@purge', integrationMode: 'LIVE_OAUTH',
      encryptedToken: encodeDirectCredential({ provider: 'youtube', id: 'channel', accessToken: 'access', refreshToken: 'refresh' }),
    } });
    await app.inject({ method: 'POST', url: '/api/v1/workspace/deletion', headers: owner.headers, payload: { confirmName: 'Purge Studio' } });
    const { objects, calls, fetcher } = fakeStorage([
      `workspaces/${owner.workspaceId}/clips/a.mp4`, `workspaces/${owner.workspaceId}/clips/a.jpg`,
      `workspaces/${owner.workspaceId}/sources/c/s/transcript.json`, `workspaces/${other.workspaceId}/clips/keep.mp4`,
      'shared/recordings/youtube/x/en/transcript.json',
    ]);
    const cancelSubscription = vi.fn(async () => undefined);
    const logAudit = vi.fn(async () => undefined);

    // Not yet due: nothing happens.
    expect(await runDeletionPass(prisma, { storage, logAudit, fetcher, cancelSubscription })).toEqual({ workspaces: 0, accounts: 0, failed: 0 });
    const result = await runDeletionPass(prisma, { storage, logAudit, fetcher, cancelSubscription }, new Date(Date.now() + 15 * DAY));
    expect(result).toEqual({ workspaces: 1, accounts: 0, failed: 0 });
    expect(cancelSubscription).toHaveBeenCalledWith('sub_123');
    // Google's revoke endpoint was called.
    expect(calls).toContain('POST /revoke');
    expect([...objects].sort()).toEqual([`workspaces/${other.workspaceId}/clips/keep.mp4`, 'shared/recordings/youtube/x/en/transcript.json'].sort());
    expect(await prisma.workspace.findUnique({ where: { id: owner.workspaceId } })).toBeNull();
    expect(await prisma.socialAccount.count({ where: { workspaceId: owner.workspaceId } })).toBe(0);
    expect(logAudit).toHaveBeenCalledWith('WORKSPACE_DELETED', 'Workspace', owner.workspaceId,
      expect.objectContaining({ filesDeleted: 3, socialSignIns: { REVOKED: 1 } }), undefined, undefined);
    // Earlier audit entries survive without their workspace.
    expect(await prisma.auditLog.findFirst({ where: { action: 'WORKSPACE_DELETION_REQUESTED', entityId: owner.workspaceId } }))
      .toMatchObject({ workspaceId: null });
  });

  it('retries later instead of deleting when the subscription cannot be cancelled', async () => {
    const owner = await register('billing@delete.test', 'Billing Studio');
    await prisma.workspace.update({ where: { id: owner.workspaceId }, data: { billingSubscriptionId: 'sub_999' } });
    await app.inject({ method: 'POST', url: '/api/v1/workspace/deletion', headers: owner.headers, payload: { confirmName: 'Billing Studio' } });
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const result = await runDeletionPass(prisma, {
      storage, logAudit: async () => undefined, fetcher: fakeStorage([]).fetcher,
      cancelSubscription: async () => { throw new Error('Dodo Payments is down'); },
    }, new Date(Date.now() + 15 * DAY));
    error.mockRestore();
    expect(result.failed).toBe(1);
    expect(await prisma.workspace.findUnique({ where: { id: owner.workspaceId } })).not.toBeNull();
    // Not retried in this test's later passes.
    await prisma.workspace.update({ where: { id: owner.workspaceId }, data: { deletionScheduledAt: null } });
  });

  it('deletes an account after the grace period; signing in again cancels it', async () => {
    const shared = await register('shared-owner@delete.test', 'Shared Studio');
    const teammate = await register('teammate@delete.test', 'Teammate home');
    await prisma.workspaceMember.create({ data: { workspaceId: shared.workspaceId, userId: teammate.userId, role: 'MEMBER' } });

    // Others use Shared Studio and nobody else owns it.
    const preview = await app.inject({ method: 'GET', url: '/api/v1/account/deletion', headers: shared.headers });
    expect(preview.json().data).toMatchObject({ blocking: ['Shared Studio'], deletedWith: [] });
    const blocked = await app.inject({ method: 'POST', url: '/api/v1/account/deletion', headers: shared.headers, payload: { confirmEmail: 'shared-owner@delete.test' } });
    expect(blocked.statusCode).toBe(409);
    expect(blocked.json().error).toMatch(/^Other people use Shared Studio and nobody else owns it\./);

    // The teammate owns a workspace only they use: it goes with their account.
    expect((await app.inject({ method: 'POST', url: '/api/v1/account/deletion', headers: teammate.headers, payload: { confirmEmail: 'nope@x.test' } })).statusCode).toBe(400);
    const key = await prisma.apiKey.create({ data: { workspaceId: teammate.workspaceId, userId: teammate.userId, name: 'k', keyHash: 'h1', keyPrefix: 'cn_1' } });
    const done = await app.inject({ method: 'POST', url: '/api/v1/account/deletion', headers: teammate.headers, payload: { confirmEmail: 'Teammate@Delete.test' } });
    expect(done.statusCode).toBe(200);
    // Signed out everywhere, developer key off, own workspace on the same date.
    expect((await app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: teammate.headers })).statusCode).toBe(401);
    expect((await prisma.apiKey.findUnique({ where: { id: key.id } }))?.revokedAt).not.toBeNull();
    const user = await prisma.user.findUniqueOrThrow({ where: { id: teammate.userId } });
    expect((await prisma.workspace.findUniqueOrThrow({ where: { id: teammate.workspaceId } })).deletionScheduledAt).toEqual(user.deletionScheduledAt);

    // Signing in again cancels both.
    const login = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { email: 'teammate@delete.test', password: 'Password123' } });
    expect(login.json().data.accountDeletionCancelled).toBe(true);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: teammate.userId } })).deletionScheduledAt).toBeNull();
    expect((await prisma.workspace.findUniqueOrThrow({ where: { id: teammate.workspaceId } })).deletionScheduledAt).toBeNull();

    // Asked again and left alone: the account and its own workspace are deleted, Shared Studio keeps going.
    const again = { authorization: `Bearer ${login.json().data.token}` };
    expect((await app.inject({ method: 'POST', url: '/api/v1/account/deletion', headers: again, payload: { confirmEmail: 'teammate@delete.test' } })).statusCode).toBe(200);
    const result = await runDeletionPass(prisma, { storage: null, logAudit: async () => undefined }, new Date(Date.now() + 15 * DAY));
    expect(result).toMatchObject({ workspaces: 1, accounts: 1, failed: 0 });
    expect(await prisma.user.findUnique({ where: { id: teammate.userId } })).toBeNull();
    expect(await prisma.workspace.findUnique({ where: { id: teammate.workspaceId } })).toBeNull();
    expect(await prisma.workspace.findUnique({ where: { id: shared.workspaceId } })).not.toBeNull();
    expect(await prisma.workspaceMember.count({ where: { workspaceId: shared.workspaceId } })).toBe(1);
  });

  it('hands a workspace to its longest-standing member if one joined during the grace period', async () => {
    const solo = await register('solo@delete.test', 'Solo Studio');
    const joiner = await register('joiner@delete.test', 'Joiner home');
    await app.inject({ method: 'POST', url: '/api/v1/account/deletion', headers: solo.headers, payload: { confirmEmail: 'solo@delete.test' } });
    // The workspace was going with the account; then someone joined and its own deletion was cancelled.
    await prisma.workspace.update({ where: { id: solo.workspaceId }, data: { deletionScheduledAt: null, deletionRequestedById: null } });
    await prisma.workspaceMember.create({ data: { workspaceId: solo.workspaceId, userId: joiner.userId, role: 'ADMIN' } });
    const audit = vi.fn(async () => undefined);
    expect(await purgeAccount(prisma, solo.userId, audit)).toBe(true);
    expect(await prisma.workspaceMember.findFirst({ where: { workspaceId: solo.workspaceId, userId: joiner.userId } })).toMatchObject({ role: 'OWNER' });
    expect(audit).toHaveBeenCalledWith('WORKSPACE_OWNER_HANDED_OVER', 'WorkspaceMember', expect.any(String), expect.anything(), solo.workspaceId, undefined);
  });

  it('withdraws platform sign-ins where platforms allow it, and only deletes whole workspace folders', async () => {
    const posted: string[] = [];
    const fetcher = (async (input: string | URL, init?: RequestInit) => {
      posted.push(`${String(input)} ${String(init?.body)}`);
      return new Response('{}', { status: 200 });
    }) as typeof fetch;
    expect(await revokeDirectCredential({ provider: 'youtube', id: 'c', accessToken: 'a', refreshToken: 'r' }, fetcher)).toBe('REVOKED');
    expect(posted[0]).toBe('https://oauth2.googleapis.com/revoke token=r');
    expect(await revokeDirectCredential({ provider: 'instagram', id: 'c', accessToken: 'a' }, fetcher)).toBe('NOT_SUPPORTED');
    expect(await revokeDirectCredential({ provider: 'facebook', id: 'c', accessToken: 'a' }, fetcher)).toBe('NOT_SUPPORTED');
    const failing = (async () => new Response('no', { status: 400 })) as unknown as typeof fetch;
    expect(await revokeDirectCredential({ provider: 'youtube', id: 'c', accessToken: 'a' }, failing)).toBe('FAILED');
    await expect(deletePrefix(storage, 'workspaces/', fetcher)).rejects.toThrow('Only a whole workspace folder can be deleted');
    await expect(deletePrefix(storage, 'shared/', fetcher)).rejects.toThrow('Only a whole workspace folder can be deleted');
  });

  it('withdraws the sign-in when a social account is disconnected', async () => {
    const owner = await register('disconnect@delete.test', 'Disconnect Studio');
    const account = await prisma.socialAccount.create({ data: {
      workspaceId: owner.workspaceId, platform: 'INSTAGRAM_REELS', accountName: 'Insta', accountHandle: '@insta', integrationMode: 'LIVE_OAUTH',
      encryptedToken: encodeDirectCredential({ provider: 'instagram', id: 'ig', accessToken: 'access' }),
    } });
    const res = await app.inject({ method: 'DELETE', url: `/api/v1/social-accounts/${account.id}`, headers: owner.headers });
    expect(res.statusCode).toBe(200);
    expect(res.json().data).toMatchObject({ signIn: 'NOT_SUPPORTED' });
    expect(res.json().data.help).toMatch(/^Instagram does not let apps withdraw their own access\./);
  });

  it('gives someone left without a workspace a fresh one at sign-in, so they can carry on or delete their account', async () => {
    const owner = await register('stranded@delete.test', 'Only Studio');
    await app.inject({ method: 'POST', url: '/api/v1/workspace/deletion', headers: owner.headers, payload: { confirmName: 'Only Studio' } });
    await runDeletionPass(prisma, { storage: null, logAudit: async () => undefined }, new Date(Date.now() + 15 * DAY));
    expect(await prisma.workspaceMember.count({ where: { userId: owner.userId } })).toBe(0);
    // The old session has no workspace to work in.
    expect((await app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: owner.headers })).statusCode).toBe(401);

    const login = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { email: 'stranded@delete.test', password: 'Password123' } });
    expect(login.statusCode).toBe(200);
    expect(login.json().data).toMatchObject({ newWorkspaceCreated: true, workspace: { name: "stranded's Studio", planTier: 'FREE' } });
    const headers = { authorization: `Bearer ${login.json().data.token}` };
    expect((await app.inject({ method: 'GET', url: '/api/v1/auth/me', headers })).statusCode).toBe(200);
    // Signing in again does not make another one.
    const again = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { email: 'stranded@delete.test', password: 'Password123' } });
    expect(again.json().data.newWorkspaceCreated).toBe(false);
    expect(await prisma.workspaceMember.count({ where: { userId: owner.userId } })).toBe(1);
    // And now the account can be deleted.
    expect((await app.inject({ method: 'POST', url: '/api/v1/account/deletion', headers, payload: { confirmEmail: 'stranded@delete.test' } })).statusCode).toBe(200);
  });
});
