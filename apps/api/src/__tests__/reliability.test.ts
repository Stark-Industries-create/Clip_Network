import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { prismaClientFor } from '../db.js';
import type { S3StorageConfig } from '../integrations/storage.js';
import { getUtcBillingMonthStart, PAST_DUE_GRACE_MS, rechargeClipQuota, refundClipQuota, reserveClipQuota, withEffectiveLimits } from '../billing-period.js';
import { PUBLISHING_STALE_MS, releaseStalePublishing } from '../engines/distribution/publish-clip.js';
import { failExhaustedRenders, MAX_RENDER_ATTEMPTS, RENDER_LEASE_MS, renderStoredClip } from '../engines/editing/render-clip.js';
import { expireStaleLinkImports, LINK_IMPORT_STALE_MS, LINK_IMPORTING } from '../engines/editing/replays.js';
import { readyClips } from '../engines/editing/source-automation.js';
import { workspacesWithWork } from '../services/worker-pool.js';
import { encodeDirectCredential, readDirectCredential } from '../integrations/direct-social.js';
import { claimDueMetricPost, dueMetricPosts, MAX_METRICS_FAILURES, refreshPostMetrics } from '../engines/distribution/post-metrics.js';
import { autoApproveClips, logSafeError } from '../engines/distribution/pipeline.js';
import { refreshAccount } from '../engines/distribution/publish-clip.js';
import { startWorkerPool, sweepStaleTempDirs } from '../services/worker-pool.js';

const DB_PATH = join(process.cwd(), 'data', 'test-reliability.db');
const DB_URL = `file:${DB_PATH.replace(/\\/g, '/')}`;
const storage: S3StorageConfig = { endpoint: 'https://storage.example', bucket: 'media', accessKeyId: 'k', secretAccessKey: 's', region: 'us-east-1' };

describe('Publishing recovery, render attempts and clip quota refunds', () => {
  let prisma: PrismaClient;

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
  });

  afterEach(() => vi.restoreAllMocks());

  afterAll(async () => {
    await prisma?.$disconnect();
    rmSync(DB_PATH, { force: true });
  });

  const clipFields = { layout: 'CENTER_CROP_9_16', captionStyle: 'CLEAN_MINIMAL', assScript: '', compliancePassed: true,
    complianceScore: 90, complianceReportJson: '{}', sourceUrl: 'https://www.twitch.tv/videos/1', title: 't',
    startSec: 0, endSec: 20, durationSec: 20, transcript: 'x',
    // Already checked by the campaign engine and allowed to post without a person.
    campaignEvaluatedAt: new Date(), campaignAutoPublish: true };

  async function workspace(clipsUsedThisPeriod = 0, monthlyClipLimit = 10) {
    const name = `ws${Date.now()}${Math.random().toString(36).slice(2)}`;
    const ws = await prisma.workspace.create({
      data: { name, slug: name, clipsUsedThisPeriod, monthlyClipLimit, periodResetAt: getUtcBillingMonthStart() },
    });
    const creator = await prisma.creatorAccount.create({
      data: { workspaceId: ws.id, handle: name, displayName: name, platform: 'TWITCH', channelUrl: `https://www.twitch.tv/${name}`, autoMonitorEnabled: true },
    });
    return { ws, creator };
  }

  it('ends stale PUBLISHING claims as FAILED for review and leaves fresh ones running', async () => {
    const { ws, creator } = await workspace(1);
    const clip = await prisma.clipJob.create({ data: { workspaceId: ws.id, creatorId: creator.id, executionStatus: 'COMPLETED', ...clipFields } });
    const account = await prisma.socialAccount.create({
      data: { workspaceId: ws.id, platform: 'YOUTUBE_SHORTS', accountHandle: '@dest', accountName: 'Dest' },
    });
    const post = (key: string, updatedAt: Date) => prisma.publishPost.create({
      data: { workspaceId: ws.id, clipJobId: clip.id, socialAccountId: account.id, platform: 'YOUTUBE_SHORTS',
        idempotencyKey: key, captionText: 'c', status: 'PUBLISHING', updatedAt },
    });
    const stale = await post(`stale-${ws.id}`, new Date(Date.now() - PUBLISHING_STALE_MS - 60_000));
    const fresh = await post(`fresh-${ws.id}`, new Date());

    expect(await releaseStalePublishing(prisma, ws.id)).toBe(1);
    const [staleAfter, freshAfter] = await Promise.all([
      prisma.publishPost.findUniqueOrThrow({ where: { id: stale.id } }),
      prisma.publishPost.findUniqueOrThrow({ where: { id: fresh.id } }),
    ]);
    expect(staleAfter.status).toBe('FAILED');
    expect(staleAfter.errorMessage).toMatch(/Check the account before retrying/);
    expect(freshAfter.status).toBe('PUBLISHING');
  });

  it('still renders clips already chosen after their channel is paused', async () => {
    const { ws, creator } = await workspace(2);
    const queued = await prisma.clipJob.create({ data: {
      workspaceId: ws.id, creatorId: creator.id, automationSourceKey: 'k', executionStatus: 'QUEUED', quotaChargedAt: new Date(), ...clipFields,
    } });
    await prisma.creatorAccount.update({ where: { id: creator.id }, data: { autoMonitorEnabled: false } });
    expect((await readyClips(prisma, ws.id, 10)).map(clip => clip.id)).toEqual([queued.id]);
    expect((await workspacesWithWork(prisma, new Set(['render']))).map(w => w.id)).toContain(ws.id);
  });

  it('gives up a render after the attempt cap, refunding the clip, and never reclaims it', async () => {
    const { ws, creator } = await workspace(2);
    const expired = new Date(Date.now() - RENDER_LEASE_MS - 60_000);
    const common = { workspaceId: ws.id, creatorId: creator.id, automationSourceKey: 'k', executionStatus: 'RUNNING',
      renderLeaseAt: expired, quotaChargedAt: new Date(), ...clipFields };
    const exhausted = await prisma.clipJob.create({ data: { ...common, renderAttempts: MAX_RENDER_ATTEMPTS } });
    const retryable = await prisma.clipJob.create({ data: { ...common, renderAttempts: 1 } });

    expect((await readyClips(prisma, ws.id, 10)).map(clip => clip.id)).toEqual([retryable.id]);
    expect(await failExhaustedRenders(prisma, ws.id)).toBe(1);
    const after = await prisma.clipJob.findUniqueOrThrow({ where: { id: exhausted.id } });
    expect(after).toMatchObject({ executionStatus: 'FAILED', quotaChargedAt: null });
    expect((await prisma.workspace.findUniqueOrThrow({ where: { id: ws.id } })).clipsUsedThisPeriod).toBe(1);
    // Already failed: a second pass changes nothing.
    expect(await failExhaustedRenders(prisma, ws.id)).toBe(0);
  });

  it('ends link imports a restart orphaned, and leaves recent and finished ones alone', async () => {
    const { ws, creator } = await workspace();
    const old = new Date(Date.now() - LINK_IMPORT_STALE_MS - 60_000);
    const make = (externalVideoId: string, data: Record<string, unknown>) => prisma.channelVideo.create({ data: {
      workspaceId: ws.id, creatorId: creator.id, externalVideoId, title: externalVideoId, videoUrl: `upload:${externalVideoId}`,
      detectionSource: 'UPLOAD', detectionStatus: 'SKIPPED', automationError: LINK_IMPORTING, ...data,
    } });
    const orphaned = await make(`orphan-${ws.id}`, { detectedAt: old });
    const running = await make(`running-${ws.id}`, { detectedAt: new Date() });
    const failed = await make(`failed-${ws.id}`, { detectedAt: old, automationError: 'That link is not a video.' });

    expect(await expireStaleLinkImports(prisma)).toBe(1);
    const [a, b, c] = await Promise.all([orphaned, running, failed].map(({ id }) => prisma.channelVideo.findUniqueOrThrow({ where: { id } })));
    expect(a!.automationError).toBe('The import stopped before it finished. Try the link again.');
    expect(b!.automationError).toBe(LINK_IMPORTING);
    expect(c!.automationError).toBe('That link is not a video.');
  });

  it('holds a paid workspace that lapsed to Free clip limits when reserving clips', async () => {
    const lapsed = async (failedAgoMs: number) => {
      const { ws } = await workspace(10, 500);
      await prisma.workspace.update({ where: { id: ws.id }, data: { planTier: 'PRO', subscriptionStatus: 'PAST_DUE' } });
      await prisma.subscriptionInvoice.create({ data: { workspaceId: ws.id, externalEventId: `evt-${ws.id}`, planTier: 'PRO',
        amountCents: 4900, status: 'FAILED', createdAt: new Date(Date.now() - failedAgoMs) } });
      return ws;
    };
    // Past due beyond the grace period: 10 used of Free's 10, so no more, though the stored limit says 500.
    const overdue = await lapsed(PAST_DUE_GRACE_MS + 60_000);
    expect(await prisma.$transaction((tx) => reserveClipQuota(tx, overdue.id))).toBe(false);
    // Members see the limits that apply, with the stored plan kept for the billing page.
    const shown = await withEffectiveLimits(prisma, await prisma.workspace.findUniqueOrThrow({ where: { id: overdue.id } }));
    expect(shown).toMatchObject({ planTier: 'PRO', monthlyClipLimit: 10, limitsPlanTier: 'FREE', limitsRestricted: true });
    // Still inside the grace period: the paid limit applies.
    const grace = await lapsed(60_000);
    expect(await prisma.$transaction((tx) => reserveClipQuota(tx, grace.id))).toBe(true);
    expect(await withEffectiveLimits(prisma, await prisma.workspace.findUniqueOrThrow({ where: { id: grace.id } })))
      .toMatchObject({ monthlyClipLimit: 500, limitsPlanTier: 'PRO', limitsRestricted: false });
    // Cancelled is held to Free at once; active keeps its stored limit.
    const { ws: cancelled } = await workspace(10, 500);
    await prisma.workspace.update({ where: { id: cancelled.id }, data: { planTier: 'PRO', subscriptionStatus: 'CANCELLED' } });
    expect(await prisma.$transaction((tx) => reserveClipQuota(tx, cancelled.id))).toBe(false);
    const { ws: active } = await workspace(10, 500);
    expect(await prisma.$transaction((tx) => reserveClipQuota(tx, active.id))).toBe(true);
    expect((await prisma.workspace.findUniqueOrThrow({ where: { id: active.id } })).clipsUsedThisPeriod).toBe(11);
  });

  it('keys the render lease on its own column, so other edits to a clip neither void nor renew it', async () => {
    const { ws, creator } = await workspace(2);
    const expired = new Date(Date.now() - RENDER_LEASE_MS - 60_000);
    const common = { workspaceId: ws.id, creatorId: creator.id, automationSourceKey: 'k', executionStatus: 'RUNNING',
      quotaChargedAt: new Date(), renderAttempts: 1, ...clipFields };
    const stalled = await prisma.clipJob.create({ data: { ...common, renderLeaseAt: expired } });
    const rendering = await prisma.clipJob.create({ data: { ...common, renderLeaseAt: new Date() } });
    // A title edit mid-render bumps updatedAt on both.
    await prisma.clipJob.updateMany({ where: { id: { in: [stalled.id, rendering.id] } }, data: { title: 'Renamed' } });
    await prisma.$executeRawUnsafe('UPDATE "ClipJob" SET "updatedAt" = ? WHERE "id" = ?', expired.getTime(), rendering.id);
    // The stalled render is reclaimed although it was just written; the live one is not, although its updatedAt is old.
    expect((await readyClips(prisma, ws.id, 10)).map((clip) => clip.id)).toEqual([stalled.id]);
  });

  it('ends an abandoned manual-clip render on its first attempt, refunding it, since no worker reclaims it', async () => {
    const { ws, creator } = await workspace(2);
    const expired = new Date(Date.now() - RENDER_LEASE_MS - 60_000);
    const common = { workspaceId: ws.id, creatorId: creator.id, automationSourceKey: null, executionStatus: 'RUNNING',
      quotaChargedAt: new Date(), renderAttempts: 1, ...clipFields };
    const abandoned = await prisma.clipJob.create({ data: { ...common, renderLeaseAt: expired } });
    const live = await prisma.clipJob.create({ data: { ...common, renderLeaseAt: new Date() } });

    expect(await failExhaustedRenders(prisma, ws.id)).toBe(1);
    const [after, liveAfter] = await Promise.all([
      prisma.clipJob.findUniqueOrThrow({ where: { id: abandoned.id } }),
      prisma.clipJob.findUniqueOrThrow({ where: { id: live.id } }),
    ]);
    expect(after).toMatchObject({ executionStatus: 'FAILED', quotaChargedAt: null, errorMessage: 'Rendering stopped responding. Retry the clip.' });
    expect(liveAfter.executionStatus).toBe('RUNNING');
    expect((await prisma.workspace.findUniqueOrThrow({ where: { id: ws.id } })).clipsUsedThisPeriod).toBe(1);
  });

  it('refunds a failed render once, and only for a charge from this billing period', async () => {
    const { ws, creator } = await workspace(2);
    const current = await prisma.clipJob.create({
      data: { workspaceId: ws.id, creatorId: creator.id, executionStatus: 'FAILED', quotaChargedAt: new Date(), ...clipFields },
    });
    const lastMonth = await prisma.clipJob.create({
      data: { workspaceId: ws.id, creatorId: creator.id, executionStatus: 'FAILED',
        quotaChargedAt: new Date(getUtcBillingMonthStart().getTime() - 86_400_000), ...clipFields },
    });
    expect(await prisma.$transaction(tx => refundClipQuota(tx, current))).toBe(true);
    expect(await prisma.$transaction(tx => refundClipQuota(tx, current))).toBe(false);
    expect(await prisma.$transaction(tx => refundClipQuota(tx, lastMonth))).toBe(false);
    expect((await prisma.workspace.findUniqueOrThrow({ where: { id: ws.id } })).clipsUsedThisPeriod).toBe(1);
  });

  it('charges a refunded clip again on retry, and refuses when the monthly limit is used up', async () => {
    const { ws, creator } = await workspace(9, 10);
    const clip = await prisma.clipJob.create({
      data: { workspaceId: ws.id, creatorId: creator.id, executionStatus: 'FAILED', quotaChargedAt: null, ...clipFields },
    });
    expect(await prisma.$transaction(tx => rechargeClipQuota(tx, clip))).toBe(true);
    // Still charged: no double charge.
    expect(await prisma.$transaction(tx => rechargeClipQuota(tx, clip))).toBe(true);
    expect((await prisma.workspace.findUniqueOrThrow({ where: { id: ws.id } })).clipsUsedThisPeriod).toBe(10);

    const other = await prisma.clipJob.create({
      data: { workspaceId: ws.id, creatorId: creator.id, executionStatus: 'FAILED', quotaChargedAt: null, ...clipFields },
    });
    expect(await prisma.$transaction(tx => rechargeClipQuota(tx, other))).toBe(false);
    expect((await prisma.clipJob.findUniqueOrThrow({ where: { id: other.id } })).quotaChargedAt).toBeNull();
  });

  it('refunds the monthly clip when a render fails for good', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 404 }));
    const { ws, creator } = await workspace(1);
    const clip = await prisma.clipJob.create({
      data: { workspaceId: ws.id, creatorId: creator.id, executionStatus: 'QUEUED', quotaChargedAt: new Date(), ...clipFields },
    });
    const rendered = await renderStoredClip(prisma, clip, storage);
    expect(rendered).toMatchObject({ executionStatus: 'FAILED', quotaChargedAt: null, renderAttempts: 1 });
    expect((await prisma.workspace.findUniqueOrThrow({ where: { id: ws.id } })).clipsUsedThisPeriod).toBe(0);
  });

  it('retries a failed automatic clip with wide framing and keeps why the first attempt failed', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 404 }));
    const { ws, creator } = await workspace(1);
    const clip = await prisma.clipJob.create({
      data: { workspaceId: ws.id, creatorId: creator.id, executionStatus: 'QUEUED', quotaChargedAt: new Date(), automationSourceKey: 'test:wide-retry', ...clipFields },
    });
    const rendered = await renderStoredClip(prisma, clip, storage);
    expect(rendered).toMatchObject({ executionStatus: 'QUEUED', framingMode: 'WIDE' });
    const logs = JSON.parse(rendered!.executionLogsJson) as string[];
    expect(logs.at(-1)).toMatch(/^First attempt failed: .+ \(.+\)$/);
    expect(logs.at(-1)).not.toMatch(/[\\/]tmp[\\/]|AppData/);
  });

  it('waits and tries again when a section download fails, and gives up only after the last try', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 404 }));
    // No such program: every download fails at once, without reaching the internet.
    vi.stubEnv('YOUTUBE_SOURCE_PYTHON', 'clip-network-no-such-python');
    const { ws, creator } = await workspace(1);
    let clip = await prisma.clipJob.create({
      data: { workspaceId: ws.id, creatorId: creator.id, executionStatus: 'QUEUED', quotaChargedAt: new Date(), automationSourceKey: 'test:download-retry',
        sourceSectionUrl: 'https://www.twitch.tv/videos/1', ...clipFields },
    });
    for (let attempt = 1; attempt < MAX_RENDER_ATTEMPTS; attempt++) {
      const waiting = (await renderStoredClip(prisma, clip, storage))!;
      // Still the creator's layout, still charged, and not picked up again before its wait is over.
      expect(waiting).toMatchObject({ executionStatus: 'RUNNING', framingMode: 'AUTO', renderAttempts: attempt, errorMessage: null });
      expect(waiting.quotaChargedAt).not.toBeNull();
      expect((JSON.parse(waiting.executionLogsJson) as string[]).at(-1)).toContain(`Attempt ${attempt} failed: Could not download this section`);
      expect(await readyClips(prisma, ws.id)).toEqual([]);
      const due = new Date(Date.now() + 17 * 60_000);
      [clip] = await readyClips(prisma, ws.id, 4, due) as [typeof clip];
      expect(clip.id).toBe(waiting.id);
      clip = await prisma.clipJob.update({ where: { id: clip.id }, data: { renderLeaseAt: new Date(Date.now() - RENDER_LEASE_MS - 1000) } });
    }
    const failed = (await renderStoredClip(prisma, clip, storage))!;
    expect(failed).toMatchObject({ executionStatus: 'FAILED', quotaChargedAt: null, renderAttempts: MAX_RENDER_ATTEMPTS });
    expect((JSON.parse(failed.executionLogsJson) as string[]).at(-1)).toMatch(/^Rendering failed: Could not download this section/);
    vi.unstubAllEnvs();
  });

  async function destination(wsId: string) {
    return prisma.socialAccount.create({ data: { workspaceId: wsId, platform: 'YOUTUBE_SHORTS', accountHandle: '@d', accountName: 'D' } });
  }

  it('lets only one worker claim a due metrics snapshot, and stops retrying a post that keeps failing', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { ws, creator } = await workspace();
    const clip = await prisma.clipJob.create({ data: { workspaceId: ws.id, creatorId: creator.id, ...clipFields } });
    const account = await destination(ws.id);
    const post = await prisma.publishPost.create({ data: {
      workspaceId: ws.id, clipJobId: clip.id, socialAccountId: account.id, platform: 'YOUTUBE_SHORTS', idempotencyKey: `m-${ws.id}`,
      captionText: 'c', status: 'PUBLISHED_LIVE', directProvider: 'youtube', externalPostId: 'vid', publishedAt: new Date(Date.now() - 25 * 3600_000),
    } });
    const [a, b] = await Promise.all([claimDueMetricPost(prisma, post.id), claimDueMetricPost(prisma, post.id)]);
    expect([a, b].filter(Boolean)).toHaveLength(1);

    // No credential: every attempt fails. After the cap the schedule leaves it alone.
    for (let attempt = 1; attempt <= MAX_METRICS_FAILURES; attempt++) {
      await prisma.publishPost.update({ where: { id: post.id }, data: { metricsCheckedAt: null } });
      expect(await dueMetricPosts(prisma, ws.id)).toEqual([{ id: post.id }]);
      expect(await refreshPostMetrics(prisma, post.id, true)).toBe('NEEDS_RECONNECT');
    }
    await prisma.publishPost.update({ where: { id: post.id }, data: { metricsCheckedAt: null } });
    expect(await dueMetricPosts(prisma, ws.id)).toEqual([]);
    const after = await prisma.publishPost.findUniqueOrThrow({ where: { id: post.id } });
    expect(after.metricsFailures).toBe(MAX_METRICS_FAILURES);
    expect(after.metricsError).toMatch(/We stopped checking automatically/);
  });

  it('measures autopilot review windows from when the render completed, not the last edit', async () => {
    const { ws, creator } = await workspace();
    await prisma.workspace.update({ where: { id: ws.id }, data: { autoApproveAfterHours: 2, planTier: 'STARTER' } });
    const ready = { workspaceId: ws.id, creatorId: creator.id, executionStatus: 'COMPLETED', outputMp4Path: 'clip.mp4', ...clipFields };
    const doneLongAgo = await prisma.clipJob.create({ data: { ...ready, completedAt: new Date(Date.now() - 3 * 3_600_000) } });
    const justDone = await prisma.clipJob.create({ data: { ...ready, completedAt: new Date() } });
    // An old updatedAt must not approve a clip that only just finished rendering.
    await prisma.$executeRawUnsafe('UPDATE "ClipJob" SET "updatedAt" = ? WHERE "id" = ?', Date.now() - 5 * 3_600_000, justDone.id);
    expect(await autoApproveClips(prisma, ws.id)).toEqual([doneLongAgo.id]);
  });

  it('uses the credential another worker saved when a token refresh loses the race', async () => {
    const { ws } = await workspace();
    const account = await destination(ws.id);
    const expiring = { provider: 'instagram' as const, id: 'ig', accessToken: 'old', expiresAt: Date.now() + 60_000 };
    const staleToken = encodeDirectCredential(expiring);
    const saved = encodeDirectCredential({ ...expiring, accessToken: 'saved-by-other-worker', expiresAt: Date.now() + 86_400_000 });
    await prisma.socialAccount.update({ where: { id: account.id }, data: { encryptedToken: saved } });
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ access_token: 'mine', expires_in: 3600 }));
    const used = await refreshAccount(prisma, account.id, staleToken, expiring);
    expect(used.accessToken).toBe('saved-by-other-worker');
    expect(readDirectCredential((await prisma.socialAccount.findUniqueOrThrow({ where: { id: account.id } })).encryptedToken)?.accessToken)
      .toBe('saved-by-other-worker');
  });

  it('sweeps only stale clip work directories at startup', async () => {
    const root = mkdtempSync(join(tmpdir(), 'sweep-test-'));
    try {
      const old = Date.now() / 1000 - 7 * 3600;
      for (const name of ['clip-network-old', 'clip-analysis-old', 'unrelated-old']) {
        mkdirSync(join(root, name));
        utimesSync(join(root, name), old, old);
      }
      mkdirSync(join(root, 'clip-network-fresh'));
      writeFileSync(join(root, 'clip-network-worker-heartbeat'), '1');
      utimesSync(join(root, 'clip-network-worker-heartbeat'), old, old);
      expect(await sweepStaleTempDirs(root)).toBe(2);
      expect(['clip-network-old', 'clip-analysis-old', 'unrelated-old', 'clip-network-fresh', 'clip-network-worker-heartbeat']
        .map((name) => existsSync(join(root, name)))).toEqual([false, false, true, true, true]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('logs error messages without signatures, tokens or passwords', () => {
    const text = logSafeError(new Error('PUT https://s3.example/b/k.mp4?X-Amz-Signature=abc123 failed; Authorization: Bearer sk_live_xyz access_token=tok123 password=hunter2'));
    expect(text).toContain('PUT https://s3.example/b/k.mp4?[redacted] failed');
    expect(text).not.toMatch(/abc123|sk_live_xyz|tok123|hunter2/);
    expect(logSafeError(new Error('x'.repeat(1000))).length).toBe(300);
    expect(logSafeError('not an error')).toBe('UnknownError');
  });

  it('wakes every idle slot on stop and reports its heartbeat with the active task count', async () => {
    const none = { findMany: async () => [] };
    const idle = { channelVideo: none, clipJob: none, publishPost: none } as unknown as PrismaClient;
    const beats: number[] = [];
    const stop = startWorkerPool({ prisma: idle, storage, concurrency: 3, idleMs: 60_000, onHeartbeat: async (active) => { beats.push(active); } });
    await new Promise((resolve) => setTimeout(resolve, 50));
    const started = Date.now();
    expect(await stop(5_000)).toBe(true);
    expect(Date.now() - started).toBeLessThan(1_000);
    expect(beats).toEqual([0]);
    expect(stop.activeTasks()).toBe(0);
  });
});
