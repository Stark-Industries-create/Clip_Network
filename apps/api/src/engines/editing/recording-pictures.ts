import type { PrismaClient } from '@prisma/client';
import { logSafeError } from '../distribution/pipeline.js';
import { lookupRecording, parseRecordingLink, TWITCH_PLACEHOLDER_PATH } from './recording-sources.js';

/**
 * Twitch makes a recording's picture some time after the broadcast, so one found early is stored without any
 * (listingThumbnail drops Twitch's placeholder). The channel listing stops at the newest recording it knows, so it
 * never reports these again: each is looked up on its own here until it has its picture.
 */
const PER_PASS = 3;
/** A recording whose picture is still missing is asked for again after this long. */
const RETRY_MS = 3 * 3_600_000;
/** Twitch keeps recordings for at most 60 days; after that there is nothing left to look up. */
const KEPT_MS = 60 * 86_400_000;

/** When each recording was last looked up without success. Lost on a restart, which only means asking once more. */
const askedAt = new Map<string, number>();
let running = false;

/** Looks up the pictures of a few Twitch recordings that have none, newest first. Returns how many were found. */
export async function refreshMissingPictures(prisma: PrismaClient, lookup: typeof lookupRecording = lookupRecording, now = Date.now()) {
  if (running) return 0;
  running = true;
  try {
    for (const [id, at] of askedAt) if (now - at >= RETRY_MS) askedAt.delete(id);
    const missing = await prisma.channelVideo.findMany({
      where: {
        creator: { platform: 'TWITCH' }, detectionStatus: { notIn: ['LIVE', 'FINALIZING'] }, publishedAt: { gte: new Date(now - KEPT_MS) },
        OR: [{ thumbnailUrl: null }, { thumbnailUrl: { contains: TWITCH_PLACEHOLDER_PATH } }],
        id: { notIn: [...askedAt.keys()] },
      },
      orderBy: { detectedAt: 'desc' }, take: PER_PASS, select: { id: true, videoUrl: true, thumbnailUrl: true },
    });
    let found = 0;
    for (const video of missing) {
      askedAt.set(video.id, now);
      const link = parseRecordingLink(video.videoUrl);
      if (!link) continue;
      const picture = await lookup(link).then((info) => info?.thumbnailUrl ?? null).catch((error: unknown) => {
        // Removed, private or not reachable right now: asked for again later, and the app shows a clip's frame.
        console.warn('Recording picture unavailable', video.id, logSafeError(error));
        return null;
      });
      if (!picture) continue;
      found += (await prisma.channelVideo.updateMany({ where: { id: video.id, thumbnailUrl: video.thumbnailUrl }, data: { thumbnailUrl: picture } })).count;
      askedAt.delete(video.id);
    }
    return found;
  } finally {
    running = false;
  }
}
