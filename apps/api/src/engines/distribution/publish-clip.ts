import { allowsWatermark, campaignHashtagsForClip } from '../campaign/service.js';
import { automationAllowed, ensureCurrentBillingPeriod } from '../../billing-period.js';
import { clipFile, unlockHd } from '../../services/hd-clips.js';
import type { Prisma, PrismaClient } from '@prisma/client';
import { allowedPlatforms, dailyLimitReached, remainingDailySlots, utcDayStart } from './campaign-limits.js';
import { EXPLORATION_LEVELS, EXPLORATION_SD, thompsonOrder, type ExplorationLevel } from '@clip-network/shared';
import { clipTrends, creatorTrends, postCaption, type CreatorTrends } from '../trends/index.js';
import { dispatchSocialPublish, validatePostForPlatform } from '../../integrations/publishing.js';
import { createPresignedS3Url, getS3StorageConfig, publicMediaUrl } from '../../integrations/storage.js';
import { PAUSED_MESSAGE, PAUSED_RETRY_MESSAGE, postingPaused } from '../../services/posting-pause.js';
import { seriesPartWait, seriesSpacingMs } from '../discovery/series-planner.js';

import {
  directPlatform, encodeDirectCredential, isTikTokDirectPostEnabled, readDirectCredential, refreshDirectCredential, type DirectCredential,
} from '../../integrations/direct-social.js';
import {
  finishInstagramVideo, getDirectVideoStatus, isTrialReelGraduation, setYouTubeThumbnail, submitDirectVideo, updateFacebookSchedule, updateYouTubeSchedule, VISIBILITIES, type Visibility,
} from '../../integrations/direct-video.js';
import { NotPostedError } from '../../integrations/not-posted.js';

/**
 * Automatic publishing needs the workspace's own opt-in (each destination must also have
 * autoPublishApproved). AUTO_PUBLISH_DISABLED=true is a global kill switch for every workspace.
 */
export const UNCONFIRMED_MESSAGE = 'The platform did not confirm this post. Check the account before retrying.';

function errorText(error: unknown) {
  return error instanceof Error ? error.message.replace(/\s+/g, ' ').slice(0, 300) : 'UnknownError';
}

/** Shown on a TikTok post that was approved but is not live: an unaudited app can only hand it to the TikTok inbox. */
export const TIKTOK_INBOX_NEXT_STEP = 'Approved, not posted yet: send it to your TikTok inbox from Calendar, then finish the post in the TikTok app.';

export async function autoPublishAllowed(prisma: Pick<PrismaClient, 'workspace' | 'subscriptionInvoice'>, workspaceId: string) {
  if (process.env['AUTO_PUBLISH_DISABLED'] === 'true') return false;
  const workspace = await prisma.workspace.findUnique({ where: { id: workspaceId }, select: { autoPublishEnabled: true } });
  return workspace?.autoPublishEnabled === true && await automationAllowed(prisma, workspaceId);
}

/**
 * Posts are normally created with the clip, one per routing rule that exists at that moment. A rule
 * (or account) added later would otherwise never receive the creator's existing clips, so this adds
 * the missing posts: for the given clips, or for a creator's clips from the last `sinceDays` days.
 * Only compliant clips that are not rejected are routed. Returns the IDs of the posts it created.
 *
 * A clip whose posts have a time had its accounts picked by a person ("Clip & post", or Post with a time), so
 * approving it adds no others: an account that was left out stays left out. A rule's own posts have no time.
 * `socialAccountId` limits a creator's backfill to the one account a rule was just added for.
 */
export async function ensureRoutePosts(
  prisma: PrismaClient,
  workspaceId: string,
  scope: { clipIds: string[] } | { creatorId: string; sinceDays: number; socialAccountId?: string },
) {
  const clips = await prisma.clipJob.findMany({
    where: {
      workspaceId, compliancePassed: true,
      approvalStatus: { in: ['AWAITING_APPROVAL', 'APPROVED', 'NEEDS_REVIEW'] },
      executionStatus: { notIn: ['FAILED', 'CANCELLED', 'TIMED_OUT'] },
      ...('clipIds' in scope ? { id: { in: scope.clipIds } }
        : { creatorId: scope.creatorId, createdAt: { gte: new Date(Date.now() - scope.sinceDays * 86_400_000) } }),
    },
    include: {
      publishPosts: { select: { socialAccountId: true, captionText: true, scheduledFor: true } },
      highlight: { select: { category: true } },
      creator: {
        select: {
          tagsJson: true, displayName: true, handle: true, bannedKeywordsJson: true,
          routes: { where: { enabled: true, ...('creatorId' in scope && scope.socialAccountId ? { socialAccountId: scope.socialAccountId } : {}) }, include: { socialAccount: { select: { platform: true, integrationMode: true } } } },
        },
      },
    },
    take: 200,
  });
  const created: string[] = [];
  // Trending searches per creator, cached only: posting rules can be added from a request, which never waits on them.
  const trendsByCreator = new Map<string, CreatorTrends | null>();
  for (const clip of clips) {
    if ('clipIds' in scope && clip.publishPosts.some((post) => post.scheduledFor)) continue;
    const routed = new Set(clip.publishPosts.map((post) => post.socialAccountId));
    // Each account gets its own title and hashtags, also when it joins later than the others.
    const captions = clip.publishPosts.map((post) => post.captionText);
    // Hashtags a campaign requires go on every post of the clip.
    const campaignTags = clip.creator.routes.length ? await campaignHashtagsForClip(prisma, workspaceId, clip.creatorId, clip.createdAt) : [];
    // Campaigns that name target platforms keep the clip off the others.
    const platforms = clip.creator.routes.length ? await allowedPlatforms(prisma, workspaceId, clip.creatorId) : null;
    for (const route of clip.creator.routes) {
      if (routed.has(route.socialAccountId) || clip.complianceScore < route.minComplianceScore) continue;
      if (platforms && !platforms.has(route.socialAccount.platform)) continue;
      const hashtags = [...new Set([...JSON.parse(clip.creator.tagsJson) as string[], ...JSON.parse(route.hashtagsJson) as string[]]
        .map((tag) => (tag.startsWith('#') ? tag : `#${tag.replace(/\s+/g, '')}`)).concat(campaignTags))];
      if (!trendsByCreator.has(clip.creatorId)) trendsByCreator.set(clip.creatorId, await creatorTrends(prisma, clip.creator, { wait: false }));
      const trends = clipTrends(trendsByCreator.get(clip.creatorId), { transcript: clip.transcript, title: clip.title }, clip.creator);
      try {
        const post = await prisma.publishPost.create({
          data: {
            workspaceId, clipJobId: clip.id, socialAccountId: route.socialAccountId, platform: route.socialAccount.platform,
            idempotencyKey: `clip-${clip.id}-acct-${route.socialAccountId}`,
            captionText: postCaption({
              template: route.captionTemplate, title: clip.title, tags: hashtags, platform: route.socialAccount.platform, clipId: clip.id, trends, transcript: clip.transcript,
              otherCaptions: captions, creatorName: clip.creator.displayName, category: clip.highlight?.category,
              accept: (captionText) => validatePostForPlatform({ platform: route.socialAccount.platform, durationSec: clip.durationSec, captionText }).valid,
            }).captionText,
            status: 'AWAITING_APPROVAL', executionMode: route.socialAccount.integrationMode,
          },
          select: { id: true, captionText: true },
        });
        created.push(post.id);
        captions.push(post.captionText);
        routed.add(route.socialAccountId);
      } catch (error) {
        // Another request created the same post first (unique idempotency key); nothing to add.
        if ((error as { code?: string }).code !== 'P2002') throw error;
      }
    }
  }
  return created;
}

export async function refreshAccount(prisma: PrismaClient, id: string, encryptedToken: string, credential: DirectCredential) {
  const refreshed = await refreshDirectCredential(credential);
  if (refreshed === credential) return credential;
  const saved = await prisma.socialAccount.updateMany({
    where: { id, encryptedToken }, data: { encryptedToken: encodeDirectCredential(refreshed) },
  });
  if (saved.count) return refreshed;
  // Another worker refreshed (or the user reconnected) first. Its saved credential is the current one,
  // and with rotating refresh tokens ours may already be invalid, so use what is stored now.
  const account = await prisma.socialAccount.findUnique({ where: { id }, select: { encryptedToken: true } });
  const current = readDirectCredential(account?.encryptedToken ?? null);
  if (!current || current.provider !== credential.provider) throw new Error('Social authorization changed during refresh');
  return current;
}

/** Tries per post (first try plus retries) for failures the platform certainly did not post. */
export const MAX_PUBLISH_ATTEMPTS = 5;

/** Wait before retry number `attempt` (1-based): 2, 4, 8, 16 minutes, capped at an hour. */
export function retryDelayMs(attempt: number) {
  return Math.min(2 ** attempt * 60_000, 60 * 60_000);
}

function clockUtc(at: Date) {
  return `${at.toISOString().slice(11, 16)} UTC`;
}

/**
 * Scheduled YouTube Shorts (directly connected public accounts) and Facebook Reels (directly connected
 * Pages) are uploaded ahead of time with a publish time, so the platform itself publishes them on time
 * (even if our worker is down then). YouTube keeps the video private until then; Facebook keeps the Reel
 * unpublished. They go up at most this early, and only with enough lead for the platform to process the
 * video (Facebook needs at least 10 minutes).
 */
export const YOUTUBE_EARLY_UPLOAD_MS = 2 * 60 * 60_000;
export const YOUTUBE_MIN_LEAD_MS = 20 * 60_000;
/** Platforms that publish a post at its time themselves, by provider, with the name shown to people. */
export const NATIVE_SCHEDULE_PLATFORMS: Record<string, string> = { youtube: 'YouTube', facebook: 'Facebook' };

type ScheduledPostFields = { status: string; directProvider: string | null; externalPostId: string | null; scheduledFor: Date | null };

/** A post the platform will publish at its time: uploaded, not live until then. */
export function isScheduledOnPlatform(post: ScheduledPostFields, now = new Date()) {
  return post.status === 'SUBMITTED' && Boolean(post.directProvider && NATIVE_SCHEDULE_PLATFORMS[post.directProvider]) &&
    Boolean(post.externalPostId) && Boolean(post.scheduledFor) && post.scheduledFor!.getTime() > now.getTime();
}

/** The platform's name when it holds this post until its time, else null. */
export function schedulingPlatform(post: ScheduledPostFields, now = new Date()) {
  return isScheduledOnPlatform(post, now) ? NATIVE_SCHEDULE_PLATFORMS[post.directProvider!]! : null;
}


/**
 * Posts whose scheduled time has come (or YouTube and Facebook posts to upload ahead), for clips a person (or
 * Autopilot) approved. The worker picks workspaces with this same condition, so a workspace whose only post is
 * in the upload-ahead window is still picked up.
 */
export function scheduledDueWhere(now = new Date()): Prisma.PublishPostWhereInput {
  return {
    status: 'SCHEDULED', externalPostId: null,
    OR: [
      { scheduledFor: { lte: now } },
      { platform: 'YOUTUBE_SHORTS', socialAccount: { directAccountId: { not: null }, visibility: 'public' }, scheduledFor: {
        gt: new Date(now.getTime() + YOUTUBE_MIN_LEAD_MS), lte: new Date(now.getTime() + YOUTUBE_EARLY_UPLOAD_MS),
      } },
      { platform: 'FACEBOOK_REELS', socialAccount: { directAccountId: { not: null } }, scheduledFor: {
        gt: new Date(now.getTime() + YOUTUBE_MIN_LEAD_MS), lte: new Date(now.getTime() + YOUTUBE_EARLY_UPLOAD_MS),
      } },
    ],
    clipJob: { executionStatus: 'COMPLETED', compliancePassed: true, approvalStatus: 'APPROVED' },
  };
}

export function dueScheduledPosts(prisma: PrismaClient, workspaceId: string, take = 10, now = new Date()) {
  return prisma.publishPost.findMany({
    where: { workspaceId, ...scheduledDueWhere(now) },
    orderBy: { scheduledFor: 'asc' }, take, select: { id: true },
  });
}

/**
 * When a part of a series must wait before posting to an account (see seriesPartWait), else null. Only the
 * part right before it counts: that one in turn waited for its own previous part.
 */
export async function seriesOrderWait(prisma: Pick<PrismaClient, 'publishPost'>, workspaceId: string,
  clip: { seriesId: string | null; seriesPart: number | null }, socialAccountId: string, now = new Date()) {
  if (!clip.seriesId || !clip.seriesPart || clip.seriesPart < 2) return null;
  const previous = await prisma.publishPost.findFirst({
    where: { workspaceId, socialAccountId, clipJob: { seriesId: clip.seriesId, seriesPart: clip.seriesPart - 1 } },
    orderBy: { createdAt: 'desc' }, select: { status: true, publishedAt: true, scheduledFor: true },
  });
  return seriesPartWait(previous, now, seriesSpacingMs());
}

/**
 * Publish one post now. `sendTikTokDraft` sends a TikTok post to the creator's TikTok inbox (they finish it
 * there); `scheduledRun` is the worker posting a SCHEDULED post whose time has come.
 *
 * Every try is recorded as a PublishAttempt. A failure the platform certainly did not post (nothing was
 * submitted, or it asked us to slow down) is retried with growing waits; anything that may have reached the
 * platform is never retried automatically, and a post that has a platform ID is never posted again.
 */
export async function publishClipPost(prisma: PrismaClient, id: string, workspaceId: string, sendTikTokDraft = false, scheduledRun = false) {
  const post = await prisma.publishPost.findFirst({
    where: { id, workspaceId },
    include: { clipJob: true, socialAccount: true },
  });
  if (!post) return null;
  const now = new Date();
  const clip = post.clipJob;
  const credential = readDirectCredential(post.socialAccount.encryptedToken);
  // The global posting pause holds every post before anything is checked, claimed or counted: no upload, no
  // attempt, no FAILED status and no daily-limit move. A post a person asked to go out now waits on the
  // schedule and goes out when posting resumes.
  if (await postingPaused(prisma)) {
    const inboxOnly = credential?.provider === 'tiktok' && !isTikTokDirectPostEnabled() && !sendTikTokDraft && !scheduledRun;
    return { post: await holdForPause(prisma, post, now, inboxOnly), dispatched: false, paused: true as const };
  }
  // Uploaded early for the platform to publish at the scheduled time (see YOUTUBE_EARLY_UPLOAD_MS).
  const nativeSchedule = credential?.provider === 'facebook' || (credential?.provider === 'youtube' && post.socialAccount.visibility === 'public');
  const publishAt = scheduledRun && nativeSchedule &&
    post.scheduledFor && post.scheduledFor.getTime() > now.getTime() + YOUTUBE_MIN_LEAD_MS &&
    post.scheduledFor.getTime() <= now.getTime() + YOUTUBE_EARLY_UPLOAD_MS ? post.scheduledFor : null;
  if (scheduledRun && (post.status !== 'SCHEDULED' || !post.scheduledFor || (post.scheduledFor > now && !publishAt))) return { post, dispatched: false };

  if (credential && directPlatform(credential.provider) !== post.platform) return { post, dispatched: false };
  // TikTok posts finish in the creator's TikTok inbox, so they go out when a person sends them or at the
  // time a person scheduled.
  // With direct posting (an audited TikTok app) they post like every other platform.
  if (credential?.provider === 'tiktok' && !isTikTokDirectPostEnabled() && !sendTikTokDraft && !scheduledRun) return { post, dispatched: false };
  const storage = getS3StorageConfig();
  const signMedia = (objectKey: string) => publicMediaUrl(createPresignedS3Url({ config: storage!, method: 'GET', objectKey, expiresSec: 3600 }));
  let mediaUrl = storage && clip.outputMp4Path ? signMedia((await clipFile(prisma, clip, clip.outputMp4Path)).key) : null;
  const requiresMedia = Boolean(credential) || process.env['NODE_ENV'] === 'production';
  if (requiresMedia && !mediaUrl) return { post, dispatched: false };

  // A campaign's daily posting limit moves the post to the start of the next (UTC) day.
  const limit = await dailyLimitReached(prisma, workspaceId, clip.creatorId, now, post.platform);
  if (limit) {
    const perDay = `${limit.limit} ${limit.limit === 1 ? 'post' : 'posts'} a day`;
    const message = limit.campaign
      ? `Waiting for ${limit.nextAt.toISOString().slice(0, 10)}: the "${limit.campaign}" campaign allows ${perDay}.`
      : `Waiting for ${limit.nextAt.toISOString().slice(0, 10)}: this workspace posts up to ${perDay} to each platform.`;
    const deferred = await prisma.publishPost.updateMany({
      // A post whose upload was never confirmed may be live already. A person may post it again now, but it is
      // never put on the schedule, where the worker would post it later with nobody checking first.
      where: { id, workspaceId, status: { in: ['AWAITING_APPROVAL', 'SCHEDULED', 'FAILED'] }, externalPostId: null,
        OR: [{ status: { not: 'FAILED' } }, { errorMessage: null }, { errorMessage: { not: UNCONFIRMED_MESSAGE } }] },
      data: { status: 'SCHEDULED', scheduledFor: limit.nextAt, errorMessage: message },
    });
    if (deferred.count) {
      await prisma.publishAttempt.create({
        data: { workspaceId, postId: id, finishedAt: now, outcome: 'DEFERRED', errorCode: limit.campaign ? 'CAMPAIGN_DAILY_LIMIT' : 'WORKSPACE_DAILY_LIMIT', errorDetail: message, retryAt: limit.nextAt },
      });
    }
    const current = await prisma.publishPost.findUnique({ where: { id } });
    return current ? { post: current, dispatched: false } : null;
  }

  // Parts of a series post in order on each account, spaced apart: this part waits for the previous one.
  // A post uploaded early for the platform to publish later is judged at the time it goes live.
  const seriesWait = await seriesOrderWait(prisma, workspaceId, clip, post.socialAccountId, publishAt ?? now);
  if (seriesWait) {
    const message = `Posts after Part ${clip.seriesPart! - 1}, at ${seriesWait.toISOString().slice(0, 16).replace('T', ' ')} UTC, so the series goes out in order.`;
    const deferred = await prisma.publishPost.updateMany({
      where: { id, workspaceId, status: { in: ['AWAITING_APPROVAL', 'SCHEDULED', 'FAILED'] }, externalPostId: null },
      data: { status: 'SCHEDULED', scheduledFor: seriesWait, errorMessage: message },
    });
    if (deferred.count) {
      await prisma.publishAttempt.create({
        data: { workspaceId, postId: id, finishedAt: now, outcome: 'DEFERRED', errorCode: 'SERIES_ORDER', errorDetail: message, retryAt: seriesWait },
      });
    }
    const current = await prisma.publishPost.findUnique({ where: { id } });
    return current ? { post: current, dispatched: false } : null;
  }

  const claimed = await prisma.$transaction(async (tx) => {
    // Serialize approval and cancellation with the publish claim on the clip row.
    const discovered = await tx.channelVideo.findFirst({ where: { workspaceId, ...(clip.sourceVideoId ? { id: clip.sourceVideoId } : { clipJobId: clip.id }) }, select: { id: true } });
    const route = discovered && await tx.creatorRouteRule.findFirst({
      where: { workspaceId, creatorId: clip.creatorId, socialAccountId: post.socialAccountId, enabled: true },
      select: { minComplianceScore: true },
    });
    const allowAuto = !discovered || (route && route.minComplianceScore <= clip.complianceScore &&
      Boolean(clip.automationSourceKey) && await autoPublishAllowed(tx, workspaceId)
    );
    const eligible = await tx.clipJob.updateMany({
      where: {
        id: clip.id,
        executionStatus: 'COMPLETED',
        compliancePassed: true,
        OR: [
          { approvalStatus: 'APPROVED' },
          ...(allowAuto ? [{
            approvalStatus: 'AWAITING_APPROVAL',
            campaignEvaluatedAt: { not: null }, campaignAutoPublish: true,
            ...(discovered ? { creator: { autoMonitorEnabled: true } } : {}),
            publishPosts: { some: { id, socialAccount: { autoPublishApproved: true } } },
          }] : []),
        ],
      },
      data: { updatedAt: new Date() },
    });
    if (!eligible.count) return null;
    const claim = await tx.publishPost.updateMany({
      // A post with a platform ID went out already and is never posted again.
      where: { id, workspaceId, status: { in: ['AWAITING_APPROVAL', 'FAILED', 'SCHEDULED'] }, externalPostId: null },
      // The post carries the clip version whose video goes out, for the review history.
      data: { status: 'PUBLISHING', errorMessage: null, clipVersion: clip.currentVersion, publishAttempts: { increment: 1 } },
    });
    if (!claim.count) return null;
    return tx.publishAttempt.create({ data: { workspaceId, postId: id, startedAt: now, outcome: 'FAILED' }, select: { id: true } });
  });
  if (!claimed) {
    const current = await prisma.publishPost.findUnique({ where: { id } });
    return current ? { post: current, dispatched: false } : null;
  }
  const attemptNumber = post.publishAttempts + 1;

  /** Ends this try: updates the post and its attempt record together. */
  const finish = async (
    outcome: 'PUBLISHED' | 'SUBMITTED' | 'RETRY' | 'FAILED' | 'UNCONFIRMED',
    data: Prisma.PublishPostUpdateInput,
    error?: { code: string; detail?: string | undefined; retryAt?: Date },
  ) => {
    const [updated] = await prisma.$transaction([
      prisma.publishPost.update({ where: { id }, data }),
      prisma.publishAttempt.update({
        where: { id: claimed.id },
        data: {
          finishedAt: new Date(), outcome,
          errorCode: error?.code ?? null, errorDetail: error?.detail ?? null, retryAt: error?.retryAt ?? null,
        },
      }),
      ...(outcome === 'PUBLISHED' || outcome === 'SUBMITTED'
        ? [prisma.socialAccount.update({ where: { id: post.socialAccountId }, data: { lastPublishedAt: new Date(), status: 'CONNECTED' } })]
        : []),
    ]);
    return { post: updated, dispatched: true };
  };
  /** A failure the platform certainly did not post: try again later, until the attempts run out. */
  const retryOrFail = (code: string, message: string, after?: Date) => {
    if (attemptNumber >= MAX_PUBLISH_ATTEMPTS) {
      return finish('FAILED', { status: 'FAILED', errorMessage: `${message} Gave up after ${attemptNumber} tries.` }, { code, detail: message });
    }
    const wait = after ?? new Date(Date.now() + retryDelayMs(attemptNumber));
    // An upload made ahead of its time keeps that time, so the retry never publishes it early.
    const retryAt = publishAt && publishAt > wait ? publishAt : wait;
    const detail = `${message} Trying again at ${clockUtc(retryAt)}.`;
    return finish('RETRY', { status: 'SCHEDULED', scheduledFor: retryAt, errorMessage: detail }, { code, detail, retryAt });
  };

  // A post goes out in HD while the month still has HD clips, and in standard quality with our mark after that.
  if (mediaUrl && clip.outputMp4Path) {
    await ensureCurrentBillingPeriod(prisma, workspaceId);
    if (await unlockHd(prisma, clip)) mediaUrl = signMedia(clip.outputMp4Path);
    else if (!(await allowsWatermark(prisma, clip.creatorId))) {
      const message = 'This campaign allows no added logos, and your HD clips without a watermark are used up this month. Every clip is without one on Starter.';
      return finish('FAILED', { status: 'FAILED', errorMessage: message }, { code: 'WATERMARK_NOT_ALLOWED', detail: message });
    }
  }

  if (credential && post.socialAccount.encryptedToken && mediaUrl) {
    // YouTube needs every upload's audience declared. Unless the platform admin sets
    // YOUTUBE_MADE_FOR_KIDS=yes, uploads are declared "not made for kids" (direct-video.ts).
    const youtubeAudience = process.env['YOUTUBE_MADE_FOR_KIDS']?.trim();
    if (credential.provider === 'youtube' && youtubeAudience && !['yes', 'no'].includes(youtubeAudience)) {
      console.warn('YOUTUBE_MADE_FOR_KIDS must be yes or no', id, youtubeAudience);
      const message = 'Posting to YouTube is paused. Contact support.';
      return finish('FAILED', { status: 'FAILED', errorMessage: message }, { code: 'YOUTUBE_AUDIENCE_SETTING', detail: message });
    }
    const validation = validatePostForPlatform({ platform: post.platform, durationSec: clip.durationSec, captionText: post.captionText });
    if (!validation.valid) {
      const message = validation.errors.join(' ');
      return finish('FAILED', { status: 'FAILED', errorMessage: message }, { code: 'INVALID_FOR_PLATFORM', detail: message });
    }
    let refreshed: DirectCredential;
    try {
      refreshed = await refreshAccount(prisma, post.socialAccountId, post.socialAccount.encryptedToken, credential);
    } catch (error) {
      console.warn('Social token refresh failed', id, errorText(error));
      await prisma.socialAccount.update({ where: { id: post.socialAccountId }, data: { status: 'NEEDS_RECONNECT' } });
      const message = 'Reconnect the social account and retry.';
      return finish('FAILED', { status: 'FAILED', errorMessage: message }, { code: 'TOKEN_REFRESH_FAILED', detail: message });
    }
    try {
      const visibility = (VISIBILITIES as readonly string[]).includes(post.socialAccount.visibility) ? post.socialAccount.visibility as Visibility : 'public';
      // The clip's still frame as the Reel's cover; Instagram fetches it while processing, well within the hour.
      const coverUrl = credential.provider === 'instagram' && storage && clip.thumbnailKey
        ? createPresignedS3Url({ config: storage, method: 'GET', objectKey: clip.thumbnailKey, expiresSec: 3600 }) : undefined;
      const remoteId = await submitDirectVideo(refreshed, mediaUrl, post.captionText, visibility, {
        ...(publishAt ? { publishAt } : {}), ...(coverUrl ? { coverUrl } : {}),
        ...(credential.provider === 'instagram' && isTrialReelGraduation(post.socialAccount.trialReels) ? { trialReel: post.socialAccount.trialReels } : {}),
      });
      // The clip's still frame as the YouTube thumbnail; a refusal (unverified channel) does not undo the post.
      const thumbnail = credential.provider === 'youtube' && storage && clip.thumbnailKey
        ? await setYouTubeThumbnail(refreshed, remoteId, createPresignedS3Url({ config: storage, method: 'GET', objectKey: clip.thumbnailKey, expiresSec: 600 }))
        : null;
      const thumbnailNote = thumbnail === 'REFUSED'
        ? { code: 'THUMBNAIL_NOT_ALLOWED', detail: 'Posted with YouTube\'s own thumbnail: custom thumbnails need a verified YouTube channel.' }
        : thumbnail === 'FAILED' ? { code: 'THUMBNAIL_FAILED', detail: 'Posted with YouTube\'s own thumbnail: ours could not be sent.' } : undefined;
      return finish('SUBMITTED', {
        status: 'SUBMITTED', executionMode: 'LIVE_OAUTH', directProvider: credential.provider, externalPostId: remoteId, publishedAt: null,
        ...(credential.provider === 'tiktok' && !isTikTokDirectPostEnabled() ? { errorMessage: 'Open your TikTok inbox to finish publishing.' } : {}),
        ...(publishAt ? { errorMessage: null } : {}),
      }, thumbnailNote);
    } catch (error) {
      if (error instanceof NotPostedError) {
        console.warn('Direct publish was refused', id, credential.provider, error.code, errorText(error));
        if (error.options.reconnect) await prisma.socialAccount.update({ where: { id: post.socialAccountId }, data: { status: 'NEEDS_RECONNECT' } });
        // The worker only picks up approved clips; others would wait on the schedule for ever.
        if (error.options.temporary && clip.approvalStatus === 'APPROVED') return retryOrFail(error.code, error.message, error.options.retryAt);
        return finish('FAILED', { status: 'FAILED', errorMessage: error.message }, { code: error.code, detail: error.message });
      }
      console.warn('Direct publish was not confirmed', id, credential.provider, errorText(error));
      // A provider may have accepted the post before the response failed, so this is never retried
      // automatically. A person checks the destination first.
      return finish('UNCONFIRMED', { status: 'FAILED', errorMessage: UNCONFIRMED_MESSAGE }, { code: 'DIRECT_UNCONFIRMED', detail: UNCONFIRMED_MESSAGE });
    }
  }

  const dispatch = await dispatchSocialPublish({
    platform: post.platform,
    accountHandle: post.socialAccount.accountHandle,
    encryptedToken: post.socialAccount.encryptedToken,
    captionText: post.captionText,
    idempotencyKey: post.idempotencyKey,
    mediaUrl,
    durationSec: clip.durationSec,
    visibility: post.socialAccount.visibility,
  });
  if (dispatch.success) {
    return finish(dispatch.status === 'PUBLISHED_SANDBOX' ? 'PUBLISHED' : 'SUBMITTED', {
      status: dispatch.status, executionMode: dispatch.executionMode, externalPostId: dispatch.externalPostId ?? null,
      publishedAt: dispatch.status === 'PUBLISHED_SANDBOX' ? new Date() : null,
    });
  }
  const message = dispatch.errorMessage ?? 'Publishing failed.';
  if (dispatch.retryable) return retryOrFail(dispatch.errorCode ?? 'RETRYABLE', message);
  if (dispatch.needsReconciliation) {
    return finish('UNCONFIRMED', { status: 'PUBLISHING', executionMode: dispatch.executionMode, errorMessage: message },
      { code: dispatch.errorCode ?? 'UNCONFIRMED', detail: message });
  }
  return finish('FAILED', { status: 'FAILED', executionMode: dispatch.executionMode, errorMessage: message },
    { code: dispatch.errorCode ?? 'REJECTED', detail: message });
}

/**
 * A post left in PUBLISHING this long lost its worker (crash, restart) or is waiting on a provider that
 * never answered. Longer than any single publish attempt, including large uploads and X processing.
 */
export const PUBLISHING_STALE_MS = 30 * 60_000;

/**
 * Ends stale PUBLISHING claims as FAILED with a "check the destination" message. They are not retried
 * automatically, because the provider may already have published them.
 */
export async function releaseStalePublishing(prisma: PrismaClient, workspaceId: string, now = new Date()) {
  const released = await prisma.publishPost.updateMany({
    where: { workspaceId, status: 'PUBLISHING', updatedAt: { lt: new Date(now.getTime() - PUBLISHING_STALE_MS) } },
    data: { status: 'FAILED', errorMessage: UNCONFIRMED_MESSAGE },
  });
  return released.count;
}

/**
 * While posting is paused, decides what happens to a post something tried to send. Held posts say why they wait
 * and go out on resume:
 * - approved by a person to go out now (AWAITING_APPROVAL on an approved clip): moved to the schedule at its
 *   time, or now, so the worker posts it on resume;
 * - SCHEDULED and due: keeps its place on the schedule;
 * - an automatic post on a clip nobody approved (campaign auto-posting): stays as it is, marked, and the resume
 *   sweep (releaseHeldPosts) sends it through the normal checks again.
 * Anything else is not held: a TikTok post that only a person can send to the inbox, a FAILED post (it may be
 * live if its upload was not confirmed, so it is never put on the schedule), or a post set for a later time.
 * Those are left untouched; the caller is only told posting is paused.
 */
async function holdForPause(
  prisma: PrismaClient, post: Prisma.PublishPostGetPayload<{ include: { clipJob: true; socialAccount: true } }>, now: Date, inboxOnly: boolean,
) {
  const clip = post.clipJob;
  const where = { id: post.id, workspaceId: post.workspaceId, externalPostId: null };
  const ready = clip.executionStatus === 'COMPLETED' && clip.compliancePassed;
  let held = 0;
  if (inboxOnly || post.externalPostId) {
    held = 0;
  } else if (ready && clip.approvalStatus === 'APPROVED' && post.status === 'AWAITING_APPROVAL') {
    held = (await prisma.publishPost.updateMany({
      where: { ...where, status: 'AWAITING_APPROVAL' },
      data: { status: 'SCHEDULED', scheduledFor: post.scheduledFor && post.scheduledFor > now ? post.scheduledFor : now, errorMessage: PAUSED_MESSAGE },
    })).count;
  } else if (post.status === 'SCHEDULED' && post.scheduledFor && post.scheduledFor <= now) {
    held = (await prisma.publishPost.updateMany({ where: { ...where, status: 'SCHEDULED' }, data: { errorMessage: PAUSED_MESSAGE } })).count;
  } else if (ready && clip.approvalStatus === 'AWAITING_APPROVAL' && post.status === 'AWAITING_APPROVAL' &&
    clip.campaignAutoPublish && clip.campaignEvaluatedAt && post.socialAccount.autoPublishApproved) {
    held = (await prisma.publishPost.updateMany({ where: { ...where, status: 'AWAITING_APPROVAL' }, data: { errorMessage: PAUSED_MESSAGE } })).count;
  }
  const { clipJob: _clip, socialAccount: _account, ...current } = post;
  if (inboxOnly) return current;
  const fresh = (await prisma.publishPost.findUnique({ where: { id: post.id } })) ?? current;
  return { ...fresh, errorMessage: held ? PAUSED_MESSAGE : PAUSED_RETRY_MESSAGE };
}

/**
 * After posting resumes: automatic posts the pause held without a schedule (see holdForPause) go through the
 * normal posting checks again, oldest first. Runs once right after resume and again on every worker upkeep
 * tick, so a restart part-way or a long backlog still finishes. A post loses the pause note only once it was
 * really tried with posting on; if posting is paused again meanwhile, the rest keep it for the next resume.
 * Scheduled posts need nothing here; the worker picks them up.
 */
export async function releaseHeldPosts(
  prisma: PrismaClient, send: (postId: string, workspaceId: string) => Promise<unknown>, take = 500, workspaceId?: string,
) {
  if (await postingPaused(prisma)) return 0;
  const held = await prisma.publishPost.findMany({
    where: { status: 'AWAITING_APPROVAL', errorMessage: PAUSED_MESSAGE, externalPostId: null, ...(workspaceId ? { workspaceId } : {}) },
    orderBy: { updatedAt: 'asc' }, take, select: { id: true, workspaceId: true },
  });
  let released = 0;
  for (const post of held) {
    if (await postingPaused(prisma)) break;
    try {
      await send(post.id, post.workspaceId);
    } catch (error) {
      console.error('Releasing a held post failed', post.id, errorText(error));
    }
    // Paused again while this one was tried: it may have been held again, so its note stays.
    if (await postingPaused(prisma)) break;
    // Not eligible any more (for example, a person rejected the clip): it stays for review, without the note.
    await prisma.publishPost.updateMany({
      where: { id: post.id, status: 'AWAITING_APPROVAL', errorMessage: PAUSED_MESSAGE },
      data: { errorMessage: null },
    });
    released += 1;
  }
  return released;
}

export async function reconcileSubmittedPosts(prisma: PrismaClient, workspaceId: string) {
  await releaseStalePublishing(prisma, workspaceId);
  const submitted = await prisma.publishPost.findMany({
    where: { workspaceId, status: 'SUBMITTED', externalPostId: { not: null } },
    orderBy: { updatedAt: 'asc' }, take: 25,
  });
  if (!submitted.length) return;
  for (const post of submitted) {
    // Only posts sent through a direct platform connection can be checked.
    if (!post.directProvider) continue;
    const current = await prisma.socialAccount.findUnique({ where: { id: post.socialAccountId } });
    const encrypted = current?.encryptedToken;
    const direct = readDirectCredential(encrypted ?? null);
    const where = { id: post.id, workspaceId, status: 'SUBMITTED' };
    if (!direct || !encrypted || direct.provider !== post.directProvider) {
      await prisma.publishPost.updateMany({ where, data: { errorMessage: 'Reconnect this social account so we can confirm the post.' } });
      continue;
    }
    try {
      const refreshed = await refreshAccount(prisma, post.socialAccountId, encrypted, direct);
      const status = await getDirectVideoStatus(refreshed, post.externalPostId!);
      if (status === 'finish-instagram') {
        // Making an uploaded Reel live is posting: it waits while posting is paused.
        if (await postingPaused(prisma)) continue;
        const claim = await prisma.publishPost.updateMany({ where, data: { status: 'PUBLISHING' } });
        if (!claim.count) continue;
        try {
          const id = await finishInstagramVideo(refreshed, post.externalPostId!);
          await prisma.publishPost.update({ where: { id: post.id }, data: { status: 'PUBLISHED_LIVE', externalPostId: id, publishedAt: new Date() } });
        } catch (error) {
          console.warn('Instagram publish step failed', post.id, errorText(error));
          // Back to SUBMITTED so the next reconcile pass checks the container again.
          await prisma.publishPost.updateMany({
            where: { id: post.id, status: 'PUBLISHING' },
            data: { status: 'SUBMITTED', errorMessage: 'We\'re confirming this post on Instagram.' },
          });
        }
      } else {
        await prisma.publishPost.updateMany({
          where,
          data: status === 'published' ? { status: 'PUBLISHED_LIVE', publishedAt: new Date(), errorMessage: null }
            : status === 'failed' ? { status: 'FAILED', errorMessage: 'The platform could not publish this clip.' }
              : { updatedAt: new Date(), ...(status === 'inbox' ? { errorMessage: 'Open your TikTok inbox to finish publishing.' } : {}) },
        });
      }
    } catch {
      await prisma.publishPost.updateMany({
        where, data: { updatedAt: new Date(), errorMessage: 'Could not check the platform. We\'ll try again automatically.' },
      });
    }
  }
}

/**
 * Moves (or, with null, cancels) a post the platform is set to publish later. Cancelling keeps a YouTube
 * video private on the channel and deletes an unpublished Facebook Reel, so neither goes live. Returns an
 * error to show, or null when done.
 */
export async function changePlatformSchedule(prisma: PrismaClient, postId: string, workspaceId: string, at: Date | null): Promise<string | null> {
  const post = await prisma.publishPost.findFirst({ where: { id: postId, workspaceId }, include: { socialAccount: true } });
  const platform = post ? schedulingPlatform(post) : null;
  if (!post || !platform) return 'This post is no longer waiting to go live.';
  if (at && at.getTime() < Date.now() + YOUTUBE_MIN_LEAD_MS) {
    return `This post is already on ${platform} waiting to go live. Pick a time at least 20 minutes ahead, or cancel it.`;
  }
  const credential = readDirectCredential(post.socialAccount.encryptedToken);
  if (!credential || credential.provider !== post.directProvider || !post.socialAccount.encryptedToken) return `Reconnect this ${platform} account first.`;
  try {
    const refreshed = await refreshAccount(prisma, post.socialAccountId, post.socialAccount.encryptedToken, credential);
    if (credential.provider === 'facebook') await updateFacebookSchedule(refreshed, post.externalPostId!, at);
    else await updateYouTubeSchedule(refreshed, post.externalPostId!, at);
  } catch (error) {
    console.warn('Platform schedule change failed', postId, credential.provider, errorText(error));
    return credential.provider === 'facebook'
      ? 'Facebook did not accept the change. Try again, or change it in Meta Business Suite.'
      : 'YouTube did not accept the change. Try again, or change it in YouTube Studio.';
  }
  await prisma.publishPost.update({ where: { id: post.id }, data: at
    ? { scheduledFor: at }
    : { status: 'CANCELLED', errorMessage: credential.provider === 'facebook'
      ? 'Removed from Facebook before it went live.'
      : 'Uploaded, but kept private on YouTube: it will not go live.' } });
  return null;
}

/** Logged with every publishing decision; bump it when the way posts compete for daily slots changes. */
export const PUBLISH_POLICY_VERSION = 'publish-ts-v1';
/** Clips scoring below this on compliance never win a slot through exploration (they post after the rest). */
const EXPLORATION_COMPLIANCE_FLOOR = 70;

export interface PublishCandidate {
  id: string;
  platform: string;
  clipJob: { id: string; creatorId: string; priority: number | null; complianceScore: number; highlight: { totalScore: number } | null };
}

/**
 * Order ready posts for publishing (docs/RANKING_FUNNEL_RESEARCH.md, Phase 3). Without a daily limit, or when
 * every post of a creator fits today's remaining slots, the order is by predicted engagement. When posts
 * compete for a campaign's `maxPostsPerDay`, the workspace's `explorationLevel` Thompson-samples which ones
 * take today's slots (only the upper half by value is sampled; clips under the compliance floor never are),
 * and each post given a slot is logged as a PUBLISH RankDecision with its Monte Carlo propensity. Posts left
 * out are deferred to the next day by publishClipPost as before.
 */
export async function rankPostsForPublishing(prisma: PrismaClient, workspaceId: string, posts: readonly PublishCandidate[],
  now = new Date(), random: () => number = Math.random): Promise<string[]> {
  if (posts.length < 2) return posts.map((p) => p.id);
  const clipIds = [...new Set(posts.map((p) => p.clipJob.id))];
  const [workspace, decisions] = await Promise.all([
    prisma.workspace.findUnique({ where: { id: workspaceId }, select: { explorationLevel: true } }),
    prisma.rankDecision.findMany({ where: { clipId: { in: clipIds }, stage: 'CHOOSE' }, orderBy: { createdAt: 'desc' }, select: { clipId: true, featuresJson: true } }),
  ]);
  const level = (EXPLORATION_LEVELS as readonly string[]).includes(workspace?.explorationLevel ?? '') ? workspace!.explorationLevel as ExplorationLevel : 'OFF';
  // PredEngagement: the engagement the clip was chosen with, else its Total Value, else its rule score.
  const chosenWith = new Map<string, number>();
  for (const d of decisions) {
    if (chosenWith.has(d.clipId)) continue;
    try {
      const engagement = (JSON.parse(d.featuresJson) as { totalValue?: { engagement?: unknown } }).totalValue?.engagement;
      if (typeof engagement === 'number') chosenWith.set(d.clipId, engagement);
    } catch { /* unreadable features: fall back below */ }
  }
  // Posts with no value at all (clips made by hand, or before Phase 3) go after the rest and are never sampled.
  const knownValue = (p: PublishCandidate) => chosenWith.get(p.clipJob.id) ?? p.clipJob.priority ?? (p.clipJob.highlight ? p.clipJob.highlight.totalScore / 100 : null);
  const valueOf = (p: PublishCandidate) => knownValue(p) ?? -1;

  const byCreator = new Map<string, PublishCandidate[]>();
  for (const p of posts) (byCreator.get(p.clipJob.creatorId) ?? byCreator.set(p.clipJob.creatorId, []).get(p.clipJob.creatorId)!).push(p);
  const groups: { best: number; ids: string[] }[] = [];
  const dayStart = utcDayStart(now);
  for (const [creatorId, group] of byCreator) {
    const eligible = group.filter((p) => p.clipJob.complianceScore >= EXPLORATION_COMPLIANCE_FLOOR && knownValue(p) !== null);
    const floor = group.filter((p) => !eligible.includes(p)).sort((a, b) => valueOf(b) - valueOf(a));
    const slots = await remainingDailySlots(prisma, workspaceId, creatorId, now);
    const values = eligible.map(valueOf);
    if (slots === null || group.length <= slots) {
      const ordered = [...eligible].sort((a, b) => valueOf(b) - valueOf(a));
      groups.push({ best: Math.max(...group.map(valueOf)), ids: [...ordered, ...floor].map((p) => p.id) });
      continue;
    }
    const sampled = thompsonOrder(values, slots, EXPLORATION_SD[level], random);
    const ordered = sampled.order.map((i) => eligible[i]!);
    groups.push({ best: Math.max(...group.map(valueOf)), ids: [...ordered, ...floor].map((p) => p.id) });
    // Log each post that got one of today's slots, once a day.
    const logged = new Set((await prisma.rankDecision.findMany({
      where: { workspaceId, stage: 'PUBLISH', createdAt: { gte: dayStart }, clipId: { in: eligible.map((p) => p.clipJob.id) } },
      select: { featuresJson: true },
    })).map((d) => { try { return (JSON.parse(d.featuresJson) as { postId?: string }).postId; } catch { return undefined; } }));
    const winners = sampled.order.slice(0, slots).filter((i) => !logged.has(eligible[i]!.id));
    if (winners.length) {
      await prisma.rankDecision.createMany({ data: winners.map((i) => ({
        workspaceId, clipId: eligible[i]!.clipJob.id, stage: 'PUBLISH', policyVersion: PUBLISH_POLICY_VERSION,
        predictedValue: values[i]!, propensity: sampled.propensities[i]!, explored: sampled.explored[i]!,
        featuresJson: JSON.stringify({ postId: eligible[i]!.id, platform: eligible[i]!.platform, slots, candidates: eligible.length, exploration: level, value: values[i] }),
      })) });
    }
  }
  return groups.sort((a, b) => b.best - a.best).flatMap((g) => g.ids);
}
