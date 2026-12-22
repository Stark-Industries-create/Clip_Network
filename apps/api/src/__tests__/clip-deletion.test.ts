import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdirSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { prismaClientFor } from '../db.js';
import { buildServer } from '../server.js';
import { removeDeletedMedia } from '../services/clip-deletion.js';

const DB_PATH = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'data', 'clip-deletion-test.db');
const DB_URL = `file:${DB_PATH.replace(/\\/g, '/')}`;

describe('deleting clips and removing creators', () => {
  let prisma: PrismaClient;
  let app: ReturnType<typeof buildServer>;
  let owner: { authorization: string };
  let other: { authorization: string };
  let workspaceId = '';

  async function register(email: string, workspaceName: string) {
    const reg = await app.inject({ method: 'POST', url: '/api/v1/auth/register', payload: {
      name: 'Del Owner', email, password: 'Password123', workspaceName, termsAccepted: true,
    } });
    return { headers: { authorization: `Bearer ${reg.json().data.token}` }, workspaceId: reg.json().data.workspace.id as string };
  }
  async function addCreator(handle: string) {
    const res = await app.inject({ method: 'POST', url: '/api/v1/creators', headers: owner, payload: {
      handle, displayName: handle, platform: 'TWITCH', channelUrl: `https://www.twitch.tv/${handle}`,
    } });
    expect(res.json()).toMatchObject({ success: true });
    return res;
  }
  async function clipOf(creatorId: string, done = true) {
    const res = await app.inject({ method: 'POST', url: '/api/v1/clips/ingest', headers: owner, payload: {
      creatorId, sourceUrl: 'https://www.twitch.tv/videos/123', title: 'Rooftop escape', startSec: 10, endSec: 40,
      transcriptText: 'the crew escaped across the rooftops and got away clean.',
    } });
    expect(res.statusCode).toBe(201);
    const id = res.json().data.clip.id as string;
    await prisma.clipJob.update({ where: { id }, data: done
      ? { outputMp4Path: `clips/${id}/v1.mp4`, executionStatus: 'COMPLETED' } : { outputMp4Path: null, executionStatus: 'RUNNING' } });
    return id;
  }
  const remove = (headers: typeof owner, clipIds: string[]) => app.inject({
    method: 'POST', url: '/api/v1/clips/bulk', headers, payload: { action: 'DELETE', clipIds },
  });
  const listed = async () => (await app.inject({ method: 'GET', url: '/api/v1/creators', headers: owner })).json().data.map((c: { id: string }) => c.id) as string[];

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
    const mine = await register('owner@delete.test', 'Delete Studio');
    owner = mine.headers;
    workspaceId = mine.workspaceId;
    await prisma.workspace.update({ where: { id: workspaceId }, data: { planTier: 'PRO', subscriptionStatus: 'ACTIVE' } });
    other = (await register('other@delete.test', 'Other Studio')).headers;
  }, 60_000);

  afterAll(async () => {
    await app?.close();
    await prisma?.$disconnect();
    rmSync(DB_PATH, { force: true });
  });

  it('deletes a finished clip, writes its files down for removal and never touches another workspace', async () => {
    const creatorId = (await addCreator('deleter')).json().data.id as string;
    const clipId = await clipOf(creatorId);
    expect((await remove(other, [clipId])).json().data.results[0].ok).toBe(false);
    expect(await prisma.clipJob.count({ where: { id: clipId } })).toBe(1);

    expect((await remove(owner, [clipId])).json().data.results[0]).toEqual({ clipId, ok: true });
    expect(await prisma.clipJob.count({ where: { id: clipId } })).toBe(0);
    const event = await prisma.engineEvent.findFirstOrThrow({ where: { type: 'media.deleted', subjectId: clipId } });
    const prefix = `workspaces/${workspaceId}/clips/${clipId}.`;
    expect(JSON.parse(event.payloadJson)).toEqual({ prefixes: [prefix] });

    const asked: string[] = [];
    const gone: string[] = [];
    const storage = {
      list: async (p: string) => { asked.push(p); return [{ key: `${p}v1.mp4`, lastModified: new Date(), size: 1 }]; },
      delete: async (key: string) => { gone.push(key); },
    };
    await removeDeletedMedia(prisma, storage as never);
    expect(asked).toEqual([prefix]);
    expect(gone).toEqual([`${prefix}v1.mp4`]);
    await removeDeletedMedia(prisma, storage as never);
    expect(gone).toHaveLength(1);
  });

  it('refuses files outside what a deletion may remove', async () => {
    for (const prefix of ['', `workspaces/${workspaceId}/`, 'workspaces/someone/clips/abc.', `workspaces/${workspaceId}/clips/../`]) {
      await prisma.engineEvent.create({ data: { workspaceId, type: 'media.deleted', subjectId: 'bad', payloadJson: JSON.stringify({ prefixes: [prefix] }) } });
    }
    let listedAny = false;
    await removeDeletedMedia(prisma, { list: async () => { listedAny = true; return []; }, delete: async () => {} } as never);
    expect(listedAny).toBe(false);
  });

  it('keeps a clip that is being made, being posted or held by a platform', async () => {
    const creatorId = (await addCreator('busy')).json().data.id as string;
    const making = await clipOf(creatorId, false);
    expect((await remove(owner, [making])).json().data.results[0].error).toContain('still being made');
    const clipId = await clipOf(creatorId);
    const account = await prisma.socialAccount.create({ data: { workspaceId, platform: 'YOUTUBE', accountName: 'A', accountHandle: 'a' } });
    const post = await prisma.publishPost.create({ data: {
      workspaceId, clipJobId: clipId, socialAccountId: account.id, platform: 'YOUTUBE', idempotencyKey: 'delete-test', captionText: '', status: 'PUBLISHING',
    } });
    expect((await remove(owner, [clipId])).json().data.results[0].error).toContain('being posted');
    await prisma.publishPost.update({ where: { id: post.id }, data: {
      status: 'SUBMITTED', directProvider: 'youtube', externalPostId: 'x', scheduledFor: new Date(Date.now() + 3_600_000),
    } });
    expect((await remove(owner, [clipId])).json().data.results[0].ok).toBe(false);
    const blocked = await app.inject({ method: 'DELETE', url: `/api/v1/creators/${creatorId}?clips=delete`, headers: owner });
    expect(blocked.statusCode).toBe(409);
    expect(await prisma.clipJob.count({ where: { creatorId } })).toBe(2);
  });

  it('keeps clips unless asked, hides the creator, and brings it back when added again', async () => {
    const creatorId = (await addCreator('keeper')).json().data.id as string;
    const kept = await clipOf(creatorId);
    const making = await clipOf(creatorId, false);
    const res = await app.inject({ method: 'DELETE', url: `/api/v1/creators/${creatorId}`, headers: owner });
    expect(res.json()).toEqual({ success: true, data: { clipsDeleted: 1, clipsKept: 1 } });
    expect(await listed()).not.toContain(creatorId);
    expect(await prisma.clipJob.count({ where: { id: kept } })).toBe(1);
    expect(await prisma.clipJob.count({ where: { id: making } })).toBe(0);
    expect((await app.inject({ method: 'GET', url: `/api/v1/creators/${creatorId}`, headers: owner })).statusCode).toBe(404);

    // "Resume all" must not start watching a removed channel again.
    await app.inject({ method: 'POST', url: '/api/v1/monitor/pause', headers: owner, payload: { paused: false } });
    expect(await prisma.creatorAccount.findUniqueOrThrow({ where: { id: creatorId } })).toMatchObject({ autoMonitorEnabled: false });

    const again = await addCreator('keeper');
    expect(again.statusCode).toBe(201);
    expect(again.json().data.id).toBe(creatorId);
    expect(await listed()).toContain(creatorId);
    expect(await prisma.clipJob.count({ where: { id: kept, creatorId } })).toBe(1);
  });

  it('deletes the clips too when asked', async () => {
    const creatorId = (await addCreator('goner')).json().data.id as string;
    await clipOf(creatorId);
    await clipOf(creatorId);
    const res = await app.inject({ method: 'DELETE', url: `/api/v1/creators/${creatorId}?clips=delete`, headers: owner });
    expect(res.json()).toEqual({ success: true, data: { clipsDeleted: 2, clipsKept: 0 } });
    expect(await prisma.creatorAccount.count({ where: { id: creatorId } })).toBe(0);
    expect(await prisma.clipJob.count({ where: { creatorId } })).toBe(0);
    expect(await prisma.campaign.count({ where: { defaultForCreatorId: creatorId } })).toBe(0);
  });
});
