import { createCreatorWithinPlan } from './creator-limit.js';
import type { FastifyInstance } from 'fastify';
import type { PrismaClient } from '@prisma/client';
import { ContentStrategySchema, parseRunStyle, SpokenLanguageSchema, planFor, RunStyleSchema, STRATEGY_MODES, type RunStyle } from '@clip-network/shared';
import { resolveStyle, styleRefusal } from './editing-styles.js';
import { resolveStrategy } from '../discovery/strategy.js';

/**
 * A run's style as stored on the recording, with what to make (a kind of moment or the creator's own words) read once
 * into the fields picking uses; null when nothing was picked.
 */
export function storedRunStyle(style: RunStyle | null): string | null {
  if (!style) return null;
  const resolved = resolveStrategy(style.strategy);
  // Stored only in a shape that reads back (an unreadable run style would lose the layout and captions too).
  const strategy = resolved && ContentStrategySchema.safeParse(resolved).success ? resolved : undefined;
  const stored = { ...style, strategy };
  return Object.values(stored).some((value) => value !== undefined) ? JSON.stringify(stored) : null;
}
import { assertPublicUrl, requireAuth } from '../../auth.js';
import { automationRefusal, effectivePlan, ensureCurrentBillingPeriod, planLimitError, watchingAllowed } from '../../billing-period.js';
import { syncCreatorDefaultCampaign } from '../campaign/service.js';
import { linkNewCreator } from '../distribution/default-routes.js';
import type { LogAudit, TrackConversion } from '../shared.js';
import { estimateClipping, type ClipEstimate } from './clip-estimate.js';
import { lookupRecording, parseRecordingLink, type RecordingInfo, type RecordingLink } from './recording-sources.js';
import { embedFor } from './video-details.js';
import { PICKABLE_MOMENT, signedThumbnail, VIDEO_CLIP_SELECT, videoClipView } from './video-clip-view.js';
import { randomUUID } from 'node:crypto';
import { openAsBlob } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { downloadPublicVideo, downloadUrlFor, LinkImportError } from '../../integrations/link-import.js';
import { buildSourceBundlePrefix, createPresignedS3Url, deleteObject, getS3StorageConfig, type S3StorageConfig } from '../../integrations/storage.js';
import { storageRefusal } from '../../services/storage-limit.js';
import { MAX_UPLOAD_BYTES } from './render-clip.js';
import { clipsAllowedThisRun, MORE_MOMENTS_HOLD, MORE_REQUESTED_HOLD, readTranscript, UPLOAD_PLATFORM, waitsForRequest } from './source-automation.js';
import { checkedSpans, coveredSec, MIN_REST_SEC, parseRunParts, partsOf, uncheckedStretches } from './run-parts.js';
import { chapterList } from '../discovery/topic-segments.js';

/** Longest uploaded file accepted, in seconds (the size limit usually comes first). */
const MAX_UPLOAD_SEC = 12 * 3600;

/** What a recording shows while its file is still being sent (the recording page matches it). */
export const UPLOADING = 'Uploading…';
/** What a recording shows while its link import downloads (the recording page matches it). */
export const LINK_IMPORTING = 'Importing from the link…';
/** Longer than any import can run (download plus a 60-minute storage upload); a row still importing after this was orphaned. */
export const LINK_IMPORT_STALE_MS = 3 * 3600_000;
const LINK_IMPORT_ORPHANED = 'The import stopped before it finished. Try the link again.';
/** Imports download up to 2 GB each to this process's disk: at most this many at once, per workspace and in all. */
export const MAX_LINK_IMPORTS_PER_WORKSPACE = 2;
export const MAX_LINK_IMPORTS_TOTAL = 6;
const activeLinkImports = new Map<string, number>();
let activeLinkImportsTotal = 0;

/**
 * Link imports run in the API process, so a restart mid-import leaves the recording showing "Importing" with nothing
 * behind it. Those rows end with a reason the person can act on. Returns how many ended.
 */
export async function expireStaleLinkImports(prisma: PrismaClient, now = new Date()) {
  const ended = await prisma.channelVideo.updateMany({
    where: {
      detectionSource: 'UPLOAD', detectionStatus: 'SKIPPED', automationError: LINK_IMPORTING,
      detectedAt: { lt: new Date(now.getTime() - LINK_IMPORT_STALE_MS) },
    },
    data: { automationError: LINK_IMPORT_ORPHANED },
  });
  return ended.count;
}

/** A display title from an uploaded file's name: no extension, separators as spaces, at most 200 characters. */
export function uploadTitle(fileName: unknown) {
  const raw = typeof fileName === 'string' ? fileName.trim() : '';
  const title = raw.replace(/\.[a-z0-9]{2,4}$/i, '').replace(/[_]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200);
  return title || 'Uploaded video';
}

/** A title for a video imported from a link: the file name in the link, or a plain fallback. */
export function linkTitle(link: string) {
  try {
    const last = decodeURIComponent(new URL(link).pathname.split('/').filter(Boolean).at(-1) ?? '');
    return /\.(mp4|mov|m4v|webm|mkv)$/i.test(last) ? uploadTitle(last) : 'Imported video';
  } catch {
    return 'Imported video';
  }
}

const LINK_IMPORT_HELP = 'Paste an https link to a video file, or a Google Drive or Dropbox share link set to "Anyone with the link".';

/**
 * The first run: paste one replay, watch its best clip, then choose to clip the channel's next stream.
 *
 * A replay pasted here tags its channel (when it is new to the workspace) without watching it for new
 * broadcasts; only this recording is clipped. "Auto-clip my next stream" switches watching on later, from
 * that moment. A replay longer than the plan allows is clipped from a chosen part of it.
 */

type Deps = {
  logAudit: LogAudit;
  trackConversion: TrackConversion;
  /** Looks a replay up on its platform; replaced in tests. */
  lookup?: (link: RecordingLink) => Promise<RecordingInfo | null>;
};

export type Segment = { startSec: number; endSec: number };

/**
 * What a person confirms when they start clipping a video, shown beside every start button (ReplayStart, uploads).
 * A public link is not permission to repurpose a video, so every start must carry `rightsConfirmed: true`; the
 * statement and its version are kept in the audit log against the recording.
 */
export const RIGHTS_STATEMENT = 'I own this video or have permission to clip and repost it.';
export const RIGHTS_STATEMENT_VERSION = 1;
const RIGHTS_REQUIRED = 'Confirm you own this video or have permission to clip it.';

/**
 * The rights answer a start request carries: CONFIRMED (the start button's statement was shown and clicked), REFUSED
 * (an explicit false) or NOT_SENT (a client from before the statement existed: an open tab, the extension). Only a
 * refusal stops the start; NOT_SENT is kept in the audit log as such, so the log never claims a confirmation. Pure.
 */
export function rightsAnswer(body: unknown): 'CONFIRMED' | 'REFUSED' | 'NOT_SENT' {
  const value = (body as { rightsConfirmed?: unknown } | null)?.rightsConfirmed;
  return value === true ? 'CONFIRMED' : value === false ? 'REFUSED' : 'NOT_SENT';
}

/** Shortest part worth analysing: one minute still holds a clip, and lets a short video skip its intro or outro. */
export const MIN_SEGMENT_SEC = 60;

/** "3 h 20 min", "45 min". */
export function formatLength(sec: number) {
  // Rounded first, so 59 min 40 s is "1 h" and never "60 min".
  const minutes = Math.round(sec / 60);
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return h ? (m ? `${h} h ${m} min` : `${h} h`) : `${m} min`;
}

/**
 * The part of a replay the plan lets this workspace clip, or why not. With no part asked for, a replay
 * longer than the plan allows is offered its first allowed stretch. Pure, so the rules can be tested.
 */
export function planForReplay(input: {
  durationSec: number; segment: Segment | null;
  plan: { monthlyAnalysisHours: number; maxRecordingHours: number; maxRunHours: number | null };
  analysisSecondsUsed: number; clipsUsed: number; clipLimit: number; alreadyCharged: boolean;
}): { estimate: ClipEstimate; maxSegmentSec: number; segment: Segment | null; suggestedSegment: Segment | null; error: string | null; secondsLeft: number } {
  const remainingSec = Math.max(0, input.plan.monthlyAnalysisHours * 3600 - input.analysisSecondsUsed);
  const maxSegmentSec = Math.floor(Math.min(input.plan.maxRecordingHours * 3600, (input.plan.maxRunHours ?? Infinity) * 3600, input.alreadyCharged ? Infinity : remainingSec));
  const known = input.durationSec > 0;
  let error: string | null = null;
  let segment: Segment | null = null;
  if (input.segment) {
    const startSec = Math.max(0, Math.floor(input.segment.startSec));
    const endSec = known ? Math.min(input.durationSec, Math.ceil(input.segment.endSec)) : Math.ceil(input.segment.endSec);
    if (endSec - startSec < MIN_SEGMENT_SEC) {
      error = 'Pick at least 1 minute of the video.';
    } else if (endSec - startSec > maxSegmentSec + 1) {
      error = `Pick at most ${formatLength(maxSegmentSec)}: that is what your plan has room for.`;
    } else if (!(known && startSec === 0 && endSec >= input.durationSec)) {
      segment = { startSec, endSec };
    }
  }
  const lengthSec = segment ? segment.endSec - segment.startSec : input.durationSec;
  const estimate = estimateClipping({
    videoId: '', title: '', durationSec: lengthSec, alreadyCharged: input.alreadyCharged, plan: input.plan,
    analysisSecondsUsed: input.analysisSecondsUsed, clipsUsed: input.clipsUsed, clipLimit: input.clipLimit,
  });
  const tooLong = known && !segment && !error && input.durationSec > maxSegmentSec;
  const suggestedSegment = tooLong && maxSegmentSec >= MIN_SEGMENT_SEC ? { startSec: 0, endSec: maxSegmentSec } : null;
  return { estimate, maxSegmentSec, segment, suggestedSegment, error, secondsLeft: Math.floor(remainingSec) };
}

/** What a run may use and make, for the screen where its part is chosen and its cost shown. */
function runPlanView(planned: ReturnType<typeof planForReplay>, planTier: string) {
  return {
    maxSegmentSec: planned.maxSegmentSec, suggestedSegment: planned.suggestedSegment, verdict: planned.estimate.verdict,
    message: planned.estimate.message, clipsLeft: planned.estimate.clipsLeft,
    monthlyHours: planned.estimate.monthlyHours,
    // The length of the chosen part comes off this, unless this month already counted the recording.
    secondsLeft: planned.secondsLeft, alreadyCharged: planned.estimate.alreadyCharged,
    // A pasted replay makes its clips straight away (no moments-first step), each counting toward the month.
    clipsPerRun: clipsAllowedThisRun(planTier, null, 0),
  };
}

function readSegment(raw: unknown): Segment | null | 'invalid' {
  if (raw === undefined || raw === null) return null;
  const value = raw as { startSec?: unknown; endSec?: unknown };
  const startSec = Number(value.startSec);
  const endSec = Number(value.endSec);
  return Number.isFinite(startSec) && Number.isFinite(endSec) && startSec >= 0 && endSec > startSec ? { startSec, endSec } : 'invalid';
}

/** Stored draft moments, kept only when well formed. */
export function parseDraftMoments(json: string | null): { startSec: number; endSec: number; transcript: string }[] {
  if (!json) return [];
  try {
    const value = JSON.parse(json) as unknown;
    return Array.isArray(value) ? value.flatMap((m) => {
      const moment = m as { startSec?: unknown; endSec?: unknown; transcript?: unknown };
      return typeof moment.startSec === 'number' && typeof moment.endSec === 'number' && moment.endSec > moment.startSec &&
        typeof moment.transcript === 'string' ? [{ startSec: moment.startSec, endSec: moment.endSec, transcript: moment.transcript }] : [];
    }).slice(0, 12) : [];
  } catch {
    return [];
  }
}

/** The first stretch of a finished recording that nobody checked yet; null while it is being checked, or when there is none. */
export function nextStretch(video: Parameters<typeof checkedSpans>[0] & { detectionStatus: string; planHold: string | null; liveClipping?: boolean }) {
  // Held back by a limit: it goes on by itself once there is room.
  const over = ['PROCESSING', 'CLIPPED', 'MOMENTS_READY', 'SKIPPED'].includes(video.detectionStatus) && (!video.planHold || video.planHold === MORE_MOMENTS_HOLD);
  const done = checkedSpans(video);
  return over && done.length && !video.liveClipping ? uncheckedStretches(video.durationSec, done)[0] ?? null : null;
}

/** Which part of a long recording is being checked, for its page: null when it is checked in one go. */
export function partProgress(video: { partsJson: string | null; durationSec: number; segmentStartSec: number | null; segmentEndSec: number | null }) {
  if (!video.partsJson) return null;
  const range = video.segmentStartSec != null && video.segmentEndSec != null
    ? { startSec: video.segmentStartSec, endSec: video.segmentEndSec } : { startSec: 0, endSec: video.durationSec };
  const parts = partsOf(range);
  const { done } = parseRunParts(video.partsJson);
  return parts.length > 1 ? { done: parts.filter((part) => coveredSec(part, done) * 2 >= part.endSec - part.startSec).length, total: parts.length } : null;
}

const LINK_HELP = 'Paste a link to one replay, for example twitch.tv/videos/123456789, youtube.com/watch?v=… or kick.com/name/videos/….';

export function registerReplayRoutes(app: FastifyInstance, prisma: PrismaClient, deps: Deps) {
  const { logAudit, trackConversion } = deps;
  const lookup = deps.lookup ?? lookupRecording;
  // A replay looked up for the preview is reused when it is submitted a moment later.
  const recent = new Map<string, { at: number; info: RecordingInfo }>();
  async function describe(link: RecordingLink) {
    const cached = recent.get(link.videoUrl);
    if (cached && Date.now() - cached.at < 10 * 60_000) return cached.info;
    const info = await lookup(link);
    if (info) {
      recent.set(link.videoUrl, { at: Date.now(), info });
      if (recent.size > 500) recent.delete(recent.keys().next().value!);
    }
    return info;
  }

  async function planContext(workspaceId: string, info: RecordingInfo, segment: Segment | null) {
    const workspace = await ensureCurrentBillingPeriod(prisma, workspaceId);
    if (!workspace) return null;
    const plan = planFor(workspace);
    const charged = await prisma.channelVideo.findFirst({
      where: { workspaceId, externalVideoId: info.externalVideoId, analysisCostJson: { not: '{}' } }, select: { id: true },
    });
    const planned = planForReplay({
      durationSec: info.durationSec, segment, plan, analysisSecondsUsed: workspace.analysisSecondsUsed,
      clipsUsed: workspace.clipsUsedThisPeriod, clipLimit: workspace.monthlyClipLimit, alreadyCharged: Boolean(charged),
    });
    return { ...planned, view: runPlanView(planned, workspace.planTier) };
  }

  async function readLink(body: unknown) {
    const raw = typeof (body as { url?: unknown } | null)?.url === 'string' ? (body as { url: string }).url : '';
    const link = raw.length <= 500 ? parseRecordingLink(raw) : null;
    if (!link) return { error: LINK_HELP, status: 400 as number } as const;
    try {
      const info = await describe(link);
      if (!info) return { error: 'That replay could not be found. Check that it is public and the link is complete.', status: 400 as number } as const;
      if (info.live) return { error: 'That broadcast is still live. Paste it again once it has ended and the replay is up.', status: 409 as number } as const;
      return { link, info } as const;
    } catch (error) {
      console.warn('Replay lookup failed', link.platform, error instanceof Error ? error.message.slice(0, 300) : 'unknown');
      return { error: 'The platform did not answer. Try again in a minute.', status: 503 as number } as const;
    }
  }

  /** What a pasted replay is and what clipping it uses, before anything is created. */
  app.post('/api/v1/replays/preview', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'MEMBER');
    if (!ctx) return;
    const read = await readLink(request.body);
    if ('error' in read) return reply.status(read.status ?? 400).send({ success: false, error: read.error });
    const planned = await planContext(ctx.workspaceId, read.info, null);
    if (!planned) return reply.status(404).send({ success: false, error: 'This workspace no longer exists.' });
    const { info } = read;
    return {
      success: true,
      data: {
        platform: info.platform, title: info.title, durationSec: info.durationSec, thumbnailUrl: info.thumbnailUrl,
        channel: info.channel, ...planned.view,
      },
    };
  });

  /** Clips one pasted replay (or a part of it). Its channel is tagged but not watched for new broadcasts. */
  app.post('/api/v1/replays', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'MEMBER');
    if (!ctx) return;
    const rights = rightsAnswer(request.body);
    if (rights === 'REFUSED') return reply.status(400).send({ success: false, errorCode: 'RIGHTS_REQUIRED', error: RIGHTS_REQUIRED });
    const segmentInput = readSegment((request.body as { segment?: unknown } | null)?.segment);
    if (segmentInput === 'invalid') return reply.status(400).send({ success: false, error: 'Pick where the part starts and ends.' });
    // The style picked for this run (the home page's pills); the creator's defaults otherwise.
    const styleInput = (request.body as { style?: unknown } | null)?.style;
    const style = styleInput === undefined ? null : RunStyleSchema.safeParse(styleInput);
    if (style && !style.success) return reply.status(400).send({ success: false, error: 'That clip style is not one we offer.' });
    if (style?.success && style.data.editingStyleId && !(await resolveStyle(prisma, ctx.workspaceId, style.data.editingStyleId))) {
      return reply.status(400).send({ success: false, error: 'Choose an available editing style.' });
    }
    const styleLimit = await styleRefusal(prisma, ctx.workspaceId, style?.success ? style.data.editingStyleId : null);
    if (styleLimit) return reply.status(402).send(styleLimit);
    const runStyleJson = storedRunStyle(style?.success ? style.data : null);
    // The spoken language picked for this run; "auto" or nothing leaves the creator's setting.
    const languageInput = (request.body as { spokenLanguage?: unknown } | null)?.spokenLanguage;
    if (languageInput !== undefined && !SpokenLanguageSchema.safeParse(languageInput).success) {
      return reply.status(400).send({ success: false, error: 'That language is not one we offer.' });
    }
    const spokenLanguage = typeof languageInput === 'string' && languageInput !== 'auto' ? languageInput : null;
    const read = await readLink(request.body);
    if ('error' in read) return reply.status(read.status ?? 400).send({ success: false, error: read.error });
    const { info } = read;
    const planned = await planContext(ctx.workspaceId, info, segmentInput);
    if (!planned) return reply.status(404).send({ success: false, error: 'This workspace no longer exists.' });
    if (planned.error) return reply.status(400).send({ success: false, error: planned.error });
    if (planned.suggestedSegment) {
      return reply.status(422).send({
        success: false, errorCode: 'NEEDS_SEGMENT', data: { maxSegmentSec: planned.maxSegmentSec, suggestedSegment: planned.suggestedSegment },
        error: `This replay is ${formatLength(info.durationSec)}. Your plan clips up to ${formatLength(planned.maxSegmentSec)} at a time: pick the part to clip.`,
      });
    }
    if (['NO_CLIPS_LEFT', 'NOT_ENOUGH_HOURS', 'TOO_LONG'].includes(planned.estimate.verdict)) {
      return reply.status(402).send({ success: false, errorCode: 'PLAN_LIMIT_REACHED', error: planned.estimate.message });
    }

    // The channel: the one already in the workspace, or a new creator that is not watched for new broadcasts.
    let creator = await prisma.creatorAccount.findFirst({
      where: { workspaceId: ctx.workspaceId, handle: info.channel.handle.toLowerCase(), removedAt: null },
      select: { id: true, displayName: true, platform: true },
    });
    let newCreator = false;
    if (creator && creator.platform !== info.platform) {
      return reply.status(409).send({ success: false, error: `Another channel named ${creator.displayName} is already in this workspace.` });
    }
    if (!creator) {
      const workspace = await prisma.workspace.findUnique({ where: { id: ctx.workspaceId }, select: { id: true, planTier: true, subscriptionStatus: true, createdAt: true } });
      const effective = await effectivePlan(prisma, workspace);
      const { plan } = effective;
      if (await prisma.creatorAccount.count({ where: { workspaceId: ctx.workspaceId, platform: { not: UPLOAD_PLATFORM }, removedAt: null } }) >= plan.maxCreators) {
        return reply.status(402).send({
          success: false, errorCode: 'PLAN_LIMIT_REACHED',
          error: planLimitError(effective, `Your ${plan.name} plan allows up to ${plan.maxCreators} creators. Upgrade to clip another channel.`),
        });
      }
      const created = await createCreatorWithinPlan(prisma, ctx.workspaceId, plan.maxCreators, {
        workspaceId: ctx.workspaceId, handle: info.channel.handle.toLowerCase(), displayName: info.channel.displayName,
        platform: info.platform, channelUrl: info.channel.channelUrl, tagsJson: JSON.stringify([info.channel.handle]),
        watchNewRecordings: false,
      });
      // Another add took the last place between the check above and this one.
      if (!created) {
        return reply.status(402).send({
          success: false, errorCode: 'PLAN_LIMIT_REACHED',
          error: planLimitError(effective, `Your ${plan.name} plan allows up to ${plan.maxCreators} creators. Upgrade to clip another channel.`),
        });
      }
      await syncCreatorDefaultCampaign(prisma, created);
      await linkNewCreator(prisma, ctx.workspaceId, created.id);
      creator = { id: created.id, displayName: created.displayName, platform: created.platform };
      newCreator = true;
      await logAudit('CREATOR_TAGGED', 'CreatorAccount', created.id, { from: 'PASTED_REPLAY' }, ctx.workspaceId, ctx.userId);
    }

    const segment = planned.segment;
    const existing = await prisma.channelVideo.findUnique({
      where: { creatorId_externalVideoId: { creatorId: creator.id, externalVideoId: info.externalVideoId } },
      select: { id: true, clipJobId: true, detectionStatus: true, segmentStartSec: true, _count: { select: { clips: true } } },
    });
    let videoId: string;
    // False when the recording was already clipped or on its way, and is only shown again.
    let started = true;
    if (existing && (existing.clipJobId || existing._count.clips > 0 || existing.detectionStatus === 'PROCESSING' ||
      (existing.detectionStatus === 'DETECTED' && existing.segmentStartSec === (segment?.startSec ?? null)))) {
      // Already clipped or on its way: show it instead of clipping it twice. One that only waited, because the
      // creator's automatic clipping is off, is asked for now.
      await prisma.channelVideo.updateMany({ where: { id: existing.id, detectionStatus: 'DETECTED', requestedAt: null }, data: { requestedAt: new Date() } });
      videoId = existing.id;
      started = false;
    } else if (existing) {
      await prisma.channelVideo.update({
        where: { id: existing.id },
        data: {
          detectionStatus: 'DETECTED', nextAutomationAttemptAt: null, requestedAt: new Date(), automationError: null, planHold: null,
          segmentStartSec: segment?.startSec ?? null, segmentEndSec: segment?.endSec ?? null, runStyleJson, spokenLanguage,
          ...(info.durationSec ? { durationSec: info.durationSec } : {}),
        },
      });
      videoId = existing.id;
    } else {
      videoId = (await prisma.channelVideo.create({
        data: {
          workspaceId: ctx.workspaceId, creatorId: creator.id, externalVideoId: info.externalVideoId, videoUrl: info.videoUrl,
          title: info.title, thumbnailUrl: info.thumbnailUrl, durationSec: info.durationSec,
          publishedAt: info.publishedAt ?? new Date(), detectionSource: 'PASTED_REPLAY', detectionStatus: 'DETECTED', requestedAt: new Date(),
          segmentStartSec: segment?.startSec ?? null, segmentEndSec: segment?.endSec ?? null, runStyleJson, spokenLanguage,
        },
      })).id;
    }
    const earlier = await prisma.conversionEvent.count({ where: { workspaceId: ctx.workspaceId, eventName: 'REPLAY_SUBMITTED' } });
    await trackConversion('REPLAY_SUBMITTED', ctx.workspaceId, {
      videoId, platform: info.platform, durationSec: info.durationSec, segment: Boolean(segment), firstRun: earlier === 0,
    });
    await logAudit('REPLAY_SUBMITTED', 'ChannelVideo', videoId, { segment }, ctx.workspaceId, ctx.userId);
    await logAudit('RIGHTS_CONFIRMED', 'ChannelVideo', videoId, { statement: RIGHTS_STATEMENT, version: RIGHTS_STATEMENT_VERSION, answer: rights, url: info.videoUrl }, ctx.workspaceId, ctx.userId);
    return reply.status(202).send({ success: true, data: { videoId, creatorId: creator.id, newCreator, platform: info.platform, started } });
  });

  /**
   * The plan check, the workspace's "Uploads" creator (made on the first upload) and the recording row, shared by
   * file uploads and link imports. The row waits as SKIPPED, showing `waiting`, until its file is in storage.
   * With `partLater` the part to clip is chosen while the file uploads, so a video too long for the plan is taken as
   * long as some part of it fits; the choice is checked when it arrives (POST .../complete).
   */
  async function createUpload(ctx: { workspaceId: string; userId: string }, title: string, durationSec: number, runStyleJson: string | null,
    waiting: string, partLater = false): Promise<{ videoId: string; prefix: string; plan: ReturnType<typeof runPlanView> } | { status: 402 | 404; error: string; errorCode?: 'PLAN_LIMIT_REACHED' }> {
    const workspace = await ensureCurrentBillingPeriod(prisma, ctx.workspaceId);
    if (!workspace) return { status: 404, error: 'This workspace no longer exists.' } as const;
    const plan = planFor(workspace);
    const planned = planForReplay({
      durationSec: Math.round(durationSec), segment: null, plan, alreadyCharged: false,
      analysisSecondsUsed: workspace.analysisSecondsUsed, clipsUsed: workspace.clipsUsedThisPeriod, clipLimit: workspace.monthlyClipLimit,
    });
    const { estimate } = planned;
    const partFits = partLater && planned.suggestedSegment !== null && estimate.verdict !== 'NO_CLIPS_LEFT';
    if (!partFits && ['NO_CLIPS_LEFT', 'NOT_ENOUGH_HOURS', 'TOO_LONG'].includes(estimate.verdict)) {
      return { status: 402, error: estimate.message, errorCode: 'PLAN_LIMIT_REACHED' } as const;
    }

    // Every upload belongs to the workspace's "Uploads" creator, made on the first upload.
    let creator = await prisma.creatorAccount.findFirst({
      where: { workspaceId: ctx.workspaceId, platform: UPLOAD_PLATFORM }, select: { id: true },
    });
    if (!creator) {
      const created = await prisma.creatorAccount.upsert({
        where: { workspaceId_platform_handle: { workspaceId: ctx.workspaceId, platform: UPLOAD_PLATFORM, handle: 'uploads' } },
        create: {
          workspaceId: ctx.workspaceId, handle: 'uploads', displayName: 'Uploads', platform: UPLOAD_PLATFORM, channelUrl: '',
          tagsJson: '[]', watchNewRecordings: false, autoMonitorEnabled: true,
        },
        update: {},
      });
      await syncCreatorDefaultCampaign(prisma, created);
      await linkNewCreator(prisma, ctx.workspaceId, created.id);
      creator = { id: created.id };
    }
    const externalVideoId = randomUUID();
    // SKIPPED with no error until the file is in: the worker only picks up DETECTED recordings.
    const video = await prisma.channelVideo.create({
      data: {
        workspaceId: ctx.workspaceId, creatorId: creator.id, externalVideoId, videoUrl: `upload:${externalVideoId}`, title,
        durationSec: Math.round(durationSec), publishedAt: new Date(), detectionSource: 'UPLOAD', detectionStatus: 'SKIPPED',
        automationError: waiting, runStyleJson,
      },
      select: { id: true },
    });
    const prefix = buildSourceBundlePrefix(ctx.workspaceId, creator.id, video.id);
    return { videoId: video.id, prefix, plan: runPlanView(planned, workspace.planTier) };
  }

  /**
   * Starts an upload: one MP4 straight from the person's computer, nothing else asked. Returns a signed URL the browser
   * PUTs the file to (locked to the declared size), then POST .../complete queues it. The file is transcribed and
   * clipped like a pasted replay, and its progress shows on the same replay page.
   */
  app.post('/api/v1/uploads', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'MEMBER');
    if (!ctx) return;
    const body = (request.body ?? {}) as { fileName?: unknown; bytes?: unknown; durationSec?: unknown; style?: unknown; partLater?: unknown };
    const rights = rightsAnswer(body);
    if (rights === 'REFUSED') return reply.status(400).send({ success: false, errorCode: 'RIGHTS_REQUIRED', error: RIGHTS_REQUIRED });
    const bytes = Number(body.bytes);
    if (!Number.isSafeInteger(bytes) || bytes <= 0 || bytes > MAX_UPLOAD_BYTES) {
      return reply.status(400).send({ success: false, error: 'Upload a video up to 2 GB.' });
    }
    // The browser reads the length from the file itself; the worker measures it again before charging.
    const declared = Number(body.durationSec);
    const durationSec = Number.isFinite(declared) && declared > 0 ? Math.min(declared, MAX_UPLOAD_SEC) : 0;
    const style = body.style === undefined ? null : RunStyleSchema.safeParse(body.style);
    if (style && !style.success) return reply.status(400).send({ success: false, error: 'That clip style is not one we offer.' });
    if (style?.success && style.data.editingStyleId && !(await resolveStyle(prisma, ctx.workspaceId, style.data.editingStyleId))) {
      return reply.status(400).send({ success: false, error: 'Choose an available editing style.' });
    }
    const styleLimit = await styleRefusal(prisma, ctx.workspaceId, style?.success ? style.data.editingStyleId : null);
    if (styleLimit) return reply.status(402).send(styleLimit);
    const runStyleJson = storedRunStyle(style?.success ? style.data : null);
    const storage = getS3StorageConfig(true);
    if (!storage) return reply.status(503).send({ success: false, error: 'Video storage is temporarily unavailable. Try again shortly.' });
    const full = await storageRefusal(prisma, storage, ctx.workspaceId, bytes);
    if (full) return reply.status(full.status).send(full.body);

    const title = uploadTitle(body.fileName);
    const created = await createUpload(ctx, title, durationSec, runStyleJson, UPLOADING, body.partLater === true);
    if ('error' in created) return reply.status(created.status).send({ success: false, error: created.error, ...(created.errorCode ? { errorCode: created.errorCode } : {}) });
    const { videoId, prefix } = created;
    await logAudit('UPLOAD_STARTED', 'ChannelVideo', videoId, { bytes, durationSec }, ctx.workspaceId, ctx.userId);
    await logAudit('RIGHTS_CONFIRMED', 'ChannelVideo', videoId, { statement: RIGHTS_STATEMENT, version: RIGHTS_STATEMENT_VERSION, answer: rights, upload: true }, ctx.workspaceId, ctx.userId);
    return reply.status(201).send({
      success: true,
      data: {
        videoId, plan: created.plan,
        uploadUrl: createPresignedS3Url({ config: storage, method: 'PUT', objectKey: `${prefix}/source.mp4`, contentLength: bytes, expiresSec: 3600 }),
        expiresSec: 3600,
      },
    });
  });

  /**
   * The browser finished uploading: check the file is there and queue it for clipping. A body carries what was chosen
   * while it uploaded (the part, the style, the language); without one the whole video is clipped as it was started.
   */
  app.post('/api/v1/uploads/:videoId/complete', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'MEMBER');
    if (!ctx) return;
    const { videoId } = request.params as { videoId: string };
    const video = await prisma.channelVideo.findFirst({
      where: { id: videoId, workspaceId: ctx.workspaceId, creator: { platform: UPLOAD_PLATFORM } },
      select: { id: true, creatorId: true, detectionStatus: true, clipJobId: true, durationSec: true },
    });
    if (!video) return reply.status(404).send({ success: false, error: 'That upload no longer exists.' });
    if (video.detectionStatus !== 'SKIPPED' || video.clipJobId) return reply.status(202).send({ success: true, data: { videoId: video.id } });
    const chosen = await uploadChoices(ctx.workspaceId, video.durationSec, request.body);
    if ('refusal' in chosen) return reply.status(chosen.status).send({ success: false, ...chosen.refusal });
    const storage = getS3StorageConfig();
    if (!storage) return reply.status(503).send({ success: false, error: 'Video storage is temporarily unavailable. Try again shortly.' });
    const key = `${buildSourceBundlePrefix(ctx.workspaceId, video.creatorId, video.id)}/source.mp4`;
    const head = await fetch(createPresignedS3Url({ config: storage, method: 'HEAD', objectKey: key }), {
      method: 'HEAD', redirect: 'error', signal: AbortSignal.timeout(15_000),
    }).catch(() => null);
    if (!head?.ok) return reply.status(409).send({ success: false, error: 'The upload did not finish. Choose the file again.' });
    // Several uploads started at once each fitted alone; the one that went over is not kept. Only the plan's limit
    // counts here: a file that has arrived is never thrown away because storage or the disk is having trouble.
    const full = await storageRefusal(prisma, storage, ctx.workspaceId, 0);
    if (full?.status === 402) {
      await deleteObject(storage, key);
      await prisma.channelVideo.updateMany({ where: { id: video.id, detectionStatus: 'SKIPPED' }, data: { automationError: full.body.error } });
      return reply.status(full.status).send(full.body);
    }
    await prisma.channelVideo.updateMany({
      where: { id: video.id, detectionStatus: 'SKIPPED', clipJobId: null },
      data: { detectionStatus: 'DETECTED', automationError: null, nextAutomationAttemptAt: null, requestedAt: new Date(), ...chosen.data },
    });
    const earlier = await prisma.conversionEvent.count({ where: { workspaceId: ctx.workspaceId, eventName: 'REPLAY_SUBMITTED' } });
    await trackConversion('REPLAY_SUBMITTED', ctx.workspaceId, { videoId: video.id, platform: UPLOAD_PLATFORM, firstRun: earlier === 0 });
    await logAudit('UPLOAD_COMPLETED', 'ChannelVideo', video.id, {}, ctx.workspaceId, ctx.userId);
    return reply.status(202).send({ success: true, data: { videoId: video.id } });
  });

  /** Checks what was chosen while a file uploaded, and turns it into the recording's fields. No body changes nothing. */
  async function uploadChoices(workspaceId: string, durationSec: number, raw: unknown) {
    const refuse = (status: 400 | 402 | 404 | 422, error: string, more: Record<string, unknown> = {}) => ({ status, refusal: { error, ...more } });
    const body = raw && typeof raw === 'object' ? raw as { segment?: unknown; style?: unknown; spokenLanguage?: unknown } : null;
    if (!body || !('segment' in body)) return { data: {} };
    const segmentInput = readSegment(body.segment);
    if (segmentInput === 'invalid') return refuse(400, 'Pick where the part starts and ends.');
    const style = body.style === undefined ? null : RunStyleSchema.safeParse(body.style);
    if (style && !style.success) return refuse(400, 'That clip style is not one we offer.');
    if (style?.success && style.data.editingStyleId && !(await resolveStyle(prisma, workspaceId, style.data.editingStyleId))) {
      return refuse(400, 'Choose an available editing style.');
    }
    const styleLimit = await styleRefusal(prisma, workspaceId, style?.success ? style.data.editingStyleId : null);
    if (styleLimit) return { status: 402 as const, refusal: styleLimit };
    if (body.spokenLanguage !== undefined && !SpokenLanguageSchema.safeParse(body.spokenLanguage).success) return refuse(400, 'That language is not one we offer.');
    const workspace = await ensureCurrentBillingPeriod(prisma, workspaceId);
    if (!workspace) return refuse(404, 'This workspace no longer exists.');
    const planned = planForReplay({
      durationSec, segment: segmentInput, plan: planFor(workspace), alreadyCharged: false,
      analysisSecondsUsed: workspace.analysisSecondsUsed, clipsUsed: workspace.clipsUsedThisPeriod, clipLimit: workspace.monthlyClipLimit,
    });
    if (planned.error) return refuse(400, planned.error);
    if (planned.suggestedSegment) {
      return refuse(422, `This video is ${formatLength(durationSec)}. Your plan clips up to ${formatLength(planned.maxSegmentSec)} at a time: pick the part to clip.`,
        { errorCode: 'NEEDS_SEGMENT', data: { maxSegmentSec: planned.maxSegmentSec, suggestedSegment: planned.suggestedSegment } });
    }
    if (['NO_CLIPS_LEFT', 'NOT_ENOUGH_HOURS', 'TOO_LONG'].includes(planned.estimate.verdict)) {
      return refuse(402, planned.estimate.message, { errorCode: 'PLAN_LIMIT_REACHED' });
    }
    return { data: {
      segmentStartSec: planned.segment?.startSec ?? null, segmentEndSec: planned.segment?.endSec ?? null,
      runStyleJson: storedRunStyle(style?.success ? style.data : null),
      spokenLanguage: typeof body.spokenLanguage === 'string' && body.spokenLanguage !== 'auto' ? body.spokenLanguage : null,
    } };
  }

  /** The person changed their mind before asking for clips: the file and its recording go. Nothing was used. */
  app.delete('/api/v1/uploads/:videoId', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'MEMBER');
    if (!ctx) return;
    const { videoId } = request.params as { videoId: string };
    // Only while it still waits for its file: once clipping was asked for, it is a recording like any other.
    const unasked = { id: videoId, workspaceId: ctx.workspaceId, detectionStatus: 'SKIPPED', automationError: UPLOADING, clipJobId: null, creator: { platform: UPLOAD_PLATFORM } };
    const video = await prisma.channelVideo.findFirst({ where: unasked, select: { id: true, creatorId: true } });
    if (!video || !(await prisma.channelVideo.deleteMany({ where: unasked })).count) {
      return reply.status(404).send({ success: false, error: 'That upload no longer exists.' });
    }
    const storage = getS3StorageConfig();
    if (storage) {
      await deleteObject(storage, `${buildSourceBundlePrefix(ctx.workspaceId, video.creatorId, video.id)}/source.mp4`)
        .catch((error: unknown) => { request.log.warn({ err: error }, 'A cancelled upload could not be removed from storage'); });
    }
    await logAudit('UPLOAD_CANCELLED', 'ChannelVideo', video.id, {}, ctx.workspaceId, ctx.userId);
    return { success: true, data: { videoId: video.id } };
  });

  /**
   * Imports a video from a public link (a direct file, or a Google Drive or Dropbox share link) as an upload. Answers
   * at once; the download runs here in the background, and the recording page shows "Importing" until the file is in
   * storage and clipping starts, or the reason it could not be imported.
   */
  app.post('/api/v1/uploads/from-link', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'MEMBER');
    if (!ctx) return;
    const body = (request.body ?? {}) as { url?: unknown; style?: unknown };
    const rights = rightsAnswer(body);
    if (rights === 'REFUSED') return reply.status(400).send({ success: false, errorCode: 'RIGHTS_REQUIRED', error: RIGHTS_REQUIRED });
    const link = typeof body.url === 'string' && body.url.length <= 2000 ? body.url.trim() : '';
    const downloadUrl = link ? downloadUrlFor(link) : null;
    if (!downloadUrl || !(await assertPublicUrl(downloadUrl)).safe) return reply.status(400).send({ success: false, error: LINK_IMPORT_HELP });
    const style = body.style === undefined ? null : RunStyleSchema.safeParse(body.style);
    if (style && !style.success) return reply.status(400).send({ success: false, error: 'That clip style is not one we offer.' });
    if (style?.success && style.data.editingStyleId && !(await resolveStyle(prisma, ctx.workspaceId, style.data.editingStyleId))) {
      return reply.status(400).send({ success: false, error: 'Choose an available editing style.' });
    }
    const styleLimit = await styleRefusal(prisma, ctx.workspaceId, style?.success ? style.data.editingStyleId : null);
    if (styleLimit) return reply.status(402).send(styleLimit);
    const runStyleJson = storedRunStyle(style?.success ? style.data : null);
    const storage = getS3StorageConfig();
    if (!storage) return reply.status(503).send({ success: false, error: 'Video storage is temporarily unavailable. Try again shortly.' });
    // The file's size is only known once it is here; importFromLink checks again then.
    const full = await storageRefusal(prisma, storage, ctx.workspaceId, 0);
    if (full) return reply.status(full.status).send(full.body);
    if ((activeLinkImports.get(ctx.workspaceId) ?? 0) >= MAX_LINK_IMPORTS_PER_WORKSPACE || activeLinkImportsTotal >= MAX_LINK_IMPORTS_TOTAL) {
      return reply.status(429).send({ success: false, errorCode: 'RATE_LIMITED', error: 'Other imports are still downloading. Try this link again once they finish.' });
    }
    const created = await createUpload(ctx, linkTitle(link), 0, runStyleJson, LINK_IMPORTING);
    if ('error' in created) return reply.status(created.status).send({ success: false, error: created.error, ...(created.errorCode ? { errorCode: created.errorCode } : {}) });
    // Only the host is kept: share links can carry access tokens.
    await logAudit('LINK_IMPORT_STARTED', 'ChannelVideo', created.videoId, { host: new URL(downloadUrl).hostname }, ctx.workspaceId, ctx.userId);
    await logAudit('RIGHTS_CONFIRMED', 'ChannelVideo', created.videoId, { statement: RIGHTS_STATEMENT, version: RIGHTS_STATEMENT_VERSION, answer: rights, host: new URL(downloadUrl).hostname }, ctx.workspaceId, ctx.userId);
    void importFromLink(created.videoId, ctx.workspaceId, created.prefix, downloadUrl, storage).catch((error: unknown) => {
      request.log.warn({ err: error }, 'Link import failed unexpectedly');
    });
    return reply.status(202).send({ success: true, data: { videoId: created.videoId } });
  });

  /** Downloads the link, stores it as the recording's source and queues it; on failure the recording shows why. */
  async function importFromLink(videoId: string, workspaceId: string, prefix: string, url: string, storage: S3StorageConfig) {
    activeLinkImports.set(workspaceId, (activeLinkImports.get(workspaceId) ?? 0) + 1);
    activeLinkImportsTotal++;
    let directory: string | undefined;
    try {
      directory = await mkdtemp(join(tmpdir(), 'clip-import-'));
      const file = join(directory, 'source.mp4');
      const { bytes, fileName } = await downloadPublicVideo(url, file, { maxBytes: MAX_UPLOAD_BYTES });
      const full = await storageRefusal(prisma, storage, workspaceId, bytes);
      if (full) throw new LinkImportError(full.body.error);
      const stored = await fetch(createPresignedS3Url({ config: storage, method: 'PUT', objectKey: `${prefix}/source.mp4`, contentLength: bytes, expiresSec: 3600 }), {
        method: 'PUT', body: await openAsBlob(file, { type: 'video/mp4' }), redirect: 'error', signal: AbortSignal.timeout(60 * 60_000),
      });
      if (!stored.ok) throw new Error(`Storage upload failed (HTTP ${stored.status})`);
      const queued = await prisma.channelVideo.updateMany({
        where: { id: videoId, detectionStatus: 'SKIPPED', clipJobId: null },
        data: { detectionStatus: 'DETECTED', automationError: null, nextAutomationAttemptAt: null, requestedAt: new Date(), ...(fileName ? { title: uploadTitle(fileName) } : {}) },
      });
      if (queued.count) {
        const earlier = await prisma.conversionEvent.count({ where: { workspaceId, eventName: 'REPLAY_SUBMITTED' } });
        await trackConversion('REPLAY_SUBMITTED', workspaceId, { videoId, platform: UPLOAD_PLATFORM, firstRun: earlier === 0, fromLink: true });
      }
    } catch (error) {
      const message = error instanceof LinkImportError ? error.message : 'The video could not be imported. Try again in a moment.';
      if (!(error instanceof LinkImportError)) console.warn('Link import failed', error instanceof Error ? error.message : 'unknown');
      await prisma.channelVideo.updateMany({ where: { id: videoId, detectionStatus: 'SKIPPED' }, data: { automationError: message } }).catch((writeError: unknown) => {
        // The row keeps showing "Importing" until expireStaleLinkImports ends it.
        console.warn('Link import failure not recorded', videoId, writeError instanceof Error ? writeError.message : 'unknown');
      });
    } finally {
      const left = (activeLinkImports.get(workspaceId) ?? 1) - 1;
      if (left > 0) activeLinkImports.set(workspaceId, left); else activeLinkImports.delete(workspaceId);
      activeLinkImportsTotal--;
      if (directory) await rm(directory, { recursive: true, force: true });
    }
  }

  /**
   * "Make more clips": Free clips the best few moments of a recording on its own (FREE_CLIPS_PER_RECORDING) and keeps
   * the rest under MORE_MOMENTS. This queues the recording again without that cap; the clips already made are kept,
   * and each new clip counts against the month's clips as usual.
   */
  app.post('/api/v1/replays/:videoId/more', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'MEMBER');
    if (!ctx) return;
    const { videoId } = request.params as { videoId: string };
    const queued = await prisma.channelVideo.updateMany({
      where: { id: videoId, workspaceId: ctx.workspaceId, planHold: MORE_MOMENTS_HOLD },
      data: { planHold: MORE_REQUESTED_HOLD, clipJobId: null, detectionStatus: 'DETECTED', automationError: null,
        nextAutomationAttemptAt: null, requestedAt: new Date(), analysisStartedAt: null, automationFailures: 0 },
    });
    if (!queued.count) {
      const video = await prisma.channelVideo.findFirst({ where: { id: videoId, workspaceId: ctx.workspaceId }, select: { id: true } });
      if (!video) return reply.status(404).send({ success: false, error: 'That recording no longer exists.' });
      return reply.status(409).send({ success: false, error: 'This recording has no more moments waiting.' });
    }
    await logAudit('MORE_CLIPS_REQUESTED', 'ChannelVideo', videoId, {}, ctx.workspaceId, ctx.userId);
    return reply.status(202).send({ success: true, data: { videoId } });
  });

  /**
   * Checks the next stretch nobody checked yet: on Free the next hour, on other plans the rest of it. It uses hours like
   * any video; the clips already made stay.
   */
  app.post('/api/v1/replays/:videoId/next', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'MEMBER');
    if (!ctx) return;
    const { videoId } = request.params as { videoId: string };
    const workspace = await ensureCurrentBillingPeriod(prisma, ctx.workspaceId);
    const video = await prisma.channelVideo.findFirst({ where: { id: videoId, workspaceId: ctx.workspaceId } });
    if (!video || !workspace) return reply.status(404).send({ success: false, error: 'That recording no longer exists.' });
    const done = checkedSpans(video);
    const next = nextStretch(video);
    if (!next) return reply.status(409).send({ success: false, error: 'Every part of this recording is checked already, or it is still being checked.' });
    const planned = planForReplay({
      durationSec: next.endSec - next.startSec, segment: null, plan: planFor(workspace), analysisSecondsUsed: workspace.analysisSecondsUsed,
      clipsUsed: workspace.clipsUsedThisPeriod, clipLimit: workspace.monthlyClipLimit, alreadyCharged: false,
    });
    if (planned.maxSegmentSec < Math.min(MIN_REST_SEC, next.endSec - next.startSec) || planned.estimate.clipsLeft <= 0) {
      return reply.status(402).send({ success: false, errorCode: 'PLAN_LIMIT_REACHED',
        error: planned.estimate.clipsLeft <= 0 ? `This month's ${workspace.monthlyClipLimit} clips are used up.` : 'This month\'s video time is used up.' });
    }
    const segment = { startSec: next.startSec, endSec: Math.min(next.endSec, next.startSec + planned.maxSegmentSec) };
    const queued = await prisma.channelVideo.updateMany({
      where: { id: video.id, detectionStatus: video.detectionStatus, partsJson: video.partsJson },
      data: {
        partsJson: JSON.stringify(video.partsJson ? parseRunParts(video.partsJson) : { paid: done, done }), segmentStartSec: segment.startSec, segmentEndSec: segment.endSec,
        clipJobId: null, detectionStatus: 'DETECTED', planHold: null, automationError: null, nextAutomationAttemptAt: null,
        requestedAt: new Date(), readyAt: new Date(), analysisStartedAt: null, analysisProgress: null, automationFailures: 0,
      },
    });
    if (!queued.count) return reply.status(409).send({ success: false, error: 'This recording changed just now. Try again.' });
    await logAudit('NEXT_PART_REQUESTED', 'ChannelVideo', videoId, { segment }, ctx.workspaceId, ctx.userId);
    return reply.status(202).send({ success: true, data: { videoId, segment } });
  });

  /**
   * "Ask for more": new clips from a recording whose clips are ready, picked for what the creator asks now ("find the
   * ten funniest moments", or a kind of moment). The transcript is kept, so this costs no new analysis hours; moments
   * already clipped are skipped, and each new clip counts against the month's clips as usual.
   */
  app.post('/api/v1/replays/:videoId/ask', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'MEMBER');
    if (!ctx) return;
    const { videoId } = request.params as { videoId: string };
    const body = (request.body ?? {}) as { ask?: unknown; mode?: unknown };
    const ask = typeof body.ask === 'string' ? body.ask.trim().slice(0, 300) : '';
    const mode = STRATEGY_MODES.find((value) => value === body.mode);
    if (body.mode !== undefined && !mode) return reply.status(400).send({ success: false, error: 'That kind of clip is not one we make.' });
    const strategy = resolveStrategy({ ...(mode ? { mode } : {}), ask });
    if (!strategy) return reply.status(400).send({ success: false, error: 'Say what to find, or pick a kind of clip.' });
    const video = await prisma.channelVideo.findFirst({ where: { id: videoId, workspaceId: ctx.workspaceId },
      select: { id: true, detectionStatus: true, planHold: true, runStyleJson: true } });
    if (!video) return reply.status(404).send({ success: false, error: 'That recording no longer exists.' });
    // Done, or waiting on the plan (more moments, the month's clips): a held recording is paused, not failed.
    const ready = ['CLIPPED', 'MOMENTS_READY'].includes(video.detectionStatus)
      || (video.detectionStatus === 'SKIPPED' && [MORE_MOMENTS_HOLD, 'CLIP_QUOTA'].includes(video.planHold ?? ''));
    if (!ready) return reply.status(409).send({ success: false, error: 'Wait until this recording\'s clips are ready, then ask again.' });
    const runStyleJson = storedRunStyle({ ...parseRunStyle(video.runStyleJson), strategy });
    const queued = await prisma.channelVideo.updateMany({
      where: { id: video.id, detectionStatus: video.detectionStatus },
      data: { runStyleJson, planHold: MORE_REQUESTED_HOLD, clipJobId: null, detectionStatus: 'DETECTED', automationError: null,
        nextAutomationAttemptAt: null, requestedAt: new Date(), analysisStartedAt: null, automationFailures: 0 },
    });
    if (!queued.count) return reply.status(409).send({ success: false, error: 'This recording changed just now. Try again.' });
    await logAudit('CLIPS_ASKED_FOR', 'ChannelVideo', videoId, { mode: strategy.mode, count: strategy.count ?? null }, ctx.workspaceId, ctx.userId);
    return reply.status(202).send({ success: true, data: { videoId, strategy } });
  });

  /** Where a pasted replay is: analysis progress, its clips (strongest first) and whether its channel is watched. */
  // The recording's chapters (its topic segments), each named by its own first sentence, with how many clips start
  // in it. Empty until the recording's transcript is stored.
  app.get('/api/v1/replays/:videoId/chapters', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'VIEWER');
    if (!ctx) return;
    const { videoId } = request.params as { videoId: string };
    const video = await prisma.channelVideo.findFirst({
      where: { id: videoId, workspaceId: ctx.workspaceId },
      select: { id: true, clips: { where: { executionStatus: { not: 'CANCELLED' } }, select: { startSec: true } } },
    });
    if (!video) return reply.status(404).send({ success: false, error: 'That replay no longer exists.' });
    const storage = getS3StorageConfig();
    const row = storage ? await prisma.transcript.findUnique({ where: { channelVideoId: video.id }, select: { objectKey: true } }) : null;
    if (!storage || !row) return { success: true, data: { chapters: [] } };
    try {
      const transcript = await readTranscript(storage, row.objectKey);
      return { success: true, data: { chapters: chapterList(transcript?.cues ?? [], video.clips.map((clip) => clip.startSec)) } };
    } catch (error) {
      request.log.warn({ err: error }, 'Chapters unavailable');
      return reply.status(503).send({ success: false, error: 'The chapters could not be loaded. Try again in a moment.' });
    }
  });

  async function nextForPage(video: Parameters<typeof nextStretch>[0] & { workspaceId: string }) {
    const next = nextStretch(video);
    if (!next) return null;
    const plan = planFor(await prisma.workspace.findUnique({ where: { id: video.workspaceId }, select: { planTier: true, subscriptionStatus: true, createdAt: true } }));
    return { ...next, runSec: Math.min(plan.maxRecordingHours, plan.maxRunHours ?? Infinity) * 3600 };
  }

  app.get('/api/v1/replays/:videoId', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'VIEWER');
    if (!ctx) return;
    const { videoId } = request.params as { videoId: string };
    const video = await prisma.channelVideo.findFirst({
      where: { id: videoId, workspaceId: ctx.workspaceId },
      include: {
        creator: { select: { id: true, displayName: true, platform: true, channelUrl: true, avatarUrl: true, watchNewRecordings: true, autoMonitorEnabled: true } },
        clips: {
          where: { executionStatus: { not: 'CANCELLED' } },
          select: { ...VIDEO_CLIP_SELECT, errorMessage: true, transcript: true },
        },
        highlights: { where: { clipId: { not: null } }, select: { clipId: true, totalScore: true } },
        // Moments nobody has picked yet, and clips somebody stopped: where to send a person who finds no clip here.
        _count: { select: { highlights: { where: PICKABLE_MOMENT }, clips: { where: { executionStatus: 'CANCELLED', archivedAt: null } } } },
      },
    });
    if (!video) return reply.status(404).send({ success: false, error: 'That replay no longer exists.' });
    const score = new Map(video.highlights.flatMap((h) => (h.clipId ? [[h.clipId, h.totalScore] as const] : [])));
    // Strongest first; clips without a score keep the order they were made in (also strongest first).
    const clips = video.clips
      .map((clip) => ({ ...clip, score: score.get(clip.id) ?? null }))
      .sort((a, b) => (b.score ?? -1) - (a.score ?? -1) || a.createdAt.getTime() - b.createdAt.getTime())
      .map(({ transcript, ...clip }) => ({ ...videoClipView(clip), excerpt: transcript.slice(0, 280) }));
    // An uploaded file has no platform thumbnail: its first rendered clip's frame stands in once there is one.
    const thumbnailUrl = video.thumbnailUrl ?? signedThumbnail(video.clips.find((clip) => clip.thumbnailKey)?.thumbnailKey ?? null);
    const ready = clips.find((clip) => clip.executionStatus === 'COMPLETED') ?? null;
    return {
      success: true,
      data: {
        video: {
          id: video.id, title: video.title, thumbnailUrl, videoUrl: video.videoUrl, durationSec: video.durationSec,
          detectionStatus: video.detectionStatus, analysisProgress: video.analysisProgress, automationError: video.automationError,
          // Seconds since this analysis started, measured here so a wrong clock on the viewer's device cannot skew the
          // time-left estimate; null while it is not being analysed.
          analysisElapsedSec: video.analysisStartedAt && video.detectionStatus === 'DETECTED'
            ? Math.max(0, Math.round((Date.now() - video.analysisStartedAt.getTime()) / 1000)) : null,
          waitsForRequest: waitsForRequest(video),
          planHold: video.planHold, detectedAt: video.detectedAt, firstClipReadyAt: video.firstClipReadyAt,
          parts: partProgress(video), nextStretch: await nextForPage(video),
          // Clipped while live: how far into the stream the live windows have looked, in seconds.
          liveClipping: video.liveClipping, liveCoveredSec: video.liveCoveredSec,
          segment: video.segmentStartSec != null && video.segmentEndSec != null ? { startSec: video.segmentStartSec, endSec: video.segmentEndSec } : null,
        },
        // The stored choice stays for an upgrade; what shows is what happens now.
        creator: { ...video.creator, watchNewRecordings: video.creator.watchNewRecordings && await watchingAllowed(prisma, ctx.workspaceId) },
        clips,
        firstReadyClipId: ready?.id ?? null,
        momentsCount: video._count.highlights,
        stoppedClips: video._count.clips,
        // Where the original can be played in the page (YouTube and Twitch embeds), for "play the original moment".
        embed: embedFor(video.creator.platform, video.externalVideoId),
        // Moments picked from captions before the full analysis, until the clips themselves exist.
        draftMoments: clips.length ? [] : parseDraftMoments(video.draftMomentsJson),
      },
    };
  });

  /** "Auto-clip my next stream": watch the creator's channel and clip broadcasts published from now on. */
  app.post('/api/v1/creators/:creatorId/watch', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'MEMBER');
    if (!ctx) return;
    const { creatorId } = request.params as { creatorId: string };
    const enabled = (request.body as { enabled?: unknown } | null)?.enabled !== false;
    const refusal = enabled ? await automationRefusal(prisma, ctx.workspaceId, 'WATCH') : null;
    if (refusal) return reply.status(402).send(refusal);
    const creator = await prisma.creatorAccount.findFirst({
      where: { id: creatorId, workspaceId: ctx.workspaceId, removedAt: null },
      select: { id: true, watchNewRecordings: true, discoveryCursor: true },
    });
    if (!creator) return reply.status(404).send({ success: false, error: 'That creator no longer exists.' });
    if (enabled && creator.watchNewRecordings) return { success: true, data: { id: creator.id, watchNewRecordings: true } };
    // No listing cursor from the pasted replay: it may be years old, and listing everything after it
    // queued the channel's whole back catalogue. Without a cursor, the first scan after this only marks
    // where the channel stands (channel-monitor.ts) and broadcasts after it are clipped.
    await prisma.creatorAccount.update({
      where: { id: creator.id },
      data: enabled
        ? { watchNewRecordings: true, autoMonitorEnabled: true, watchStartedAt: new Date() }
        : { watchNewRecordings: false },
    });
    if (enabled) await trackConversion('MONITORING_ENABLED', ctx.workspaceId, { creatorId });
    await logAudit(enabled ? 'CREATOR_WATCH_ENABLED' : 'CREATOR_WATCH_DISABLED', 'CreatorAccount', creator.id, {}, ctx.workspaceId, ctx.userId);
    return { success: true, data: { id: creator.id, watchNewRecordings: enabled } };
  });

  /** A clip was downloaded (people often post by hand), or its preview played: counted for activation. */
  app.post('/api/v1/clips/:clipId/events', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'VIEWER');
    if (!ctx) return;
    const { clipId } = request.params as { clipId: string };
    const kind = (request.body as { kind?: unknown } | null)?.kind;
    const eventName = kind === 'DOWNLOADED' ? 'CLIP_DOWNLOADED' : kind === 'PLAYED' ? 'CLIP_PREVIEW_PLAYED' : null;
    if (!eventName) return reply.status(400).send({ success: false, error: 'Unknown clip event.' });
    const clip = await prisma.clipJob.findFirst({
      where: { id: clipId, workspaceId: ctx.workspaceId }, select: { id: true, sourceVideoId: true, executionStatus: true },
    });
    if (!clip) return reply.status(404).send({ success: false, error: 'That clip no longer exists.' });
    if (clip.executionStatus !== 'COMPLETED') return reply.status(409).send({ success: false, error: 'This clip is not ready yet.' });
    // A preview play counts once per clip; every download counts.
    if (eventName === 'CLIP_PREVIEW_PLAYED') {
      const seen = await prisma.conversionEvent.findFirst({
        where: { workspaceId: ctx.workspaceId, eventName, metadataJson: { contains: `"clipId":"${clip.id}"` } }, select: { id: true },
      });
      if (seen) return { success: true, data: { recorded: false } };
    }
    await trackConversion(eventName, ctx.workspaceId, { clipId: clip.id, sourceVideoId: clip.sourceVideoId, userId: ctx.userId });
    return { success: true, data: { recorded: true } };
  });

  /** The clip whose posts have the most views, with the views each platform reported. */
  app.get('/api/v1/workspace/top-clip', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'VIEWER');
    if (!ctx) return;
    const posts = await prisma.publishPost.findMany({
      where: { workspaceId: ctx.workspaceId, status: 'PUBLISHED_LIVE' },
      select: { platform: true, clipJobId: true, metricSnapshots: { orderBy: { capturedAt: 'desc' }, take: 1, select: { views: true, likes: true } } },
      take: 2000,
    });
    const totals = new Map<string, { views: number; likes: number; byPlatform: Record<string, number> }>();
    for (const post of posts) {
      const snap = post.metricSnapshots[0];
      if (!snap) continue;
      const row = totals.get(post.clipJobId) ?? { views: 0, likes: 0, byPlatform: {} };
      row.views += snap.views;
      row.likes += snap.likes;
      row.byPlatform[post.platform] = (row.byPlatform[post.platform] ?? 0) + snap.views;
      totals.set(post.clipJobId, row);
    }
    const best = [...totals.entries()].sort(([, a], [, b]) => b.views - a.views)[0];
    if (!best || best[1].views <= 0) return { success: true, data: null };
    const clip = await prisma.clipJob.findFirst({
      where: { id: best[0], workspaceId: ctx.workspaceId },
      select: { id: true, title: true, durationSec: true, creatorId: true, creator: { select: { displayName: true } } },
    });
    if (!clip) return { success: true, data: null };
    const { creator, ...rest } = clip;
    return { success: true, data: { ...rest, creatorName: creator?.displayName ?? null, ...best[1] } };
  });

  /** Use a clip's look (style, layout, captions, sound effects) for its creator's next clips. */
  app.post('/api/v1/clips/:clipId/reuse-style', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'MEMBER');
    if (!ctx) return;
    const { clipId } = request.params as { clipId: string };
    const clip = await prisma.clipJob.findFirst({
      where: { id: clipId, workspaceId: ctx.workspaceId },
      select: { id: true, creatorId: true, layout: true, captionStyle: true, editingStyleId: true, enableSfx: true, creator: { select: { displayName: true } } },
    });
    if (!clip?.creatorId) return reply.status(404).send({ success: false, error: 'That clip no longer exists.' });
    // A built-in style has no row; a workspace style must still belong to this workspace.
    let styleId: string | null = null;
    if (clip.editingStyleId) {
      const row = await prisma.editingStyle.findUnique({ where: { id: clip.editingStyleId }, select: { workspaceId: true } });
      if (!row || row.workspaceId === ctx.workspaceId) styleId = clip.editingStyleId;
    }
    const refused = await styleRefusal(prisma, ctx.workspaceId, styleId);
    if (refused) return reply.status(402).send(refused);
    await prisma.creatorAccount.update({
      where: { id: clip.creatorId },
      data: {
        defaultLayout: clip.layout, defaultCaptionStyle: clip.captionStyle, enableSfx: clip.enableSfx,
        ...(styleId ? { editingStyleId: styleId } : {}),
      },
    });
    await logAudit('CREATOR_STYLE_FROM_CLIP', 'CreatorAccount', clip.creatorId, { clipId }, ctx.workspaceId, ctx.userId);
    return { success: true, data: { creatorId: clip.creatorId, creatorName: clip.creator?.displayName ?? null } };
  });
}
