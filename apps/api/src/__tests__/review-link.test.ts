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

const DB_PATH = join(process.cwd(), 'data', 'test-review-link.db');
const DB_URL = `file:${DB_PATH.replace(/\\/g, '/')}`;

describe('Approval links for clients without an account', () => {
  let prisma: PrismaClient;
  let app: ReturnType<typeof buildServer>;
  let owner: Record<string, string>;
  let viewer: Record<string, string>;
  let workspaceId: string;
  let creatorId: string;

  const makeLink = (clipId: string, headers?: Record<string, string>) =>
    app.inject({ method: 'POST', url: `/api/v1/clips/${clipId}/review-link`, payload: {}, ...(headers ? { headers } : {}) });
  const view = (token: string) => app.inject({ method: 'GET', url: `/api/v1/review/${token}` });
  const decide = (token: string, payload: Record<string, unknown>) =>
    app.inject({ method: 'POST', url: `/api/v1/review/${token}/decision`, payload });

  async function makeClip(title: string, approvalStatus = 'AWAITING_APPROVAL') {
    const clip = await prisma.clipJob.create({
      data: {
        workspaceId, creatorId, sourceUrl: 'https://www.twitch.tv/videos/1', title, startSec: 0, endSec: 30, durationSec: 30,
        transcript: 'hello', layout: 'SPLIT', captionStyle: 'BOLD', assScript: '', compliancePassed: true, complianceScore: 100,
        complianceReportJson: '{}', executionStatus: 'COMPLETED', approvalStatus, outputMp4Path: `tenants/${workspaceId}/clips/x.mp4`,
      },
    });
    return clip.id;
  }

  beforeAll(async () => {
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
    const first = await register('owner@review.test');
    expect(first.statusCode).toBe(201);
    owner = { authorization: `Bearer ${first.json().data.token}` };
    workspaceId = (await prisma.workspaceMember.findFirstOrThrow({ where: { user: { email: 'owner@review.test' } } })).workspaceId;

    const second = await register('viewer@review.test');
    const viewerUser = await prisma.user.findUniqueOrThrow({ where: { email: 'viewer@review.test' } });
    await prisma.workspaceMember.deleteMany({ where: { userId: viewerUser.id } });
    await prisma.workspaceMember.create({ data: { workspaceId, userId: viewerUser.id, role: 'VIEWER' } });
    viewer = { authorization: `Bearer ${second.json().data.token}` };

    creatorId = (await prisma.creatorAccount.create({
      data: { workspaceId, handle: 'nightowl', displayName: 'Night Owl', platform: 'TWITCH', channelUrl: 'https://www.twitch.tv/nightowl' },
    })).id;
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    await app?.close();
    await prisma?.$disconnect();
    rmSync(DB_PATH, { force: true });
  });

  it('is made only by someone who reviews clips, for a clip waiting for a decision', async () => {
    const clipId = await makeClip('Waiting');
    expect((await makeLink(clipId)).statusCode).toBe(401);
    expect((await makeLink(clipId, viewer)).statusCode).toBe(403);
    const decided = await makeClip('Already approved', 'APPROVED');
    expect((await makeLink(decided, owner)).statusCode).toBe(409);
    const made = await makeLink(clipId, owner);
    expect(made.statusCode).toBe(200);
    const { token, url } = made.json().data as { token: string; url: string };
    expect(url).toBe(`https://app.example.test/review/${token}`);
    // Only the hash is stored.
    const stored = await prisma.clipReviewLink.findFirstOrThrow({ where: { clipId } });
    expect(stored.tokenHash).not.toBe(token);
  });

  it('shows the clip without an account, then approves it once', async () => {
    const clipId = await makeClip('The comeback round');
    const token = (await makeLink(clipId, owner)).json().data.token as string;
    const page = await view(token);
    expect(page.statusCode).toBe(200);
    expect(page.json().data).toMatchObject({ title: 'The comeback round', workspaceName: 'Night Owl Studio', open: true });
    expect(page.json().data.videoUrl).toContain('https://s3.example.test');
    expect(Object.keys(page.json().data).sort()).toEqual(
      ['decision', 'durationSec', 'expiresAt', 'open', 'thumbnailUrl', 'title', 'videoUrl', 'workspaceName']);

    expect((await decide(token, { decision: 'REJECTED' })).statusCode).toBe(400);
    const approved = await decide(token, { decision: 'APPROVED', name: 'Dana' });
    expect(approved.statusCode).toBe(200);
    expect((await prisma.clipJob.findUniqueOrThrow({ where: { id: clipId } })).approvalStatus).toBe('APPROVED');
    expect((await decide(token, { decision: 'APPROVED' })).statusCode).toBe(404);
    expect((await view(token)).json().data).toMatchObject({ open: false, decision: 'APPROVED' });
  });

  it('asks for changes only with a note', async () => {
    const clipId = await makeClip('Needs a tweak');
    const token = (await makeLink(clipId, owner)).json().data.token as string;
    expect((await decide(token, { decision: 'CHANGES_REQUESTED' })).statusCode).toBe(400);
    expect((await decide(token, { decision: 'CHANGES_REQUESTED', notes: 'Cut the first two seconds.' })).statusCode).toBe(200);
    expect((await prisma.clipJob.findUniqueOrThrow({ where: { id: clipId } })).approvalStatus).toBe('DRAFT');
  });

  it('stops working when expired, unknown, or when its maker can no longer review', async () => {
    expect((await view('not-a-real-token-at-all-000')).statusCode).toBe(404);
    const clipId = await makeClip('Expired');
    const token = (await makeLink(clipId, owner)).json().data.token as string;
    await prisma.clipReviewLink.updateMany({ where: { clipId }, data: { expiresAt: new Date(Date.now() - 1000) } });
    expect((await view(token)).statusCode).toBe(404);

    const other = await makeClip('Maker demoted');
    const second = (await makeLink(other, owner)).json().data.token as string;
    await prisma.workspaceMember.updateMany({ where: { workspaceId, user: { email: 'owner@review.test' } }, data: { role: 'VIEWER' } });
    expect((await decide(second, { decision: 'APPROVED' })).statusCode).toBe(404);
    expect((await prisma.clipJob.findUniqueOrThrow({ where: { id: other } })).approvalStatus).toBe('AWAITING_APPROVAL');
    await prisma.workspaceMember.updateMany({ where: { workspaceId, user: { email: 'owner@review.test' } }, data: { role: 'OWNER' } });
  });
});
