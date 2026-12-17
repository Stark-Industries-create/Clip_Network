/**
 * The clips of one recording as the recording pages show them: the same player, queue and lists read them whether the
 * recording came from a channel (GET /monitor/videos/:id/details) or was pasted or uploaded (GET /replays/:id).
 */
import type { Prisma } from '@prisma/client';
import { createPresignedS3Url, getS3StorageConfig } from '../../integrations/storage.js';
import { schedulingPlatform } from '../distribution/publish-clip.js';

/** A moment someone can still turn into a clip (the same filter wherever moments are counted or listed). */
export const PICKABLE_MOMENT = { clipId: null, clipDataJson: { not: null } };

/** Thumbnail links are signed per half hour, so repeated loads return the same URL (see signedThumbnail). */
const THUMBNAIL_WINDOW_MS = 30 * 60_000;

/**
 * Short-lived link to a clip's still frame; null without object storage or a thumbnail. The link is signed as of
 * the start of the current half hour, so every load in that half hour gets the same URL and the browser can keep
 * the image instead of fetching it again on each poll. Signed for an hour from that start, a link always has
 * 30 to 60 minutes left when it is handed out.
 */
export function signedThumbnail(key: string | null) {
  const s3 = key ? getS3StorageConfig(true) : null;
  if (!s3 || !key) return null;
  const now = new Date(Math.floor(Date.now() / THUMBNAIL_WINDOW_MS) * THUMBNAIL_WINDOW_MS);
  return createPresignedS3Url({ config: s3, method: 'GET', objectKey: key, expiresSec: 3600, now });
}

/** What the view needs of each post. */
export const VIDEO_CLIP_POST_SELECT = {
  id: true, platform: true, status: true, errorMessage: true, scheduledFor: true, directProvider: true, externalPostId: true,
  socialAccount: { select: { accountHandle: true } },
} satisfies Prisma.PublishPostSelect;

export const VIDEO_CLIP_SELECT = {
  id: true, title: true, startSec: true, endSec: true, durationSec: true, executionStatus: true, approvalStatus: true,
  qualityIssue: true, complianceScore: true, compliancePassed: true, thumbnailKey: true, outputFormat: true, outputMp4Path: true,
  archivedAt: true, approvedAt: true, campaignEvaluatedAt: true, createdAt: true,
  publishPosts: { orderBy: { createdAt: 'asc' }, select: VIDEO_CLIP_POST_SELECT },
} satisfies Prisma.ClipJobSelect;

type StoredClip = Prisma.ClipJobGetPayload<{ select: typeof VIDEO_CLIP_SELECT }>;

/** The clip without its storage paths, with its posts as a person sees them. Any extra fields are kept. */
export function videoClipView<T extends StoredClip>({ publishPosts, thumbnailKey, outputMp4Path, campaignEvaluatedAt, approvedAt, ...clip }: T) {
  return {
    ...clip, thumbnailUrl: signedThumbnail(thumbnailKey), hasVideo: Boolean(outputMp4Path), posts: publishPosts.length,
    // Clipped with "Clip & post" and waiting for its last check, which approves it (evaluateClipCampaigns).
    finalCheck: clip.executionStatus === 'COMPLETED' && clip.approvalStatus === 'AWAITING_APPROVAL' && approvedAt !== null && campaignEvaluatedAt === null,
    publishPosts: publishPosts.map((post) => ({
      id: post.id, platform: post.platform, errorMessage: post.errorMessage, scheduledFor: post.scheduledFor, accountHandle: post.socialAccount.accountHandle,
      // Uploaded early and held by YouTube or Facebook until its time: not live yet, and it can still be cancelled.
      status: schedulingPlatform(post) ? 'SCHEDULED' : post.status,
    })),
  };
}
