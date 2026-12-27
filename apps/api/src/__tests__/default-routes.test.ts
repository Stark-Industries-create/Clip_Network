import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdirSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { prismaClientFor } from '../db.js';
import { autopilotOn, DEFAULT_ROUTE, linkNewAccount, linkNewCreator } from '../engines/distribution/default-routes.js';

const DB_PATH = join(process.cwd(), 'data', 'test-default-routes.db');
const DB_URL = `file:${DB_PATH.replace(/\\/g, '/')}`;
let prisma: PrismaClient;

beforeAll(() => {
  rmSync(DB_PATH, { force: true });
  const prismaCli = createRequire(import.meta.url).resolve('prisma/build/index.js');
  const schema = fileURLToPath(new URL('../../prisma/schema.prisma', import.meta.url));
  const sql = execFileSync(process.execPath, [prismaCli, 'migrate', 'diff', '--from-empty', '--to-schema', schema, '--script'],
    { encoding: 'utf8', env: { ...process.env, DATABASE_URL: DB_URL } });
  mkdirSync(dirname(DB_PATH), { recursive: true });
  const database = new DatabaseSync(DB_PATH);
  try { database.exec(sql); } finally { database.close(); }
  prisma = prismaClientFor(DB_URL);
}, 60_000);

afterAll(async () => {
  await prisma?.$disconnect();
  rmSync(DB_PATH, { force: true });
});

async function workspace(slug: string) {
  return prisma.workspace.create({ data: { name: slug, slug } });
}
async function creator(workspaceId: string, handle: string) {
  return prisma.creatorAccount.create({ data: { workspaceId, handle, displayName: handle, platform: 'TWITCH', channelUrl: `https://www.twitch.tv/${handle}` } });
}
async function account(workspaceId: string, handle: string, platform = 'TIKTOK') {
  return prisma.socialAccount.create({ data: { workspaceId, platform, accountName: handle, accountHandle: handle } });
}

describe('Posting rules made for the user', () => {
  it('links a new account to the only creator, with the Posting rules page defaults', async () => {
    const ws = await workspace('one-creator');
    const c = await creator(ws.id, 'solo');
    const a = await account(ws.id, '@solo.clips');
    expect(await linkNewAccount(prisma, ws.id, a.id)).toBe(1);
    const rule = await prisma.creatorRouteRule.findFirstOrThrow({ where: { workspaceId: ws.id } });
    expect(rule).toMatchObject({ creatorId: c.id, socialAccountId: a.id, minComplianceScore: DEFAULT_ROUTE.minComplianceScore, enabled: true });
    // Running again makes nothing new.
    expect(await linkNewAccount(prisma, ws.id, a.id)).toBe(0);
  });

  it('does not guess when several creators could post to the account', async () => {
    const ws = await workspace('agency');
    await creator(ws.id, 'first');
    await creator(ws.id, 'second');
    const a = await account(ws.id, '@fanpage');
    expect(await linkNewAccount(prisma, ws.id, a.id)).toBe(0);
  });

  it('links the first creator to one account of each platform, but not a later one once rules exist', async () => {
    const ws = await workspace('setup');
    const tiktok = await account(ws.id, '@one');
    await account(ws.id, '@two');
    const youtube = await account(ws.id, '@three', 'YOUTUBE_SHORTS');
    const first = await creator(ws.id, 'first');
    expect(await linkNewCreator(prisma, ws.id, first.id)).toBe(2);
    const rules = await prisma.creatorRouteRule.findMany({ where: { workspaceId: ws.id } });
    expect(rules.map((rule) => rule.socialAccountId).sort()).toEqual([tiktok.id, youtube.id].sort());
    // A second channel of a platform would repeat every clip: that is for a person to choose.
    expect(await linkNewAccount(prisma, ws.id, (await account(ws.id, '@four', 'YOUTUBE_SHORTS')).id)).toBe(0);
    const second = await creator(ws.id, 'second');
    expect(await linkNewCreator(prisma, ws.id, second.id)).toBe(0);
  });

  it('turns automatic posting on for new accounts only while Autopilot is on', () => {
    expect(autopilotOn({ autoPublishEnabled: true, autoApproveAfterHours: 2 })).toBe(true);
    expect(autopilotOn({ autoPublishEnabled: true, autoApproveAfterHours: null })).toBe(false);
    expect(autopilotOn({ autoPublishEnabled: false, autoApproveAfterHours: 0 })).toBe(false);
  });
});
