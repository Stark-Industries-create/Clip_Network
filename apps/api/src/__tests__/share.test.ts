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

const DB_PATH = join(process.cwd(), 'data', 'test-share.db');
const DB_URL = `file:${DB_PATH.replace(/\\/g, '/')}`;

describe('Public clip share links', () => {
  let prisma: PrismaClient;
  let app: ReturnType<typeof buildServer>;
  let owner: Record<string, string>;
  let viewer: Record<string, string>;
  let workspaceId: string;
  let readyClipId: string;
  let runningClipId: string;

  const share = (clipId: string, enabled: unknown, headers?: Record<string, string>) => app.inject({
    method: 'POST', url: `/api/v1/clips/${clipId}/share`, payload: { enabled }, ...(headers ? { headers } : {}),
  });
  const view = (token: string) => app.inject({ method: 'GET', url: `/api/v1/share/${token}` });

  async function makeClip(creatorId: string, title: string, executionStatus: string) {
    const clip = await prisma.clipJob.create({
      data: {
        workspaceId, creatorId, sourceUrl: 'https://www.twitch.tv/videos/1', title, startSec: 0, endSec: 30, durationSec: 30,
        transcript: 'hello', layout: 'SPLIT', captionStyle: 'BOLD', assScript: '', compliancePassed: true, complianceScore: 100,
        complianceReportJson: '{}', executionStatus, outputMp4Path: `tenants/${workspaceId}/clips/x.mp4`,
      },
    });
    return clip.id;
  }

  beforeAll(async () => {
    // A signed media link needs S3 settings; these never reach a network, the URL is only signed.
    vi.stubEnv('S3_ENDPOINT', 'https://s3.example.test');
    vi.stubEnv('S3_BUCKET', 'clips');
    vi.stubEnv('S3_ACCESS_KEY_ID', 'test-access');
    vi.stubEnv('S3_SECRET_ACCESS_KEY', 'test-secret');
    vi.stubEnv('PUBLIC_APP_URL', 'https://app.example.test');
    vi.stubEnv('WAITLIST_MODE', 'off');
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

    const register = (email: string) => app.inject({ method: 'POST', url: '/api/v1/auth/register', payload: {
      name: email.split('@')[0], email, password: 'Password123', workspaceName: 'Night Owl Studio', termsAccepted: true,
    } });
    const first = await register('owner@share.test');
    expect(first.statusCode).toBe(201);
    owner = { authorization: `Bearer ${first.json().data.token}` };
    const member = await prisma.workspaceMember.findFirstOrThrow({ where: { user: { email: 'owner@share.test' } } });
    workspaceId = member.workspaceId;

    // A second account made a read-only viewer of the same workspace.
    const second = await register('viewer@share.test');
    expect(second.statusCode).toBe(201);
    const viewerUser = await prisma.user.findUniqueOrThrow({ where: { email: 'viewer@share.test' } });
    await prisma.workspaceMember.deleteMany({ where: { userId: viewerUser.id } });
    await prisma.workspaceMember.create({ data: { workspaceId, userId: viewerUser.id, role: 'VIEWER' } });
    viewer = { authorization: `Bearer ${second.json().data.token}` };

    const creator = await prisma.creatorAccount.create({
      data: { workspaceId, handle: 'nightowl', displayName: 'Night Owl', platform: 'TWITCH', channelUrl: 'https://www.twitch.tv/nightowl' },
    });
    readyClipId = await makeClip(creator.id, 'The comeback round', 'COMPLETED');
    runningClipId = await makeClip(creator.id, 'Still rendering', 'RUNNING');
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    await app?.close();
    await prisma?.$disconnect();
    rmSync(DB_PATH, { force: true });
  });

  it('needs a signed-in member who can act on clips, and a finished clip', async () => {
    expect((await share(readyClipId, true)).statusCode).toBe(401);
    expect((await share(readyClipId, true, viewer)).statusCode).toBe(403);
    expect((await share(readyClipId, 'yes', owner)).statusCode).toBe(400);
    const notReady = await share(runningClipId, true, owner);
    expect(notReady.statusCode).toBe(409);
    expect(notReady.json().errorCode).toBe('CLIP_NOT_READY');
    expect((await share('no-such-clip', true, owner)).statusCode).toBe(404);
    expect((await prisma.clipJob.findUniqueOrThrow({ where: { id: runningClipId } })).shareToken).toBeNull();
  });

  it('enables a link once, and the public page gets only the allowed fields', async () => {
    const on = await share(readyClipId, true, owner);
    expect(on.statusCode).toBe(200);
    const { shareToken, url } = on.json().data as { shareToken: string; url: string };
    expect(shareToken).toMatch(/^[A-Za-z0-9_-]{22,}$/);
    expect(url).toBe(`https://app.example.test/c/${shareToken}`);
    // Turning it on again keeps the same link.
    expect((await share(readyClipId, true, owner)).json().data.shareToken).toBe(shareToken);

    const page = await view(shareToken);
    expect(page.statusCode).toBe(200);
    const data = page.json().data as Record<string, unknown>;
    expect(Object.keys(data).sort()).toEqual(['creatorName', 'durationSec', 'expiresSec', 'inviteCode', 'mediaUrl', 'title', 'workspaceName']);
    expect(data).toMatchObject({ title: 'The comeback round', durationSec: 30, creatorName: 'Night Owl', workspaceName: 'Night Owl Studio', expiresSec: 900 });
    expect(String(data['mediaUrl'])).toContain('X-Amz-Expires=900');
    expect(data['inviteCode']).toMatch(/^[A-Z2-9]{8}$/);
    // The signed storage URL carries the object key, which is the storage path; every other field must not.
    const { mediaUrl: _signed, ...rest } = data;
    const body = JSON.stringify(rest);
    expect(body).not.toContain(readyClipId);
    expect(body).not.toContain(workspaceId);
    expect(body).not.toContain('@share.test');

    const audit = await prisma.auditLog.findMany({ where: { entityId: readyClipId, action: 'CLIP_SHARE_ENABLED' } });
    expect(audit).toHaveLength(1);
  });

  it('stops working once sharing is turned off, or the clip is no longer finished', async () => {
    const { shareToken } = (await share(readyClipId, true, owner)).json().data as { shareToken: string };
    const off = await share(readyClipId, false, owner);
    expect(off.statusCode).toBe(200);
    expect(off.json().data).toEqual({ shareToken: null, url: null });
    expect((await view(shareToken)).statusCode).toBe(404);
    expect(await prisma.auditLog.count({ where: { entityId: readyClipId, action: 'CLIP_SHARE_DISABLED' } })).toBe(1);

    // A new link differs from the old one, and a clip sent back to rendering hides it.
    const again = (await share(readyClipId, true, owner)).json().data as { shareToken: string };
    expect(again.shareToken).not.toBe(shareToken);
    await prisma.clipJob.update({ where: { id: readyClipId }, data: { executionStatus: 'RUNNING' } });
    expect((await view(again.shareToken)).statusCode).toBe(404);
    expect((await view('not-a-real-token-at-all')).statusCode).toBe(404);
  });
});
