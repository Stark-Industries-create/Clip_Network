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

const DB_PATH = join(process.cwd(), 'data', 'test-clip-rule-accounts.db');
const DB_URL = `file:${DB_PATH.replace(/\\/g, '/')}`;

describe('Where an approval sends a clip, told before it is approved', () => {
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
      name: 'Ruler', email: 'owner@rule-accounts.test', password: 'Password123', workspaceName: 'Rule Studio', termsAccepted: true,
    } });
    owner = { authorization: `Bearer ${reg.json().data.token}`, 'x-workspace-id': reg.json().data.workspace.id };
    // Two connected accounts: more than Free has.
    await prisma.workspace.update({ where: { id: reg.json().data.workspace.id }, data: { planTier: 'STARTER' } });
    creatorId = (await app.inject({ method: 'POST', url: '/api/v1/creators', headers: owner, payload: {
      handle: 'ruler', displayName: 'Ruler', platform: 'TWITCH', channelUrl: 'https://www.twitch.tv/ruler',
    } })).json().data.id;
  });

  afterAll(async () => {
    await app?.close();
    await prisma?.$disconnect();
    rmSync(DB_PATH, { force: true });
  });

  it('names exactly the accounts whose posting rule the approval then follows', async () => {
    const clipId = (await app.inject({ method: 'POST', url: '/api/v1/clips/ingest', headers: owner, payload: {
      creatorId, sourceUrl: 'https://www.twitch.tv/videos/9', title: 'Ruled', startSec: 0, endSec: 30,
      transcriptText: 'a clean clip about the launch window opening today.',
    } })).json().data.clip.id as string;
    const detail = async () => (await app.inject({ method: 'GET', url: `/api/v1/clips/${clipId}`, headers: owner })).json().data;
    expect((await detail()).ruleAccounts).toEqual([]);

    const account = (await app.inject({ method: 'POST', url: '/api/v1/social-accounts', headers: owner,
      payload: { platform: 'YOUTUBE_SHORTS', accountName: 'ruled', accountHandle: '@ruled' } })).json().data;
    const off = (await app.inject({ method: 'POST', url: '/api/v1/social-accounts', headers: owner,
      payload: { platform: 'INSTAGRAM_REELS', accountName: 'off', accountHandle: '@off' } })).json().data;
    const workspaceId = owner['x-workspace-id']!;
    // Added straight to the database, so the clip has no post for the rule until it is approved.
    await prisma.creatorRouteRule.create({ data: { workspaceId, creatorId, socialAccountId: account.id } });
    await prisma.creatorRouteRule.create({ data: { workspaceId, creatorId, socialAccountId: off.id, enabled: false } });

    const before = await detail();
    expect(before.publishPosts).toEqual([]);
    expect(before.ruleAccounts).toEqual([{ id: account.id, platform: 'YOUTUBE_SHORTS', accountHandle: '@ruled', signedOut: false, problem: null }]);
    // Signed out, the page can say so before anyone approves.
    await prisma.socialAccount.update({ where: { id: account.id }, data: { status: 'NEEDS_RECONNECT' } });
    expect((await detail()).ruleAccounts[0]).toMatchObject({ signedOut: true, problem: 'This account needs a new sign-in.' });
    await prisma.socialAccount.update({ where: { id: account.id }, data: { status: 'CONNECTED' } });

    expect((await app.inject({ method: 'POST', url: `/api/v1/clips/${clipId}/decision`, headers: owner, payload: { decision: 'APPROVED' } })).statusCode).toBe(200);
    const after = await detail();
    expect(after.ruleAccounts).toEqual([]);
    expect(after.publishPosts).toHaveLength(1);
    expect(after.publishPosts[0]).toMatchObject({ socialAccountId: account.id, heldBy: null });
  });
});
