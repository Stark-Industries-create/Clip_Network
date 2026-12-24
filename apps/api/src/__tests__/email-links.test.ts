import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { prismaClientFor } from '../db.js';
import { buildServer } from '../server.js';
import { renderBrandedEmail, sendTransactionalEmail } from '../integrations/email.js';
import { digestStats, wantsTips } from '../services/lifecycle-emails.js';
import { emailClips, unsubscribeUrl } from '../services/email-links.js';

const DB_PATH = join(process.cwd(), 'data', 'test-email-links.db');
const DB_URL = `file:${DB_PATH.replace(/\\/g, '/')}`;
const APP = 'https://app.links.test';
const path = (url: string) => url.slice(APP.length);

describe('links inside emails', () => {
  let app: ReturnType<typeof buildServer>;
  let prisma: PrismaClient;
  let userId = '';
  let workspaceId = '';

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
    const user = await prisma.user.create({ data: { email: 'tips@links.test', name: 'Tips', passwordHash: 'x', notificationPrefsJson: '{"approvals":false,"tips":true}' } });
    const workspace = await prisma.workspace.create({ data: { name: 'Links', slug: 'links' } });
    const creator = await prisma.creatorAccount.create({ data: { workspaceId: workspace.id, platform: 'YOUTUBE', handle: 'c', displayName: 'C', channelUrl: 'https://www.youtube.com/@c' } });
    userId = user.id;
    workspaceId = workspace.id;
    for (const [i, thumbnailKey] of ['k/1.jpg', 'k/2.jpg', 'k/3.jpg', 'k/4.jpg', null].entries()) {
      await prisma.clipJob.create({ data: {
        workspaceId, creatorId: creator.id, sourceUrl: 'u', title: `Clip ${i}`, startSec: 0, endSec: 30, durationSec: 30, transcript: 't', layout: 'CENTER_CROP_9_16',
        captionStyle: 'CLEAN_MINIMAL', assScript: '', compliancePassed: true, complianceScore: 90, complianceReportJson: '{}',
        executionStatus: 'COMPLETED', approvalStatus: 'AWAITING_APPROVAL', completedAt: new Date(), thumbnailKey,
      } });
    }
  }, 60_000);

  beforeEach(() => {
    vi.stubEnv('PUBLIC_APP_URL', APP);
    vi.stubEnv('ENCRYPTION_MASTER_KEY', '0f1e2d3c4b5a69788796a5b4c3d2e1f00112233445566778899aabbccddeeff1');
  });
  afterAll(async () => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); await app?.close(); await prisma?.$disconnect(); rmSync(DB_PATH, { force: true }); });

  it('turns tips off with one post and no sign-in, and never by opening the link', async () => {
    const url = path(unsubscribeUrl(userId)!);
    const prefs = async () => (await prisma.user.findUniqueOrThrow({ where: { id: userId } })).notificationPrefsJson;
    const opened = await app.inject({ method: 'GET', url });
    expect(opened.statusCode).toBe(200);
    expect(opened.body).toContain('Stop these emails');
    expect(wantsTips(await prefs())).toBe(true);

    const forged = await app.inject({ method: 'POST', url: url.replace(/s=.*/, 's=nope') });
    expect(forged.statusCode).toBe(400);
    expect(wantsTips(await prefs())).toBe(true);

    // What Gmail sends for its own Unsubscribe button.
    const posted = await app.inject({ method: 'POST', url, headers: { 'content-type': 'application/x-www-form-urlencoded' }, payload: 'List-Unsubscribe=One-Click' });
    expect(posted.statusCode).toBe(200);
    expect(wantsTips(await prefs())).toBe(false);
    expect(JSON.parse(await prefs())).toMatchObject({ approvals: false, tips: false });
  });

  it('shows at most three clips that have a picture, each behind its own signature', async () => {
    const clips = await emailClips(prisma, workspaceId, { waiting: true });
    expect(clips).toHaveLength(3);
    expect(await emailClips(prisma, 'another-workspace', { waiting: true })).toEqual([]);
    vi.stubEnv('S3_ENDPOINT', 'https://s3.links.test');
    vi.stubEnv('S3_BUCKET', 'b');
    vi.stubEnv('S3_ACCESS_KEY_ID', 'a');
    vi.stubEnv('S3_SECRET_ACCESS_KEY', 's');
    vi.stubGlobal('fetch', vi.fn(async () => new Response('jpeg', { headers: { 'content-type': 'image/jpeg' } })));
    const picture = await app.inject({ method: 'GET', url: path(clips[0]!.imageUrl) });
    expect(picture.statusCode).toBe(200);
    expect(picture.headers['content-type']).toBe('image/jpeg');
    expect(picture.body).toBe('jpeg');
    // The signature of one clip does not open another, and an unsubscribe signature opens no picture.
    const s = (url: string) => url.split('?s=')[1]!;
    const other = path(clips[1]!.imageUrl).split('?')[0]!;
    expect((await app.inject({ method: 'GET', url: `${other}?s=${s(clips[0]!.imageUrl)}` })).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: `/api/v1/email/clip/${userId}?s=${s(unsubscribeUrl(userId)!)}` })).statusCode).toBe(404);
  });

  it('makes no links without a signing key', () => {
    vi.stubEnv('ENCRYPTION_MASTER_KEY', '');
    expect(unsubscribeUrl(userId)).toBeNull();
  });

  it('escapes clip titles, and tells mail apps how to unsubscribe only when there is a link', async () => {
    const clips = [{ title: '<img src=x> & co', durationSec: 65, imageUrl: 'https://i.test/a?b=1&c=2', url: 'https://app.test/c' }];
    const email = renderBrandedEmail('ACTIVITY', { headline: 'Ready', message: 'Done.', actionUrl: 'https://app.test', clips });
    expect(email.html).not.toContain('<img src=x>');
    expect(email.html).toContain('&lt;img src=x&gt; &amp; co');
    expect(email.html).toContain('1:05');
    expect(email.text).toContain('<img src=x> & co (1:05): https://app.test/c');

    vi.stubEnv('RESEND_API_KEY', 'test');
    const sent: Array<Record<string, unknown>> = [];
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => { sent.push(JSON.parse(String(init.body))); return new Response('{"id":"1"}'); }));
    const base = { to: 'a@links.test', kind: 'ACTIVITY' as const, headline: 'Tip', footnote: 'Why.' };
    await sendTransactionalEmail({ ...base, unsubscribeUrl: 'https://app.test/u?s=1' });
    await sendTransactionalEmail(base);
    expect(sent[0]!['headers']).toEqual({ 'List-Unsubscribe': '<https://app.test/u?s=1>', 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' });
    expect(sent[1]).not.toHaveProperty('headers');
  });

  it('leaves quiet rows out of the weekly numbers', () => {
    expect(digestStats({ made: 2, approved: 0, posted: 0, waiting: 0, clipsUsed: 2, clipLimit: 10 }))
      .toEqual([{ label: 'Clips made', value: '2' }, { label: 'Clips used this month', value: '2 of 10' }]);
  });
});
