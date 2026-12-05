import { Prisma, type PrismaClient } from '@prisma/client';
import { tryFetchYouTubeChannelVideos, type ParsedFeedVideo } from '../../integrations/scheduler.js';
import { refreshCreatorProfile } from './channel-profile.js';

export interface ChannelScanResult {
  creatorsScanned: number;
  unavailableChannels: string[];
  unsupportedChannels: number;
  detectedVideos: unknown[];
  clipsCreated: number;
  postsRouted: number;
}

/**
 * True when a recording came out before watching the channel was switched on ("Auto-clip my next stream"):
 * it is listed, but only recordings after that moment are clipped automatically. Unknown dates count as new.
 */
export function publishedBeforeWatching(watchStartedAt: Date | null | undefined, publishedAt: Date | string | null | undefined) {
  if (!watchStartedAt || !publishedAt) return false;
  const published = new Date(publishedAt).getTime();
  return Number.isFinite(published) && published < watchStartedAt.getTime();
}

export async function scanWorkspaceChannels(params: {
  prisma: PrismaClient;
  workspaceId: string;
  userId?: string;
  creatorId?: string;
  /** Lists a channel's recordings on YouTube, Twitch or Kick (see recording-sources.ts). */
  discoverReplays?: (platform: string, channelUrl: string, cursor?: string | null) => Promise<ParsedFeedVideo[]>;
  /** True when an external recording connector delivers this workspace's Twitch and Kick recordings. */
  connectorManaged?: boolean;
  trackConversion?: (eventName: string, workspaceId?: string, metadata?: unknown) => Promise<void>;
  logAudit?: (
    action: string,
    entityType: string,
    entityId: string,
    details: unknown,
    workspaceId?: string,
    userId?: string,
  ) => Promise<void>;
}): Promise<ChannelScanResult | null> {
  const { prisma, workspaceId, userId, creatorId } = params;
  const workspace = await prisma.workspace.findUnique({ where: { id: workspaceId }, select: { id: true } });
  if (!workspace) return null;

  const creators = await prisma.creatorAccount.findMany({
    where: {
      workspaceId,
      // Creators added from a pasted replay are not watched for new broadcasts until someone switches it on.
      ...(creatorId ? { id: creatorId, watchNewRecordings: true } : { autoMonitorEnabled: true, watchNewRecordings: true }),
    },
  });

  const detectedVideos: unknown[] = [];
  const unavailableChannels: string[] = [];
  let creatorsScanned = 0;
  let unsupportedChannels = 0;
  for (const creator of creators) {
    // Fill in a missing channel photo in the background; it never delays discovery.
    if (!creator.avatarUrl && process.env['NODE_ENV'] !== 'test') void refreshCreatorProfile(prisma, creator).catch(() => null);
    const reportAccess = (sourceAccessError: string | null) => prisma.creatorAccount.update({
      where: { id: creator.id }, data: { sourceAccessError, sourceAccessCheckedAt: new Date() },
    });
    const youtube = creator.platform === 'YOUTUBE';
    if (!youtube && !params.discoverReplays) {
      unsupportedChannels++;
      // Twitch and Kick recordings are found by the worker (or a connector), not by this scan. Leave
      // the channel's status alone: it is not an error, and the worker records real access problems.
      if (params.connectorManaged) await reportAccess(null);
      continue;
    }
    let videos: ParsedFeedVideo[] | null = null;
    let replayDiscoverySucceeded = false;
    let discoveryError = '';
    if (params.discoverReplays) {
      try {
        videos = await params.discoverReplays(creator.platform, creator.channelUrl, creator.discoveryCursor);
        replayDiscoverySucceeded = true;
      } catch (error) {
        discoveryError = error instanceof Error && /channel URL/.test(error.message) ? error.message : '';
        console.warn('Replay discovery unavailable', creator.id);
      }
    }
    // The public upload feed only exists for YouTube.
    if (youtube) videos ??= await tryFetchYouTubeChannelVideos(creator.channelUrl);
    if (!videos) {
      unavailableChannels.push(creator.displayName);
      await reportAccess(discoveryError || 'Could not read the recordings for this channel. Check the channel URL, then retry.');
      continue;
    }
    creatorsScanned++;
    const newestReplay = videos.find(video => !video.streamStatus || video.streamStatus === 'REPLAY');
    const firstWorkerScan = replayDiscoverySucceeded && !creator.discoveryCursor;
    // Watching switched on by hand ("Auto-clip my next stream"): the first scan clips nothing already
    // published, not even the newest replay; it only sets where the next scan starts.
    const baselineOnly = firstWorkerScan && Boolean(creator.watchStartedAt);

    const existing = await prisma.channelVideo.findMany({
      where: { creatorId: creator.id, externalVideoId: { in: videos.map((video) => video.externalVideoId) } },
      select: { id: true, externalVideoId: true, detectionStatus: true, durationSec: true },
    });
    const known = new Map(existing.map((video) => [video.externalVideoId, video]));

    for (const video of videos) {
      const { streamStatus, ...metadata } = video;
      const detectionStatus = streamStatus === 'LIVE' || streamStatus === 'FINALIZING' ? streamStatus : 'DETECTED';
      const previous = known.get(video.externalVideoId);
      if (previous) {
        // A recording first seen while live gets its final length once the listing reports it.
        if (video.durationSec && previous.durationSec <= 0 && streamStatus !== 'LIVE') {
          await prisma.channelVideo.updateMany({ where: { id: previous.id, durationSec: { lte: 0 } }, data: { durationSec: video.durationSec } });
        }
        if (streamStatus && ['LIVE', 'FINALIZING', 'DETECTED'].includes(previous.detectionStatus) &&
          previous.detectionStatus !== detectionStatus) {
          await prisma.channelVideo.updateMany({
            where: { id: previous.id, clipJobId: null, detectionStatus: previous.detectionStatus },
            data: { detectionStatus, nextAutomationAttemptAt: null },
          });
        }
        continue;
      }
      const created = await prisma.channelVideo.create({
        data: {
          ...metadata,
          // YouTube thumbnails follow a fixed URL; Twitch and Kick listings report their own. hqdefault (480x360) exists
          // for every video; the app asks for the 1280x720 size first and falls back to it.
          thumbnailUrl: metadata.thumbnailUrl ?? (youtube ? `https://i.ytimg.com/vi/${encodeURIComponent(video.externalVideoId)}/hqdefault.jpg` : null),
          workspaceId,
          creatorId: creator.id,
          // Filled from the listing when the platform reports it; analysis measures it otherwise.
          durationSec: video.durationSec ?? 0,
          detectionSource: !replayDiscoverySucceeded ? 'YOUTUBE_ATOM_FEED' : `${creator.platform}_REPLAY_MONITOR`,
          detectionStatus: detectionStatus === 'DETECTED' && (
            (firstWorkerScan && (baselineOnly || video !== newestReplay)) || publishedBeforeWatching(creator.watchStartedAt, video.publishedAt)
          ) ? 'SKIPPED' : detectionStatus,
        },
      }).catch((error: unknown) => {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') return null;
        throw error;
      });
      if (!created) continue;
      detectedVideos.push({ ...created, creator });
      await params.trackConversion?.('VIDEO_DETECTED', workspaceId, {
        platform: creator.platform,
        source: created.detectionSource,
      });
    }

    await prisma.creatorAccount.update({
      where: { id: creator.id },
      data: {
        lastPolledAt: new Date(), sourceAccessCheckedAt: new Date(),
        sourceAccessError: params.discoverReplays && !replayDiscoverySucceeded
          ? 'We could only check recent uploads this time. We\'ll catch up automatically, or press Scan to try now.' : null,
        ...(replayDiscoverySucceeded && newestReplay ? { discoveryCursor: newestReplay.externalVideoId } : {}) },
    });
  }

  if (params.logAudit) {
    await params.logAudit(
      'CHANNEL_MONITOR_SCAN_COMPLETED',
      'Workspace',
      workspaceId,
      {
        creatorsScanned,
        videosDetected: detectedVideos.length,
      },
      workspaceId,
      userId,
    );
  }

  return {
    creatorsScanned,
    unavailableChannels,
    unsupportedChannels,
    detectedVideos,
    clipsCreated: 0,
    postsRouted: 0,
  };
}
