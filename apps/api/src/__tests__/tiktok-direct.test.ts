import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdirSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { buildServer } from '../server.js';
import { directAuthUrl, encodeDirectCredential } from '../integrations/direct-social.js';
import { publishClipPost, TIKTOK_INBOX_NEXT_STEP } from '../engines/distribution/publish-clip.js';

const DB_PATH = join(process.cwd(), 'data', 'test-tiktok-direct.db');
const DB_URL = `file:${DB_PATH.replace(/\\/g, '/')}`;
const credential = { provider: 'tiktok' as const, id: 'open1', accessToken: 'tt-token', refreshToken: 'r', expiresAt: Date.now() + 24 * 3600_000 };

/** A TikTok Content Posting API (and storage) stand-in that records requests. */
function fakeTikTok(options: string[]) {
  const calls: { url: string; body: Record<string, unknown> }[] = [];
  const fetcher = vi.fn(async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, body: typeof init?.body === 'string' ? JSON.parse(init.body) as Record<string, unknown> : {} });
    if (url.endsWith('/creator_info/query/')) return Response.json({ data: { privacy_level_options: options }, error: { code: 'ok' } });
    if (url.endsWith('/video/init/')) return Response.json({ data: { publish_id: 'pub77' }, error: { code: 'ok' } });
    return new Response('unexpected', { status: 500 });
  });
  return { calls, fetcher };
}

describe('TikTok Direct Post', () => {
  let prisma: PrismaClient;
  let app: ReturnType<typeof buildServer>;
  let workspaceId: string;
  let creatorId: string;
  let owner: Record<string, string>;
  const config = { clientId: 'ck', clientSecret: 'cs', redirectUri: 'https://app.test/social-accounts' };

  async function post(visibility: string) {
    const account = await prisma.socialAccount.create({ data: {
      workspaceId, platform: 'TIKTOK', accountName: `tt-${Math.random()}`, accountHandle: `@tt${Math.random()}`, integrationMode: 'LIVE_OAUTH',
      directAccountId: `open-${Math.random()}`, visibility, encryptedToken: encodeDirectCredential(credential),
    } });
    const clip = await prisma.clipJob.create({ data: {
      workspaceId, creatorId, sourceUrl: 'u', title: 'Launch', startSec: 0, endSec: 30, durationSec: 30, transcript: 'x',
      executionStatus: 'COMPLETED', approvalStatus: 'APPROVED', compliancePassed: true, complianceScore: 95, complianceReportJson: '{}',
      layout: 'CENTER_CROP_9_16', captionStyle: 'CLEAN_MINIMAL', assScript: '', outputMp4Path: `workspaces/${workspaceId}/clips/c.mp4`,
      campaignEvaluatedAt: new Date(), campaignAutoPublish: true,
    } });
    return prisma.publishPost.create({ data: {
      workspaceId, clipJobId: clip.id, socialAccountId: account.id, idempotencyKey: `tt-${clip.id}`, platform: 'TIKTOK',
      captionText: 'Launch day #fyp', status: 'AWAITING_APPROVAL',
    } });
  }

  beforeAll(async () => {
    vi.stubEnv('ENCRYPTION_MASTER_KEY', 'a'.repeat(64));
    vi.stubEnv('S3_ENDPOINT', 'https://storage.example');
    vi.stubEnv('S3_BUCKET', 'media');
    vi.stubEnv('S3_ACCESS_KEY_ID', 'k');
    vi.stubEnv('S3_SECRET_ACCESS_KEY', 's');
    rmSync(DB_PATH, { force: true });
    const prismaCli = createRequire(import.meta.url).resolve('prisma/build/index.js');
    const schema = fileURLToPath(new URL('../../prisma/schema.prisma', import.meta.url));
    const sql = execFileSync(process.execPath, [prismaCli, 'migrate', 'diff', '--from-empty', '--to-schema-datamodel', schema, '--script'],
      { encoding: 'utf8', env: { ...process.env, DATABASE_URL: DB_URL } });
    mkdirSync(dirname(DB_PATH), { recursive: true });
    const database = new DatabaseSync(DB_PATH);
    try { database.exec(sql); } finally { database.close(); }
    prisma = new PrismaClient({ datasources: { db: { url: DB_URL } } });
    await prisma.$connect();
    app = buildServer(prisma);
    await app.ready();
    const reg = await app.inject({ method: 'POST', url: '/api/v1/auth/register', payload: {
      name: 'Tok Owner', email: 'owner@tok.test', password: 'Password123', workspaceName: 'Tok Studio', termsAccepted: true,
    } });
    workspaceId = reg.json().data.workspace.id;
    owner = { authorization: `Bearer ${reg.json().data.token}` };
    creatorId = (await prisma.creatorAccount.create({ data: {
      workspaceId, handle: 'tok', displayName: 'Tok', platform: 'TWITCH', channelUrl: 'https://www.twitch.tv/tok',
    } })).id;
  });

  beforeEach(() => { vi.unstubAllGlobals(); });
  afterEach(() => { vi.stubEnv('TIKTOK_DIRECT_POST', ''); });

  afterAll(async () => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    await app?.close();
    await prisma?.$disconnect();
    rmSync(DB_PATH, { force: true });
  });

  it('keeps the inbox flow until direct posting is switched on', async () => {
    const tiktok = fakeTikTok(['PUBLIC_TO_EVERYONE']);
    vi.stubGlobal('fetch', tiktok.fetcher);
    const row = await post('public');
    // Not sent by a person and not scheduled: waits for the creator to send it to their inbox.
    expect((await publishClipPost(prisma, row.id, workspaceId))?.dispatched).toBe(false);
    await publishClipPost(prisma, row.id, workspaceId, true);
    expect(tiktok.calls.map((call) => call.url)).toEqual(['https://open.tiktokapis.com/v2/post/publish/inbox/video/init/']);
    expect(await prisma.publishPost.findUniqueOrThrow({ where: { id: row.id } }))
      .toMatchObject({ status: 'SUBMITTED', errorMessage: 'Open your TikTok inbox to finish publishing.' });
    expect(new URL(directAuthUrl('tiktok', config as never, 'state', 'verifier')).searchParams.get('scope')).not.toContain('video.publish');
  });

  it('does not count an approved TikTok post as posting while it waits for the inbox handoff', async () => {
    const tiktok = fakeTikTok(['PUBLIC_TO_EVERYONE']);
    vi.stubGlobal('fetch', tiktok.fetcher);
    const row = await post('public');
    await prisma.clipJob.update({ where: { id: row.clipJobId }, data: { approvalStatus: 'AWAITING_APPROVAL' } });
    const res = await app.inject({ method: 'POST', url: `/api/v1/clips/${row.clipJobId}/decision`, headers: owner, payload: { decision: 'APPROVED' } });
    expect(res.statusCode).toBe(200);
    expect(res.json().data.publishedPosts).toHaveLength(0);
    expect(res.json().data.tiktokInboxPosts).toHaveLength(1);
    expect(tiktok.calls).toHaveLength(0);
    expect(await prisma.publishPost.findUniqueOrThrow({ where: { id: row.id } })).toMatchObject({
      status: 'AWAITING_APPROVAL', errorMessage: TIKTOK_INBOX_NEXT_STEP,
    });
  });

  it('posts directly with an audience the creator allows once TikTok approved the app', async () => {
    vi.stubEnv('TIKTOK_DIRECT_POST', 'yes');
    expect(new URL(directAuthUrl('tiktok', config as never, 'state', 'verifier')).searchParams.get('scope')).toContain('video.publish');
    const tiktok = fakeTikTok(['PUBLIC_TO_EVERYONE', 'SELF_ONLY']);
    vi.stubGlobal('fetch', tiktok.fetcher);
    const row = await post('public');
    expect((await publishClipPost(prisma, row.id, workspaceId))?.dispatched).toBe(true);
    const init = tiktok.calls.find((call) => call.url === 'https://open.tiktokapis.com/v2/post/publish/video/init/')!;
    expect(init.body).toMatchObject({
      post_info: { title: 'Launch day #fyp', privacy_level: 'PUBLIC_TO_EVERYONE' },
      source_info: { source: 'PULL_FROM_URL' },
    });
    expect(await prisma.publishPost.findUniqueOrThrow({ where: { id: row.id } }))
      .toMatchObject({ status: 'SUBMITTED', externalPostId: 'pub77', errorMessage: null });

    // A public account whose creator only allows private posts is never posted more widely.
    const narrow = fakeTikTok(['SELF_ONLY']);
    vi.stubGlobal('fetch', narrow.fetcher);
    const refused = await post('public');
    await publishClipPost(prisma, refused.id, workspaceId);
    expect(narrow.calls.some((call) => call.url.endsWith('/video/init/'))).toBe(false);
    expect((await prisma.publishPost.findUniqueOrThrow({ where: { id: refused.id } })).status).toBe('FAILED');
  });
});
