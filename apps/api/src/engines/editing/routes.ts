import { recordingLanguage } from '@clip-network/shared';
import { storageRefusal } from '../../services/storage-limit.js';
import { createHash, randomBytes } from 'node:crypto';
import { createCreatorWithinPlan } from './creator-limit.js';
import { deleteClip, removeCreator, removeDeletedMedia } from '../../services/clip-deletion.js';
import { s3RetentionStorage } from '../../services/media-retention.js';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { ClipJob, Prisma, PrismaClient } from '@prisma/client';
import {
  BulkClipActionRequestSchema,
  ClipListQuerySchema,
  ClipDecisionRequestSchema,
  ClientDecisionRequestSchema,
  CreateClipVersionRequestSchema,
  FixChecksRequestSchema,
  RegenerateClipRequestSchema,
  CreateCreatorRequestSchema,
  evaluateClipCompliance,
  IngestStreamRequestSchema,
  RegisterSourceVideoSchema,
  SpokenLanguageSchema,
  type ClipEdits,
  clipLengthsFor,
  DEFAULT_SCORE_WEIGHTS,
  type ScoreWeights,
  UpdateScoringProfileRequestSchema,
  DEFAULT_EDITING_STYLE_ID,
  DEFAULT_EDITING_STYLE_SPEC,
  PLAIN_STYLE_ID,
  type EditingStyleSpec,
  type LayoutMode,
  LayoutModeSchema,
  isClipDislikeReason,
} from '@clip-network/shared';
import { planStyle, resolveStyle, styleForClip, styleRefusal } from './editing-styles.js';
import {
  alignTranscriptToSpeechWindows,
  assToWebVtt,
  buildAutoSfxCuesForCuts,
  buildWordSyncedAss,
  type EditCheck, scoreViralPotential,
} from '@clip-network/clip-engine';
import { assertPublicUrl, requireAuth, requirePermission, type AuthContext } from '../../auth.js';
import { roleCan } from '../../permissions.js';
import { clipFile, hdStanding, unlockHd } from '../../services/hd-clips.js';
import { SharedRateLimiter } from '../../services/rate-limit.js';
import { MAX_SOURCE_BYTES, renderStoredClip } from './render-clip.js';
import { checkFixPlanForClip, loadCurrentVersion, storyBeatsForClip } from './check-fixes.js';
import { bulkTotals, type BulkDecisionOutcome } from './bulk-totals.js';
import { getHighlightLlmConfig } from '../../integrations/llm-highlights.js';
import {
  createClipVersion, listClipVersions, recordReview, REVIEWER_REJECTED_MESSAGE, VersionConflictError,
} from './clip-versions.js';
import { ensureRoutePosts, schedulingPlatform, TIKTOK_INBOX_NEXT_STEP } from '../distribution/publish-clip.js';
import { PAUSED_MESSAGE, postingPaused } from '../../services/posting-pause.js';
import { isTikTokDirectPostEnabled } from '../../integrations/direct-social.js';
import { validatePostForPlatform } from '../../integrations/publishing.js';
import { clipTrends, creatorTrends, postCaption } from '../trends/index.js';
import {
  buildSourceBundlePrefix,
  buildTenantClipObjectKey,
  createPresignedS3Url,
  getS3StorageConfig,
} from '../../integrations/storage.js';
import { automationRefusal, effectivePlan, ensureCurrentBillingPeriod, planLimitError, rechargeClipQuota, reserveClipQuota, watchingAllowed } from '../../billing-period.js';
import { clipEstimate } from './clip-estimate.js';
import { linkNewCreator } from '../distribution/default-routes.js';

/** Platform names as people write them, for messages. */
/** Kinds of channel video (ChannelVideo.kind): the tabs of a channel page. */
export const VIDEO_KINDS = ['VIDEO', 'STREAM', 'SHORT', 'LIVE'] as const;
export type VideoKind = typeof VIDEO_KINDS[number];

const BEING_WORKED_ON = ['LIVE', 'FINALIZING', 'DETECTED', 'PROCESSING'];
/** Every recording is in exactly one of these, so their counts add up to the whole library. */
const RECORDING_STATES = {
  pick: { highlights: { some: PICKABLE_MOMENT } },
  working: { detectionStatus: { in: BEING_WORKED_ON }, highlights: { none: PICKABLE_MOMENT } },
  done: { detectionStatus: { notIn: BEING_WORKED_ON }, highlights: { none: PICKABLE_MOMENT } },
};
type RecordingState = keyof typeof RECORDING_STATES;
const PLATFORM_NAMES: Record<string, string> = { TWITCH: 'Twitch', YOUTUBE: 'YouTube', KICK: 'Kick' };
import { isCreatorPlatformUrl, resolveSourceConnectorWorkspace } from '../../integrations/source-connector.js';
import { allowedPlatforms } from '../distribution/campaign-limits.js';
import { campaignHashtagsForClip, evaluateClipCampaigns, syncCreatorDefaultCampaign } from '../campaign/service.js';
import { scanWorkspaceChannels } from './channel-monitor.js';
import { BEING_MADE, cancelClip, clipMoment, readTranscript, reclaimMoment, REQUESTED_ATTEMPT_AT, waitsForRequest } from './source-automation.js';
import { planRecordingSeries, ungroupSeries } from './clip-series.js';
import { refreshCreatorProfile } from './channel-profile.js';
import { embedFor, fetchSourceVideoStats } from './video-details.js';
import { PICKABLE_MOMENT, signedThumbnail, VIDEO_CLIP_POST_SELECT, VIDEO_CLIP_SELECT, videoClipView } from './video-clip-view.js';
import { SAFE_SOCIAL_ACCOUNT, scheduleProblem, type ExecutePublishPost, type LogAudit, type TrackConversion } from '../shared.js';

/**
 * Editing engine routes: tagged creators, the channel monitor (detected recordings and source uploads),
 * and clips (ingest, render lifecycle, review decision, media and captions).
 */
type Deps = {
  logAudit: LogAudit;
  trackConversion: TrackConversion;
  executePublishPost: ExecutePublishPost;
  /** Asks the campaign engine to run soon, so results appear without waiting for the next worker tick. */
  kickCampaignEngine: () => void;
};

class QuotaExhausted extends Error {}
const quotaExhaustedMessage = 'The monthly clip limit is used up. Upgrade the plan to retry this clip.';
const ARCHIVED_MESSAGE = 'This clip is archived. Bring it back from the archive first.';

/**
 * The clip list reviewers work from: highest Total Value first (ClipJob.priority, set when analysis chose
 * the clip), newest first among equals, and clips without a value (made by hand, or before Phase 3) last.
 */
export const REVIEW_ORDER: Prisma.ClipJobOrderByWithRelationInput[] = [{ priority: { sort: 'desc', nulls: 'last' } }, { createdAt: 'desc' }];

/** Review states that still wait for a person: the approval queue and the Home "waiting for you" count. */
const AWAITING_REVIEW = ['AWAITING_APPROVAL', 'NEEDS_REVIEW'];

/** Post states that reached the platform. Must match POSTED in apps/web/src/lib/momentum.ts. */
const POSTED_STATUSES = ['PUBLISHED_LIVE', 'PUBLISHED_SANDBOX', 'SUBMITTED', 'PUBLISHED'];

/**
 * Recording states the Home page counts as work in progress (apps/web/src/app/dashboard/page.tsx `working`):
 * being broadcast, finalized or analysed, or found and not yet failed.
 */
const RECORDING_WORKING_STATES = ['LIVE', 'FINALIZING', 'PROCESSING'];

/** How far back the summary sends approval and post times, enough for the week tally and a long streak. */
const SUMMARY_HISTORY_DAYS = 90;

/**
 * The light clip list (GET /api/v1/clips?view=list): only what the list pages read, with no large text columns
 * (render scripts, logs, reports) and no social account on posts. Keep in step with the pages listed in the
 * route's comment when they start reading a new field.
 */
const CLIP_LIST_SELECT = {
  id: true, title: true, creatorId: true, sourceVideoId: true, durationSec: true, startSec: true, endSec: true,
  executionStatus: true, approvalStatus: true, approvedAt: true, archivedAt: true, createdAt: true, updatedAt: true,
  compliancePassed: true, complianceScore: true, outputFormat: true, rating: true, ratingReason: true, qualityIssue: true, errorMessage: true,
  campaignStatus: true, currentVersion: true, transcript: true, thumbnailKey: true,
  creator: { select: { id: true, displayName: true, avatarUrl: true } },
  sourceVideo: { select: { id: true, title: true, videoUrl: true, thumbnailUrl: true } },
  // scheduledFor and errorMessage let the Clips library show "Scheduled Thu 18:00" and why a post failed without
  // loading each clip. Only this light list sends them; the full list (no view) is left exactly as it was.
  publishPosts: { select: { id: true, platform: true, status: true, publishedAt: true, scheduledFor: true, errorMessage: true } },
  highlight: { select: { totalScore: true, category: true, scoresJson: true, reason: true, reasonsJson: true, rankedBy: true } },
  // Part N of a numbered series, for the card's "Part 2/4" label.
  seriesPart: true, series: { select: { id: true, title: true, partCount: true } },
} satisfies Prisma.ClipJobSelect;

type StoredHighlight = { totalScore: number; category: string; scoresJson: string; reason: string | null; reasonsJson: string | null; rankedBy: string };

/** The words of a clip search, lower-cased; at most 8, so one search stays a bounded query. */
export function clipSearchWords(query: string) {
  return query.toLowerCase().split(/\s+/).map((word) => word.trim()).filter(Boolean).slice(0, 8);
}

/** Clips with this word in the title, what is said, the creator's name or why the moment was picked. */
function clipWordFilter(word: string, insensitive: boolean): Prisma.ClipJobWhereInput {
  const has = insensitive ? { contains: word, mode: 'insensitive' as const } : { contains: word };
  return { OR: [
    { title: has }, { transcript: has }, { id: has }, { creator: { displayName: has } },
    { highlight: { OR: [{ reason: has }, { category: has }, { reasonsJson: has }] } },
  ] };
}

/**
 * Seconds into the clip where the first searched word is said, placed by where it falls in the transcript (close
 * for speech); null when every word is in the title or none is in the transcript. Pure.
 */
export function saidAtSec(title: string, transcript: string, durationSec: number, words: string[]): number | null {
  const lowerTitle = title.toLowerCase();
  if (!words.length || !transcript || words.every((word) => lowerTitle.includes(word))) return null;
  const said = transcript.toLowerCase();
  const at = words.map((word) => said.indexOf(word)).filter((i) => i >= 0).sort((a, b) => a - b)[0];
  return at === undefined ? null : (at / said.length) * durationSec;
}

/** A clip's pick score as the clip lists show it, with the stored JSON read. Same for the full and the light list. */
function highlightView(highlight: StoredHighlight | null) {
  return highlight ? {
    totalScore: highlight.totalScore, category: highlight.category, rankedBy: highlight.rankedBy, reason: highlight.reason,
    scores: JSON.parse(highlight.scoresJson) as Record<string, number>,
    reasons: highlight.reasonsJson ? JSON.parse(highlight.reasonsJson) as Record<string, string> : {},
  } : null;
}

/** Fetches the channel's profile photo, waiting at most a few seconds so saving stays responsive. */
async function withChannelPhoto<T extends { id: string; platform: string; channelUrl: string; avatarUrl: string | null }>(prisma: PrismaClient, creator: T): Promise<T> {
  if (process.env['NODE_ENV'] === 'test') return creator;
  const profile = await Promise.race([
    refreshCreatorProfile(prisma, creator),
    new Promise<null>((resolve) => setTimeout(resolve, 6_000, null)),
  ]);
  return profile?.avatarUrl ? { ...creator, avatarUrl: profile.avatarUrl } : creator;
}

export function registerEditingRoutes(app: FastifyInstance, prisma: PrismaClient, deps: Deps) {
  const { logAudit, trackConversion, executePublishPost, kickCampaignEngine } = deps;

  // ============================================================================
  // Tenant-Scoped Creator Accounts
  // ============================================================================

  app.get('/api/v1/creators', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'VIEWER');
    if (!ctx) return;
    // Clip and recording counts come from two grouped counts over this workspace's rows: Prisma's _count joins a
    // count over every workspace's clips. Same _count shape as before; Home asks for this on every poll.
    const [creators, clipCounts, videoCounts] = await Promise.all([
      prisma.creatorAccount.findMany({
        where: { workspaceId: ctx.workspaceId, removedAt: null },
        include: { routes: { include: { socialAccount: SAFE_SOCIAL_ACCOUNT } } },
        orderBy: { createdAt: 'desc' },
      }),
      prisma.clipJob.groupBy({ by: ['creatorId'], where: { workspaceId: ctx.workspaceId }, _count: { _all: true } }),
      prisma.channelVideo.groupBy({ by: ['creatorId'], where: { workspaceId: ctx.workspaceId }, _count: { _all: true } }),
    ]);
    const clipsOf = new Map(clipCounts.map((row) => [row.creatorId, row._count._all]));
    const videosOf = new Map(videoCounts.map((row) => [row.creatorId, row._count._all]));
    const automation = await watchingAllowed(prisma, ctx.workspaceId);
    return {
      success: true,
      data: creators.map((c) => ({
        ...c,
        // The stored choice stays for an upgrade; what shows is what happens now.
        watchNewRecordings: c.watchNewRecordings && automation,
        _count: { clips: clipsOf.get(c.id) ?? 0, channelVideos: videosOf.get(c.id) ?? 0 },
        tags: JSON.parse(c.tagsJson) as string[],
        requiredTopics: JSON.parse(c.requiredTopicsJson) as string[],
        bannedKeywords: JSON.parse(c.bannedKeywordsJson) as string[],
      })),
    };
  });

  app.post('/api/v1/creators', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'MEMBER');
    if (!ctx) return;
    const parsed = CreateCreatorRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ success: false, error: parsed.error.flatten() });
    }
    const workspace = await prisma.workspace.findUnique({ where: { id: ctx.workspaceId } });
    const effective = await effectivePlan(prisma, workspace);
    const { plan } = effective;
    // The workspace's own "Uploads" creator (UPLOAD_PLATFORM) is not a channel and does not count.
    const currentCount = await prisma.creatorAccount.count({ where: { workspaceId: ctx.workspaceId, platform: { not: 'UPLOAD' }, removedAt: null } });
    if (currentCount >= plan.maxCreators) {
      return reply.status(402).send({
        success: false,
        errorCode: 'PLAN_LIMIT_REACHED',
        error: planLimitError(effective, `Your ${plan.name} plan allows up to ${plan.maxCreators} creators. Upgrade to add more.`),
      });
    }

    const d = parsed.data;
    if (d.editingStyleId && !(await resolveStyle(prisma, ctx.workspaceId, d.editingStyleId))) {
      return reply.status(400).send({ success: false, error: 'Choose an available editing style.' });
    }
    const styleLimit = await styleRefusal(prisma, ctx.workspaceId, d.editingStyleId);
    if (styleLimit) return reply.status(402).send(styleLimit);
    const urlCheck = await assertPublicUrl(d.channelUrl);
    if (!urlCheck.safe) {
      return reply.status(400).send({
        success: false,
        errorCode: 'SSRF_BLOCKED',
        error: urlCheck.reason,
      });
    }
    if (!isCreatorPlatformUrl(d.platform, d.channelUrl)) {
      return reply.status(400).send({ success: false, errorCode: 'CHANNEL_URL_PLATFORM', error: `Use a ${PLATFORM_NAMES[d.platform] ?? d.platform} channel link for this creator.` });
    }
    const duplicate = await prisma.creatorAccount.findFirst({
      where: { workspaceId: ctx.workspaceId, platform: d.platform, handle: d.handle.toLowerCase(), removedAt: null }, select: { id: true, displayName: true },
    });
    if (duplicate) {
      return reply.status(409).send({ success: false, errorCode: 'CREATOR_EXISTS', error: 'This channel is already in your workspace.', data: duplicate });
    }
    const added = await createCreatorWithinPlan(prisma, ctx.workspaceId, plan.maxCreators, {
        workspaceId: ctx.workspaceId,
        handle: d.handle.toLowerCase(),
        displayName: d.displayName,
        platform: d.platform,
        channelUrl: d.channelUrl,
        tagsJson: JSON.stringify(d.tags),
        requiredTopicsJson: JSON.stringify(d.requiredTopics),
        bannedKeywordsJson: JSON.stringify(d.bannedKeywords),
        disallowLogos: d.disallowLogos,
        defaultLayout: d.defaultLayout,
        defaultCaptionStyle: d.defaultCaptionStyle,
        editingStyleId: d.editingStyleId ?? null,
        enableSfx: d.enableSfx,
        spokenLanguage: d.spokenLanguage,
        facecamCropJson: d.facecamCrop ? JSON.stringify(d.facecamCrop) : null,
    });
    // Another add took the last place between the check above and this one.
    if (!added) {
      return reply.status(402).send({
        success: false,
        errorCode: 'PLAN_LIMIT_REACHED',
        error: planLimitError(effective, `Your ${plan.name} plan allows up to ${plan.maxCreators} creators. Upgrade to add more.`),
      });
    }
    const created = await withChannelPhoto(prisma, added);
    await syncCreatorDefaultCampaign(prisma, created);
    // First-time setup: the first creator posts to every account already connected.
    await linkNewCreator(prisma, ctx.workspaceId, created.id);
    await logAudit(
      'CREATOR_TAGGED',
      'CreatorAccount',
      created.id,
      { handle: created.handle, platform: created.platform, tags: d.tags },
      ctx.workspaceId,
      ctx.userId,
    );
    return reply.status(201).send({
      success: true,
      data: {
        ...created,
        tags: d.tags,
        requiredTopics: d.requiredTopics,
        bannedKeywords: d.bannedKeywords,
      },
    });
  });

  app.get('/api/v1/creators/:id', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'VIEWER');
    if (!ctx) return;
    const { id } = request.params as { id: string };
    const creator = await prisma.creatorAccount.findFirst({
      where: { id, workspaceId: ctx.workspaceId, removedAt: null },
      include: {
        routes: { include: { socialAccount: SAFE_SOCIAL_ACCOUNT } },
        clips: { orderBy: { createdAt: 'desc' }, take: 20 },
      },
    });
    if (!creator) {
      return reply.status(404).send({ success: false, error: 'That creator no longer exists.' });
    }
    return {
      success: true,
      data: {
        ...creator,
        watchNewRecordings: creator.watchNewRecordings && await watchingAllowed(prisma, ctx.workspaceId),
        clipCount: await prisma.clipJob.count({ where: { creatorId: creator.id, workspaceId: ctx.workspaceId } }),
        tags: JSON.parse(creator.tagsJson) as string[],
        requiredTopics: JSON.parse(creator.requiredTopicsJson) as string[],
        bannedKeywords: JSON.parse(creator.bannedKeywordsJson) as string[],
      },
    };
  });

  /** Clip lengths a creator can have of its own (the workspace's Clip choice page also offers a custom range). */
  const CREATOR_CLIP_LENGTHS = ['AUTO', '15', '30', '45', '60', '90', '120'] as const;

  app.patch('/api/v1/creators/:id', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'MEMBER');
    if (!ctx) return;
    const { id } = request.params as { id: string };
    const existing = await prisma.creatorAccount.findFirst({
      where: { id, workspaceId: ctx.workspaceId, removedAt: null },
    });
    if (!existing) {
      return reply.status(404).send({ success: false, error: 'That creator no longer exists.' });
    }
    const body = (request.body ?? {}) as {
      displayName?: string;
      channelUrl?: string;
      requiredTopics?: string[];
      bannedKeywords?: string[];
      disallowLogos?: boolean;
      enableSfx?: boolean;
      /** Clip this channel's Shorts as they are found, instead of skipping them. */
      clipShorts?: boolean;
      autoMonitorEnabled?: boolean;
      spokenLanguage?: string;
      /** Built-in or saved style for this creator's new clips; null follows the workspace default. */
      editingStyleId?: string | null;
      /** Layout for this creator's new clips. */
      defaultLayout?: string;
      /** Clip length for this creator's new clips; null follows the workspace's Clip choice setting. */
      clipLengthPreset?: string | null;
    };
    if (body.defaultLayout !== undefined && !LayoutModeSchema.safeParse(body.defaultLayout).success) {
      return reply.status(400).send({ success: false, error: 'Pick one of the layouts offered.' });
    }
    if (body.clipLengthPreset !== undefined && body.clipLengthPreset !== null &&
      !CREATOR_CLIP_LENGTHS.includes(body.clipLengthPreset as (typeof CREATOR_CLIP_LENGTHS)[number])) {
      return reply.status(400).send({ success: false, error: 'Pick one of the clip lengths offered.' });
    }
    if (body.editingStyleId && !(await resolveStyle(prisma, ctx.workspaceId, body.editingStyleId))) {
      return reply.status(400).send({ success: false, error: 'That editing style no longer exists. Pick another one.' });
    }
    // The settings form sends the style it opened with, so only a new choice is checked.
    const styleLimit = body.editingStyleId === existing.editingStyleId ? null : await styleRefusal(prisma, ctx.workspaceId, body.editingStyleId);
    if (styleLimit) return reply.status(402).send(styleLimit);
    if (body.channelUrl !== undefined && (!(await assertPublicUrl(body.channelUrl)).safe ||!isCreatorPlatformUrl(existing.platform, body.channelUrl))) {
      return reply.status(400).send({ success: false, errorCode: 'CHANNEL_URL_PLATFORM', error: `Use a ${PLATFORM_NAMES[existing.platform] ?? existing.platform} channel link for this creator.` });
    }
    if (body.spokenLanguage !== undefined && !SpokenLanguageSchema.safeParse(body.spokenLanguage).success) {
      return reply.status(400).send({ success: false, error: 'Use auto or a language code such as en, ne or hi.' });
    }
    const channelChanged = Boolean(body.channelUrl && body.channelUrl !== existing.channelUrl);
    let updated = await prisma.creatorAccount.update({
      where: { id: existing.id },
      data: {
        ...(body.displayName ? { displayName: body.displayName } : {}),
        ...(channelChanged ? { channelUrl: body.channelUrl, discoveryCursor: null, sourceAccessError: null, avatarUrl: null } : {}),
        ...(body.requiredTopics ? { requiredTopicsJson: JSON.stringify(body.requiredTopics) } : {}),
        ...(body.bannedKeywords ? { bannedKeywordsJson: JSON.stringify(body.bannedKeywords) } : {}),
        ...(typeof body.disallowLogos === 'boolean' ? { disallowLogos: body.disallowLogos } : {}),
        ...(typeof body.enableSfx === 'boolean' ? { enableSfx: body.enableSfx } : {}),
        ...(typeof body.clipShorts === 'boolean' ? { clipShorts: body.clipShorts } : {}),
        ...(typeof body.autoMonitorEnabled === 'boolean' ? { autoMonitorEnabled: body.autoMonitorEnabled } : {}),
        ...(body.spokenLanguage ? { spokenLanguage: body.spokenLanguage } : {}),
        ...(body.editingStyleId !== undefined ? { editingStyleId: body.editingStyleId } : {}),
        ...(body.defaultLayout !== undefined ? { defaultLayout: body.defaultLayout } : {}),
        ...(body.clipLengthPreset !== undefined ? { clipLengthPreset: body.clipLengthPreset } : {}),
      },
    });
    if (channelChanged || !updated.avatarUrl) updated = await withChannelPhoto(prisma, updated);
    // New topic or keyword rules may now allow recent videos that the old rules skipped: try them again.
    const rulesChanged = updated.requiredTopicsJson !== existing.requiredTopicsJson || updated.bannedKeywordsJson !== existing.bannedKeywordsJson;
    const requeued = rulesChanged ? (await prisma.channelVideo.updateMany({
      where: {
        workspaceId: ctx.workspaceId, creatorId: updated.id, detectionStatus: 'SKIPPED', planHold: null, clipJobId: null,
        clips: { none: {} }, analysisCostJson: { not: '{}' }, detectedAt: { gte: new Date(Date.now() - 30 * 86_400_000) },
      },
      data: { detectionStatus: 'DETECTED', automationError: null, nextAutomationAttemptAt: null, requestedAt: null, analysisStartedAt: null, automationFailures: 0 },
    })).count : 0;
    if (rulesChanged || updated.disallowLogos !== existing.disallowLogos || updated.displayName !== existing.displayName) {
      await syncCreatorDefaultCampaign(prisma, updated);
      kickCampaignEngine();
    }
    await logAudit('CREATOR_UPDATED', 'CreatorAccount', updated.id, {
      displayName: updated.displayName, requeued,
      ...(body.editingStyleId !== undefined ? { editingStyleId: body.editingStyleId } : {}),
      ...(body.defaultLayout !== undefined ? { defaultLayout: body.defaultLayout } : {}),
      ...(body.clipLengthPreset !== undefined ? { clipLengthPreset: body.clipLengthPreset } : {}),
    }, ctx.workspaceId, ctx.userId);
    return {
      success: true,
      data: {
        ...updated,
        requeuedVideos: requeued,
        tags: JSON.parse(updated.tagsJson) as string[],
        requiredTopics: JSON.parse(updated.requiredTopicsJson) as string[],
        bannedKeywords: JSON.parse(updated.bannedKeywordsJson) as string[],
      },
    };
  });

  /** Removes the files of what was just deleted, without keeping the person waiting; the hourly upkeep retries. */
  function sweepDeletedFiles() {
    const storage = getS3StorageConfig();
    if (!storage) return;
    void removeDeletedMedia(prisma, s3RetentionStorage(storage)).catch((error: unknown) => {
      app.log.warn({ error: error instanceof Error ? error.message : 'UnknownError' }, 'Deleted files will be removed later');
    });
  }

  /** `?clips=delete` takes its clips too. Anything else keeps them, so nobody loses clips without asking for it. */
  app.delete('/api/v1/creators/:id', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'ADMIN');
    if (!ctx) return;
    const { id } = request.params as { id: string };
    const existing = await prisma.creatorAccount.findFirst({
      where: { id, workspaceId: ctx.workspaceId, removedAt: null },
    });
    if (!existing) {
      return reply.status(404).send({ success: false, error: 'That creator no longer exists.' });
    }
    if (existing.platform === 'UPLOAD') {
      return reply.status(409).send({ success: false, error: 'Uploads holds the videos you upload, so it stays. Delete its clips instead.' });
    }
    const deleteClips = (request.query as { clips?: unknown }).clips === 'delete';
    const result = await removeCreator(prisma, existing, { deleteClips, actor: ctx.email });
    if (!result.ok) return reply.status(409).send({ success: false, error: result.error });
    const { clipsDeleted, clipsKept } = result;
    await logAudit('CREATOR_DELETED', 'CreatorAccount', existing.id, { handle: existing.handle, clipsDeleted, clipsKept }, ctx.workspaceId, ctx.userId);
    sweepDeletedFiles();
    return { success: true, data: { clipsDeleted, clipsKept } };
  });

  // ============================================================================
  // Clips: Stream Ingest, Execution Lifecycle, Cancel, Retry, Review & Quota
  // ============================================================================

  // ============================================================================
  // How clips are chosen: length and the weight of each quality
  // ============================================================================

  async function scoringProfileView(workspaceId: string) {
    const profile = await prisma.scoringProfile.findUnique({ where: { workspaceId } });
    const custom = profile?.weightsJson ? JSON.parse(profile.weightsJson) as Partial<ScoreWeights> : null;
    let llmRanking = false;
    try { llmRanking = Boolean(getHighlightLlmConfig()); } catch { llmRanking = false; }
    return {
      durationPreset: profile?.durationPreset ?? 'AUTO',
      customMinSec: profile?.customMinSec ?? null,
      customMaxSec: profile?.customMaxSec ?? null,
      weights: { ...DEFAULT_SCORE_WEIGHTS, ...custom },
      weightsCustomized: Boolean(custom),
      lengths: clipLengthsFor(profile),
      // Without a ranking model only length, topic and campaign scores exist, so weights matter less.
      llmRanking,
      updatedAt: profile?.updatedAt ?? null,
    };
  }

  app.get('/api/v1/workspace/scoring-profile', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'VIEWER');
    if (!ctx) return;
    return { success: true, data: await scoringProfileView(ctx.workspaceId) };
  });

  app.put('/api/v1/workspace/scoring-profile', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'ADMIN');
    if (!ctx) return;
    const parsed = UpdateScoringProfileRequestSchema.safeParse(request.body);
    if (!parsed.success) return reply.status(400).send({ success: false, error: parsed.error.flatten() });
    const custom = parsed.data.durationPreset === 'CUSTOM';
    const data = {
      durationPreset: parsed.data.durationPreset,
      customMinSec: custom ? parsed.data.customMinSec ?? null : null,
      customMaxSec: custom ? parsed.data.customMaxSec ?? null : null,
      ...(parsed.data.weights !== undefined ? { weightsJson: parsed.data.weights ? JSON.stringify(parsed.data.weights) : null } : {}),
      updatedById: ctx.userId,
    };
    await prisma.scoringProfile.upsert({ where: { workspaceId: ctx.workspaceId }, create: { workspaceId: ctx.workspaceId, ...data }, update: data });
    await logAudit('SCORING_PROFILE_UPDATED', 'Workspace', ctx.workspaceId, {
      durationPreset: data.durationPreset, customMinSec: data.customMinSec, customMaxSec: data.customMaxSec,
      ...(parsed.data.weights !== undefined ? { weights: parsed.data.weights } : {}),
    }, ctx.workspaceId, ctx.userId);
    return { success: true, data: await scoringProfileView(ctx.workspaceId) };
  });

  /**
   * The workspace's clips. Without `view` this answers exactly as it always has (public API keys call it): every
   * clip, full rows, review order, whatever else the query holds. With `view`, the optional query (ClipListQuerySchema) narrows and lightens it for the app's
   * pages: view=list sends only what the dashboard, clips, approvals and recording pages, the clip page's "next
   * clip" and the clip cards and rows read (CLIP_LIST_SELECT); the filters, limit and order apply to either view.
   */
  app.get('/api/v1/clips', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'VIEWER');
    if (!ctx) return;
    // The options take effect only together with `view`: API-key callers that never sent it keep getting exactly
    // the old answer, even if they happened to send a key such as limit or status, which this route used to ignore.
    const query = (request.query ?? {}) as Record<string, unknown>;
    const parsed = ClipListQuerySchema.safeParse('view' in query ? query : {});
    if (!parsed.success) return reply.status(400).send({ success: false, error: parsed.error.flatten() });
    const q = parsed.data;
    const where: Prisma.ClipJobWhereInput = { workspaceId: ctx.workspaceId };
    const and: Prisma.ClipJobWhereInput[] = [];
    if (q.queue === 'review') and.push({ executionStatus: 'COMPLETED', approvalStatus: { in: AWAITING_REVIEW }, archivedAt: null });
    if (q.status) and.push({ approvalStatus: { in: q.status } });
    if (q.executionStatus) and.push({ executionStatus: { in: q.executionStatus } });
    if (q.sourceVideoId) and.push({ sourceVideoId: q.sourceVideoId });
    if (q.archived === 'exclude') and.push({ archivedAt: null });
    if (q.archived === 'only') and.push({ archivedAt: { not: null } });
    if (and.length) where.AND = and;
    // With a limit, the cut must fall in the same place on every load, so the id breaks any remaining tie.
    const orderBy: Prisma.ClipJobOrderByWithRelationInput[] = q.order === 'recent' ? [{ createdAt: 'desc' }, { id: 'desc' }]
      : q.limit !== undefined ? [...REVIEW_ORDER, { id: 'desc' }] : REVIEW_ORDER;
    const take: { take?: number } = q.limit !== undefined ? { take: q.limit } : {};

    if (q.view === 'list') {
      const words = q.q ? clipSearchWords(q.q) : [];
      const withoutTranscript = q.transcript === 'none';
      // The transcript is the largest column here: read it only to send it or to place a searched word.
      const select = { ...CLIP_LIST_SELECT, transcript: !withoutTranscript || words.length > 0 };
      // Each word must appear in one of the fields the library searches. Postgres matches any case with
      // mode: 'insensitive'; SQLite (tests) has no such option and its LIKE already ignores case for ASCII.
      const read = (insensitive: boolean) => {
        const listWhere: Prisma.ClipJobWhereInput = words.length
          ? { ...where, AND: [...and, ...words.map((word) => clipWordFilter(word, insensitive))] } : where;
        return Promise.all([
          prisma.clipJob.findMany({ where: listWhere, select, orderBy, ...take }),
          q.count === '1' ? prisma.clipJob.count({ where: listWhere }) : Promise.resolve(null),
        ]);
      };
      const [rows, total] = words.length ? await read(true).catch((error: unknown) => {
        if (error instanceof Error && /mode|insensitive|Unknown argument/i.test(error.message)) return read(false);
        throw error;
      }) : await read(false);
      return {
        success: true,
        data: rows.map(({ thumbnailKey, highlight, transcript, ...c }) => ({
          ...c,
          ...(withoutTranscript ? {} : { transcript }),
          // Where in the clip a searched word is said, when the title alone does not explain the match.
          ...(words.length ? { saidAtSec: saidAtSec(c.title, transcript ?? '', c.durationSec, words) } : {}),
          highlight: highlightView(highlight), thumbnailUrl: signedThumbnail(thumbnailKey),
        })),
        ...(total !== null ? { meta: { total } } : {}),
      };
    }

    const clips = await prisma.clipJob.findMany({
      where,
      ...take,
      include: {
        creator: true,
        sourceVideo: { select: { id: true, title: true, videoUrl: true, thumbnailUrl: true } },
        // Never send account tokens to the browser.
        publishPosts: { include: { socialAccount: SAFE_SOCIAL_ACCOUNT } },
        // How the moment scored when it was picked, for ranking a recording's clips.
        highlight: { select: { totalScore: true, category: true, scoresJson: true, reason: true, reasonsJson: true, rankedBy: true } },
        // The numbered series the clip is a part of, if any (Part N of partCount).
        series: { select: { id: true, title: true, partCount: true } },
      },
      orderBy,
    });
    return {
      success: true,
      data: clips.map((c) => ({
        ...c,
        highlight: highlightView(c.highlight),
        thumbnailUrl: signedThumbnail(c.thumbnailKey),
        sfxCues: JSON.parse(c.sfxCuesJson),
        complianceReport: JSON.parse(c.complianceReportJson),
        executionLogs: JSON.parse(c.executionLogsJson) as string[],
      })),
    };
  });

  /**
   * Counts for the Home page and the milestone toasts, without loading every clip. Registered as a fixed path,
   * which the router always prefers over /api/v1/clips/:id. Counts include archived clips, as the full clip list
   * the pages counted from always did.
   *
   * approved and posted match approvedCount and postedCount in apps/web/src/lib/momentum.ts: approved is clips
   * whose review state is APPROVED now; posted is posts (not clips) that reached the platform. approvedAt and
   * publishedAt are the raw times of those same clips and posts over the last SUMMARY_HISTORY_DAYS days, so the
   * browser buckets them by its own local day exactly as weekTally and streak do.
   */
  app.get('/api/v1/clips/summary', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'VIEWER');
    if (!ctx) return;
    const workspaceId = ctx.workspaceId;
    const since = new Date(Date.now() - SUMMARY_HISTORY_DAYS * 86_400_000);
    // One grouped count gives total, completed, in progress and approved (Home polls this every 10-30 s); awaiting
    // review also needs archivedAt, so it keeps its own count.
    const [byState, awaitingReview, posted, recordingsWorking, approvedRows, postedRows] = await Promise.all([
      prisma.clipJob.groupBy({ by: ['executionStatus', 'approvalStatus'], where: { workspaceId }, _count: { _all: true } }),
      prisma.clipJob.count({ where: { workspaceId, executionStatus: 'COMPLETED', approvalStatus: { in: AWAITING_REVIEW }, archivedAt: null } }),
      prisma.publishPost.count({ where: { workspaceId, status: { in: POSTED_STATUSES } } }),
      // Same rule as the Home page's "working": live, finishing or being analysed, or found and not failed.
      prisma.channelVideo.count({ where: { workspaceId, OR: [
        { detectionStatus: { in: RECORDING_WORKING_STATES } },
        { detectionStatus: 'DETECTED', automationError: null },
      ] } }),
      prisma.clipJob.findMany({
        where: { workspaceId, approvalStatus: 'APPROVED', approvedAt: { gte: since } },
        select: { approvedAt: true }, orderBy: { approvedAt: 'asc' },
      }),
      prisma.publishPost.findMany({
        where: { workspaceId, status: { in: POSTED_STATUSES }, publishedAt: { gte: since } },
        select: { publishedAt: true }, orderBy: { publishedAt: 'asc' },
      }),
    ]);
    const tally = (keep: (row: (typeof byState)[number]) => boolean) =>
      byState.reduce((sum, row) => sum + (keep(row) ? row._count._all : 0), 0);
    const total = tally(() => true);
    const completed = tally((row) => row.executionStatus === 'COMPLETED');
    const inProgress = tally((row) => row.executionStatus === 'QUEUED' || row.executionStatus === 'RUNNING');
    const approved = tally((row) => row.approvalStatus === 'APPROVED');
    return {
      success: true,
      data: {
        total, completed, inProgress, recordingsWorking, awaitingReview, approved, posted,
        approvedAt: approvedRows.flatMap((row) => (row.approvedAt ? [row.approvedAt.toISOString()] : [])),
        publishedAt: postedRows.flatMap((row) => (row.publishedAt ? [row.publishedAt.toISOString()] : [])),
      },
    };
  });

  /**
   * A short fingerprint of what Home shows: clip, post, creator and account counts with their latest change, and
   * recordings per state. Home asks for this on its timer and reads its six lists again only when the fingerprint
   * moves (or a few minutes have passed), so an idle open tab costs five indexed aggregates instead of ~17 queries.
   */
  app.get('/api/v1/home/changes', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'VIEWER');
    if (!ctx) return;
    const where = { workspaceId: ctx.workspaceId };
    const latest = { _count: { _all: true }, _max: { updatedAt: true } } as const;
    const [clips, posts, creators, accounts, recordings] = await Promise.all([
      prisma.clipJob.aggregate({ where, ...latest }),
      prisma.publishPost.aggregate({ where, ...latest }),
      prisma.creatorAccount.aggregate({ where, ...latest }),
      prisma.socialAccount.aggregate({ where, ...latest }),
      prisma.channelVideo.groupBy({ by: ['detectionStatus'], where, _count: { _all: true }, orderBy: { detectionStatus: 'asc' } }),
    ]);
    const parts = [clips, posts, creators, accounts].map((row) => [row._count._all, row._max.updatedAt?.getTime() ?? 0]);
    const stamp = createHash('sha256')
      .update(JSON.stringify([parts, recordings.map((row) => [row.detectionStatus, row._count._all])]))
      .digest('base64url').slice(0, 22);
    return { success: true, data: { stamp } };
  });

  app.post('/api/v1/clips/ingest', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'MEMBER');
    if (!ctx) return;
    const parsed = IngestStreamRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ success: false, error: parsed.error.flatten() });
    }

    // Server-side Subscription Quota Enforcement with UTC monthly rollover (402 Payment Required)
    const workspace = await ensureCurrentBillingPeriod(prisma, ctx.workspaceId);
    if (!workspace) {
      return reply.status(404).send({ success: false, error: 'This workspace no longer exists.' });
    }
    if (workspace.clipsUsedThisPeriod >= workspace.monthlyClipLimit) {
      return reply.status(402).send({
        success: false,
        errorCode: 'QUOTA_EXCEEDED',
        error: `Monthly clip quota reached (${workspace.clipsUsedThisPeriod}/${workspace.monthlyClipLimit}). Upgrade your plan to keep making clips.`,
      });
    }

    const d = parsed.data;
    // Resolves the host too: a public name pointing at a private address is refused.
    const urlCheck = await assertPublicUrl(d.sourceUrl);
    if (!urlCheck.safe) {
      return reply.status(400).send({
        success: false,
        errorCode: 'SSRF_BLOCKED',
        error: urlCheck.reason,
      });
    }
    const creator = await prisma.creatorAccount.findFirst({
      where: { id: d.creatorId, workspaceId: ctx.workspaceId, removedAt: null },
      include: { routes: { where: { enabled: true }, include: { socialAccount: true } } },
    });
    if (!creator) {
      return reply.status(404).send({ success: false, error: 'That creator no longer exists.' });
    }

    const requiresRender = process.env['NODE_ENV'] === 'production' || Boolean(getS3StorageConfig());
    if (d.endSec <= d.startSec || (requiresRender && d.endSec - d.startSec > 180)) {
      return reply.status(400).send({ success: false, error: 'Choose a positive clip duration of up to 180 seconds.' });
    }
    if (requiresRender && !d.transcriptText?.trim()) {
      return reply.status(400).send({ success: false, error: 'Add what\'s said in the clip so we can check your brand rules.' });
    }
    const startedAt = Date.now();
    const executionLogs: string[] = [
      `[${new Date().toISOString()}] QUEUED: Stream ingest accepted for @${creator.handle}`,
      `[${new Date().toISOString()}] RUNNING: Evaluating campaign compliance & disqualifier gates`,
    ];

    const durationSec = Math.max(1, Math.round((d.endSec - d.startSec) * 100) / 100);
    const transcript =
      d.transcriptText?.trim() ||
      `${creator.displayName} highlight from ${d.sourceUrl} (${d.startSec}s-${d.endSec}s).`;
    const title = d.title?.trim() || `${creator.displayName} — Viral Clip`;
    const requiredTopics = JSON.parse(creator.requiredTopicsJson) as string[];
    const bannedKeywords = JSON.parse(creator.bannedKeywordsJson) as string[];
    const tags = JSON.parse(creator.tagsJson) as string[];

    const compliance = evaluateClipCompliance({
      transcript,
      caption: title,
      requiredTopics,
      bannedKeywords,
      disallowLogos: creator.disallowLogos,
      hasAddedLogos: false,
    });
    executionLogs.push(
      `[${new Date().toISOString()}] COMPLIANCE: score=${compliance.score}/100 passed=${String(compliance.passed)}`,
    );

    const layout = d.layout ?? (creator.defaultLayout as LayoutMode);
    const captionStyle =
      d.captionStyle ??
      (creator.defaultCaptionStyle as
        | 'HIGH_ENERGY'
        | 'BOLD_CREATOR'
        | 'CLEAN_MINIMAL'
        | 'PODCAST_PREMIUM');
    const enableSfx = d.enableSfx ?? creator.enableSfx;

    const speechCues = alignTranscriptToSpeechWindows(transcript, [
      { startSec: 0.1, endSec: Math.min(durationSec, durationSec * 0.45) },
      { startSec: Math.min(durationSec, durationSec * 0.48), endSec: durationSec },
    ]);
    const assScript = buildWordSyncedAss(speechCues, captionStyle);
    const sfxCues = enableSfx ? buildAutoSfxCuesForCuts([durationSec * 0.45, durationSec * 0.55]) : [];

    executionLogs.push(
      `[${new Date().toISOString()}] ENGINE: Generated ${speechCues.length} voice-aligned subtitle cues & ${sfxCues.length} procedural SFX cues`,
    );

    const durationMs = Math.max(1, Date.now() - startedAt);
    executionLogs.push(requiresRender ? 'Waiting for source MP4 upload' : 'Sandbox metadata generated');

    const clipJob = await prisma.$transaction(async (tx) => {
      if (!await reserveClipQuota(tx, ctx.workspaceId)) return null;
      return tx.clipJob.create({
        data: {
          workspaceId: ctx.workspaceId,
          creatorId: creator.id,
          quotaChargedAt: new Date(),
          sourceUrl: d.sourceUrl,
          title,
          startSec: d.startSec,
          endSec: d.endSec,
          durationSec,
          transcript,
          layout,
          captionStyle,
          enableSfx,
          sfxCuesJson: JSON.stringify(sfxCues),
          assScript,
          executionStatus: requiresRender ? 'PENDING' : 'COMPLETED',
          executionLogsJson: JSON.stringify(executionLogs),
          durationMs,
          compliancePassed: compliance.passed,
          complianceScore: compliance.score,
          complianceReportJson: JSON.stringify(compliance),
          approvalStatus: compliance.passed ? 'AWAITING_APPROVAL' : 'DISQUALIFIED',
        },
      });
    });
    // A clip that is ready without a render gets its campaign verdict now, before it is routed. Clips
    // that still need rendering are checked by the campaign engine when the render finishes.
    const verdict = clipJob?.executionStatus === 'COMPLETED' ? await evaluateClipCampaigns(prisma, clipJob.id) : null;
    if (!clipJob) {
      return reply.status(402).send({ success: false, errorCode: 'QUOTA_EXCEEDED', error: 'You\'ve used all your clips for this month. Upgrade your plan to make more.' });
    }

    const routedPosts = [];
    // Captions of the posts made so far: each account gets its own title and hashtags.
    const captions: string[] = [];
    const routable = verdict ? verdict.status !== 'FAILED' : compliance.passed;
    const routeScore = verdict?.score ?? compliance.score;
    const campaignTags = routable && creator.routes.length
      ? await campaignHashtagsForClip(prisma, ctx.workspaceId, creator.id, clipJob.createdAt) : [];
    // Campaigns that name target platforms keep the clip off the others.
    const campaignPlatforms = routable && creator.routes.length ? await allowedPlatforms(prisma, ctx.workspaceId, creator.id) : null;
    // Trending searches for the creator that fit this clip (cached only; a request never waits on a lookup).
    const trends = routable && creator.routes.length
      ? clipTrends(await creatorTrends(prisma, creator, { wait: false }), { transcript, title }, creator) : null;
    if (routable) {
      for (const route of creator.routes) {
        if (routeScore < route.minComplianceScore) continue;
        if (campaignPlatforms && !campaignPlatforms.has(route.socialAccount.platform)) continue;
        const routeTags = JSON.parse(route.hashtagsJson) as string[];
        const tagList = [...new Set([...tags, ...routeTags]
          .map((t) => (t.startsWith('#') ? t : `#${t.replace(/\s+/g, '')}`)).concat(campaignTags))];
        const { captionText } = postCaption({
          template: route.captionTemplate, title, tags: tagList, platform: route.socialAccount.platform, clipId: clipJob.id, trends, transcript,
          otherCaptions: captions, creatorName: creator.displayName,
          accept: (caption) => validatePostForPlatform({ platform: route.socialAccount.platform, durationSec: clipJob.durationSec, captionText: caption }).valid,
        });
        captions.push(captionText);

        const post = await prisma.publishPost.create({
          data: {
            workspaceId: ctx.workspaceId,
            clipJobId: clipJob.id,
            socialAccountId: route.socialAccountId,
            idempotencyKey: `clip-${clipJob.id}-acct-${route.socialAccountId}`,
            platform: route.socialAccount.platform,
            captionText,
            status: 'AWAITING_APPROVAL',
            executionMode: route.socialAccount.integrationMode,
          },
        });

        if (!requiresRender && route.socialAccount.autoPublishApproved) {
          const published = await executePublishPost(post.id, ctx.workspaceId, ctx.userId);
          if (published) routedPosts.push(published);
        } else {
          routedPosts.push(post);
        }
      }
    }

    const finalClip = verdict ? await prisma.clipJob.findUniqueOrThrow({ where: { id: clipJob.id } }) : clipJob;
    await logAudit(
      'CLIP_INGESTED_AND_ROUTED',
      'ClipJob',
      clipJob.id,
      {
        creatorHandle: creator.handle,
        compliancePassed: routable,
        complianceScore: routeScore,
        campaignStatus: verdict?.status ?? null,
        routedCount: routedPosts.length,
        durationMs,
      },
      ctx.workspaceId,
      ctx.userId,
    );

    return reply.status(201).send({
      success: true,
      data: {
        clip: {
          ...finalClip,
          sfxCues,
          complianceReport: JSON.parse(finalClip.complianceReportJson) as unknown,
          executionLogs,
        },
        routedPosts,
      },
    });
  });

  app.post('/api/v1/clips/:clipId/cancel', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'MEMBER');
    if (!ctx) return;
    const { clipId } = request.params as { clipId: string };
    const clip = await prisma.clipJob.findFirst({
      where: { id: clipId, workspaceId: ctx.workspaceId },
    });
    if (!clip) {
      return reply.status(404).send({ success: false, error: 'That clip no longer exists.' });
    }
    // Stop on a clip that finished since the page last looked must not throw the finished clip away.
    const onlyIfMaking = (request.body as { onlyIfMaking?: unknown } | null | undefined)?.onlyIfMaking === true;
    const stopped = onlyIfMaking && !BEING_MADE.includes(clip.executionStatus) ? null : await cancelClip(prisma, clip, ctx.email);
    if (!stopped) return reply.status(409).send({ success: false, error: 'This clip was finished before it could be stopped.' });
    await logAudit('CLIP_CANCELLED', 'ClipJob', clip.id, { from: clip.executionStatus }, ctx.workspaceId, ctx.userId);
    return { success: true, data: { ...stopped.clip, executionLogs: stopped.logs, backToMoments: stopped.backToMoments } };
  });

  app.post('/api/v1/clips/:clipId/retry', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'MEMBER');
    if (!ctx) return;
    const { clipId } = request.params as { clipId: string };
    const clip = await prisma.clipJob.findFirst({
      where: { id: clipId, workspaceId: ctx.workspaceId },
    });
    if (!clip) {
      return reply.status(404).send({ success: false, error: 'That clip no longer exists.' });
    }
    const storage = getS3StorageConfig();
    if (!storage) return reply.status(503).send({ success: false, error: 'Video storage is temporarily unavailable. Try again shortly.' });
    await ensureCurrentBillingPeriod(prisma, ctx.workspaceId);
    if (clip.automationSourceKey) {
      const queued = await prisma.$transaction(async (tx) => {
        const updated = await tx.clipJob.updateMany({
          where: {
            // Also while the creator's automatic clipping is off: rendering does not depend on it (readyClips).
            id: clip.id, workspaceId: ctx.workspaceId,
            OR: [
              { executionStatus: { in: ['PENDING', 'QUEUED', 'FAILED', 'TIMED_OUT', 'CANCELLED'] } },
              { executionStatus: 'COMPLETED', outputMp4Path: null },
            ],
          },
          // A person's retry starts from the creator's layout again, not the wide framing an earlier failure fell back to.
          // It also gets all its tries back.
          data: { executionStatus: 'QUEUED', errorMessage: null, framingMode: 'AUTO', renderAttempts: 0 },
        });
        if (!updated.count) return null;
        await reclaimMoment(tx, clip);
        // A refunded clip takes a monthly clip again; roll the retry back when none are left.
        if (!await rechargeClipQuota(tx, clip)) throw new QuotaExhausted();
        await tx.channelVideo.updateMany({
          where: { workspaceId: ctx.workspaceId, ...(clip.sourceVideoId ? { id: clip.sourceVideoId } : { clipJobId: clip.id }) },
          data: { detectionStatus: 'PROCESSING' },
        });
        return tx.clipJob.findUniqueOrThrow({ where: { id: clip.id } });
      }).catch((error: unknown) => {
        if (error instanceof QuotaExhausted) return 'QUOTA' as const;
        throw error;
      });
      if (queued === 'QUOTA') return reply.status(402).send({ success: false, error: quotaExhaustedMessage });
      if (!queued) return reply.status(409).send({ success: false, error: 'This clip can\'t be processed right now. Refresh the page and try again.' });
      return reply.status(202).send({ success: true, data: queued });
    }
    // A render takes minutes, longer than proxies keep a request open, so it runs in the background and
    // the app polls the clip. renderStoredClip claims the clip atomically; this check only gives a fast 409.
    const renderable = ['PENDING', 'QUEUED', 'FAILED', 'TIMED_OUT', 'CANCELLED'].includes(clip.executionStatus) ||
      (clip.executionStatus === 'COMPLETED' && !clip.outputMp4Path);
    if (!renderable) {
      return reply.status(409).send({ success: false, error: 'This clip can\'t be processed right now. Refresh the page and try again.' });
    }
    // Only one charge per clip, even for concurrent retries (rechargeClipQuota claims it atomically). It
    // belongs to the clip, not to the request: whichever retry wins the render keeps it, and a render that
    // fails refunds it (render-clip.ts).
    if (!await prisma.$transaction((tx) => rechargeClipQuota(tx, clip))) {
      return reply.status(402).send({ success: false, error: quotaExhaustedMessage });
    }
    void (async () => {
      const updated = await renderStoredClip(prisma, clip, storage);
      // Null: another request claimed the render first and owns it from here.
      if (!updated || updated.executionStatus !== 'COMPLETED') return;
      const automaticPosts = await prisma.publishPost.findMany({
        where: { clipJobId: clip.id, status: 'AWAITING_APPROVAL', socialAccount: { autoPublishApproved: true } },
      });
      for (const post of automaticPosts) await executePublishPost(post.id, ctx.workspaceId, ctx.userId);
    })().catch((error: unknown) => {
      app.log.error({ clipId: clip.id, error: error instanceof Error ? error.message : 'UnknownError' }, 'Background render failed');
    });
    return reply.status(202).send({ success: true, data: { ...clip, executionStatus: 'RUNNING' } });
  });

  /**
   * One review decision on one clip: approve (and post to its routes), reject, or send it back to an
   * editor. Writes a review event and an audit entry. Returns an error instead of throwing so bulk
   * decisions can report per clip.
   */
  /**
   * Archiving only puts away clips nobody is waiting on: not still being made, not waiting for a decision,
   * no new version on the way and no post still to go out. So archiving never changes what gets posted.
   */
  async function setArchived(ctx: AuthContext, clipId: string, archive: boolean): Promise<{ ok: true } | { ok: false; error: string }> {
    const clip = await prisma.clipJob.findFirst({ where: { id: clipId, workspaceId: ctx.workspaceId } });
    if (!clip) return { ok: false, error: 'That clip no longer exists.' };
    if (Boolean(clip.archivedAt) === archive) return { ok: true };
    if (archive) {
      if (['PENDING', 'QUEUED', 'RUNNING'].includes(clip.executionStatus)) return { ok: false, error: 'This clip is still being made.' };
      if (['AWAITING_APPROVAL', 'NEEDS_REVIEW'].includes(clip.approvalStatus)) {
        return { ok: false, error: 'This clip is waiting for a decision. Approve or reject it first.' };
      }
      const [versions, posts] = await Promise.all([
        prisma.clipVersion.count({ where: { clipId: clip.id, renderStatus: { in: ['QUEUED', 'RUNNING'] } } }),
        prisma.publishPost.count({ where: { clipJobId: clip.id, status: { in: ['AWAITING_APPROVAL', 'SCHEDULED', 'PUBLISHING', 'SUBMITTED'] } } }),
      ]);
      if (versions) return { ok: false, error: 'A new version of this clip is still being made.' };
      if (posts) return { ok: false, error: 'This clip still has posts waiting to go out. Cancel them first.' };
    }
    const updated = await prisma.clipJob.updateMany({
      where: { id: clip.id, archivedAt: archive ? null : { not: null } },
      data: { archivedAt: archive ? new Date() : null },
    });
    if (updated.count) {
      await logAudit(archive ? 'CLIP_ARCHIVED' : 'CLIP_UNARCHIVED', 'ClipJob', clip.id, { title: clip.title }, ctx.workspaceId, ctx.userId);
    }
    return { ok: true };
  }

  async function decideClip(
    ctx: AuthContext, clipId: string, decision: 'APPROVED' | 'REJECTED' | 'CHANGES_REQUESTED', notes: string | undefined,
    scheduledFor?: Date,
    /**
     * `now`: post inside this request (one clip, so the reviewer sees the result). `queue`: hand the posts to the
     * worker, due now, so a bulk approval of many clips answers at once instead of uploading every video while
     * the proxy's 120-second request limit runs out.
     */
    posting: 'now' | 'queue' = 'now',
  ): Promise<{ ok: true; clip: ClipJob; publishedPosts: unknown[]; tiktokInboxPosts: unknown[]; heldPosts?: unknown[] } | { ok: false; status: number; error: string }> {
    const clip = await prisma.clipJob.findFirst({ where: { id: clipId, workspaceId: ctx.workspaceId } });
    if (!clip) return { ok: false, status: 404, error: 'That clip no longer exists.' };
    if (clip.archivedAt) return { ok: false, status: 409, error: ARCHIVED_MESSAGE };
    const requiresMedia = process.env['NODE_ENV'] === 'production' || Boolean(getS3StorageConfig());
    if (decision === 'APPROVED' && (
      clip.executionStatus !== 'COMPLETED' || !clip.compliancePassed || (requiresMedia && !clip.outputMp4Path)
    )) {
      return { ok: false, status: 400, error: 'Only finished clips that pass your brand rules can be approved.' };
    }
    // Asking for changes also works on a clip that failed its brand check: fixing it is the point.
    const from = decision === 'CHANGES_REQUESTED'
      ? ['AWAITING_APPROVAL', 'NEEDS_REVIEW', 'DISQUALIFIED']
      : ['AWAITING_APPROVAL', 'NEEDS_REVIEW'];
    const approvalStatus = decision === 'CHANGES_REQUESTED' ? 'DRAFT' : decision;
    const decided = await prisma.$transaction(async (tx) => {
      const updated = await tx.clipJob.updateMany({
        where: { id: clip.id, executionStatus: 'COMPLETED', approvalStatus: { in: from } },
        data: { approvalStatus, approvedAt: decision === 'APPROVED' ? new Date() : null },
      });
      if (!updated.count) return false;
      await recordReview(tx, {
        workspaceId: ctx.workspaceId, clipId: clip.id, clipVersion: clip.currentVersion, actorId: ctx.userId,
        action: decision === 'APPROVED' ? 'APPROVE' : decision === 'REJECTED' ? 'REJECT' : 'REQUEST_CHANGES', notes,
      });
      return true;
    });
    if (!decided) return { ok: false, status: 409, error: 'This clip is no longer waiting for review.' };
    await logAudit(
      decision === 'APPROVED' ? 'CLIP_APPROVED' : decision === 'REJECTED' ? 'CLIP_REJECTED' : 'CLIP_CHANGES_REQUESTED',
      'ClipJob', clip.id, { version: clip.currentVersion, ...(notes ? { notes } : {}) }, ctx.workspaceId, ctx.userId,
    );
    const updatedClip = await prisma.clipJob.findUniqueOrThrow({ where: { id: clip.id } });

    const publishedPosts = [];
    // TikTok posts an unaudited app cannot post directly: approved, but nothing is live until a person sends
    // them to the TikTok inbox (Calendar) and finishes the post in the TikTok app.
    const tiktokInboxPosts = [];
    // Posts held by the global posting pause: approved, and they go out when posting resumes.
    const heldPosts = [];
    if (decision === 'APPROVED') {
      // Routes added after the clip was made still receive it once it is approved.
      await ensureRoutePosts(prisma, ctx.workspaceId, { clipIds: [clip.id] });
      const now = new Date();
      if (scheduledFor) {
        // A destination that already has its own time keeps it.
        await prisma.publishPost.updateMany({
          where: { clipJobId: clip.id, workspaceId: ctx.workspaceId, status: 'AWAITING_APPROVAL', scheduledFor: null }, data: { scheduledFor },
        });
      }
      // Destinations with a time in the future wait for it; the rest post now.
      await prisma.publishPost.updateMany({
        where: { clipJobId: clip.id, workspaceId: ctx.workspaceId, status: 'AWAITING_APPROVAL', scheduledFor: { gt: now } },
        data: { status: 'SCHEDULED', errorMessage: null },
      });
      const pending = await prisma.publishPost.findMany({
        where: { clipJobId: clip.id, workspaceId: ctx.workspaceId, status: 'AWAITING_APPROVAL' }, select: { id: true, platform: true },
      });
      // Without direct posting a TikTok post only goes out when a person sends it to their TikTok inbox.
      const inboxOnly = (platform: string) => platform === 'TIKTOK' && !isTikTokDirectPostEnabled();
      if (posting === 'queue') {
        const queued = pending.filter((post) => !inboxOnly(post.platform)).map((post) => post.id);
        if (queued.length) {
          await prisma.publishPost.updateMany({
            where: { id: { in: queued }, workspaceId: ctx.workspaceId, status: 'AWAITING_APPROVAL', externalPostId: null },
            data: { status: 'SCHEDULED', scheduledFor: now, errorMessage: null },
          });
        }
        const inbox = pending.filter((post) => inboxOnly(post.platform)).map((post) => post.id);
        if (inbox.length) {
          await prisma.publishPost.updateMany({ where: { id: { in: inbox }, workspaceId: ctx.workspaceId }, data: { errorMessage: TIKTOK_INBOX_NEXT_STEP } });
        }
        // Nothing was sent here, but the group approval's totals still say what happens next: queued posts go out
        // with the worker, or wait for posting to resume while it is paused. Only the bulk route uses this mode.
        const paused = queued.length > 0 && await postingPaused(prisma);
        return {
          ok: true, clip: updatedClip,
          publishedPosts: paused ? [] : queued, tiktokInboxPosts: inbox, heldPosts: paused ? queued : [],
        };
      }
      for (const post of pending) {
        // One post failing unexpectedly must not leave the clip's other destinations unposted.
        let pub: Awaited<ReturnType<typeof executePublishPost>>;
        try {
          pub = await executePublishPost(post.id, ctx.workspaceId, ctx.userId);
        } catch (error) {
          app.log.error({ clipId: clip.id, postId: post.id, error: error instanceof Error ? error.message : 'UnknownError' }, 'Posting an approved clip failed');
          await prisma.publishPost.updateMany({
            where: { id: post.id, workspaceId: ctx.workspaceId, status: 'AWAITING_APPROVAL', externalPostId: null },
            data: { errorMessage: 'This post did not go out. Post it again from Calendar.' },
          });
          continue;
        }
        if (!pub) continue;
        if (pub.errorMessage === PAUSED_MESSAGE) {
          heldPosts.push(pub);
        } else if (pub.platform === 'TIKTOK' && pub.status === 'AWAITING_APPROVAL') {
          tiktokInboxPosts.push(await prisma.publishPost.update({ where: { id: pub.id }, data: { errorMessage: TIKTOK_INBOX_NEXT_STEP } }));
        } else {
          publishedPosts.push(pub);
        }
      }
    } else if (decision === 'REJECTED') {
      await prisma.publishPost.updateMany({
        where: { clipJobId: clip.id, workspaceId: ctx.workspaceId, status: 'AWAITING_APPROVAL' },
        data: { status: 'BLOCKED', errorMessage: REVIEWER_REJECTED_MESSAGE },
      });
    }
    return { ok: true, clip: updatedClip, publishedPosts, tiktokInboxPosts, heldPosts };
  }

  app.post('/api/v1/clips/:clipId/decision', async (request, reply) => {
    const ctx = await requirePermission(prisma, request, reply, 'clip.review');
    if (!ctx) return;
    const { clipId } = request.params as { clipId: string };
    const parsed = ClipDecisionRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ success: false, error: parsed.error.flatten() });
    }
    let scheduledFor: Date | undefined;
    if (parsed.data.scheduledFor) {
      scheduledFor = new Date(parsed.data.scheduledFor);
      const problem = scheduleProblem(scheduledFor);
      if (problem) return reply.status(400).send({ success: false, error: problem });
      if (parsed.data.decision !== 'APPROVED') {
        return reply.status(400).send({ success: false, error: 'Only an approval can have a posting time.' });
      }
      const refusal = await automationRefusal(prisma, ctx.workspaceId, 'SCHEDULE');
      if (refusal) return reply.status(402).send(refusal);
    }
    const result = await decideClip(ctx, clipId, parsed.data.decision, parsed.data.notes, scheduledFor);
    if (!result.ok) return reply.status(result.status).send({ success: false, error: result.error });
    return { success: true, data: { clip: result.clip, publishedPosts: result.publishedPosts, tiktokInboxPosts: result.tiktokInboxPosts, heldPosts: result.heldPosts ?? [] } };
  });

  // ============================================================================
  // Client review: an agency's CLIENT sees and decides the clips of its assigned campaigns, and nothing else.
  // A clip belongs to a campaign once it has a verdict for it (ComplianceResult). The client's workspace
  // routes are all refused by the role ladder (CLIENT ranks below VIEWER), so these three are its only view.
  // ============================================================================

  /** The signed-in client and its campaigns in this workspace; null when a refusal was already sent. */
  async function clientScope(request: FastifyRequest, reply: FastifyReply): Promise<{ ctx: AuthContext; campaignIds: string[] } | null> {
    const ctx = await requireAuth(prisma, request, reply, 'CLIENT');
    if (!ctx) return null;
    if (ctx.workspaceRole !== 'CLIENT') {
      reply.status(403).send({ success: false, errorCode: 'NOT_A_CLIENT', error: 'This page is for clients. Your team reviews clips in Review.' });
      return null;
    }
    const access = await prisma.clientCampaignAccess.findMany({
      where: { member: { workspaceId: ctx.workspaceId, userId: ctx.userId }, campaign: { workspaceId: ctx.workspaceId } },
      select: { campaignId: true },
    });
    return { ctx, campaignIds: access.map((a) => a.campaignId) };
  }

  /** Clips a client may see: finished, not archived, with a verdict for one of its campaigns. */
  function clientClipWhere(ctx: AuthContext, campaignIds: string[], clipId?: string): Prisma.ClipJobWhereInput {
    return {
      ...(clipId ? { id: clipId } : {}),
      workspaceId: ctx.workspaceId,
      archivedAt: null,
      executionStatus: 'COMPLETED',
      complianceResults: { some: { campaignId: { in: campaignIds } } },
    };
  }

  const CLIENT_NOT_FOUND = 'That clip is not in your campaigns.';

  /**
   * Whether a client may decide a clip on its own: every campaign the clip is in is one of the client's, apart
   * from the creator's own rules (a creator's default campaign), which every clip of that creator is checked
   * against and which belong to the agency, not to another client.
   */
  function decidesAlone(results: { campaignId: string; campaign: { defaultForCreatorId: string | null } }[], campaignIds: string[]) {
    return results.every((r) => campaignIds.includes(r.campaignId) || r.campaign.defaultForCreatorId !== null);
  }

  app.get('/api/v1/client/review', async (request, reply) => {
    const scope = await clientScope(request, reply);
    if (!scope) return;
    const { ctx, campaignIds } = scope;
    const [workspace, campaigns, clips] = await Promise.all([
      prisma.workspace.findUnique({ where: { id: ctx.workspaceId }, select: { name: true } }),
      prisma.campaign.findMany({
        where: { workspaceId: ctx.workspaceId, id: { in: campaignIds } },
        select: { id: true, name: true, brand: true, status: true },
        orderBy: { name: 'asc' },
      }),
      campaignIds.length
        ? prisma.clipJob.findMany({
          where: clientClipWhere(ctx, campaignIds),
          orderBy: { createdAt: 'desc' },
          take: 200,
          select: {
            id: true, title: true, durationSec: true, approvalStatus: true, createdAt: true, approvedAt: true, thumbnailKey: true,
            complianceResults: { select: { campaignId: true, status: true, score: true, campaign: { select: { defaultForCreatorId: true } } } },
          },
        })
        : Promise.resolve([]),
    ]);
    return {
      success: true,
      data: {
        workspace: { name: workspace?.name ?? '' },
        campaigns,
        // Only what the client needs to decide: no source links, creators, accounts or posts.
        clips: clips.map((c) => ({
          id: c.id,
          title: c.title,
          durationSec: c.durationSec,
          approvalStatus: c.approvalStatus,
          createdAt: c.createdAt,
          approvedAt: c.approvedAt,
          thumbnailUrl: signedThumbnail(c.thumbnailKey),
          // Only the client's own campaigns' verdicts; another client's campaign is not even named.
          campaigns: c.complianceResults
            .filter((r) => campaignIds.includes(r.campaignId))
            .map((r) => ({ id: r.campaignId, status: r.status, score: r.score })),
          // A clip that is also in a campaign the client does not have is the agency's to decide.
          canDecide: decidesAlone(c.complianceResults, campaignIds),
        })),
      },
    };
  });

  app.get('/api/v1/client/clips/:clipId/media-url', async (request, reply) => {
    const scope = await clientScope(request, reply);
    if (!scope) return;
    const { clipId } = request.params as { clipId: string };
    const clip = scope.campaignIds.length
      ? await prisma.clipJob.findFirst({ where: clientClipWhere(scope.ctx, scope.campaignIds, clipId), select: { id: true, workspaceId: true, hdAt: true, outputMp4Path: true } })
      : null;
    if (!clip) return reply.status(404).send({ success: false, error: CLIENT_NOT_FOUND });
    const s3 = getS3StorageConfig(true);
    if (!s3 || !clip.outputMp4Path) return { success: true, data: { signedUrl: null } };
    const signedUrl = createPresignedS3Url({ config: s3, method: 'GET', objectKey: (await clipFile(prisma, clip, clip.outputMp4Path)).key, expiresSec: 900 });
    return { success: true, data: { signedUrl, expiresSec: 900 } };
  });

  app.post('/api/v1/client/clips/:clipId/decision', async (request, reply) => {
    const scope = await clientScope(request, reply);
    if (!scope) return;
    const { clipId } = request.params as { clipId: string };
    const parsed = ClientDecisionRequestSchema.safeParse(request.body);
    if (!parsed.success) return reply.status(400).send({ success: false, error: parsed.error.flatten() });
    const inScope = scope.campaignIds.length
      ? await prisma.clipJob.findFirst({
        where: clientClipWhere(scope.ctx, scope.campaignIds, clipId),
        select: { complianceResults: { select: { campaignId: true, campaign: { select: { defaultForCreatorId: true } } } } },
      })
      : null;
    if (!inScope) return reply.status(404).send({ success: false, error: CLIENT_NOT_FOUND });
    // Approving or rejecting changes the clip's posts for every campaign it is in, so a clip shared with a
    // campaign this client does not have is left to the agency.
    if (!decidesAlone(inScope.complianceResults, scope.campaignIds)) {
      return reply.status(409).send({
        success: false, errorCode: 'CLIP_SHARED_WITH_OTHER_CAMPAIGNS',
        error: 'This clip is also part of another campaign, so the agency decides it.',
      });
    }
    const result = await decideClip(scope.ctx, clipId, parsed.data.decision, parsed.data.notes);
    if (!result.ok) return reply.status(result.status).send({ success: false, error: result.error });
    return { success: true, data: { id: result.clip.id, approvalStatus: result.clip.approvalStatus } };
  });

  // ============================================================================
  // Approval links: a client without an account approves one clip, or asks for changes, from a link. The link is
  // made by a team member who may review clips, and the decision is made as that member, so it posts exactly as
  // their own approval would. Only the token's hash is stored; a link works once, for seven days, and stops working
  // if its maker can no longer review clips in this workspace.
  // ============================================================================

  const REVIEW_LINK_DAYS = 7;
  const REVIEW_LINK_GONE = 'This approval link has expired or was already used. Ask for a new one.';
  const reviewLinkLimiter = new SharedRateLimiter(prisma, 'review-link', 30, 15 * 60_000);
  const reviewTokenHash = (token: string) => createHash('sha256').update(token, 'utf8').digest('hex');

  /** The live link for a token with its clip and workspace name, or null when it is unknown, used or expired. */
  async function liveReviewLink(token: string) {
    if (!/^[\w-]{20,64}$/.test(token)) return null;
    const link = await prisma.clipReviewLink.findUnique({
      where: { tokenHash: reviewTokenHash(token) },
      include: {
        workspace: { select: { name: true } },
        clip: { select: { id: true, workspaceId: true, hdAt: true, title: true, durationSec: true, approvalStatus: true, archivedAt: true, thumbnailKey: true, outputMp4Path: true } },
      },
    });
    if (!link || link.expiresAt.getTime() <= Date.now()) return null;
    return link;
  }

  /** The maker of a link as a signed-in context, or null when they can no longer review clips here. */
  async function reviewLinkActor(workspaceId: string, userId: string): Promise<AuthContext | null> {
    const member = await prisma.workspaceMember.findUnique({
      where: { workspaceId_userId: { workspaceId, userId } },
      select: { role: true, user: { select: { id: true, email: true, name: true, systemRole: true, status: true, emailVerifiedAt: true, onboardingCompleted: true } } },
    });
    if (!member || member.user.status !== 'ACTIVE' || !roleCan(member.role as AuthContext['workspaceRole'], 'clip.review')) return null;
    return {
      userId: member.user.id, email: member.user.email, name: member.user.name,
      systemRole: member.user.systemRole as AuthContext['systemRole'], userStatus: member.user.status,
      emailVerified: Boolean(member.user.emailVerifiedAt), onboardingCompleted: member.user.onboardingCompleted,
      workspaceId, workspaceRole: member.role as AuthContext['workspaceRole'], authMethod: 'SESSION',
    };
  }

  app.post('/api/v1/clips/:clipId/review-link', async (request, reply) => {
    const ctx = await requirePermission(prisma, request, reply, 'clip.review');
    if (!ctx) return;
    const { clipId } = request.params as { clipId: string };
    const clip = await prisma.clipJob.findFirst({
      where: { id: clipId, workspaceId: ctx.workspaceId },
      select: { id: true, archivedAt: true, executionStatus: true, approvalStatus: true },
    });
    if (!clip) return reply.status(404).send({ success: false, error: 'That clip no longer exists.' });
    if (clip.archivedAt || clip.executionStatus !== 'COMPLETED' || !['AWAITING_APPROVAL', 'NEEDS_REVIEW'].includes(clip.approvalStatus)) {
      return reply.status(409).send({ success: false, error: 'Only finished clips waiting for a decision can be sent for approval.' });
    }
    const token = randomBytes(24).toString('base64url');
    const expiresAt = new Date(Date.now() + REVIEW_LINK_DAYS * 86_400_000);
    const link = await prisma.clipReviewLink.create({
      data: { workspaceId: ctx.workspaceId, clipId: clip.id, tokenHash: reviewTokenHash(token), createdById: ctx.userId, expiresAt },
      select: { id: true },
    });
    await logAudit('CLIP_REVIEW_LINK_CREATED', 'ClipJob', clip.id, { linkId: link.id }, ctx.workspaceId, ctx.userId);
    // On the app host (PUBLIC_APP_URL), or a bare path when that is not set, like share links.
    const url = `${(process.env['PUBLIC_APP_URL']?.trim() || '').replace(/\/$/, '')}/review/${token}`;
    return { success: true, data: { token, url, expiresAt } };
  });

  /** Public: what the link's clip is, with a short-lived video link. Says only whether it can still be decided. */
  app.get('/api/v1/review/:token', async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    const rate = await reviewLinkLimiter.check(request.ip);
    if (!rate.allowed) return reply.status(429).send({ success: false, errorCode: 'RATE_LIMITED', error: `Too many requests. Retry in ${rate.retryAfterSec}s.` });
    const link = await liveReviewLink((request.params as { token: string }).token);
    if (!link || link.clip.archivedAt) return reply.status(404).send({ success: false, error: REVIEW_LINK_GONE });
    const s3 = getS3StorageConfig(true);
    const videoUrl = s3 && link.clip.outputMp4Path
      ? createPresignedS3Url({ config: s3, method: 'GET', objectKey: (await clipFile(prisma, link.clip, link.clip.outputMp4Path)).key, expiresSec: 900 })
      : null;
    const open = !link.usedAt && ['AWAITING_APPROVAL', 'NEEDS_REVIEW'].includes(link.clip.approvalStatus);
    return {
      success: true,
      data: {
        workspaceName: link.workspace.name,
        title: link.clip.title,
        durationSec: link.clip.durationSec,
        thumbnailUrl: signedThumbnail(link.clip.thumbnailKey),
        videoUrl,
        open,
        decision: link.decision,
        expiresAt: link.expiresAt,
      },
    };
  });

  /** Public: approve or ask for changes. Uses the link up first, so two clicks cannot decide twice. */
  app.post('/api/v1/review/:token/decision', async (request, reply) => {
    const rate = await reviewLinkLimiter.check(request.ip);
    if (!rate.allowed) return reply.status(429).send({ success: false, errorCode: 'RATE_LIMITED', error: `Too many requests. Retry in ${rate.retryAfterSec}s.` });
    const body = request.body as { decision?: unknown; notes?: unknown; name?: unknown } | undefined;
    const decision = body?.decision === 'APPROVED' || body?.decision === 'CHANGES_REQUESTED' ? body.decision : null;
    if (!decision) return reply.status(400).send({ success: false, error: 'Choose approve or ask for changes.' });
    const notes = typeof body?.notes === 'string' ? body.notes.trim().slice(0, 500) : '';
    const name = typeof body?.name === 'string' ? body.name.trim().slice(0, 80) : '';
    if (decision === 'CHANGES_REQUESTED' && !notes) return reply.status(400).send({ success: false, error: 'Say what should change.' });

    const link = await liveReviewLink((request.params as { token: string }).token);
    if (!link || link.usedAt || link.clip.archivedAt) return reply.status(404).send({ success: false, error: REVIEW_LINK_GONE });
    const actor = await reviewLinkActor(link.workspaceId, link.createdById);
    if (!actor) return reply.status(404).send({ success: false, error: REVIEW_LINK_GONE });
    const claimed = await prisma.clipReviewLink.updateMany({ where: { id: link.id, usedAt: null }, data: { usedAt: new Date(), decision } });
    if (!claimed.count) return reply.status(404).send({ success: false, error: REVIEW_LINK_GONE });

    const by = name ? `Approval link (${name})` : 'Approval link';
    const result = await decideClip(actor, link.clipId, decision, notes ? `${by}: ${notes}` : by, undefined, 'queue');
    if (!result.ok) {
      // The decision did not happen, so the link stays usable.
      await prisma.clipReviewLink.updateMany({ where: { id: link.id }, data: { usedAt: null, decision: null } });
      return reply.status(result.status).send({ success: false, error: result.error });
    }
    await logAudit('CLIP_REVIEW_LINK_USED', 'ClipJob', link.clipId, { linkId: link.id, decision }, link.workspaceId, actor.userId);
    return { success: true, data: { decision } };
  });

  app.post('/api/v1/clips/bulk', async (request, reply) => {
    const ctx = await requirePermission(prisma, request, reply, 'clip.review');
    if (!ctx) return;
    const parsed = BulkClipActionRequestSchema.safeParse(request.body);
    if (!parsed.success) return reply.status(400).send({ success: false, error: parsed.error.flatten() });
    const { action } = parsed.data;
    if (action === 'DELETE' && !roleCan(ctx.workspaceRole, 'clip.edit')) {
      return reply.status(403).send({ success: false, error: 'Your role can not delete clips. Ask an admin.' });
    }
    const results: { clipId: string; ok: boolean; error?: string }[] = [];
    // What each approval posted, kept apart from `results` so that list stays exactly as older clients read it.
    const outcomes: BulkDecisionOutcome[] = [];
    for (const clipId of [...new Set(parsed.data.clipIds)]) {
      if (action === 'DELETE') {
        const gone = await deleteClip(prisma, ctx.workspaceId, clipId);
        results.push(gone.ok ? { clipId, ok: true } : { clipId, ok: false, error: gone.error });
        if (gone.ok) await logAudit('CLIP_DELETED', 'ClipJob', clipId, { title: gone.title }, ctx.workspaceId, ctx.userId);
        continue;
      }
      const result = action === 'ARCHIVE' || action === 'UNARCHIVE'
        ? await setArchived(ctx, clipId, action === 'ARCHIVE')
        : await decideClip(ctx, clipId, action === 'APPROVE' ? 'APPROVED' : 'REJECTED', parsed.data.notes, undefined, 'queue');
      results.push(result.ok ? { clipId, ok: true } : { clipId, ok: false, error: result.error });
      outcomes.push(result);
    }
    const succeeded = results.filter((r) => r.ok).length;
    if (action === 'DELETE' && succeeded) sweepDeletedFiles();
    // Only an approval posts anything, so only an approval says how many posts it made (an additive field).
    const totals = action === 'APPROVE' ? { totals: bulkTotals(outcomes) } : {};
    return { success: true, data: { succeeded, failed: results.length - succeeded, results, ...totals } };
  });

  /** A thumbs up or down on a clip pick (or clearing it). Only records taste; never changes approval or posts. */
  app.put('/api/v1/clips/:clipId/rating', async (request, reply) => {
    const ctx = await requirePermission(prisma, request, reply, 'clip.review');
    if (!ctx) return;
    const { clipId } = request.params as { clipId: string };
    const body = request.body as { rating?: unknown; reason?: unknown } | undefined;
    // The key must be there: a missing body must never quietly clear a saved rating.
    const rating = body && typeof body === 'object' && 'rating' in body ? body.rating : undefined;
    if (rating !== null && rating !== 'UP' && rating !== 'DOWN') {
      return reply.status(400).send({ success: false, error: 'Rating must be UP, DOWN or null.' });
    }
    // A reason only goes with a thumbs down; any other rating clears it.
    const reason = body?.reason ?? null;
    if (reason !== null && (rating !== 'DOWN' || !isClipDislikeReason(reason))) {
      return reply.status(400).send({ success: false, error: 'Pick one of the listed reasons, with a thumbs down.' });
    }
    const updated = await prisma.clipJob.updateMany({ where: { id: clipId, workspaceId: ctx.workspaceId }, data: { rating, ratingReason: reason } });
    if (!updated.count) return reply.status(404).send({ success: false, error: 'That clip no longer exists.' });
    if (reason) await logAudit('CLIP_DISLIKED', 'ClipJob', clipId, { reason }, ctx.workspaceId, ctx.userId);
    return { success: true, data: { id: clipId, rating, ratingReason: reason } };
  });

  app.get('/api/v1/clips/:clipId/reviews', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'VIEWER');
    if (!ctx) return;
    const { clipId } = request.params as { clipId: string };
    const clip = await prisma.clipJob.findFirst({ where: { id: clipId, workspaceId: ctx.workspaceId }, select: { id: true } });
    if (!clip) return reply.status(404).send({ success: false, error: 'That clip no longer exists.' });
    const events = await prisma.reviewEvent.findMany({
      where: { clipId: clip.id, workspaceId: ctx.workspaceId }, orderBy: { createdAt: 'desc' }, take: 200,
    });
    const actorIds = [...new Set(events.map((e) => e.actorId).filter((id): id is string => Boolean(id)))];
    const actors = actorIds.length
      ? await prisma.user.findMany({ where: { id: { in: actorIds } }, select: { id: true, name: true, email: true } })
      : [];
    const names = new Map(actors.map((a) => [a.id, a.name?.trim() || a.email]));
    return {
      success: true,
      data: events.map((e) => ({
        id: e.id, action: e.action, clipVersion: e.clipVersion, notes: e.notes, createdAt: e.createdAt,
        actorName: e.actorId ? names.get(e.actorId) ?? 'Former member' : 'Automatic',
      })),
    };
  });

  app.get('/api/v1/clips/:clipId/versions', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'VIEWER');
    if (!ctx) return;
    const { clipId } = request.params as { clipId: string };
    const clip = await prisma.clipJob.findFirst({ where: { id: clipId, workspaceId: ctx.workspaceId } });
    if (!clip) return reply.status(404).send({ success: false, error: 'That clip no longer exists.' });
    return { success: true, data: { currentVersion: clip.currentVersion, versions: await listClipVersions(prisma, clip) } };
  });

  // A version's own video and still frame, so reviewers can compare versions side by side.
  app.get('/api/v1/clips/:clipId/versions/:version/media-url', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'VIEWER');
    if (!ctx) return;
    const { clipId, version } = request.params as { clipId: string; version: string };
    const clip = await prisma.clipJob.findFirst({ where: { id: clipId, workspaceId: ctx.workspaceId } });
    if (!clip) return reply.status(404).send({ success: false, error: 'That clip no longer exists.' });
    const number = Number(version);
    if (!Number.isSafeInteger(number) || number < 1) return reply.status(404).send({ success: false, error: 'That version does not exist.' });
    const row = await prisma.clipVersion.findFirst({ where: { clipId: clip.id, workspaceId: ctx.workspaceId, version: number } });
    if (!row && number !== 1) return reply.status(404).send({ success: false, error: 'That version does not exist.' });
    const outputKey = row ? row.outputKey : clip.outputMp4Path;
    const thumbnailKey = row ? row.thumbnailKey : clip.thumbnailKey;
    const s3 = getS3StorageConfig(true);
    return {
      success: true,
      data: {
        signedUrl: s3 && outputKey ? createPresignedS3Url({ config: s3, method: 'GET', objectKey: (await clipFile(prisma, clip, outputKey)).key, expiresSec: 900 }) : null,
        thumbnailUrl: signedThumbnail(thumbnailKey),
      },
    };
  });

  /** Shared by edits and regenerations: checks the clip can take a new version and queues it. */
  async function queueVersion(
    ctx: AuthContext, reply: FastifyReply, clipId: string,
    input: { baseVersion: number; kind: 'EDIT' | 'REGENERATE'; edits: ClipEdits; notes?: string | undefined; instructions?: string | undefined },
  ) {
    const clip = await prisma.clipJob.findFirst({ where: { id: clipId, workspaceId: ctx.workspaceId } });
    if (!clip) return reply.status(404).send({ success: false, error: 'That clip no longer exists.' });
    if (clip.archivedAt) return reply.status(409).send({ success: false, error: ARCHIVED_MESSAGE });
    if (clip.executionStatus !== 'COMPLETED' || !clip.outputMp4Path) {
      return reply.status(409).send({ success: false, error: 'This clip is still being made. Change it once it is ready.' });
    }
    // A chosen style is copied into the version, so editing the style later never changes this clip.
    let style: { id: string; spec: EditingStyleSpec | null } | undefined;
    if (input.edits.editingStyleId === null || input.edits.editingStyleId === PLAIN_STYLE_ID) {
      style = { id: PLAIN_STYLE_ID, spec: null };
    } else if (input.edits.editingStyleId) {
      const found = await resolveStyle(prisma, ctx.workspaceId, input.edits.editingStyleId);
      if (!found) return reply.status(400).send({ success: false, error: 'That editing style no longer exists. Pick another one.' });
      // A clip keeps the style it already has, whatever the plan is now.
      const refused = found.id === clip.editingStyleId ? null : await styleRefusal(prisma, ctx.workspaceId, found.id);
      if (refused) return reply.status(402).send(refused);
      style = { id: found.id, spec: found.spec };
    }
    // A look tuned in the editor: copied as it is, kept under the style it started from.
    if (input.edits.style !== undefined) {
      const base = style?.id ?? (clip.editingStyleId && clip.editingStyleId !== PLAIN_STYLE_ID ? clip.editingStyleId : DEFAULT_EDITING_STYLE_ID);
      style = input.edits.style ? { id: base === PLAIN_STYLE_ID ? DEFAULT_EDITING_STYLE_ID : base, spec: input.edits.style } : { id: PLAIN_STYLE_ID, spec: null };
    }
    let instructions: { text: string; changes: string[] } | undefined;
    if (input.instructions) {
      // Instructions adjust the chosen style, else the clip's own, else the workspace default, else High energy.
      const current = style ?? await styleForClip(prisma, clip, (await prisma.creatorAccount.findFirst({
        where: { id: clip.creatorId, workspaceId: ctx.workspaceId }, select: { editingStyleId: true },
      }))?.editingStyleId);
      const plan = await planStyle(input.instructions, current.spec ?? DEFAULT_EDITING_STYLE_SPEC);
      if (!plan.understood) {
        return reply.status(400).send({
          success: false,
          error: 'We could not tell what to change from those instructions. Try words like "bigger captions", "warmer colours" or "no sound effects".',
        });
      }
      style = { id: current.spec && current.id ? current.id : DEFAULT_EDITING_STYLE_ID, spec: plan.spec };
      instructions = { text: input.instructions, changes: plan.changes };
    }
    try {
      const version = await createClipVersion(prisma, { clip, ...input, actorId: ctx.userId, style, instructions });
      await logAudit(input.kind === 'EDIT' ? 'CLIP_EDITED' : 'CLIP_REGENERATED', 'ClipJob', clip.id, {
        version: version.version, changes: Object.keys(input.edits), ...(input.notes ? { notes: input.notes } : {}),
        ...(style ? { editingStyleId: style.id } : {}), ...(instructions ? { instructions: instructions.text, plannedChanges: instructions.changes } : {}),
      }, ctx.workspaceId, ctx.userId);
      return reply.status(202).send({
        success: true,
        data: {
          version: { id: version.id, version: version.version, renderStatus: version.renderStatus },
          ...(instructions ? { plannedChanges: instructions.changes } : {}),
        },
      });
    } catch (error) {
      if (error instanceof VersionConflictError) return reply.status(409).send({ success: false, error: error.message });
      if (error instanceof RangeError) return reply.status(400).send({ success: false, error: error.message });
      throw error;
    }
  }

  app.post('/api/v1/clips/:clipId/versions', async (request, reply) => {
    const ctx = await requirePermission(prisma, request, reply, 'clip.edit');
    if (!ctx) return;
    const { clipId } = request.params as { clipId: string };
    const parsed = CreateClipVersionRequestSchema.safeParse(request.body);
    if (!parsed.success) return reply.status(400).send({ success: false, error: parsed.error.flatten() });
    return queueVersion(ctx, reply, clipId, {
      baseVersion: parsed.data.baseVersion, kind: 'EDIT', edits: parsed.data.edits, notes: parsed.data.notes,
    });
  });

  // One-click fix of the flagged edit checks: a new version with only the edits that address them (planCheckFixes).
  // The current version stays; the new one renders like any edit.
  app.post('/api/v1/clips/:clipId/fix-checks', async (request, reply) => {
    const ctx = await requirePermission(prisma, request, reply, 'clip.edit');
    if (!ctx) return;
    const { clipId } = request.params as { clipId: string };
    const parsed = FixChecksRequestSchema.safeParse(request.body);
    if (!parsed.success) return reply.status(400).send({ success: false, error: parsed.error.flatten() });
    const clip = await prisma.clipJob.findFirst({ where: { id: clipId, workspaceId: ctx.workspaceId } });
    if (!clip) return reply.status(404).send({ success: false, error: 'That clip no longer exists.' });
    const plan = await checkFixPlanForClip(prisma, clip);
    if (!plan?.fixes.length) {
      return reply.status(409).send({ success: false, error: 'Nothing here can be fixed automatically. Use the editor for the flagged items.' });
    }
    return queueVersion(ctx, reply, clipId, {
      baseVersion: parsed.data.baseVersion, kind: 'EDIT', edits: plan.edits,
      notes: `Fixed from the edit check: ${plan.fixes.map((fix) => fix.change).join(' ')}`.slice(0, 500),
    });
  });

  // Makes the clip again from the recording at a new length (centred on the same moment) or caption style.
  app.post('/api/v1/clips/:clipId/regenerate', async (request, reply) => {
    const ctx = await requirePermission(prisma, request, reply, 'clip.edit');
    if (!ctx) return;
    const { clipId } = request.params as { clipId: string };
    const parsed = RegenerateClipRequestSchema.safeParse(request.body);
    if (!parsed.success) return reply.status(400).send({ success: false, error: parsed.error.flatten() });
    const clip = await prisma.clipJob.findFirst({ where: { id: clipId, workspaceId: ctx.workspaceId } });
    if (!clip) return reply.status(404).send({ success: false, error: 'That clip no longer exists.' });
    const edits: ClipEdits = {};
    if (parsed.data.durationSec !== undefined) {
      const middle = (clip.startSec + clip.endSec) / 2;
      const startSec = Math.max(clip.sourceOffsetSec, middle - parsed.data.durationSec / 2);
      edits.trim = { startSec, endSec: startSec + parsed.data.durationSec };
    }
    if (parsed.data.captionStyle) edits.captionStyle = parsed.data.captionStyle;
    if (parsed.data.editingStyleId !== undefined) edits.editingStyleId = parsed.data.editingStyleId;
    // With nothing to change, make the same cut again (fresh captions and framing).
    if (!edits.trim && !edits.captionStyle && edits.editingStyleId === undefined && !parsed.data.instructions) {
      edits.trim = { startSec: clip.startSec, endSec: clip.endSec };
    }
    return queueVersion(ctx, reply, clipId, {
      baseVersion: parsed.data.baseVersion, kind: 'REGENERATE', edits, notes: parsed.data.notes, instructions: parsed.data.instructions,
    });
  });

  app.get('/api/v1/clips/:clipId/media-url', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'VIEWER');
    if (!ctx) return;
    const { clipId } = request.params as { clipId: string };
    const clip = await prisma.clipJob.findFirst({
      where: { id: clipId, workspaceId: ctx.workspaceId },
    });
    if (!clip) return reply.status(404).send({ success: false, error: 'That clip no longer exists.' });

    const s3 = getS3StorageConfig(true);
    const objectKey = buildTenantClipObjectKey(ctx.workspaceId, clip.id, 'mp4');
    if (!s3) {
      return {
        success: true,
        data: {
          storageMode: 'LOCAL_SANDBOX',
          objectKey,
          signedUrl: null,
          message: 'S3 storage env vars are not configured; media remains in local sandbox mode.',
        },
      };
    }

    if (!clip.outputMp4Path || clip.executionStatus !== 'COMPLETED') {
      return { success: true, data: { storageMode: 'S3_LIVE', objectKey, signedUrl: null } };
    }
    // ?download=1 signs a link that saves the file (named after the clip) instead of playing it.
    const download = (request.query as { download?: string }).download === '1';
    const fileName = `${clip.title.replace(/[^A-Za-z0-9 -]/g, '').replace(/\s+/g, ' ').trim().slice(0, 80) || 'clip'}.mp4`;
    const file = await clipFile(prisma, clip, clip.outputMp4Path);
    const signedUrl = createPresignedS3Url({
      config: s3,
      method: 'GET',
      objectKey: file.key,
      expiresSec: 900,
      ...(download ? { query: { 'response-content-disposition': `attachment; filename="${fileName}"` } } : {}),
    });
    return {
      success: true,
      data: {
        storageMode: 'S3_LIVE', objectKey: file.key, signedUrl, expiresSec: 900, quality: file.hd ? 'HD' : 'STANDARD',
        // What the download dialog offers when this clip is not in HD yet.
        ...(download && !file.hd ? { hd: await hdStanding(prisma, ctx.workspaceId) } : {}),
      },
    };
  });

  // Uses one of the month's HD clips on this clip. It then plays, saves and posts in HD for good.
  app.post('/api/v1/clips/:clipId/hd', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'MEMBER');
    if (!ctx) return;
    const { clipId } = request.params as { clipId: string };
    const clip = await prisma.clipJob.findFirst({
      where: { id: clipId, workspaceId: ctx.workspaceId }, select: { id: true, workspaceId: true, hdAt: true, outputMp4Path: true },
    });
    if (!clip) return reply.status(404).send({ success: false, error: 'That clip no longer exists.' });
    if (!clip.outputMp4Path) return reply.status(409).send({ success: false, error: 'This clip is still being made.' });
    await ensureCurrentBillingPeriod(prisma, ctx.workspaceId);
    if (!(await unlockHd(prisma, clip))) {
      return reply.status(402).send({
        success: false, errorCode: 'PLAN_LIMIT_REACHED',
        error: 'You have used your HD clips for this month. On Starter every clip is in full HD with no watermark.',
      });
    }
    return { success: true, data: { hd: await hdStanding(prisma, ctx.workspaceId) } };
  });

  // The burned-in captions as a WebVTT track, for players and screen readers. Built from the clip's
  // stored ASS, which rendering replaces with the final word-timed captions, so the two always match.
  app.get('/api/v1/clips/:clipId/captions.vtt', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'VIEWER');
    if (!ctx) return;
    const { clipId } = request.params as { clipId: string };
    const clip = await prisma.clipJob.findFirst({
      where: { id: clipId, workspaceId: ctx.workspaceId },
      select: { assScript: true, executionStatus: true, creator: { select: { spokenLanguage: true } }, sourceVideo: { select: { spokenLanguage: true } } },
    });
    if (!clip || clip.executionStatus !== 'COMPLETED') {
      return reply.status(404).send({ success: false, error: 'No captions for this clip yet.' });
    }
    const vtt = assToWebVtt(clip.assScript);
    if (vtt === 'WEBVTT\n\n') return reply.status(404).send({ success: false, error: 'This clip has no captions.' });
    const picked = recordingLanguage(clip.sourceVideo?.spokenLanguage, clip.creator.spokenLanguage);
    const language = picked === 'auto' ? undefined : picked;
    return reply
      .header('Content-Type', 'text/vtt; charset=utf-8')
      .header('Cache-Control', 'private, no-store')
      .header('X-Caption-Language', language ?? 'und')
      .send(vtt);
  });

  app.post('/api/v1/clips/:clipId/upload-url', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'MEMBER');
    if (!ctx) return;
    const { clipId } = request.params as { clipId: string };
    const clip = await prisma.clipJob.findFirst({
      where: { id: clipId, workspaceId: ctx.workspaceId },
    });
    if (!clip) return reply.status(404).send({ success: false, error: 'That clip no longer exists.' });

    const body = (request.body ?? {}) as { ext?: string; sizeBytes?: unknown };
    const ext = body.ext === 'png' || body.ext === 'jpg' || body.ext === 'ass' ? body.ext : 'source.mp4';
    // The signed URL accepts exactly the declared size, so an upload cannot exceed the media budget.
    const maxBytes = ext === 'source.mp4' ? MAX_SOURCE_BYTES : 10 * 1024 * 1024;
    const sizeBytes = Number(body.sizeBytes);
    if (!Number.isSafeInteger(sizeBytes) || sizeBytes <= 0 || sizeBytes > maxBytes) {
      return reply.status(400).send({ success: false, error: `This file is too large. The limit is ${Math.round(maxBytes / (1024 * 1024))} MB.` });
    }
    const objectKey = buildTenantClipObjectKey(ctx.workspaceId, clip.id, ext);
    const s3 = getS3StorageConfig();
    if (!s3) {
      return {
        success: true,
        data: {
          storageMode: 'LOCAL_SANDBOX',
          objectKey,
          uploadUrl: null,
          message: 'Configure S3_* env vars to issue presigned PUT upload URLs.',
        },
      };
    }
    const full = await storageRefusal(prisma, s3, ctx.workspaceId, sizeBytes);
    if (full) return reply.status(full.status).send(full.body);
    const uploadUrl = createPresignedS3Url({
      config: s3,
      method: 'PUT',
      objectKey,
      expiresSec: 900,
      contentLength: sizeBytes,
    });
    return {
      success: true,
      data: { storageMode: 'S3_LIVE', objectKey, uploadUrl, expiresSec: 900 },
    };
  });

  app.get('/api/v1/clips/:clipId', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'VIEWER');
    if (!ctx) return;
    const { clipId } = request.params as { clipId: string };
    const clip = await prisma.clipJob.findFirst({
      where: { id: clipId, workspaceId: ctx.workspaceId },
      include: {
        creator: true,
        sourceVideo: { select: { id: true, title: true, videoUrl: true, thumbnailUrl: true } },
        publishPosts: { include: { socialAccount: SAFE_SOCIAL_ACCOUNT }, orderBy: { createdAt: 'desc' } },
        // Only what the answer shows: the moment's own JSON (clip data, creative signals) can be large, and this
        // page asks every few seconds while a clip renders.
        highlight: { select: { category: true, totalScore: true, rankedBy: true, reason: true, scoresJson: true, reasonsJson: true } },
        // Every part of the clip's series in order, to step between them.
        series: { select: { id: true, title: true, partCount: true,
          clips: { select: { id: true, title: true, seriesPart: true, approvalStatus: true }, orderBy: { seriesPart: 'asc' } } } },
      },
    });
    if (!clip) {
      return reply.status(404).send({ success: false, error: 'That clip no longer exists.' });
    }
    const editReview = clip.editReviewJson ? JSON.parse(clip.editReviewJson) as EditCheck[] : null;
    const momentScores = clip.highlight ? JSON.parse(clip.highlight.scoresJson) as Record<string, number> : null;
    // Viewing data counts only from posts of the version shown now, latest snapshot per post.
    // The queries below do not depend on each other; the current version is read once for the fix plan and beats.
    const version = clip.executionStatus === 'COMPLETED' ? loadCurrentVersion(prisma, clip) : Promise.resolve(null);
    const [viewing, fixPlan, storyBeats] = await Promise.all([
      prisma.postMetricSnapshot.findMany({
        where: { workspaceId: ctx.workspaceId, publishPost: { clipJobId: clip.id, clipVersion: clip.currentVersion } },
        orderBy: { capturedAt: 'desc' }, select: { publishPostId: true, avgViewPct: true, hookHoldPct: true },
      }),
      version.then((loaded) => checkFixPlanForClip(prisma, clip, loaded)),
      version.then((loaded) => storyBeatsForClip(prisma, clip, loaded)),
    ]);
    const latest = [...new Map(viewing.map((row) => [row.publishPostId, row])).values()];
    const mean = (values: (number | null)[]) => {
      const known = values.filter((value): value is number => value !== null);
      return known.length ? known.reduce((sum, value) => sum + value, 0) / known.length : null;
    };
    const viralScore = clip.executionStatus === 'COMPLETED' ? scoreViralPotential({
      durationSec: clip.durationSec, moment: momentScores, checks: editReview,
      wordCount: clip.transcript.trim() ? clip.transcript.trim().split(/\s+/).length : null,
      published: latest.length ? { avgViewPct: mean(latest.map((row) => row.avgViewPct)), hookHoldPct: mean(latest.map((row) => row.hookHoldPct)) } : null,
    }) : null;
    // Accounts approving this clip adds a post for (ensureRoutePosts, with the same conditions), so the page can say
    // where an approval sends it before anyone presses the button.
    const followsRules = clip.executionStatus === 'COMPLETED' && clip.compliancePassed && !clip.archivedAt &&
      ['AWAITING_APPROVAL', 'NEEDS_REVIEW'].includes(clip.approvalStatus) && !clip.publishPosts.some((post) => post.scheduledFor);
    const rules = followsRules ? await prisma.creatorRouteRule.findMany({
      where: { workspaceId: ctx.workspaceId, creatorId: clip.creatorId, enabled: true, minComplianceScore: { lte: clip.complianceScore } },
      select: { socialAccountId: true, socialAccount: { select: { platform: true, accountHandle: true, status: true } } },
    }) : [];
    const rulePlatforms = rules.length ? await allowedPlatforms(prisma, ctx.workspaceId, clip.creatorId) : null;
    const ruleAccounts = rules
      .filter((rule) => !clip.publishPosts.some((post) => post.socialAccountId === rule.socialAccountId) &&
        (!rulePlatforms || rulePlatforms.has(rule.socialAccount.platform)))
      .map(({ socialAccountId, socialAccount: { platform, accountHandle, status } }) => {
        // Why a post there would not go out, with the same checks as GET /clips/destinations.
        const signedOut = status === 'NEEDS_RECONNECT';
        const problems = [...(signedOut ? ['This account needs a new sign-in.'] : []),
          ...validatePostForPlatform({ platform, durationSec: clip.durationSec, captionText: '' }).errors];
        return { id: socialAccountId, platform, accountHandle, signedOut, problem: problems.length ? problems.join(' ') : null };
      });
    // The style's name now; a deleted custom style still shows that the clip had one.
    const styleName = !clip.editingStyleId || clip.editingStyleId === PLAIN_STYLE_ID ? null
      : (await resolveStyle(prisma, ctx.workspaceId, clip.editingStyleId))?.name ?? 'A deleted style';
    return {
      success: true,
      data: {
        ...clip,
        // `heldBy`: uploaded early and held by YouTube or Facebook until its time, so it can still be cancelled.
        publishPosts: clip.publishPosts.map((post) => ({ ...post, heldBy: schedulingPlatform(post) })),
        ruleAccounts,
        editingStyle: styleName && clip.editingStyleId ? { id: clip.editingStyleId, name: styleName } : null,
        // Why the moment was picked (automatic clips only).
        highlight: clip.highlight ? {
          category: clip.highlight.category, totalScore: clip.highlight.totalScore, rankedBy: clip.highlight.rankedBy,
          reason: clip.highlight.reason, scores: momentScores ?? {},
          reasons: clip.highlight.reasonsJson ? JSON.parse(clip.highlight.reasonsJson) as Record<string, string> : {},
        } : null,
        sfxCues: JSON.parse(clip.sfxCuesJson),
        complianceReport: JSON.parse(clip.complianceReportJson),
        executionLogs: JSON.parse(clip.executionLogsJson) as string[],
        // Editorial checks from the last render's edit plan; null for clips rendered before they existed.
        editReview,
        // Advisory viral potential of the version shown now (scoreViralPotential); null until it has rendered.
        viralScore,
        // Where viewers may swipe away, per second (mapRetentionRisk); null for clips rendered before it existed.
        retentionRisk: clip.executionStatus === 'COMPLETED' && clip.retentionRiskJson ? JSON.parse(clip.retentionRiskJson) as unknown : null,
        // What "Fix these" would change for the flagged checks, and which ones need a person; null with nothing flagged.
        checkFixes: fixPlan ? { fixes: fixPlan.fixes, skipped: fixPlan.skipped } : null,
        // Hook, setup, peak and payoff of the version shown now (finished seconds); null without them.
        storyBeats,
      },
    };
  });

  app.post('/api/v1/compliance/evaluate', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'VIEWER');
    if (!ctx) return;
    const body = (request.body ?? {}) as {
      transcript?: string;
      caption?: string;
      requiredTopics?: string[];
      bannedKeywords?: string[];
      disallowLogos?: boolean;
      hasAddedLogos?: boolean;
    };
    const result = evaluateClipCompliance({
      transcript: body.transcript ?? '',
      caption: body.caption ?? '',
      requiredTopics: body.requiredTopics ?? [],
      bannedKeywords: body.bannedKeywords ?? [],
      disallowLogos: body.disallowLogos ?? true,
      hasAddedLogos: body.hasAddedLogos ?? false,
    });
    return { success: true, data: result };
  });

  // ============================================================================
  // Automated Channel Upload Monitor -> Clip Engine
  // ============================================================================

  app.get('/api/v1/monitor/videos', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'VIEWER');
    if (!ctx) return;
    const { creatorId, kind, state, limit, offset } = request.query as { creatorId?: string; kind?: string; state?: string; limit?: string; offset?: string };
    const scope = { workspaceId: ctx.workspaceId, ...(typeof creatorId === 'string' && creatorId ? { creatorId } : {}) };
    const kindFilter = typeof kind === 'string' && VIDEO_KINDS.includes(kind as VideoKind) ? { kind } : {};
    // The three places a recording can be for the person: it has moments to pick, it is being worked on, or it is
    // done (clipped or left out). Asked for by the Recordings page, with how many recordings are in each.
    const states = typeof state === 'string' && (state === 'all' || state in RECORDING_STATES);
    const stateFilter = states && state !== 'all' ? RECORDING_STATES[state as RecordingState] : {};
    const page = {
      take: Math.min(100, Math.max(1, Math.trunc(Number(limit)) || (creatorId && !states ? 100 : 30))),
      skip: Math.max(0, Math.trunc(Number(offset)) || 0),
    };
    const videos = await prisma.channelVideo.findMany({
      where: { ...scope, ...kindFilter, ...stateFilter },
      include: {
        // Moments found and not rendered yet (moments-first clipping): the same ones the video's page lists.
        _count: { select: { highlights: { where: PICKABLE_MOMENT } } },
        creator: { select: { id: true, displayName: true, handle: true, platform: true, avatarUrl: true, sourceAccessError: true } },
        transcript: { select: { source: true, cueCount: true } },
        clips: {
          orderBy: { startSec: 'asc' },
          select: {
            id: true, executionStatus: true, approvalStatus: true, startSec: true, endSec: true, contentType: true,
            framingMode: true, qualityIssue: true, errorMessage: true, thumbnailKey: true,
            publishPosts: { select: { id: true, platform: true, status: true, errorMessage: true, externalPostId: true } },
          },
        },
      },
      orderBy: creatorId && !states ? [{ publishedAt: 'desc' }, { id: 'asc' }] : [{ detectedAt: 'desc' }, { id: 'asc' }],
      ...page,
    });
    // How many videos of each kind the channel has, for the tabs of the channel page.
    const kinds = await prisma.channelVideo.groupBy({ by: ['kind'], where: scope, _count: { _all: true } });
    const stateCounts = states ? Object.fromEntries(await Promise.all((Object.keys(RECORDING_STATES) as RecordingState[]).map(async (key) =>
      [key, await prisma.channelVideo.count({ where: { ...scope, ...kindFilter, ...RECORDING_STATES[key] } })] as const))) : null;
    // An uploaded file has no platform thumbnail: its first rendered clip's frame stands in once there is one.
    return {
      success: true,
      meta: {
        kindCounts: Object.fromEntries(VIDEO_KINDS.map((k) => [k, kinds.find((row) => row.kind === k)?._count._all ?? 0])),
        ...(stateCounts ? { stateCounts } : {}),
      },
      data: videos.map(({ _count, ...video }) => ({
        ...video,
        momentsCount: _count.highlights,
        thumbnailUrl: video.thumbnailUrl ?? signedThumbnail(video.clips.find((clip) => clip.thumbnailKey)?.thumbnailKey ?? null),
        clips: video.clips.map(({ thumbnailKey: _thumbnailKey, ...clip }) => clip),
      })),
    };
  });

  /** One detected recording: its platform statistics, player embed, clips and how they performed. */
  app.get('/api/v1/monitor/videos/:videoId/details', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'VIEWER');
    if (!ctx) return;
    const { videoId } = request.params as { videoId: string };
    const video = await prisma.channelVideo.findFirst({
      where: { id: videoId, workspaceId: ctx.workspaceId },
      include: {
        creator: { select: { id: true, displayName: true, handle: true, platform: true, avatarUrl: true, channelUrl: true, autoMonitorEnabled: true } },
        clips: {
          // A clip stopped before it was made is a moment again (cancelClip).
          where: { NOT: { executionStatus: 'CANCELLED', archivedAt: { not: null } } },
          orderBy: { createdAt: 'desc' },
          select: {
            ...VIDEO_CLIP_SELECT,
            publishPosts: { orderBy: { createdAt: 'asc' }, select: { ...VIDEO_CLIP_POST_SELECT, metricSnapshots: { orderBy: { capturedAt: 'desc' }, take: 1 } } },
          },
        },
        // Moments found and not rendered yet (moments-first clipping), strongest first.
        highlights: {
          where: PICKABLE_MOMENT, orderBy: { totalScore: 'desc' }, take: 40,
          select: { id: true, startSec: true, endSec: true, category: true, totalScore: true, reason: true, clipDataJson: true },
        },
      },
    });
    if (!video) return reply.status(404).send({ success: false, error: 'That video no longer exists.' });
    const moments = video.highlights.map(({ clipDataJson, ...moment }) => {
      let clip: { title?: string; transcript?: string } = {};
      try { clip = (JSON.parse(clipDataJson ?? '{}') as { clip?: typeof clip }).clip ?? {}; } catch { /* shown without words */ }
      return { ...moment, durationSec: moment.endSec - moment.startSec, title: clip.title ?? null, transcript: clip.transcript ?? '' };
    });
    const thumbnailUrl = video.thumbnailUrl ?? signedThumbnail(video.clips.find((clip) => clip.thumbnailKey)?.thumbnailKey ?? null);
    const stats = await fetchSourceVideoStats(video.creator.platform, video.externalVideoId);
    const latest = video.clips.flatMap((clip) => clip.publishPosts.flatMap((post) => post.metricSnapshots.slice(0, 1)));
    const clipPerformance = latest.reduce((sum, snap) => ({
      views: sum.views + snap.views, likes: sum.likes + snap.likes, comments: sum.comments + snap.comments, shares: sum.shares + snap.shares,
    }), { views: 0, likes: 0, comments: 0, shares: 0 });
    let analysis: Record<string, unknown> = {};
    try { analysis = JSON.parse(video.analysisCostJson) as Record<string, unknown>; } catch { /* keep empty */ }
    return {
      success: true,
      data: {
        video: {
          id: video.id, title: video.title, videoUrl: video.videoUrl, thumbnailUrl,
          externalVideoId: video.externalVideoId, detectionStatus: video.detectionStatus, automationError: video.automationError,
          publishedAt: video.publishedAt, detectedAt: video.detectedAt, durationSec: video.durationSec, kind: video.kind,
          analysisProgress: video.analysisProgress, draftMomentsJson: video.draftMomentsJson,
          waitsForRequest: waitsForRequest(video),
        },
        moments,
        creator: video.creator,
        embed: embedFor(video.creator.platform, video.externalVideoId),
        stats,
        analysis,
        clips: video.clips.map(videoClipView),
        clipPerformance: { ...clipPerformance, postsTracked: latest.length },
      },
    };
  });

  /**
   * Make a clip of one moment found in a video (moments-first clipping): it is rendered now and uses one clip of
   * this month's plan. With `post`, the click approves it too and its posts go out once it is rendered.
   */
  app.post('/api/v1/highlights/:highlightId/clip', async (request, reply) => {
    const body = (request.body ?? {}) as { post?: unknown; accountIds?: unknown; scheduledFor?: unknown };
    const post = body.post === true;
    // Posting needs the right to approve clips; making one only needs to be a member.
    const ctx = post ? await requirePermission(prisma, request, reply, 'clip.review') : await requireAuth(prisma, request, reply, 'MEMBER');
    if (!ctx) return;
    const { highlightId } = request.params as { highlightId: string };
    if (body.accountIds !== undefined && !(Array.isArray(body.accountIds) && body.accountIds.every((id) => typeof id === 'string'))) {
      return reply.status(400).send({ success: false, error: 'Choose the accounts to post to.' });
    }
    let scheduledFor: Date | null = null;
    if (body.scheduledFor !== undefined && body.scheduledFor !== null) {
      scheduledFor = new Date(String(body.scheduledFor));
      const problem = Number.isNaN(scheduledFor.getTime()) ? 'Pick a valid posting time.' : scheduleProblem(scheduledFor);
      if (problem) return reply.status(400).send({ success: false, error: problem });
      if (!post) return reply.status(400).send({ success: false, error: 'Only a clip that is posted can have a posting time.' });
      const refusal = await automationRefusal(prisma, ctx.workspaceId, 'SCHEDULE');
      if (refusal) return reply.status(402).send(refusal);
    }
    const result = await clipMoment(prisma, {
      workspaceId: ctx.workspaceId, highlightId, post, scheduledFor,
      ...(Array.isArray(body.accountIds) ? { accountIds: body.accountIds as string[] } : {}),
    });
    if (!result.ok) return reply.status(result.status).send({ success: false, error: result.error });
    if (result.created) {
      await logAudit(post ? 'MOMENT_CLIPPED_AND_APPROVED' : 'MOMENT_CLIPPED', 'ClipJob', result.clipId,
        { highlightId, posts: result.posts, ...(scheduledFor ? { scheduledFor: scheduledFor.toISOString() } : {}) }, ctx.workspaceId, ctx.userId);
    }
    return reply.status(result.created ? 201 : 200).send({ success: true, data: result });
  });

  /** What clipping a recording by hand would use from this month's plan, shown before it is queued. */
  app.get('/api/v1/monitor/videos/:videoId/clip-estimate', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'MEMBER');
    if (!ctx) return;
    const { videoId } = request.params as { videoId: string };
    const estimate = await clipEstimate(prisma, ctx.workspaceId, videoId);
    if (!estimate) return reply.status(404).send({ success: false, error: 'That recording no longer exists.' });
    return { success: true, data: estimate };
  });

  /** Not one a worker holds right now: making it due again would start a second analysis beside the first. */
  const startable = (now: Date) => [{ detectionStatus: 'SKIPPED' }, {
    detectionStatus: 'DETECTED', OR: [{ analysisStartedAt: null }, { nextAutomationAttemptAt: null }, { nextAutomationAttemptAt: { lte: now } }],
  }];

  /** Asks the worker to analyze a recording it skipped (only the newest is clipped automatically). */
  app.post('/api/v1/monitor/videos/:videoId/clip', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'MEMBER');
    if (!ctx) return;
    const { videoId } = request.params as { videoId: string };
    const now = new Date();
    const queued = await prisma.channelVideo.updateMany({
      where: {
        id: videoId, workspaceId: ctx.workspaceId, clipJobId: null, clips: { none: {} },
        OR: startable(now),
      },
      // Asked for by hand: analysed ahead of the recordings the channel check queued on its own, and also while the
      // creator's automatic clipping is off.
      data: {
        detectionStatus: 'DETECTED', nextAutomationAttemptAt: REQUESTED_ATTEMPT_AT, requestedAt: now,
        automationError: null, planHold: null, automationFailures: 0,
      },
    });
    if (!queued.count) return reply.status(409).send({ success: false, error: 'This video is already clipped or being processed.' });
    await logAudit('VIDEO_QUEUED_FOR_CLIPPING', 'ChannelVideo', videoId, {}, ctx.workspaceId, ctx.userId);
    return reply.status(202).send({ success: true, data: { id: videoId, detectionStatus: 'DETECTED' } });
  });

  /**
   * Clips a part of a recording that is longer than the plan allows, instead of holding it for an upgrade: the
   * stretch the person picked, or the plan's longest stretch from the start.
   */
  app.post('/api/v1/monitor/videos/:videoId/clip-part', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'MEMBER');
    if (!ctx) return;
    const { videoId } = request.params as { videoId: string };
    const body = (request.body ?? {}) as { startSec?: unknown };
    const video = await prisma.channelVideo.findFirst({
      where: { id: videoId, workspaceId: ctx.workspaceId },
      select: { id: true, durationSec: true, clipJobId: true, detectionStatus: true, planHold: true },
    });
    if (!video) return reply.status(404).send({ success: false, error: 'That recording no longer exists.' });
    if (video.clipJobId || !['SKIPPED', 'DETECTED'].includes(video.detectionStatus)) {
      return reply.status(409).send({ success: false, error: 'This video is already clipped or being processed.' });
    }
    const workspace = await prisma.workspace.findUnique({ where: { id: ctx.workspaceId }, select: { id: true, planTier: true, subscriptionStatus: true, createdAt: true } });
    const { plan } = await effectivePlan(prisma, workspace);
    const maxSec = Math.min(plan.maxRecordingHours, plan.maxRunHours ?? Infinity) * 3600;
    const durationSec = video.durationSec ?? 0;
    if (durationSec <= maxSec) {
      return reply.status(400).send({ success: false, error: 'This recording fits the plan: use "Find moments" to clip all of it.' });
    }
    const startInput = body.startSec === undefined ? 0 : Number(body.startSec);
    if (!Number.isFinite(startInput) || startInput < 0 || startInput >= durationSec) {
      return reply.status(400).send({ success: false, error: 'Pick a start inside the recording.' });
    }
    // The part ends at the recording's end when the plan's stretch would run past it.
    const startSec = Math.floor(Math.min(startInput, durationSec - 60));
    const endSec = Math.min(durationSec, startSec + maxSec);
    const now = new Date();
    const queued = await prisma.channelVideo.updateMany({
      where: { id: videoId, workspaceId: ctx.workspaceId, clipJobId: null, OR: startable(now) },
      data: {
        detectionStatus: 'DETECTED', segmentStartSec: startSec, segmentEndSec: endSec, nextAutomationAttemptAt: REQUESTED_ATTEMPT_AT,
        requestedAt: now, automationError: null, planHold: null, automationFailures: 0, analysisStartedAt: null,
      },
    });
    if (!queued.count) return reply.status(409).send({ success: false, error: 'This video is already clipped or being processed.' });
    await logAudit('VIDEO_PART_QUEUED_FOR_CLIPPING', 'ChannelVideo', videoId, { startSec, endSec }, ctx.workspaceId, ctx.userId);
    return reply.status(202).send({ success: true, data: { id: videoId, detectionStatus: 'DETECTED', startSec, endSec } });
  });

  /**
   * Waiting recordings a person takes out of the queue: found, live or finalizing, not yet clipped, and not held by
   * a worker right now (a start time whose lease is still running); and recordings held by the plan, which would
   * otherwise continue on their own after an upgrade. "Find moments" puts one back.
   */
  const skippable = (now: Date) => ({
    clipJobId: null,
    OR: [
      {
        detectionStatus: { in: ['DETECTED', 'LIVE', 'FINALIZING'] },
        OR: [{ analysisStartedAt: null }, { nextAutomationAttemptAt: null }, { nextAutomationAttemptAt: { lte: now } }],
      },
      { detectionStatus: 'SKIPPED', planHold: { not: null }, NOT: { planHold: { startsWith: 'MORE_' } } },
    ],
  });
  const SKIPPED_BY_USER = 'Skipped. Use "Find moments" to clip it.';

  /** Takes one waiting recording out of the queue. */
  app.post('/api/v1/monitor/videos/:videoId/skip', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'MEMBER');
    if (!ctx) return;
    const { videoId } = request.params as { videoId: string };
    const skipped = await prisma.channelVideo.updateMany({
      where: { id: videoId, workspaceId: ctx.workspaceId, ...skippable(new Date()) },
      data: { detectionStatus: 'SKIPPED', automationError: SKIPPED_BY_USER, nextAutomationAttemptAt: null, requestedAt: null, analysisStartedAt: null, planHold: null },
    });
    if (!skipped.count) {
      const video = await prisma.channelVideo.findFirst({ where: { id: videoId, workspaceId: ctx.workspaceId }, select: { detectionStatus: true, clipJobId: true } });
      if (!video) return reply.status(404).send({ success: false, error: 'That recording no longer exists.' });
      return reply.status(409).send({ success: false, error: video.detectionStatus === 'DETECTED' && !video.clipJobId
        ? 'It is being checked right now. Skip it again in a few minutes, or pause the creator.'
        : 'This recording is not waiting in the queue.' });
    }
    await logAudit('VIDEO_SKIPPED', 'ChannelVideo', videoId, {}, ctx.workspaceId, ctx.userId);
    return { success: true, data: { id: videoId, detectionStatus: 'SKIPPED' } };
  });

  /** Takes every waiting recording of one creator out of the queue; one being checked right now finishes. */
  app.post('/api/v1/creators/:id/clear-queue', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'MEMBER');
    if (!ctx) return;
    const { id } = request.params as { id: string };
    const creator = await prisma.creatorAccount.findFirst({ where: { id, workspaceId: ctx.workspaceId, removedAt: null }, select: { id: true } });
    if (!creator) return reply.status(404).send({ success: false, error: 'That creator no longer exists.' });
    const now = new Date();
    const skipped = await prisma.channelVideo.updateMany({
      where: { creatorId: id, workspaceId: ctx.workspaceId, ...skippable(now) },
      data: { detectionStatus: 'SKIPPED', automationError: SKIPPED_BY_USER, nextAutomationAttemptAt: null, requestedAt: null, analysisStartedAt: null, planHold: null },
    });
    const running = await prisma.channelVideo.count({
      where: { creatorId: id, workspaceId: ctx.workspaceId, detectionStatus: 'DETECTED', clipJobId: null, analysisStartedAt: { not: null }, nextAutomationAttemptAt: { gt: now } },
    });
    await logAudit('CREATOR_QUEUE_CLEARED', 'CreatorAccount', id, { skipped: skipped.count, running }, ctx.workspaceId, ctx.userId);
    return { success: true, data: { skipped: skipped.count, running } };
  });

  /** Takes every waiting recording of the workspace out of the queue; ones being checked right now finish. */
  app.post('/api/v1/monitor/clear-queue', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'MEMBER');
    if (!ctx) return;
    const now = new Date();
    const skipped = await prisma.channelVideo.updateMany({
      where: { workspaceId: ctx.workspaceId, ...skippable(now) },
      data: { detectionStatus: 'SKIPPED', automationError: SKIPPED_BY_USER, nextAutomationAttemptAt: null, requestedAt: null, analysisStartedAt: null, planHold: null },
    });
    const running = await prisma.channelVideo.count({
      where: { workspaceId: ctx.workspaceId, detectionStatus: 'DETECTED', clipJobId: null, analysisStartedAt: { not: null }, nextAutomationAttemptAt: { gt: now } },
    });
    await logAudit('WORKSPACE_QUEUE_CLEARED', 'Workspace', ctx.workspaceId, { skipped: skipped.count, running }, ctx.workspaceId, ctx.userId);
    return { success: true, data: { skipped: skipped.count, running } };
  });

  /**
   * Pauses or resumes automatic clipping for every channel in the workspace at once. Recordings already being
   * checked finish; paused channels are not checked for new recordings and their waiting ones stay put.
   */
  app.post('/api/v1/monitor/pause', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'MEMBER');
    if (!ctx) return;
    const paused = (request.body as { paused?: unknown } | null)?.paused;
    if (typeof paused !== 'boolean') return reply.status(400).send({ success: false, error: 'Choose pause or resume.' });
    const changed = await prisma.creatorAccount.updateMany({
      where: { workspaceId: ctx.workspaceId, platform: { not: 'UPLOAD' }, removedAt: null },
      data: { autoMonitorEnabled: !paused },
    });
    await logAudit(paused ? 'WORKSPACE_CLIPPING_PAUSED' : 'WORKSPACE_CLIPPING_RESUMED', 'Workspace', ctx.workspaceId, { creators: changed.count }, ctx.workspaceId, ctx.userId);
    return { success: true, data: { paused, creators: changed.count } };
  });

  /** Groups this recording's connected clips into numbered series (Part 1, 2, 3). Clips already in a series stay as they are. */
  app.post('/api/v1/monitor/videos/:videoId/series', async (request, reply) => {
    const ctx = await requirePermission(prisma, request, reply, 'clip.edit');
    if (!ctx) return;
    const { videoId } = request.params as { videoId: string };
    const video = await prisma.channelVideo.findFirst({ where: { id: videoId, workspaceId: ctx.workspaceId }, select: { id: true } });
    if (!video) return reply.status(404).send({ success: false, error: 'That recording no longer exists.' });
    const series = await planRecordingSeries(prisma, ctx.workspaceId, videoId);
    await logAudit('VIDEO_SERIES_PLANNED', 'ChannelVideo', videoId, { series: series.map((s) => s.id) }, ctx.workspaceId, ctx.userId);
    return { success: true, data: { series } };
  });

  /** Takes a series apart: its clips become single clips again. */
  app.delete('/api/v1/series/:seriesId', async (request, reply) => {
    const ctx = await requirePermission(prisma, request, reply, 'clip.edit');
    if (!ctx) return;
    const { seriesId } = request.params as { seriesId: string };
    if (!await ungroupSeries(prisma, ctx.workspaceId, seriesId)) {
      return reply.status(404).send({ success: false, error: 'That series no longer exists.' });
    }
    await logAudit('CLIP_SERIES_UNGROUPED', 'ClipSeries', seriesId, {}, ctx.workspaceId, ctx.userId);
    return { success: true, data: { id: seriesId } };
  });

  async function requireSourceWorkspace(request: FastifyRequest, reply: FastifyReply) {
    const token = request.headers['x-source-connector-token'];
    if (token === undefined) return (await requireAuth(prisma, request, reply, 'ADMIN'))?.workspaceId ?? null;
    const workspaceId = typeof token === 'string' ? resolveSourceConnectorWorkspace(token) : null;
    if (!workspaceId) {
      void reply.status(401).send({ success: false, error: 'This channel connection is not valid any more. Connect it again.' });
    }
    return workspaceId;
  }

  app.post('/api/v1/monitor/videos', async (request, reply) => {
    const workspaceId = await requireSourceWorkspace(request, reply);
    if (!workspaceId) return;
    const parsed = RegisterSourceVideoSchema.safeParse(request.body);
    if (!parsed.success) return reply.status(400).send({ success: false, error: parsed.error.flatten() });
    const { creatorId, externalVideoId, videoUrl, title, publishedAt } = parsed.data;
    const connector = request.headers['x-source-connector-token'] !== undefined;
    const creator = await prisma.creatorAccount.findFirst({
      where: { id: creatorId, workspaceId, removedAt: null, ...(connector ? { autoMonitorEnabled: true } : {}) },
      select: { platform: true },
    });
    if (!creator) return reply.status(404).send({ success: false, error: 'That creator no longer exists.' });

    if (!isCreatorPlatformUrl(creator.platform, videoUrl)) {
      return reply.status(400).send({ success: false, error: 'This link is not from the creator\'s channel platform.' });
    }

    const recordingStatus = parsed.data.recordingStatus ?? 'REPLAY';
    const detectionStatus = recordingStatus === 'REPLAY' ? 'DETECTED' : recordingStatus;
    const video = await prisma.$transaction(async tx => {
      const stored = await tx.channelVideo.upsert({
      where: { creatorId_externalVideoId: { creatorId, externalVideoId } },
      create: {
        workspaceId, creatorId, externalVideoId, videoUrl, title,
        publishedAt: new Date(publishedAt), durationSec: 0, detectionStatus, detectionSource: 'CREATOR_CONNECTOR',
      },
      update: { externalVideoId },
      });
      if (stored.detectionStatus !== detectionStatus && recordingStatus !== 'LIVE') {
        await tx.channelVideo.updateMany({
          where: { id: stored.id, clipJobId: null, detectionStatus: { in: recordingStatus === 'REPLAY' ? ['LIVE','FINALIZING'] : ['LIVE'] } },
          data: { detectionStatus, videoUrl, nextAutomationAttemptAt: null },
        });
        return tx.channelVideo.findUniqueOrThrow({ where: { id: stored.id } });
      }
      return stored;
    });
    return { success: true, data: video };
  });

  app.post('/api/v1/monitor/videos/:videoId/source-upload', async (request, reply) => {
    const workspaceId = await requireSourceWorkspace(request, reply);
    if (!workspaceId) return;
    const { videoId } = request.params as { videoId: string };
    const video = await prisma.channelVideo.findFirst({
      where: {
        id: videoId, workspaceId, clipJobId: null, detectionStatus: { in: ['DETECTED', 'SKIPPED'] },
        ...(request.headers['x-source-connector-token'] !== undefined ? { creator: { autoMonitorEnabled: true } } : {}),
      },
      select: { id: true, creatorId: true },
    });
    if (!video) return reply.status(404).send({ success: false, error: 'That recording is no longer available.' });
    const storage = getS3StorageConfig(!request.headers['x-source-connector-token']);
    if (!storage) return reply.status(503).send({ success: false, error: 'Video storage is temporarily unavailable. Try again shortly.' });
    const prefix = buildSourceBundlePrefix(workspaceId, video.creatorId, video.id);
    // People uploading from the app declare sizes, which the signed URLs then enforce. The trusted source
    // connector service may omit them (the worker still enforces MAX_SOURCE_BYTES when it reads the file).
    const sizes = (request.body ?? {}) as { videoBytes?: unknown; transcriptBytes?: unknown };
    const connector = request.headers['x-source-connector-token'] !== undefined;
    const videoBytes = sizes.videoBytes === undefined && connector ? undefined : Number(sizes.videoBytes);
    const transcriptBytes = sizes.transcriptBytes === undefined && connector ? undefined : Number(sizes.transcriptBytes);
    if ((videoBytes !== undefined && (!Number.isSafeInteger(videoBytes) || videoBytes <= 0 || videoBytes > MAX_SOURCE_BYTES)) ||
      (transcriptBytes !== undefined && (!Number.isSafeInteger(transcriptBytes) || transcriptBytes <= 0 || transcriptBytes > 1024 * 1024))) {
      return reply.status(400).send({ success: false, error: 'The video must be under 250 MB and the transcript under 1 MB.' });
    }
    return {
      success: true,
      data: {
        videoUploadUrl: createPresignedS3Url({ config: storage, method: 'PUT', objectKey: `${prefix}/source.mp4`, contentLength: videoBytes }),
        transcriptUploadUrl: createPresignedS3Url({ config: storage, method: 'PUT', objectKey: `${prefix}/transcript.json`, contentLength: transcriptBytes }),
        expiresSec: 900,
      },
    };
  });

  app.post('/api/v1/monitor/videos/:videoId/queue', async (request, reply) => {
    const workspaceId = await requireSourceWorkspace(request, reply);
    if (!workspaceId) return;
    const { videoId } = request.params as { videoId: string };
    const video = await prisma.channelVideo.findFirst({
      where: { id: videoId, workspaceId, creator: { autoMonitorEnabled: true } },
    });
    if (!video) return reply.status(404).send({ success: false, error: 'That recording is no longer available.' });
    if (video.clipJobId) return { success: true, data: video };
    const storage = getS3StorageConfig();
    if (!storage) return reply.status(503).send({ success: false, error: 'Video storage is temporarily unavailable. Try again shortly.' });

    const prefix = buildSourceBundlePrefix(workspaceId, video.creatorId, video.id);
    try {
      const transcript = await readTranscript(storage, `${prefix}/transcript.json`);
      if (!transcript?.cues.length) throw new Error('No speech cues supplied');
    } catch {
      return reply.status(422).send({ success: false, error: 'The transcript is missing or unreadable. Upload it again.' });
    }
    await prisma.channelVideo.updateMany({
      where: { id: video.id, workspaceId, clipJobId: null, detectionStatus: { in: ['DETECTED', 'SKIPPED'] } },
      data: { detectionStatus: 'DETECTED', nextAutomationAttemptAt: null },
    });
    return reply.status(202).send({ success: true, data: { id: video.id } });
  });

  app.post('/api/v1/monitor/scan', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'MEMBER');
    if (!ctx) return;
    const body = (request.body ?? {}) as { creatorId?: string };
    // Twitch and Kick are listed by the worker, which on a plan without automation reads a channel once. Asking for a
    // check makes it read the channel again.
    if (!await watchingAllowed(prisma, ctx.workspaceId)) {
      await prisma.creatorAccount.updateMany({
        where: { workspaceId: ctx.workspaceId, removedAt: null, platform: { in: ['TWITCH', 'KICK'] }, ...(body.creatorId ? { id: body.creatorId } : {}) },
        data: { discoveryCursor: null },
      });
    }

    const result = await scanWorkspaceChannels({
      prisma,
      workspaceId: ctx.workspaceId,
      userId: ctx.userId,
      ...(body.creatorId ? { creatorId: body.creatorId } : {}),
      trackConversion,
      logAudit,
    });
    if (!result) return reply.status(404).send({ success: false, error: 'This workspace no longer exists.' });
    return { success: true, data: result };
  });
}
