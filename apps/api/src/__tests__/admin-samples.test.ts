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
import { DEMO_WORKSPACE_SLUG } from '../engines/editing/demo-projects.js';

const DB_PATH = join(process.cwd(), 'data', 'test-admin-samples.db');
const DB_URL = `file:${DB_PATH.replace(/\\/g, '/')}`;

describe('Admin samples', () => {
  let prisma: PrismaClient;
  let app: ReturnType<typeof buildServer>;
  let admin: Record<string, string>;
  let adminWorkspaceId: string;
  let newcomer: Record<string, string>;
  const savedDemo = process.env['DEMO_WORKSPACE_ID'];

  async function register(name: string, email: string, workspaceName: string) {
    const res = await app.inject({ method: 'POST', url: '/api/v1/auth/register', payload: {
      name, email, password: 'Password123', workspaceName, termsAccepted: true,
    } });
    expect(res.statusCode, res.body).toBe(201);
    return res.json().data as { token: string; user: { id: string }; workspace: { id: string } };
  }

  beforeAll(async () => {
    delete process.env['DEMO_WORKSPACE_ID'];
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

    const adminReg = await register('Staff', 'staff@samples.test', 'Staff Studio');
    await prisma.user.update({ where: { id: adminReg.user.id }, data: { systemRole: 'SUPER_ADMIN', emailVerifiedAt: new Date() } });
    adminWorkspaceId = adminReg.workspace.id;
    admin = { authorization: `Bearer ${adminReg.token}`, 'x-workspace-id': adminWorkspaceId };
    const other = await register('New Person', 'new@samples.test', 'New Studio');
    newcomer = { authorization: `Bearer ${other.token}`, 'x-workspace-id': other.workspace.id };

    // A recording in the admin's workspace with one finished clip (with a share link) and one still queued.
    const creator = await prisma.creatorAccount.create({ data: {
      workspaceId: adminWorkspaceId, handle: 'ours', displayName: 'Our Channel', platform: 'TWITCH', channelUrl: 'https://www.twitch.tv/ours',
    } });
    const video = await prisma.channelVideo.create({ data: {
      id: 'rec-1', workspaceId: adminWorkspaceId, creatorId: creator.id, externalVideoId: 'v1', title: 'Our stream',
      videoUrl: 'https://www.twitch.tv/videos/1', durationSec: 3600, detectionSource: 'MONITOR', detectionStatus: 'CLIPPED',
    } });
    const clip = (id: string, executionStatus: string, shareToken?: string) => prisma.clipJob.create({ data: {
      id, workspaceId: adminWorkspaceId, creatorId: creator.id, sourceUrl: video.videoUrl, sourceVideoId: video.id, title: `Clip ${id}`,
      startSec: 10, endSec: 40, durationSec: 30, transcript: 'a moment', assScript: '', compliancePassed: true, complianceScore: 90,
      complianceReportJson: '{}', layout: 'SPLIT_FACECAM_BOTTOM', captionStyle: 'HIGH_ENERGY', executionStatus, shareToken: shareToken ?? null,
      outputMp4Path: executionStatus === 'COMPLETED' ? `workspaces/${adminWorkspaceId}/clips/${id}.mp4` : null,
    } });
    await clip('ready-1', 'COMPLETED', 'share-1');
    await clip('queued-1', 'QUEUED');
  });

  afterAll(async () => {
    if (savedDemo === undefined) delete process.env['DEMO_WORKSPACE_ID']; else process.env['DEMO_WORKSPACE_ID'] = savedDemo;
    await app.close();
    await prisma.$disconnect();
    rmSync(DB_PATH, { force: true });
  });

  it('is for staff only', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/v1/admin/samples', headers: newcomer })).statusCode).toBe(403);
    expect((await app.inject({ method: 'POST', url: '/api/v1/admin/samples', headers: newcomer, payload: { videoId: 'rec-1' } })).statusCode).toBe(403);
  });

  it('adds a recording as a sample that new workspaces see on Home, then removes it', async () => {
    const before = await app.inject({ method: 'GET', url: '/api/v1/admin/samples', headers: admin });
    expect(before.json().data).toEqual({ samples: [], recordings: [expect.objectContaining({ id: 'rec-1', clipCount: 1, isSample: false })] });

    const added = await app.inject({ method: 'POST', url: '/api/v1/admin/samples', headers: admin, payload: { videoId: 'rec-1' } });
    expect(added.statusCode, added.body).toBe(200);
    expect(added.json().data).toMatchObject({ copied: 1, title: 'Our stream' });
    const demo = await prisma.workspace.findUniqueOrThrow({ where: { slug: DEMO_WORKSPACE_SLUG } });
    // The copy has no share link of its own; the source clip keeps its link.
    const copies = await prisma.clipJob.findMany({ where: { workspaceId: demo.id } });
    expect(copies).toHaveLength(1);
    expect(copies[0]!.shareToken).toBeNull();
    expect((await prisma.clipJob.findUniqueOrThrow({ where: { id: 'ready-1' } })).shareToken).toBe('share-1');

    // Adding it again copies nothing more.
    const again = await app.inject({ method: 'POST', url: '/api/v1/admin/samples', headers: admin, payload: { videoId: 'rec-1' } });
    expect(again.json().data.copied).toBe(0);

    // Without DEMO_WORKSPACE_ID, Home finds the samples workspace by its slug.
    const home = await app.inject({ method: 'GET', url: '/api/v1/demo/projects', headers: newcomer });
    expect(home.json().data).toEqual([expect.objectContaining({ title: 'Our stream', creator: 'Our Channel', clipCount: 1 })]);

    const listed = (await app.inject({ method: 'GET', url: '/api/v1/admin/samples', headers: admin })).json().data;
    expect(listed.recordings[0].isSample).toBe(true);
    const removed = await app.inject({ method: 'DELETE', url: `/api/v1/admin/samples/${listed.samples[0].id}`, headers: admin });
    expect(removed.statusCode, removed.body).toBe(200);
    expect(await prisma.clipJob.count({ where: { workspaceId: demo.id } })).toBe(0);
    expect(await prisma.clipJob.count({ where: { workspaceId: adminWorkspaceId } })).toBe(2);
  });

  it('only takes recordings from the admin\'s own workspace', async () => {
    const res = await app.inject({ method: 'POST', url: '/api/v1/admin/samples', headers: admin, payload: { videoId: 'nope' } });
    expect(res.statusCode).toBe(404);
  });
});
