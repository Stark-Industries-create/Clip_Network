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
import {
  collectEvents, deliverEmails, EMAIL_SPACING_MS, NOTIFICATION_CATCH_UP_MS, NOTIFICATION_LOOKBACK_MS, notificationWindowStart, recordEvents,
  runNotificationPass,
} from '../services/notifications.js';

const DB_PATH = join(process.cwd(), 'data', 'test-notifications.db');
const DB_URL = `file:${DB_PATH.replace(/\\/g, '/')}`;

describe('Notifications', () => {
  let prisma: PrismaClient;
  let app: ReturnType<typeof buildServer>;
  let owner: Record<string, string>;
  let ownerId: string;
  let workspaceId: string;
  let creatorId: string;
  const users: Record<string, { id: string; headers: Record<string, string> }> = {};

  async function teammate(role: string) {
    const reg = await app.inject({ method: 'POST', url: '/api/v1/auth/register', payload: {
      name: role, email: `${role.toLowerCase()}@notify.test`, password: 'Password123', workspaceName: `${role} home`, termsAccepted: true,
    } });
    const id = reg.json().data.user.id as string;
    await prisma.workspaceMember.create({ data: { workspaceId, userId: id, role } });
    users[role] = { id, headers: { authorization: `Bearer ${reg.json().data.token}`, 'x-workspace-id': workspaceId } };
  }

  async function clip(title: string) {
    const res = await app.inject({ method: 'POST', url: '/api/v1/clips/ingest', headers: owner, payload: {
      creatorId, sourceUrl: 'https://www.twitch.tv/videos/9', title, startSec: 0, endSec: 30,
      transcriptText: 'a clean clip about the launch window opening today.',
    } });
    expect(res.statusCode).toBe(201);
    return res.json().data.clip.id as string;
  }

  const pass = async (now = new Date()) => recordEvents(prisma, await collectEvents(prisma, now));
  const kindsFor = async (userId: string) =>
    (await prisma.notification.findMany({ where: { userId, workspaceId }, orderBy: { createdAt: 'asc' } })).map((row) => row.kind);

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
      name: 'Notify Owner', email: 'owner@notify.test', password: 'Password123', workspaceName: 'Notify Studio', termsAccepted: true,
    } });
    ownerId = reg.json().data.user.id;
    workspaceId = reg.json().data.workspace.id;
    owner = { authorization: `Bearer ${reg.json().data.token}`, 'x-workspace-id': workspaceId };
    await prisma.workspace.update({ where: { id: workspaceId }, data: { monthlyClipLimit: 1000, planTier: 'PRO' } });
    const creator = await app.inject({ method: 'POST', url: '/api/v1/creators', headers: owner, payload: {
      handle: 'notifier', displayName: 'Notifier', platform: 'TWITCH', channelUrl: 'https://www.twitch.tv/notifier',
    } });
    creatorId = creator.json().data.id;
    for (const role of ['OPERATOR', 'EDITOR', 'VIEWER', 'MEMBER']) await teammate(role);
  });

  afterAll(async () => {
    await app?.close();
    await prisma?.$disconnect();
    rmSync(DB_PATH, { force: true });
  });

  it('tells the people who can act, once per event', async () => {
    const id = await clip('Launch window opens');
    await prisma.clipJob.update({ where: { id }, data: { executionStatus: 'COMPLETED', approvalStatus: 'AWAITING_APPROVAL' } });
    expect(await pass()).toBeGreaterThan(0);
    // Reviewers hear about clips waiting for approval; editors and viewers do not.
    expect(await kindsFor(ownerId)).toContain('CLIP_NEEDS_REVIEW');
    expect(await kindsFor(users.OPERATOR!.id)).toContain('CLIP_NEEDS_REVIEW');
    expect(await kindsFor(users.EDITOR!.id)).not.toContain('CLIP_NEEDS_REVIEW');
    expect(await kindsFor(users.VIEWER!.id)).toEqual([]);
    // Running the pass again writes nothing new.
    expect(await pass()).toBe(0);
    // While a new version is being made, nobody is asked to approve the old one.
    const queued = await prisma.clipVersion.create({ data: {
      workspaceId, clipId: id, version: 2, editSpecJson: '{}', renderStatus: 'QUEUED', durationSec: 30,
    } });
    await prisma.clipJob.update({ where: { id }, data: { currentVersion: 1, title: 'Launch window opens (touched)' } });
    await prisma.notification.deleteMany({ where: { workspaceId } });
    expect(await pass()).toBe(0);
    // Once it is ready, the new version is a new event.
    await prisma.clipVersion.update({ where: { id: queued.id }, data: { renderStatus: 'COMPLETED' } });
    await prisma.clipJob.update({ where: { id }, data: { currentVersion: 2 } });
    expect(await pass()).toBeGreaterThan(0);
    expect((await prisma.notification.findFirst({ where: { userId: ownerId } }))?.dedupeKey).toBe(`clip-review:${id}:v2`);

    // A failed clip goes to the people who can fix it.
    await prisma.clipJob.update({ where: { id }, data: { executionStatus: 'FAILED', errorMessage: 'The video could not be read.' } });
    await pass();
    expect(await kindsFor(users.EDITOR!.id)).toContain('CLIP_FAILED');
    expect(await kindsFor(users.OPERATOR!.id)).not.toContain('CLIP_FAILED');
    const failed = await prisma.notification.findFirst({ where: { userId: users.EDITOR!.id, kind: 'CLIP_FAILED' } });
    expect(failed?.body).toContain('The video could not be read.');
    expect(failed?.link).toBe(`/clips/${id}`);

    // Old changes were handled by earlier passes.
    await prisma.notification.deleteMany({ where: { workspaceId } });
    expect(await pass(new Date(Date.now() + 60 * 60_000))).toBe(0);
  });

  it('tells the people who can clip when moments are ready to pick, and lists that recording first', async () => {
    const make = (externalVideoId: string, data: Record<string, unknown> = {}) => prisma.channelVideo.create({ data: {
      workspaceId, creatorId, externalVideoId, title: `Stream ${externalVideoId}`, videoUrl: `https://www.twitch.tv/videos/${externalVideoId}`,
      detectionStatus: 'MOMENTS_READY', analysisFinishedAt: new Date(), ...data,
    } });
    const moment = (channelVideoId: string, clipDataJson: string | null = '{}') => prisma.highlight.create({ data: {
      workspaceId, channelVideoId, startSec: 0, endSec: 30, clipDataJson,
    } });
    const ready = await make('7001');
    await moment(ready.id);
    await moment(ready.id);
    // Kept for the record only (no clip can be made from it), so it is not counted.
    await moment(ready.id, null);
    const pasted = await make('7002', { detectionSource: 'PASTED_REPLAY', detectionStatus: 'CLIPPED' });
    await make('7003', { detectionStatus: 'DETECTED', analysisFinishedAt: null });
    await pass();
    await pass();
    const alerts = await prisma.notification.findMany({ where: { workspaceId, kind: 'MOMENTS_READY' } });
    expect(new Set(alerts.map((row) => row.userId))).toEqual(new Set([ownerId, users.MEMBER!.id]));
    expect(alerts).toHaveLength(2);
    expect(alerts[0]).toMatchObject({ title: '2 moments are ready to pick', link: `/clips/new/video/${ready.id}` });

    const list = async (query: string) => (await app.inject({ method: 'GET', url: `/api/v1/monitor/videos${query}`, headers: owner })).json();
    const picks = await list('?state=pick');
    expect(picks.data.map((row: { id: string; momentsCount: number }) => [row.id, row.momentsCount])).toEqual([[ready.id, 2]]);
    expect(picks.meta.stateCounts).toEqual({ pick: 1, working: 1, done: 1 });
    expect((await list('?state=done')).data.map((row: { id: string }) => row.id)).toEqual([pasted.id]);
    expect((await list('?state=all&limit=2')).data).toHaveLength(2);
    expect((await list('?state=all&limit=2&offset=2')).data).toHaveLength(1);
    await prisma.channelVideo.deleteMany({ where: { id: { in: [ready.id, pasted.id] } } });
    await prisma.channelVideo.deleteMany({ where: { externalVideoId: '7003' } });
    await prisma.notification.deleteMany({ where: { workspaceId } });
  });

  it('warns owners and admins once a period when the plan is nearly used', async () => {
    await prisma.workspace.update({ where: { id: workspaceId }, data: { monthlyClipLimit: 10, clipsUsedThisPeriod: 7 } });
    await pass();
    expect(await kindsFor(ownerId)).not.toContain('PLAN_NEARLY_USED');
    await prisma.workspace.update({ where: { id: workspaceId }, data: { clipsUsedThisPeriod: 8 } });
    await pass();
    await prisma.workspace.update({ where: { id: workspaceId }, data: { clipsUsedThisPeriod: 9 } });
    await pass();
    expect((await kindsFor(ownerId)).filter((kind) => kind === 'PLAN_NEARLY_USED')).toHaveLength(1);
    expect(await kindsFor(users.MEMBER!.id)).not.toContain('PLAN_NEARLY_USED');
    const warning = await prisma.notification.findFirst({ where: { userId: ownerId, kind: 'PLAN_NEARLY_USED' } });
    expect(warning?.body).toBe('8 of 10 clips used this month. New clips stop at the limit.');
    await prisma.workspace.update({ where: { id: workspaceId }, data: { monthlyClipLimit: 1000, clipsUsedThisPeriod: 0 } });
  });

  it('lists and marks only the signed-in person\'s notifications', async () => {
    const list = await app.inject({ method: 'GET', url: '/api/v1/notifications', headers: owner });
    expect(list.statusCode).toBe(200);
    const { items, unread } = list.json().data as { items: { id: string }[]; unread: number };
    expect(unread).toBe(items.length);
    expect(unread).toBeGreaterThan(0);
    // Someone else cannot mark the owner's notifications.
    const other = await app.inject({ method: 'POST', url: '/api/v1/notifications/read', headers: users.OPERATOR!.headers, payload: { ids: [items[0]!.id] } });
    expect(other.json().data.marked).toBe(0);
    const one = await app.inject({ method: 'POST', url: '/api/v1/notifications/read', headers: owner, payload: { ids: [items[0]!.id] } });
    expect(one.json().data.marked).toBe(1);
    expect((await app.inject({ method: 'GET', url: '/api/v1/notifications', headers: owner })).json().data.unread).toBe(unread - 1);
    const bad = await app.inject({ method: 'POST', url: '/api/v1/notifications/read', headers: owner, payload: { ids: [] } });
    expect(bad.statusCode).toBe(400);
    await app.inject({ method: 'POST', url: '/api/v1/notifications/read', headers: owner, payload: { all: true } });
    expect((await app.inject({ method: 'GET', url: '/api/v1/notifications', headers: owner })).json().data.unread).toBe(0);
  });

  it('emails per preference, never pretends, and sends at most one email an hour per kind', async () => {
    const previousUrl = process.env['PUBLIC_APP_URL'];
    process.env['PUBLIC_APP_URL'] = 'https://app.notify.test';
    const send = vi.fn(async (_params: Record<string, unknown>) => ({ delivered: true, mode: 'RESEND_LIVE' as const }));
    const make = (dedupeKey: string, kind = 'CLIP_NEEDS_REVIEW') => prisma.notification.create({ data: {
      workspaceId, userId: ownerId, kind, title: 'A clip is waiting for your approval', body: dedupeKey, link: '/clips/x', dedupeKey,
    } });
    const status = async (dedupeKey: string) => (await prisma.notification.findFirst({ where: { dedupeKey } }))?.emailStatus;
    await prisma.notification.deleteMany({ where: { workspaceId } });
    try {
      // Email not set up: marked skipped, nothing sent.
      await make('a');
      await deliverEmails(prisma, new Date(), send, false);
      expect(send).not.toHaveBeenCalled();
      expect(await status('a')).toBe('SKIPPED');

      // Address not verified: skipped.
      await make('b');
      await deliverEmails(prisma, new Date(), send, true);
      expect(send).not.toHaveBeenCalled();
      expect(await status('b')).toBe('SKIPPED');
      await prisma.user.update({ where: { id: ownerId }, data: { emailVerifiedAt: new Date() } });

      // Two waiting: one summary email.
      await make('c');
      await make('d');
      const now = new Date();
      expect(await deliverEmails(prisma, now, send, true)).toBe(1);
      expect(send).toHaveBeenCalledTimes(1);
      expect(send.mock.calls[0]![0]).toMatchObject({
        to: 'owner@notify.test', kind: 'ACTIVITY', headline: '2 clips are waiting for your approval',
        actionUrl: 'https://app.notify.test/approvals',
      });
      // Another within the hour waits, then goes out on its own after the hour.
      await make('e');
      expect(await deliverEmails(prisma, now, send, true)).toBe(0);
      expect(await status('e')).toBe('PENDING');
      expect(await deliverEmails(prisma, new Date(now.getTime() + EMAIL_SPACING_MS + 1000), send, true)).toBe(1);
      expect(send.mock.calls[1]![0]).toMatchObject({ headline: 'A clip is waiting for your approval', actionUrl: 'https://app.notify.test/clips/x' });

      // Approvals switched off: skipped; failures still emailed.
      await prisma.user.update({ where: { id: ownerId }, data: {
        notificationPrefsJson: JSON.stringify({ approvals: false, failures: true, billing: true, security: true }),
      } });
      await make('f');
      await make('g', 'POST_FAILED');
      await deliverEmails(prisma, new Date(now.getTime() + 3 * EMAIL_SPACING_MS), send, true);
      expect(await status('f')).toBe('SKIPPED');
      expect(await status('g')).toBe('SENT');

      // A failed send is recorded as failed, not sent.
      await make('h', 'CLIP_FAILED');
      await deliverEmails(prisma, new Date(now.getTime() + 3 * EMAIL_SPACING_MS),
        vi.fn(async () => ({ delivered: false, mode: 'RESEND_LIVE' as const })), true);
      expect(await status('h')).toBe('FAILED');
    } finally {
      if (previousUrl === undefined) delete process.env['PUBLIC_APP_URL']; else process.env['PUBLIC_APP_URL'] = previousUrl;
    }
  });

  // A summary of failed clips must open the library on the Needs a fix filter, not the whole library.
  it('links a summary of failed clips to the clips that need a fix', async () => {
    const previousUrl = process.env['PUBLIC_APP_URL'];
    process.env['PUBLIC_APP_URL'] = 'https://app.notify.test';
    const send = vi.fn(async (_params: Record<string, unknown>) => ({ delivered: true, mode: 'RESEND_LIVE' as const }));
    await prisma.notification.deleteMany({ where: { workspaceId } });
    try {
      await prisma.user.update({ where: { id: ownerId }, data: { emailVerifiedAt: new Date(),
        notificationPrefsJson: JSON.stringify({ approvals: true, failures: true, billing: true, security: true }) } });
      for (const dedupeKey of ['fix-a', 'fix-b']) {
        await prisma.notification.create({ data: {
          workspaceId, userId: ownerId, kind: 'CLIP_FAILED', title: 'A clip could not be made', body: dedupeKey, link: '/clips/x', dedupeKey,
        } });
      }
      expect(await deliverEmails(prisma, new Date(), send, true)).toBe(1);
      expect(send.mock.calls[0]![0]).toMatchObject({
        headline: '2 clips could not be made', actionLabel: 'Open clips', actionUrl: 'https://app.notify.test/clips?status=fix',
      });
    } finally {
      if (previousUrl === undefined) delete process.env['PUBLIC_APP_URL']; else process.env['PUBLIC_APP_URL'] = previousUrl;
      await prisma.notification.deleteMany({ where: { workspaceId } });
    }
  });

  it('sends security notices to the right people, each email at once', async () => {
    await prisma.notification.deleteMany({ where: { workspaceId } });
    // The member changes their own password: only they hear about it.
    const changed = await app.inject({ method: 'POST', url: '/api/v1/auth/change-password', headers: users.MEMBER!.headers,
      payload: { currentPassword: 'Password123', newPassword: 'Password456' } });
    expect(changed.statusCode).toBe(200);
    // The owner creates a developer key: owners and admins hear about it, not members.
    const key = await app.inject({ method: 'POST', url: '/api/v1/api-keys', headers: owner, payload: { name: 'Zapier' } });
    expect(key.statusCode).toBeLessThan(300);
    await pass();
    const security = await prisma.notification.findMany({ where: { workspaceId, kind: 'SECURITY' } });
    const forMember = security.filter((row) => row.userId === users.MEMBER!.id);
    expect(forMember.map((row) => row.title)).toEqual(['Your password was changed']);
    const forOwner = security.filter((row) => row.userId === ownerId);
    expect(forOwner.map((row) => row.title)).toEqual(['A developer key was created']);
    expect(forOwner[0]!.body).toBe('Notify Owner created the key "Zapier".');
    expect(security.some((row) => row.userId === users.OPERATOR!.id || row.userId === users.VIEWER!.id)).toBe(false);
    // Running the pass again repeats nothing.
    expect(await pass()).toBe(0);

    // Security emails are not held for the hourly summary.
    const previousUrl = process.env['PUBLIC_APP_URL'];
    process.env['PUBLIC_APP_URL'] = 'https://app.notify.test';
    try {
      await prisma.user.update({ where: { id: ownerId }, data: { emailVerifiedAt: new Date(),
        notificationPrefsJson: JSON.stringify({ approvals: true, failures: true, billing: true, security: true }) } });
      await prisma.notification.create({ data: { workspaceId, userId: ownerId, kind: 'SECURITY', title: 'Your team changed',
        body: 'Notify Owner invited x@notify.test as member.', link: '/settings/team', dedupeKey: 'security:manual',
        emailStatus: 'SENT', emailedAt: new Date() } });
      await prisma.notification.create({ data: { workspaceId, userId: ownerId, kind: 'SECURITY', title: 'Your team changed',
        body: 'Second change.', link: '/settings/team', dedupeKey: 'security:manual-2' } });
      const send = vi.fn(async (_params: Record<string, unknown>) => ({ delivered: true, mode: 'RESEND_LIVE' as const }));
      await deliverEmails(prisma, new Date(), send, true);
      const sentTo = send.mock.calls.map((call) => call[0]!['headline']);
      expect(sentTo).toEqual(expect.arrayContaining(['A developer key was created', 'Your team changed']));
      expect(send.mock.calls.every((call) => call[0]!['to'] === 'owner@notify.test' || call[0]!['to'] === 'member@notify.test')).toBe(true);
      // Switched off: skipped.
      await prisma.user.update({ where: { id: ownerId }, data: {
        notificationPrefsJson: JSON.stringify({ approvals: true, failures: true, billing: true, security: false }) } });
      await prisma.notification.create({ data: { workspaceId, userId: ownerId, kind: 'SECURITY', title: 'Your team changed',
        body: 'Third change.', link: '/settings/team', dedupeKey: 'security:manual-3' } });
      await deliverEmails(prisma, new Date(), send, true);
      expect((await prisma.notification.findFirst({ where: { dedupeKey: 'security:manual-3' } }))?.emailStatus).toBe('SKIPPED');
    } finally {
      if (previousUrl === undefined) delete process.env['PUBLIC_APP_URL']; else process.env['PUBLIC_APP_URL'] = previousUrl;
    }
  });

  it('does not warn about a deletion that was already cancelled', async () => {
    await prisma.notification.deleteMany({ where: { workspaceId } });
    const ask = () => app.inject({ method: 'POST', url: '/api/v1/workspace/deletion', headers: owner, payload: { confirmName: 'Notify Studio' } });
    const cancel = () => app.inject({ method: 'DELETE', url: '/api/v1/workspace/deletion', headers: owner });
    expect((await ask()).statusCode).toBe(200);
    expect((await cancel()).statusCode).toBe(200);
    await pass();
    expect(await prisma.notification.count({ where: { workspaceId, title: 'This workspace will be deleted' } })).toBe(0);
    // Still pending: everyone in the workspace is told, whatever their role.
    expect((await ask()).statusCode).toBe(200);
    await pass();
    const told = await prisma.notification.findMany({ where: { workspaceId, title: 'This workspace will be deleted' } });
    expect(told.map((row) => row.userId).sort()).toEqual([ownerId, ...Object.values(users).map((user) => user.id)].sort());
    expect((await cancel()).statusCode).toBe(200);
  });

  it('catches up on events missed while no pass ran', async () => {
    await prisma.notification.deleteMany({ where: { workspaceId } });
    await prisma.upkeepCursor.deleteMany();
    const now = new Date();
    // No pass has ever run: only the usual look-back.
    expect((await notificationWindowStart(prisma, now)).getTime()).toBe(now.getTime() - NOTIFICATION_LOOKBACK_MS);
    // The last pass finished two hours ago (worker down since): look back to it, with a minute of overlap.
    const lastPass = new Date(now.getTime() - 2 * 60 * 60_000);
    await prisma.upkeepCursor.create({ data: { key: 'notifications', at: lastPass } });
    expect((await notificationWindowStart(prisma, now)).getTime()).toBe(lastPass.getTime() - 60_000);
    // A clip that failed an hour ago, while nothing ran, is announced by the next pass.
    const id = await clip('Missed while down');
    const anHourAgo = new Date(now.getTime() - 60 * 60_000);
    await prisma.clipJob.update({ where: { id }, data: { executionStatus: 'FAILED', renderAttempts: 3, updatedAt: anHourAgo } });
    expect((await prisma.clipJob.findUniqueOrThrow({ where: { id } })).updatedAt.getTime()).toBe(anHourAgo.getTime());
    await runNotificationPass(prisma, now);
    expect(await prisma.notification.count({ where: { workspaceId, userId: ownerId, dedupeKey: `clip-failed:${id}:3` } })).toBe(1);
    // The pass moved the cursor to its own time, and never moves it back.
    expect((await prisma.upkeepCursor.findUnique({ where: { key: 'notifications' } }))?.at.getTime()).toBe(now.getTime());
    await runNotificationPass(prisma, new Date(now.getTime() - 5_000));
    expect((await prisma.upkeepCursor.findUnique({ where: { key: 'notifications' } }))?.at.getTime()).toBe(now.getTime());
    // Down for days: at most a day back.
    await prisma.upkeepCursor.update({ where: { key: 'notifications' }, data: { at: new Date(now.getTime() - 5 * 24 * 60 * 60_000) } });
    expect((await notificationWindowStart(prisma, now)).getTime()).toBe(now.getTime() - NOTIFICATION_CATCH_UP_MS);
  });
});
