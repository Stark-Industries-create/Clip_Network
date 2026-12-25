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
import { createPresignedS3Url, getS3StorageConfig } from '../integrations/storage.js';

const DB_PATH = join(process.cwd(), 'data', 'test-clip-list.db');
const DB_URL = `file:${DB_PATH.replace(/\\/g, '/')}`;
const DAY = 86_400_000;
const SCHEDULED_AT = new Date('2031-01-02T18:00:00.000Z');

type ListClip = Record<string, unknown> & { id: string; title: string };

describe('Clip list views, filters and summary', () => {
  let prisma: PrismaClient;
  let app: ReturnType<typeof buildServer>;
  let owner: Record<string, string>;
  let workspaceId: string;
  let creatorId: string;
  let videoId: string;
  let accountId: string;
  const ids: Record<string, string> = {};

  async function register(name: string, email: string) {
    const res = await app.inject({ method: 'POST', url: '/api/v1/auth/register', payload: {
      name, email, password: 'Password123', workspaceName: `${name} home`, termsAccepted: true,
    } });
    expect(res.statusCode, res.body).toBe(201);
    return res.json().data as { token: string; user: { id: string }; workspace: { id: string } };
  }

  /** A clip made directly, for states the routes take minutes to reach. */
  async function clip(key: string, data: Record<string, unknown>) {
    const job = await prisma.clipJob.create({ data: {
      workspaceId, creatorId, sourceUrl: 'https://www.twitch.tv/videos/9', title: key, startSec: 0, endSec: 30, durationSec: 30,
      transcript: `words of ${key}`, executionStatus: 'COMPLETED', approvalStatus: 'AWAITING_APPROVAL', compliancePassed: true,
      complianceScore: 90, complianceReportJson: '{"reasons":[]}', layout: 'CENTER_CROP_9_16', captionStyle: 'CLEAN_MINIMAL',
      assScript: '[Script Info]\n'.repeat(200), executionLogsJson: JSON.stringify(Array.from({ length: 40 }, (_, i) => `log line ${i}`)),
      ...data,
    } });
    ids[key] = job.id;
    return job;
  }

  async function post(clipKey: string, status: string, publishedAt: Date | null, extra: Record<string, unknown> = {}) {
    await prisma.publishPost.create({ data: {
      workspaceId, clipJobId: ids[clipKey]!, socialAccountId: accountId, idempotencyKey: `p-${clipKey}-${status}-${Math.random()}`,
      platform: 'YOUTUBE_SHORTS', captionText: 'caption', status, publishedAt, ...extra,
    } });
  }

  const list = async (query = '') => {
    const res = await app.inject({ method: 'GET', url: `/api/v1/clips${query}`, headers: owner });
    expect(res.statusCode, res.body).toBe(200);
    return { body: res.body, data: res.json().data as ListClip[] };
  };
  const titles = (rows: ListClip[]) => rows.map((row) => row.title).sort();

  beforeAll(async () => {
    vi.stubEnv('ENCRYPTION_MASTER_KEY', 'a'.repeat(64));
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

    const reg = await register('Owner', 'owner@cliplist.test');
    owner = { authorization: `Bearer ${reg.token}` };
    workspaceId = reg.workspace.id;
    const creator = await app.inject({ method: 'POST', url: '/api/v1/creators', headers: owner, payload: {
      handle: 'listy', displayName: 'Listy', platform: 'TWITCH', channelUrl: 'https://www.twitch.tv/listy',
    } });
    creatorId = creator.json().data.id;
    const account = await app.inject({ method: 'POST', url: '/api/v1/social-accounts', headers: owner, payload: {
      platform: 'YOUTUBE_SHORTS', accountName: 'Listy Shorts', accountHandle: '@listy',
    } });
    expect(account.statusCode, account.body).toBe(201);
    accountId = account.json().data.id;
    await prisma.socialAccount.update({ where: { id: accountId }, data: { encryptedToken: 'secret-token-value' } });

    const video = await prisma.channelVideo.create({ data: {
      workspaceId, creatorId, externalVideoId: 'v1', title: 'Stream one', videoUrl: 'https://www.twitch.tv/videos/1', detectionStatus: 'CLIPPED',
    } });
    videoId = video.id;
    // Recordings: one being analysed and one found and waiting count as work; a failed find and a finished one do not.
    await prisma.channelVideo.createMany({ data: [
      { workspaceId, creatorId, externalVideoId: 'v2', title: 'Analysing', videoUrl: 'https://www.twitch.tv/videos/2', detectionStatus: 'PROCESSING' },
      { workspaceId, creatorId, externalVideoId: 'v3', title: 'Found', videoUrl: 'https://www.twitch.tv/videos/3', detectionStatus: 'DETECTED' },
      { workspaceId, creatorId, externalVideoId: 'v4', title: 'Failed find', videoUrl: 'https://www.twitch.tv/videos/4', detectionStatus: 'DETECTED', automationError: 'no access' },
    ] });

    const now = Date.now();
    await clip('waiting', { sourceVideoId: videoId, priority: 80, createdAt: new Date(now - 5 * DAY) });
    await clip('needsReview', { approvalStatus: 'NEEDS_REVIEW', priority: 60, createdAt: new Date(now - 4 * DAY) });
    await clip('archivedWaiting', { archivedAt: new Date(), priority: 90, createdAt: new Date(now - 3 * DAY) });
    await clip('rendering', { executionStatus: 'RUNNING', createdAt: new Date(now - 2 * DAY) });
    await clip('queued', { executionStatus: 'QUEUED', sourceVideoId: videoId, createdAt: new Date(now - 1 * DAY) });
    await clip('approved', { approvalStatus: 'APPROVED', approvedAt: new Date(now - 2 * DAY), sourceVideoId: videoId, createdAt: new Date(now - 6 * DAY) });
    await clip('approvedOld', { approvalStatus: 'APPROVED', approvedAt: new Date(now - 200 * DAY), createdAt: new Date(now - 210 * DAY) });
    await clip('rejected', { approvalStatus: 'REJECTED', createdAt: new Date(now - 7 * DAY) });
    await prisma.highlight.create({ data: {
      workspaceId, channelVideoId: videoId, startSec: 0, endSec: 30, clipId: ids['waiting']!, totalScore: 82, category: 'FUNNY',
      scoresJson: '{"hook":90}', reason: 'Big laugh', reasonsJson: '{"hook":"opens on the joke"}', rankedBy: 'LLM',
    } });
    await post('approved', 'PUBLISHED_LIVE', new Date(now - 1 * DAY));
    await post('approved', 'FAILED', null, { errorMessage: 'Token expired' });
    await post('needsReview', 'SCHEDULED', null, { scheduledFor: SCHEDULED_AT });
    await post('approvedOld', 'PUBLISHED', new Date(now - 199 * DAY));
    await post('approvedOld', 'SUBMITTED', new Date(now - 3 * DAY));
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    vi.useRealTimers();
    await app?.close();
    await prisma?.$disconnect();
    rmSync(DB_PATH, { force: true });
  });

  it('answers with no query exactly as before: every clip, full rows, review order', async () => {
    const { data } = await list();
    expect(data).toHaveLength(8);
    // Highest value first, then newest among the clips without one.
    expect(data.slice(0, 3).map((c) => c.title)).toEqual(['archivedWaiting', 'waiting', 'needsReview']);
    const waiting = data.find((c) => c.title === 'waiting')!;
    for (const field of ['assScript', 'sourceUrl', 'layout', 'captionStyle', 'sfxCuesJson', 'executionLogsJson', 'executionLogs',
      'complianceReport', 'sfxCues', 'thumbnailKey', 'priority', 'creator', 'sourceVideo', 'publishPosts', 'highlight', 'thumbnailUrl']) {
      expect(waiting, field).toHaveProperty(field);
    }
    expect((waiting['creator'] as Record<string, unknown>)['handle']).toBe('listy');
    expect(waiting['highlight']).toEqual({
      totalScore: 82, category: 'FUNNY', rankedBy: 'LLM', reason: 'Big laugh', scores: { hook: 90 }, reasons: { hook: 'opens on the joke' },
    });
    const approved = data.find((c) => c.title === 'approved')!;
    const posts = approved['publishPosts'] as Array<Record<string, unknown>>;
    expect(posts[0]).toHaveProperty('socialAccount');
    expect(JSON.stringify(posts)).not.toContain('secret-token-value');
  });

  it('view=list sends only the list fields, with no tokens, accounts or render scripts', async () => {
    const full = await list();
    const light = await list('?view=list');
    expect(light.data).toHaveLength(8);
    expect(light.data.map((c) => c.id)).toEqual(full.data.map((c) => c.id));
    expect(light.body).not.toContain('encryptedToken');
    expect(light.body).not.toContain('socialAccount');
    expect(light.body).not.toContain('assScript');
    expect(light.body).not.toContain('log line');
    expect(light.body.length).toBeLessThan(full.body.length / 4);

    const waiting = light.data.find((c) => c.title === 'waiting')!;
    expect(Object.keys(waiting).sort()).toEqual([
      'approvalStatus', 'approvedAt', 'archivedAt', 'campaignStatus', 'compliancePassed', 'complianceScore', 'createdAt', 'creator',
      'creatorId', 'currentVersion', 'durationSec', 'endSec', 'errorMessage', 'executionStatus', 'highlight', 'id', 'outputFormat',
      'publishPosts', 'qualityIssue', 'rating', 'ratingReason', 'series', 'seriesPart', 'sourceVideo', 'sourceVideoId', 'startSec', 'thumbnailUrl', 'title',
      'transcript', 'updatedAt',
    ]);
    expect(waiting['creator']).toEqual({ id: creatorId, displayName: 'Listy', avatarUrl: null });
    expect(waiting['sourceVideo']).toEqual({ id: videoId, title: 'Stream one', videoUrl: 'https://www.twitch.tv/videos/1', thumbnailUrl: null });
    expect(waiting['highlight']).toEqual(full.data.find((c) => c.title === 'waiting')!['highlight']);
    const approved = light.data.find((c) => c.title === 'approved')!;
    // scheduledFor and errorMessage are there for the Clips library's Scheduled and Post failed marks.
    const postKeys = ['errorMessage', 'id', 'platform', 'publishedAt', 'scheduledFor', 'status'];
    const lightPosts = approved['publishPosts'] as Array<Record<string, unknown>>;
    expect(lightPosts.map((p) => Object.keys(p).sort())).toEqual([postKeys, postKeys]);
    expect(lightPosts.find((p) => p['status'] === 'FAILED')).toMatchObject({ errorMessage: 'Token expired', scheduledFor: null });
    const scheduled = light.data.find((c) => c.title === 'needsReview')!['publishPosts'] as Array<Record<string, unknown>>;
    expect(scheduled).toEqual([expect.objectContaining({ status: 'SCHEDULED', scheduledFor: SCHEDULED_AT.toISOString(), errorMessage: null })]);
  });

  /**
   * Contract for API-key callers: the list without view must not change when the light list grows. The key sets
   * below are the response as it was before scheduledFor and errorMessage joined the light list (plus the series
   * fields, added on purpose for both lists), and every value
   * is checked against the stored row, so a new select or include on the full list fails here first.
   */
  it('keeps the list without view exactly as it was', async () => {
    const { data } = await list();
    const approved = data.find((c) => c.title === 'approved')!;
    expect(Object.keys(approved).sort()).toEqual([
      'approvalStatus', 'approvedAt', 'archivedAt', 'assScript', 'automationSourceKey', 'campaignAutoPublish', 'campaignEvaluatedAt',
      'campaignStatus', 'captionStyle', 'completedAt', 'compliancePassed', 'complianceReport', 'complianceReportJson', 'complianceScore',
      'contentType', 'createdAt', 'creator', 'creatorId', 'cropJson', 'currentVersion', 'detectedLogosJson', 'durationMs', 'durationSec',
      'editReviewJson', 'editingStyleId', 'enableSfx', 'endSec', 'errorMessage', 'executionLogs', 'executionLogsJson', 'executionStatus',
      'framingMode', 'hdAt', 'highlight', 'id', 'layout', 'liveWindowIndex', 'logosCheckedAt', 'outputFormat', 'outputMp4Path', 'priority',
      'publishPosts', 'qualityIssue', 'quotaChargedAt', 'rating', 'ratingReason', 'renderAttempts', 'renderLeaseAt', 'retentionRiskJson', 'series', 'seriesId', 'seriesPart', 'seriesTeaser', 'sfxCues',
      'sfxCuesJson', 'shareToken', 'sourceChunkCount', 'sourceOffsetSec', 'sourceSectionUrl', 'sourceUrl', 'sourceVideo', 'sourceVideoId',
      'speakerTurnsJson', 'startSec', 'styleJson', 'thumbnailKey', 'thumbnailUrl', 'title', 'transcript', 'updatedAt', 'workspaceId',
    ]);
    const fullPosts = approved['publishPosts'] as Array<Record<string, unknown>>;
    expect(Object.keys(fullPosts[0]!).sort()).toEqual([
      'captionText', 'clipJobId', 'clipVersion', 'createdAt', 'directProvider', 'errorMessage', 'executionMode', 'externalPostId', 'id',
      'idempotencyKey', 'metricsCheckedAt', 'metricsError', 'metricsFailures', 'metricsStage', 'platform', 'publishAttempts', 'publishedAt',
      'scheduledFor', 'socialAccount', 'socialAccountId', 'status', 'updatedAt', 'workspaceId',
    ]);
    expect(Object.keys(fullPosts[0]!['socialAccount'] as object).sort()).toEqual([
      'accountHandle', 'accountName', 'autoPublishApproved', 'avatarUrl', 'createdAt', 'id', 'integrationMode', 'isDefault',
      'lastCheckedAt', 'lastPublishedAt', 'permissionsJson', 'platform', 'status', 'timezone', 'updatedAt', 'visibility', 'workspaceId',
    ]);

    // Every stored column comes back unchanged, dates as ISO text, as JSON serialisation always sent them.
    const rows = await prisma.clipJob.findMany({ where: { workspaceId }, include: { publishPosts: true, creator: true } });
    const asJson = (value: unknown) => JSON.parse(JSON.stringify(value)) as Record<string, unknown>;
    for (const row of rows) {
      const sent = data.find((c) => c.id === row.id)!;
      const { publishPosts, creator, ...columns } = asJson(row);
      for (const [key, value] of Object.entries(columns)) expect(sent[key], `${row.title}.${key}`).toEqual(value);
      expect(sent['creator']).toEqual(creator);
      const sentPosts = (sent['publishPosts'] as Array<Record<string, unknown>>).map(({ socialAccount: _account, ...post }) => post);
      expect(sentPosts.sort((a, b) => String(a['id']).localeCompare(String(b['id']))))
        .toEqual((publishPosts as Array<Record<string, unknown>>).sort((a, b) => String(a['id']).localeCompare(String(b['id']))));
    }
  });

  it('filters by review queue, status, render state, recording and archive', async () => {
    expect(titles((await list('?view=list&queue=review')).data)).toEqual(['needsReview', 'waiting']);
    expect(titles((await list('?view=full&queue=review')).data)).toEqual(['needsReview', 'waiting']);
    expect(titles((await list('?view=list&status=APPROVED')).data)).toEqual(['approved', 'approvedOld']);
    expect(titles((await list('?view=list&status=APPROVED,REJECTED')).data)).toEqual(['approved', 'approvedOld', 'rejected']);
    expect(titles((await list('?view=list&status=APPROVED&status=REJECTED')).data)).toEqual(['approved', 'approvedOld', 'rejected']);
    expect(titles((await list('?view=list&executionStatus=QUEUED,RUNNING')).data)).toEqual(['queued', 'rendering']);
    expect(titles((await list(`?view=list&sourceVideoId=${videoId}`)).data)).toEqual(['approved', 'queued', 'waiting']);
    expect(titles((await list('?view=list&archived=only')).data)).toEqual(['archivedWaiting']);
    expect((await list('?view=list&archived=exclude')).data).toHaveLength(7);
    expect((await list('?view=list&archived=include')).data).toHaveLength(8);
    expect(titles((await list('?view=list&status=AWAITING_APPROVAL&archived=exclude&executionStatus=COMPLETED')).data)).toEqual(['waiting']);
  });

  it('limits and orders the list', async () => {
    const recent = (await list('?view=list&order=recent')).data.map((c) => c.title);
    expect(recent).toEqual(['queued', 'rendering', 'archivedWaiting', 'needsReview', 'waiting', 'approved', 'rejected', 'approvedOld']);
    expect((await list('?view=list&order=recent&limit=3')).data.map((c) => c.title)).toEqual(['queued', 'rendering', 'archivedWaiting']);
    expect((await list('?view=list&limit=2')).data.map((c) => c.title)).toEqual(['archivedWaiting', 'waiting']);
    expect((await list('?view=full&limit=1')).data.map((c) => c.title)).toEqual(['archivedWaiting']);
  });

  it('searches every clip on the server, sends no transcript when asked, and counts before the limit', async () => {
    // Words of the title, the transcript, the creator and the pick reason; every word must match, in any case.
    expect(titles((await list('?view=list&q=WAITING')).data)).toEqual(['archivedWaiting', 'waiting']);
    expect(titles((await list('?view=list&q=of%20rendering')).data)).toEqual(['rendering']);
    expect(titles((await list('?view=list&q=listy%20needsreview')).data)).toEqual(['needsReview']);
    expect(titles((await list('?view=list&q=big%20laugh')).data)).toEqual(['waiting']);
    expect((await list('?view=list&q=nothing-like-this')).data).toEqual([]);
    // Filters and the search combine.
    expect(titles((await list('?view=list&q=waiting&archived=exclude')).data)).toEqual(['waiting']);

    const lean = await list('?view=list&transcript=none&limit=3&count=1');
    expect(lean.data).toHaveLength(3);
    expect(lean.data.every((row) => !('transcript' in row))).toBe(true);
    expect(JSON.parse(lean.body).meta).toEqual({ total: 8 });
    expect((await list('?view=list')).data.every((row) => typeof row.transcript === 'string')).toBe(true);

    // Where a searched word is said, when the title does not explain the match.
    const said = (await list('?view=list&q=words&transcript=none')).data;
    expect(said).toHaveLength(8);
    expect(said.every((row) => row.saidAtSec === 0 && !('transcript' in row))).toBe(true);
    expect((await list('?view=list&q=waiting')).data.every((row) => row.saidAtSec === null)).toBe(true);
  });

  it('refuses a present but invalid parameter and ignores unknown ones', async () => {
    for (const query of ['view=tiny', 'queue=all', 'status=MAYBE', 'status=APPROVED,MAYBE', 'executionStatus=DONE', 'archived=yes',
      'limit=0', 'limit=2001', 'limit=abc', 'limit=1.5', 'order=oldest', 'sourceVideoId=', 'q=', 'transcript=full', 'count=yes']) {
      const url = query.startsWith('view=') ? `/api/v1/clips?${query}` : `/api/v1/clips?view=list&${query}`;
      const res = await app.inject({ method: 'GET', url, headers: owner });
      expect(res.statusCode, query).toBe(400);
    }
    expect((await list('?_=123')).data).toHaveLength(8);
  });

  it('ignores every option without view, as the route always did for API-key callers', async () => {
    const plain = await list('');
    for (const query of ['?limit=1', '?status=APPROVED', '?queue=review', '?limit=500', '?status=approved', '?archived=exclude']) {
      const res = await app.inject({ method: 'GET', url: `/api/v1/clips${query}`, headers: owner });
      expect(res.statusCode, query).toBe(200);
      expect(res.json().data.map((c: { id: string }) => c.id), query).toEqual(plain.data.map((c: { id: string }) => c.id));
    }
  });

  it('summary gives the counts and times the Home page and milestones read', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/clips/summary', headers: owner });
    expect(res.statusCode, res.body).toBe(200);
    const summary = res.json().data;
    expect(summary).toMatchObject({
      total: 8, completed: 6, inProgress: 2, recordingsWorking: 2, awaitingReview: 2, approved: 2,
      // Posts, not clips, as postedCount counts them: one live, one published and one submitted (the failed one is not).
      posted: 3,
    });
    // Only approvals and posts of the last 90 days; the 200-day-old ones still count in the totals above.
    expect(summary.approvedAt).toHaveLength(1);
    expect(summary.publishedAt).toHaveLength(2);
    for (const iso of [...summary.approvedAt, ...summary.publishedAt]) expect(new Date(iso).toISOString()).toBe(iso);

    // Matches what the full list gives the browser's own counting (approvedCount and postedCount in momentum.ts).
    const { data } = await list();
    expect(data.filter((c) => c.approvalStatus === 'APPROVED')).toHaveLength(summary.approved);
    const POSTED = ['PUBLISHED_LIVE', 'PUBLISHED_SANDBOX', 'SUBMITTED', 'PUBLISHED'];
    const posted = data.flatMap((c) => (c['publishPosts'] as Array<{ status: string }>)).filter((p) => POSTED.includes(p.status));
    expect(posted).toHaveLength(summary.posted);
    expect(data.filter((c) => c.executionStatus === 'COMPLETED' && ['AWAITING_APPROVAL', 'NEEDS_REVIEW'].includes(c.approvalStatus as string)
      && !c['archivedAt'])).toHaveLength(summary.awaitingReview);
  });

  it('signs a thumbnail the same way on every load in the same half hour', async () => {
    await prisma.clipJob.update({ where: { id: ids['waiting']! }, data: { thumbnailKey: 'workspaces/w/clips/waiting.jpg' } });
    vi.stubEnv('S3_ENDPOINT', 'https://storage.example');
    vi.stubEnv('S3_BUCKET', 'media');
    vi.stubEnv('S3_ACCESS_KEY_ID', 'key');
    vi.stubEnv('S3_SECRET_ACCESS_KEY', 'secret');
    // Real dates near now, so the sign-in stays valid; only the clock inside one half hour moves.
    const windowMs = 30 * 60_000;
    const start = Math.floor(Date.now() / windowMs) * windowMs;
    const amzDate = (ms: number) => new Date(ms).toISOString().replace(/[:-]|\.\d{3}/g, '');
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const thumb = (rows: ListClip[]) => rows.find((c) => c.title === 'waiting')!['thumbnailUrl'] as string;
      vi.setSystemTime(start + 60_000);
      const first = thumb((await list('?view=list')).data);
      vi.setSystemTime(start + windowMs - 60_000);
      const second = thumb((await list('?view=list')).data);
      const full = thumb((await list()).data);
      expect(first).toMatch(/^https:\/\/storage\.example\/media\/workspaces\/w\/clips\/waiting\.jpg\?/);
      expect(second).toBe(first);
      expect(full).toBe(first);
      expect(first).toContain(`X-Amz-Date=${amzDate(start)}`);
      expect(first).toContain('X-Amz-Expires=3600');
      // The next half hour signs afresh.
      vi.setSystemTime(start + windowMs);
      expect(thumb((await list('?view=list')).data)).toContain(`X-Amz-Date=${amzDate(start + windowMs)}`);
    } finally {
      vi.useRealTimers();
      vi.unstubAllEnvs();
      vi.stubEnv('ENCRYPTION_MASTER_KEY', 'a'.repeat(64));
    }
  });
  it('media-url signs the same link as before, and a saving link only with download=1', async () => {
    await prisma.clipJob.update({ where: { id: ids['approved']! }, data: { outputMp4Path: 'workspaces/w/clips/approved.mp4', title: 'Big win: round 2!' } });
    vi.stubEnv('S3_ENDPOINT', 'https://storage.example');
    vi.stubEnv('S3_BUCKET', 'media');
    vi.stubEnv('S3_ACCESS_KEY_ID', 'key');
    vi.stubEnv('S3_SECRET_ACCESS_KEY', 'secret');
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date());
    try {
      const mediaUrl = async (query: string) => {
        const res = await app.inject({ method: 'GET', url: `/api/v1/clips/${ids['approved']}/media-url${query}`, headers: owner });
        expect(res.statusCode, res.body).toBe(200);
        return res;
      };
      // Without the param the link is exactly the plain presigned GET the route always sent, plus the file's quality.
      const plain = await mediaUrl('');
      const expected = createPresignedS3Url({ config: getS3StorageConfig(true)!, method: 'GET', objectKey: 'workspaces/w/clips/approved.mp4', expiresSec: 900 });
      expect(plain.body).toBe(JSON.stringify({
        success: true, data: { storageMode: 'S3_LIVE', objectKey: 'workspaces/w/clips/approved.mp4', signedUrl: expected, expiresSec: 900, quality: 'HD' },
      }));
      expect(plain.body).not.toContain('response-content-disposition');
      for (const query of ['?download=0', '?download=true', '?download=']) expect((await mediaUrl(query)).body, query).toBe(plain.body);

      const saving = (await mediaUrl('?download=1')).json().data as { signedUrl: string; objectKey: string; storageMode: string; expiresSec: number };
      expect(saving).toMatchObject({ storageMode: 'S3_LIVE', objectKey: 'workspaces/w/clips/approved.mp4', expiresSec: 900 });
      const disposition = new URL(saving.signedUrl).searchParams.get('response-content-disposition');
      expect(disposition).toBe('attachment; filename="Big win round 2.mp4"');

      // Same workspace scope as before: another workspace gets a 404, not a link.
      const other = await register('Other', 'other@cliplist.test');
      const res = await app.inject({ method: 'GET', url: `/api/v1/clips/${ids['approved']}/media-url?download=1`, headers: { authorization: `Bearer ${other.token}` } });
      expect(res.statusCode).toBe(404);
    } finally {
      vi.useRealTimers();
      vi.unstubAllEnvs();
      vi.stubEnv('ENCRYPTION_MASTER_KEY', 'a'.repeat(64));
    }
  });
});
