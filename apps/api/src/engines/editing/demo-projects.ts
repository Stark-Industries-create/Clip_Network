import type { FastifyInstance } from 'fastify';
import type { PrismaClient } from '@prisma/client';
import { requireAuth, requireSuperAdmin } from '../../auth.js';
import { createPresignedS3Url, getS3StorageConfig } from '../../integrations/storage.js';

/**
 * Sample projects for a new workspace: read-only recordings and clips kept in one demo workspace
 * (DEMO_WORKSPACE_ID, filled by scripts/seed-demo.ts). Every signed-in person can watch them, read their
 * captions and try the editor and scheduling controls; nothing here changes them.
 */

/** How many sample projects the home page offers. */
export const DEMO_PROJECT_LIMIT = 3;
/** How many of a sample's best clips its page shows. */
export const DEMO_CLIP_LIMIT = 6;

export function demoWorkspaceId(env: NodeJS.ProcessEnv = process.env) {
  return env['DEMO_WORKSPACE_ID']?.trim() || null;
}

/** The samples workspace's slug: made by the admin console or scripts/seed-demo.ts on first use. */
export const DEMO_WORKSPACE_SLUG = 'clip-network-samples';

/**
 * The samples workspace: DEMO_WORKSPACE_ID when set, otherwise the workspace with the samples slug, so samples
 * added from the admin console show without a restart. Looked up at most once a minute.
 */
let cachedDemo: { id: string | null; at: number } | null = null;
export async function resolveDemoWorkspaceId(prisma: PrismaClient, now = Date.now()): Promise<string | null> {
  const fromEnv = demoWorkspaceId();
  if (fromEnv) return fromEnv;
  if (cachedDemo && now - cachedDemo.at < 60_000) return cachedDemo.id;
  const found = await prisma.workspace.findUnique({ where: { slug: DEMO_WORKSPACE_SLUG }, select: { id: true } });
  cachedDemo = { id: found?.id ?? null, at: now };
  return cachedDemo.id;
}

/**
 * Copies a recording and its ready clips into the samples workspace (made on first use). The copies point
 * at the same stored videos, so the source clips must be kept. Returns how many clips were copied (0 when
 * the recording is already a sample).
 */
export async function copyRecordingToSamples(prisma: PrismaClient, videoId: string): Promise<{ workspaceId: string; copied: number; title: string }> {
  const demo = await prisma.workspace.upsert({
    where: { slug: DEMO_WORKSPACE_SLUG }, update: {},
    create: { name: 'Clip Network samples', slug: DEMO_WORKSPACE_SLUG, planTier: 'FREE', monthlyClipLimit: 0 },
  });
  cachedDemo = { id: demo.id, at: Date.now() };
  const source = await prisma.channelVideo.findUnique({ where: { id: videoId }, include: { creator: true } });
  if (!source) throw new Error('That recording no longer exists.');
  const clips = await prisma.clipJob.findMany({
    where: { sourceVideoId: source.id, executionStatus: 'COMPLETED', outputMp4Path: { not: null }, archivedAt: null },
  });
  if (!clips.length) throw new Error('That recording has no finished clips yet.');
  const { creator } = source;
  const demoCreator = await prisma.creatorAccount.upsert({
    where: { workspaceId_platform_handle: { workspaceId: demo.id, platform: creator.platform, handle: creator.handle } },
    update: {},
    create: {
      workspaceId: demo.id, handle: creator.handle, displayName: creator.displayName, platform: creator.platform,
      channelUrl: creator.channelUrl, avatarUrl: creator.avatarUrl, autoMonitorEnabled: false, watchNewRecordings: false,
    },
  });
  const video = await prisma.channelVideo.upsert({
    where: { creatorId_externalVideoId: { creatorId: demoCreator.id, externalVideoId: source.externalVideoId } },
    update: {},
    create: {
      workspaceId: demo.id, creatorId: demoCreator.id, externalVideoId: source.externalVideoId, title: source.title,
      videoUrl: source.videoUrl, thumbnailUrl: source.thumbnailUrl, durationSec: source.durationSec,
      publishedAt: source.publishedAt, detectionSource: 'DEMO_SAMPLE', detectionStatus: 'CLIPPED',
    },
  });
  // Added before: leave it as it is.
  if (await prisma.clipJob.count({ where: { sourceVideoId: video.id } })) return { workspaceId: demo.id, copied: 0, title: source.title };
  for (const clip of clips) {
    // A share link is unique to its clip, so the copy gets none.
    const { id: _id, workspaceId: _ws, creatorId: _c, sourceVideoId: _v, createdAt: _at, updatedAt: _up, shareToken: _share, ...fields } = clip;
    await prisma.clipJob.create({ data: { ...fields, workspaceId: demo.id, creatorId: demoCreator.id, sourceVideoId: video.id } });
  }
  return { workspaceId: demo.id, copied: clips.length, title: source.title };
}

function signed(key: string | null, expiresSec: number) {
  const s3 = key ? getS3StorageConfig(true) : null;
  return s3 && key ? createPresignedS3Url({ config: s3, method: 'GET', objectKey: key, expiresSec }) : null;
}

const READY = { executionStatus: 'COMPLETED', outputMp4Path: { not: null }, archivedAt: null } as const;

type AuditFn = (action: string, entityType: string, entityId: string, details: unknown, workspaceId?: string, userId?: string) => Promise<void>;

export function registerDemoProjectRoutes(app: FastifyInstance, prisma: PrismaClient, deps?: { logAudit: AuditFn }) {
  /** The sample projects: recordings in the demo workspace that have ready clips. Empty when none are set up. */
  app.get('/api/v1/demo/projects', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'VIEWER');
    if (!ctx) return;
    const workspaceId = await resolveDemoWorkspaceId(prisma);
    if (!workspaceId || workspaceId === ctx.workspaceId) return { success: true, data: [] };
    const videos = await prisma.channelVideo.findMany({
      where: { workspaceId, clips: { some: READY } },
      orderBy: { publishedAt: 'desc' },
      take: DEMO_PROJECT_LIMIT,
      select: {
        id: true, title: true, thumbnailUrl: true, durationSec: true,
        creator: { select: { displayName: true, platform: true } },
        clips: { where: READY, orderBy: { complianceScore: 'desc' }, take: 1, select: { thumbnailKey: true } },
        _count: { select: { clips: { where: READY } } },
      },
    });
    return {
      success: true,
      data: videos.map((video) => ({
        id: video.id, title: video.title, durationSec: video.durationSec,
        creator: video.creator.displayName, platform: video.creator.platform, clipCount: Math.min(video._count.clips, DEMO_CLIP_LIMIT),
        thumbnailUrl: signed(video.clips[0]?.thumbnailKey ?? null, 3600) ?? video.thumbnailUrl,
      })),
    };
  });

  /** One sample project: its ready clips with short-lived links to watch them. */
  app.get('/api/v1/demo/projects/:videoId', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'VIEWER');
    if (!ctx) return;
    const workspaceId = await resolveDemoWorkspaceId(prisma);
    const { videoId } = request.params as { videoId: string };
    const video = workspaceId ? await prisma.channelVideo.findFirst({
      where: { id: videoId, workspaceId },
      select: {
        id: true, title: true, durationSec: true, creator: { select: { displayName: true, platform: true } },
        clips: {
          where: READY, orderBy: { complianceScore: 'desc' }, take: DEMO_CLIP_LIMIT,
          select: {
            id: true, title: true, startSec: true, endSec: true, durationSec: true, transcript: true, layout: true,
            captionStyle: true, enableSfx: true, complianceScore: true, outputMp4Path: true, thumbnailKey: true,
          },
        },
      },
    }) : null;
    if (!video || !video.clips.length) return reply.status(404).send({ success: false, error: 'That sample project is not available.' });
    return {
      success: true,
      data: {
        id: video.id, title: video.title, durationSec: video.durationSec,
        creator: video.creator.displayName, platform: video.creator.platform,
        clips: video.clips.map(({ outputMp4Path, thumbnailKey, ...clip }) => ({
          ...clip, mediaUrl: signed(outputMp4Path, 900), thumbnailUrl: signed(thumbnailKey, 3600),
        })),
      },
    };
  });

  /**
   * Admin: the recordings of the admin's own workspace that have finished clips, marked when they are already
   * a sample, and the samples themselves. Samples show to every workspace with no clips yet.
   */
  app.get('/api/v1/admin/samples', async (request, reply) => {
    const ctx = await requireSuperAdmin(prisma, request, reply);
    if (!ctx) return;
    const demoId = await resolveDemoWorkspaceId(prisma);
    const samples = demoId ? await prisma.channelVideo.findMany({
      where: { workspaceId: demoId }, orderBy: { publishedAt: 'desc' },
      select: { id: true, title: true, externalVideoId: true, creator: { select: { displayName: true } }, _count: { select: { clips: { where: READY } } } },
    }) : [];
    const sampled = new Set(samples.map((s) => s.externalVideoId));
    const recordings = await prisma.channelVideo.findMany({
      where: { workspaceId: ctx.workspaceId, clips: { some: READY } }, orderBy: { publishedAt: 'desc' }, take: 50,
      select: { id: true, title: true, externalVideoId: true, thumbnailUrl: true, creator: { select: { displayName: true } }, _count: { select: { clips: { where: READY } } } },
    });
    return {
      success: true,
      data: {
        samples: samples.map((s) => ({ id: s.id, title: s.title, creator: s.creator.displayName, clipCount: s._count.clips })),
        recordings: recordings.map((r) => ({
          id: r.id, title: r.title, creator: r.creator.displayName, clipCount: r._count.clips, thumbnailUrl: r.thumbnailUrl,
          isSample: sampled.has(r.externalVideoId),
        })),
      },
    };
  });

  app.post('/api/v1/admin/samples', async (request, reply) => {
    const ctx = await requireSuperAdmin(prisma, request, reply);
    if (!ctx) return;
    const { videoId } = (request.body ?? {}) as { videoId?: string };
    const own = videoId ? await prisma.channelVideo.findFirst({ where: { id: videoId, workspaceId: ctx.workspaceId }, select: { id: true } }) : null;
    if (!own) return reply.status(404).send({ success: false, error: 'Pick a recording from your own workspace.' });
    try {
      const result = await copyRecordingToSamples(prisma, own.id);
      await deps?.logAudit('ADMIN_SAMPLE_ADDED', 'ChannelVideo', own.id, { copied: result.copied }, ctx.workspaceId, ctx.userId);
      return { success: true, data: result };
    } catch (error) {
      return reply.status(409).send({ success: false, error: error instanceof Error ? error.message : 'The sample could not be added.' });
    }
  });

  /** Removes a sample: only the copies in the samples workspace; the stored videos and the source clips stay. */
  app.delete('/api/v1/admin/samples/:id', async (request, reply) => {
    const ctx = await requireSuperAdmin(prisma, request, reply);
    if (!ctx) return;
    const demoId = await resolveDemoWorkspaceId(prisma);
    const { id } = request.params as { id: string };
    const video = demoId ? await prisma.channelVideo.findFirst({ where: { id, workspaceId: demoId }, select: { id: true } }) : null;
    if (!video) return reply.status(404).send({ success: false, error: 'That sample no longer exists.' });
    await prisma.$transaction([
      prisma.clipJob.deleteMany({ where: { sourceVideoId: video.id, workspaceId: demoId! } }),
      prisma.channelVideo.delete({ where: { id: video.id } }),
    ]);
    await deps?.logAudit('ADMIN_SAMPLE_REMOVED', 'ChannelVideo', video.id, {}, ctx.workspaceId, ctx.userId);
    return { success: true, data: { removed: video.id } };
  });
}
