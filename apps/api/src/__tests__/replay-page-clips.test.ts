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

const DB_PATH = join(process.cwd(), 'data', 'test-replay-page-clips.db');
const DB_URL = `file:${DB_PATH.replace(/\\/g, '/')}`;

describe('The clips of a pasted recording, as its page shows them', () => {
  let prisma: PrismaClient;
  let app: ReturnType<typeof buildServer>;
  let owner: Record<string, string>;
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
      name: 'Ruler', email: 'owner@replay-page.test', password: 'Password123', workspaceName: 'Rule Studio', termsAccepted: true,
    } });
    owner = { authorization: `Bearer ${reg.json().data.token}`, 'x-workspace-id': reg.json().data.workspace.id };
    creatorId = (await app.inject({ method: 'POST', url: '/api/v1/creators', headers: owner, payload: {
      handle: 'ruler', displayName: 'Ruler', platform: 'TWITCH', channelUrl: 'https://www.twitch.tv/ruler',
    } })).json().data.id;
  });

  afterAll(async () => {
    await app?.close();
    await prisma?.$disconnect();
    rmSync(DB_PATH, { force: true });
  });

  it('sends the same clips as the video page, with their score, and says when there is nothing to show here', async () => {
    const workspaceId = owner['x-workspace-id']!;
    const video = await prisma.channelVideo.create({ data: { workspaceId, creatorId, externalVideoId: '9', title: 'Pasted', detectionSource: 'PASTED_REPLAY',
      videoUrl: 'https://www.twitch.tv/videos/9', durationSec: 600, detectionStatus: 'CLIPPED' } });
    const clipId = (await app.inject({ method: 'POST', url: '/api/v1/clips/ingest', headers: owner, payload: {
      creatorId, sourceUrl: 'https://www.twitch.tv/videos/9', title: 'Scored', startSec: 0, endSec: 30, transcriptText: 'a clean clip about the launch window opening today.',
    } })).json().data.clip.id as string;
    await prisma.clipJob.update({ where: { id: clipId }, data: { sourceVideoId: video.id } });
    await prisma.highlight.create({ data: { workspaceId, channelVideoId: video.id, clipId, startSec: 0, endSec: 30, category: 'FUNNY', totalScore: 91, scoresJson: '{}' } });
    const replay = async () => (await app.inject({ method: 'GET', url: `/api/v1/replays/${video.id}`, headers: owner })).json().data;
    const details = (await app.inject({ method: 'GET', url: `/api/v1/monitor/videos/${video.id}/details`, headers: owner })).json().data;

    const { score, excerpt, errorMessage, ...shown } = (await replay()).clips[0];
    expect({ score, errorMessage }).toEqual({ score: 91, errorMessage: null });
    expect(excerpt).toContain('launch window');
    expect(shown).toEqual(details.clips[0]);
    expect(shown).not.toHaveProperty('outputMp4Path');
    expect(await replay()).toMatchObject({ momentsCount: 0, stoppedClips: 0 });

    await prisma.clipJob.update({ where: { id: clipId }, data: { executionStatus: 'CANCELLED' } });
    await prisma.highlight.create({ data: { workspaceId, channelVideoId: video.id, startSec: 40, endSec: 70, category: 'FUNNY', totalScore: 70, scoresJson: '{}', clipDataJson: '{}' } });
    expect(await replay()).toMatchObject({ clips: [], momentsCount: 1, stoppedClips: 1 });
  });
});
