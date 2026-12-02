import type { FastifyInstance } from 'fastify';
import type { PrismaClient } from '@prisma/client';
import { requireAuth } from '../../auth.js';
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

function signed(key: string | null, expiresSec: number) {
  const s3 = key ? getS3StorageConfig(true) : null;
  return s3 && key ? createPresignedS3Url({ config: s3, method: 'GET', objectKey: key, expiresSec }) : null;
}

const READY = { executionStatus: 'COMPLETED', outputMp4Path: { not: null }, archivedAt: null } as const;

export function registerDemoProjectRoutes(app: FastifyInstance, prisma: PrismaClient) {
  /** The sample projects: recordings in the demo workspace that have ready clips. Empty when none are set up. */
  app.get('/api/v1/demo/projects', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'VIEWER');
    if (!ctx) return;
    const workspaceId = demoWorkspaceId();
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
    const workspaceId = demoWorkspaceId();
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
}
