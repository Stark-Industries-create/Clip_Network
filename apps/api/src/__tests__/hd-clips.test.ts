import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdirSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { FREE_PLAN_CHANGE } from '@clip-network/shared';
import { prismaClientFor } from '../db.js';
import { buildServer } from '../server.js';
import { allowsWatermark } from '../engines/campaign/service.js';
import { clipFile, hdStanding, unlockHd } from '../services/hd-clips.js';

const DB_PATH = join(process.cwd(), 'data', 'test-hd-clips.db');
const DB_URL = `file:${DB_PATH.replace(/\\/g, '/')}`;

describe('HD clips on Free, and one Free account per person', () => {
  let prisma: PrismaClient;
  let app: ReturnType<typeof buildServer>;
  let owner: Record<string, string>;
  let userId: string;
  let workspaceId: string;
  let creatorId: string;
  let known: string;

  // Each sign-up from its own loopback address, so the sign-up rate limit does not decide these tests.
  let address = 0;
  const register = (email: string, headers: Record<string, string> = {}, remoteAddress = `127.0.1.${++address}`) => app.inject({
    method: 'POST', url: '/api/v1/auth/register', headers, remoteAddress,
    payload: { email, password: 'Password123', name: 'Night Owl', workspaceName: 'Night Owl Studio', termsAccepted: true },
  });
  const knownCookie = (res: { headers: Record<string, unknown> }) =>
    [res.headers['set-cookie']].flat().map(String).find((c) => c.startsWith('cn_known='))?.split(';')[0] ?? '';
  let made = 0;
  async function makeClip(suffix = '.hd.mp4') {
    const n = ++made;
    return prisma.clipJob.create({
      data: {
        workspaceId, creatorId, sourceUrl: `https://www.twitch.tv/videos/${n}`, title: `Clip ${n}`, startSec: 0, endSec: 30, durationSec: 30,
        transcript: 'hello', layout: 'SPLIT', captionStyle: 'BOLD', assScript: '', compliancePassed: true, complianceScore: 100,
        complianceReportJson: '{}', executionStatus: 'COMPLETED', outputMp4Path: `workspaces/${workspaceId}/clips/${n}${suffix}`,
      },
    });
  }
  const media = async (id: string, download = false) =>
    (await app.inject({ method: 'GET', url: `/api/v1/clips/${id}/media-url${download ? '?download=1' : ''}`, headers: owner })).json().data;
  const unlock = (id: string, headers = owner) => app.inject({ method: 'POST', url: `/api/v1/clips/${id}/hd`, headers });

  beforeAll(async () => {
    vi.stubEnv('S3_ENDPOINT', 'https://s3.example.test');
    vi.stubEnv('S3_BUCKET', 'clips');
    vi.stubEnv('S3_ACCESS_KEY_ID', 'test-access');
    vi.stubEnv('S3_SECRET_ACCESS_KEY', 'test-secret');
    vi.stubEnv('PUBLIC_APP_URL', 'https://app.example.test');
    vi.stubEnv('ENCRYPTION_MASTER_KEY', '0'.repeat(64));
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
    const first = await register('owner@hd.test');
    expect(first.statusCode).toBe(201);
    known = knownCookie(first);
    owner = { authorization: `Bearer ${first.json().data.token}` };
    userId = first.json().data.user.id;
    workspaceId = first.json().data.workspace.id;
    // Signed up under today's Free plan, not the one before it.
    await prisma.workspace.update({ where: { id: workspaceId }, data: { createdAt: new Date(FREE_PLAN_CHANGE.signedUpBefore + 1000) } });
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

  it('only ever signs the standard file until the clip is unlocked', async () => {
    const clip = await makeClip();
    const played = await media(clip.id);
    expect(played).toMatchObject({ quality: 'STANDARD' });
    expect(played.signedUrl).toContain('.sd.mp4');
    expect(JSON.stringify(played)).not.toContain('.hd.mp4');
    expect(await media(clip.id, true)).toMatchObject({ quality: 'STANDARD', hd: { limit: 3, left: 3 } });

    const { shareToken } = (await app.inject({ method: 'POST', url: `/api/v1/clips/${clip.id}/share`, headers: owner, payload: { enabled: true } })).json().data;
    const shared = async () => (await app.inject({ method: 'GET', url: `/api/v1/share/${shareToken}` })).json().data.mediaUrl as string;
    expect(await shared()).toContain('.sd.mp4');

    expect((await unlock(clip.id)).json().data.hd).toEqual({ limit: 3, left: 2 });
    expect(await media(clip.id, true)).toMatchObject({ quality: 'HD' });
    expect(await shared()).toContain('.hd.mp4');
    // Again costs nothing.
    expect((await unlock(clip.id)).json().data.hd.left).toBe(2);
  });

  it('gives three a month, also when the requests come at once, and refuses the next one', async () => {
    const clips = await Promise.all(Array.from({ length: 5 }, () => makeClip()));
    const answers = [];
    for (const clip of clips) answers.push(await unlock(clip.id));
    expect(answers.map((a) => a.statusCode)).toEqual([200, 200, 402, 402, 402]);
    expect(answers[2]!.json().errorCode).toBe('PLAN_LIMIT_REACHED');
    expect(await hdStanding(prisma, workspaceId)).toEqual({ limit: 3, left: 0 });
    // A refused clip is not left marked as unlocked.
    expect(await prisma.clipJob.count({ where: { workspaceId, hdAt: { not: null } } })).toBe(3);
    await prisma.workspace.update({ where: { id: workspaceId }, data: { hdClipsUsed: 2 } });
    const rest = await Promise.all(clips.slice(2).map((clip) => unlockHd(prisma, clip).catch(() => false)));
    expect(rest.filter(Boolean).length).toBeLessThanOrEqual(1);
    expect((await prisma.workspace.findUniqueOrThrow({ where: { id: workspaceId } })).hdClipsUsed).toBeLessThanOrEqual(3);
  });

  it('cannot be unlocked by another workspace', async () => {
    const clip = await makeClip();
    const other = await register('stranger@hd.test');
    expect((await unlock(clip.id, { authorization: `Bearer ${other.json().data.token}` })).statusCode).toBe(404);
  });

  it('keeps clips without a standard file in HD, and gives paid plans HD for every clip', async () => {
    const old = await makeClip('.mp4');
    expect(await media(old.id)).toMatchObject({ quality: 'HD' });
    const clip = await makeClip();
    await prisma.workspace.update({ where: { id: workspaceId }, data: { planTier: 'STARTER' } });
    expect(await clipFile(prisma, clip, clip.outputMp4Path!)).toEqual({ key: clip.outputMp4Path, hd: true });
    expect(await hdStanding(prisma, workspaceId)).toEqual({ limit: null, left: null });
    await prisma.workspace.update({ where: { id: workspaceId }, data: { planTier: 'FREE' } });
  });

  it('never sends the watermarked copy where a campaign forbids added logos', async () => {
    expect(await allowsWatermark(prisma, creatorId)).toBe(true);
    const campaign = await prisma.campaign.create({ data: { workspaceId, name: 'No logos', status: 'ACTIVE', creators: { create: { creatorId } } } });
    const rule = await prisma.campaignRule.create({ data: { campaignId: campaign.id, type: 'LOGO_FORBIDDEN', configJson: '{"scope":"IN_FOOTAGE"}', severity: 'BLOCK' } });
    expect(await allowsWatermark(prisma, creatorId)).toBe(true);
    await prisma.campaignRule.update({ where: { id: rule.id }, data: { configJson: '{"scope":"ADDED"}' } });
    expect(await allowsWatermark(prisma, creatorId)).toBe(false);
    await prisma.campaign.delete({ where: { id: campaign.id } });
  });

  it('refuses a second Free account in the same browser, and lets the exceptions through', async () => {
    expect(known).toMatch(/^cn_known=/);
    const again = await register('second@hd.test', { cookie: known });
    expect(again.statusCode).toBe(409);
    expect(again.json().errorCode).toBe('ACCOUNT_EXISTS_HERE');
    // A cookie somebody edited counts for nothing.
    expect((await register('edited@hd.test', { cookie: `${known.slice(0, -4)}AAAA` })).statusCode).toBe(201);

    await prisma.workspace.update({ where: { id: workspaceId }, data: { planTier: 'STARTER' } });
    expect((await register('paying@hd.test', { cookie: known })).statusCode).toBe(201);
    await prisma.workspace.update({ where: { id: workspaceId }, data: { planTier: 'FREE' } });

    await prisma.workspaceInvite.create({
      data: { workspaceId, email: 'invited@hd.test', tokenHash: 'x', invitedById: userId, expiresAt: new Date(Date.now() + 86_400_000) },
    });
    expect((await register('invited@hd.test', { cookie: known })).statusCode).toBe(201);
  });

  it('does not hold an account that never made a clip against anyone, such as one with a mistyped address', async () => {
    const typo = await register('mistpyed@hd.test');
    expect((await register('mistyped@hd.test', { cookie: knownCookie(typo) })).statusCode).toBe(201);
  });

  it('refuses the fourth new account of a day from one connection and browser, never on the connection alone', async () => {
    const phone = { 'user-agent': 'Phone/1.0' };
    const from = '203.0.113.9';
    for (const n of [1, 2, 3]) expect((await register(`home${n}@hd.test`, phone, from)).statusCode).toBe(201);
    expect((await register('home4@hd.test', phone, from)).json().errorCode).toBe('ACCOUNT_EXISTS_HERE');
    expect((await register('home5@hd.test', { 'user-agent': 'Laptop/2.0' }, from)).statusCode).toBe(201);
  });
});
