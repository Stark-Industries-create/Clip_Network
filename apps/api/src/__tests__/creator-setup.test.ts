import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdirSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { prismaClientFor } from '../db.js';
import { AUTO_CLIP_LENGTHS, clipLengthsFor } from '@clip-network/shared';
import { buildServer } from '../server.js';
import { loadChoiceProfile } from '../engines/editing/source-automation.js';

describe('Creator clip settings chosen while the first broadcast is scanned', () => {
  const DB_PATH = join(process.cwd(), 'data', 'test-creator-setup.db');
  const DB_URL = `file:${DB_PATH.replace(/\\/g, '/')}`;
  let prisma: PrismaClient;
  let app: ReturnType<typeof buildServer>;
  let owner: Record<string, string>;
  let workspaceId: string;
  let creatorId: string;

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
      name: 'Setup Owner', email: 'owner@setup.test', password: 'Password123', workspaceName: 'Setup Studio', termsAccepted: true,
    } });
    owner = { authorization: `Bearer ${reg.json().data.token}` };
    workspaceId = reg.json().data.workspace.id;
    const creator = await app.inject({ method: 'POST', url: '/api/v1/creators', headers: owner, payload: {
      handle: 'setupper', displayName: 'Setupper', platform: 'TWITCH', channelUrl: 'https://www.twitch.tv/setupper',
    } });
    creatorId = creator.json().data.id;
  });

  afterAll(async () => {
    await app?.close();
    await prisma?.$disconnect();
    rmSync(DB_PATH, { force: true });
  });

  it('saves layout and clip length to the creator, refuses values it does not offer, and audits the change', async () => {
    expect(creatorId).toBeTruthy();
    const bad = await app.inject({ method: 'PATCH', url: `/api/v1/creators/${creatorId}`, headers: owner, payload: { defaultLayout: 'SIDEWAYS' } });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error).toBe('Pick one of the layouts offered.');
    const badLength = await app.inject({ method: 'PATCH', url: `/api/v1/creators/${creatorId}`, headers: owner, payload: { clipLengthPreset: 'CUSTOM' } });
    expect(badLength.statusCode).toBe(400);

    const saved = await app.inject({ method: 'PATCH', url: `/api/v1/creators/${creatorId}`, headers: owner,
      payload: { defaultLayout: 'CENTER_CROP_9_16', clipLengthPreset: '60' } });
    expect(saved.statusCode).toBe(200);
    expect(saved.json().data).toMatchObject({ defaultLayout: 'CENTER_CROP_9_16', clipLengthPreset: '60' });
    const audit = await prisma.auditLog.findFirst({ where: { workspaceId, action: 'CREATOR_UPDATED' }, orderBy: { createdAt: 'desc' } });
    expect(JSON.parse(audit!.details)).toMatchObject({ defaultLayout: 'CENTER_CROP_9_16', clipLengthPreset: '60' });
  });

  it('uses the creator length over the workspace one, and the workspace one again when cleared', async () => {
    await prisma.scoringProfile.create({ data: { workspaceId, durationPreset: '30' } });
    await prisma.creatorAccount.update({ where: { id: creatorId }, data: { clipLengthPreset: '90' } });
    expect((await loadChoiceProfile(prisma, workspaceId, creatorId)).lengths).toEqual(clipLengthsFor({ durationPreset: '90' }));
    const cleared = await app.inject({ method: 'PATCH', url: `/api/v1/creators/${creatorId}`, headers: owner, payload: { clipLengthPreset: null } });
    expect(cleared.json().data.clipLengthPreset).toBeNull();
    expect((await loadChoiceProfile(prisma, workspaceId, creatorId)).lengths).toEqual(clipLengthsFor({ durationPreset: '30' }));
    await prisma.creatorAccount.update({ where: { id: creatorId }, data: { clipLengthPreset: 'AUTO' } });
    expect((await loadChoiceProfile(prisma, workspaceId, creatorId)).lengths).toEqual(AUTO_CLIP_LENGTHS);
  });

  it('shows how far the scan of a recording is', async () => {
    await prisma.channelVideo.create({ data: {
      workspaceId, creatorId, externalVideoId: 'v1', title: 'First stream', videoUrl: 'https://www.twitch.tv/videos/1',
      detectionStatus: 'DETECTED', analysisStartedAt: new Date(), analysisProgress: 0.42,
    } });
    const list = await app.inject({ method: 'GET', url: `/api/v1/monitor/videos?creatorId=${creatorId}`, headers: owner });
    expect(list.json().data[0]).toMatchObject({ title: 'First stream', analysisProgress: 0.42 });
  });

  it('takes the same handle on another platform and answers a repeat with the existing channel', async () => {
    // Free allows two creators: 'setupper' on Twitch exists, so this is the second.
    const youtube = await app.inject({ method: 'POST', url: '/api/v1/creators', headers: owner, payload: {
      handle: 'Setupper', displayName: 'Setupper YT', platform: 'YOUTUBE', channelUrl: 'https://www.youtube.com/@setupper',
    } });
    expect(youtube.statusCode).toBe(201);
    expect(youtube.json().data).toMatchObject({ handle: 'setupper', platform: 'YOUTUBE' });
    // Room for a third creator, so the repeat reaches the duplicate check rather than the plan limit.
    await prisma.workspace.update({ where: { id: workspaceId }, data: { planTier: 'STARTER' } });
    const repeat = await app.inject({ method: 'POST', url: '/api/v1/creators', headers: owner, payload: {
      handle: 'setupper', displayName: 'Again', platform: 'TWITCH', channelUrl: 'https://www.twitch.tv/setupper',
    } });
    expect(repeat.statusCode).toBe(409);
    expect(repeat.json()).toMatchObject({ errorCode: 'CREATOR_EXISTS', data: { id: creatorId, displayName: 'Setupper' } });
  });
});
