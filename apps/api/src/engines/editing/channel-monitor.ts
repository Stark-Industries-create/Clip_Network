import { Prisma, type PrismaClient } from '@prisma/client';
import { tryFetchYouTubeChannelVideos, type ParsedFeedVideo } from '../../integrations/scheduler.js';
import { refreshCreatorProfile } from './channel-profile.js';
import { formatTabCursors, parseTabCursors } from './youtube-source.js';
import { effectivePlan } from '../../billing-period.js';
import { liveClippingAllowed } from './live-automation.js';

/**
 * Watched-channel videos shorter than this are not clipped automatically: they are Shorts or other short-form
 * already, and analysing them only delays the long recordings behind them. "Find moments" still clips one on request.
 */
export const MIN_WATCHED_RECORDING_SEC = 180;

/** Whether a newly found video is too short to clip by itself (its length known from the listing). */
export function isShortForm(durationSec: number | null | undefined) {
  return typeof durationSec === 'number' && durationSec > 0 && durationSec < MIN_WATCHED_RECORDING_SEC;
}

/** Why a Short was not clipped automatically. */
export function shortFormMessage(durationSec: number | null | undefined) {
  const length = typeof durationSec === 'number' && durationSec > 0 ? `${Math.round(durationSec)}-second ` : '';
  return `This ${length}video is already short-form, so it was not clipped automatically. Use "Find moments" to clip it, or turn on "Clip Shorts" for this channel.`;
}

export const SKIPPED_SHORT_TEXT = 'is already short-form, so it was not clipped automatically';

/** Whether a stopped recording was a Short skipped on purpose (shortFormMessage), not one that went wrong. */
export function isSkippedShort(automationError: string | null | undefined) {
  return typeof automationError === 'string' && automationError.includes(SKIPPED_SHORT_TEXT);
}

/** The kind stored for a listed video: what the listing says, or else its live state and length. */
export function videoKind(video: Pick<ParsedFeedVideo, 'kind' | 'streamStatus' | 'durationSec'>) {
  if (video.kind) return video.kind;
  if (video.streamStatus === 'LIVE' || video.streamStatus === 'FINALIZING') return 'LIVE';
  return isShortForm(video.durationSec) ? 'SHORT' : 'VIDEO';
}

/**
 * The cursor stored after a scan. Videos listed by tab (YouTube) keep one cursor per tab: the newest finished video
 * that tab listed, or its earlier cursor when it listed nothing new. Other listings keep the newest recording.
 */
export function nextDiscoveryCursor(previous: string | null | undefined, videos: readonly ParsedFeedVideo[], newestReplayId?: string) {
  if (!videos.some(video => video.discoveryTab)) return newestReplayId ?? previous ?? null;
  const cursors = parseTabCursors(previous);
  const updated = new Set<string>();
  for (const video of videos) {
    const tab = video.discoveryTab;
    if (!tab || updated.has(tab) || video.streamStatus === 'LIVE' || video.streamStatus === 'FINALIZING') continue;
    updated.add(tab);
    cursors[tab] = video.externalVideoId;
  }
  return formatTabCursors(cursors);
}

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

/** New recordings of one channel that may start by themselves after one scan; older ones wait for "Find moments". */
export const MAX_NEW_PER_SCAN = 5;

/**
 * The listed recordings that are the channel's back catalogue, not news. A scan normally stops at the last recording
 * it knew, but when that one was deleted the listing runs on, further than the first scan ever read, and dozens of old
 * recordings look new. Each tab is listed newest first, so whatever comes after a recording an earlier scan stored is
 * old. Broadcasts still live and pasted links say nothing about where the last scan ended. Pure, for tests.
 */
export function backCatalogue(videos: readonly ParsedFeedVideo[],
  known: ReadonlyMap<string, { detectionStatus: string; detectionSource: string }>) {
  const old = new Set<string>();
  const reached = new Set<string>();
  const started = new Map<string, number>();
  for (const video of videos) {
    const tab = video.discoveryTab ?? '';
    const seen = known.get(video.externalVideoId);
    if (seen) {
      if (seen.detectionStatus !== 'LIVE' && seen.detectionStatus !== 'FINALIZING' && seen.detectionSource !== 'PASTED_REPLAY') reached.add(tab);
      continue;
    }
    if (video.streamStatus === 'LIVE' || video.streamStatus === 'FINALIZING') continue;
    const count = (started.get(tab) ?? 0) + 1;
    started.set(tab, count);
    if (reached.has(tab) || count > MAX_NEW_PER_SCAN) old.add(video.externalVideoId);
  }
  return old;
}

/** Broadcasts checked per channel and scan, so one scan never waits on many lookups. */
const LIVE_CHECKS_PER_SCAN = 3;
/** A broadcast first seen this recently is not checked again yet. */
const LIVE_CHECK_AFTER_MS = 10 * 60_000;

/**
 * Ends broadcasts that still read live but have finished. The scan moves a broadcast on only when the listing shows
 * it again, so one that drops out of the listing (a newer video took the cursor, the Live tab failed, it was made
 * private) stayed "live" for good. After a scan that read the channel:
 * - Twitch and Kick: the listing always says whether the channel is live now (recording-sources.ts), so a stored
 *   broadcast it does not list as live has ended.
 * - YouTube: a missing entry proves nothing (a tab can fail quietly), so each one is asked about directly.
 * An ended broadcast becomes a finished stream, exactly as when the listing reports it.
 */
export async function endFinishedBroadcasts(prisma: PrismaClient, creator: { id: string; platform: string },
  listed: readonly ParsedFeedVideo[], checkLive?: (videoUrl: string) => Promise<'LIVE' | 'FINALIZING' | 'ENDED' | null>,
  /** On a plan without automation the broadcast was live when the person added the channel: its replay counts as asked for. */
  askedFor = false) {
  const listedLive = listed.filter((video) => video.streamStatus === 'LIVE' || video.streamStatus === 'FINALIZING')
    .map((video) => video.externalVideoId);
  const youtube = creator.platform === 'YOUTUBE';
  if (youtube && !checkLive) return 0;
  const stale = await prisma.channelVideo.findMany({
    where: {
      creatorId: creator.id, detectionStatus: { in: ['LIVE', 'FINALIZING'] },
      externalVideoId: { notIn: listedLive }, detectedAt: { lt: new Date(Date.now() - LIVE_CHECK_AFTER_MS) },
    },
    select: { id: true, videoUrl: true, detectionStatus: true },
    orderBy: { detectedAt: 'asc' },
    take: LIVE_CHECKS_PER_SCAN,
  });
  let ended = 0;
  for (const video of stale) {
    const state = youtube ? await checkLive!(video.videoUrl) : 'ENDED';
    if (state !== 'ENDED') continue;
    const { count } = await prisma.channelVideo.updateMany({
      where: { id: video.id, detectionStatus: video.detectionStatus },
      data: { detectionStatus: 'DETECTED', kind: 'STREAM', readyAt: new Date(), nextAutomationAttemptAt: null, clipJobId: null, planHold: null, liveClipping: false,
        ...(askedFor ? { requestedAt: new Date() } : {}) },
    });
    ended += count;
  }
  return ended;
}

export async function scanWorkspaceChannels(params: {
  prisma: PrismaClient;
  workspaceId: string;
  userId?: string;
  creatorId?: string;
  /** Lists a channel's recordings on YouTube, Twitch or Kick (see recording-sources.ts). */
  discoverReplays?: (platform: string, channelUrl: string, cursor?: string | null) => Promise<ParsedFeedVideo[]>;
  /**
   * Whether one YouTube broadcast is still live (youtube-source.ts youTubeLiveState); null when unknown. Without it,
   * a YouTube broadcast the listing stops showing as live stays live until the listing says otherwise.
   */
  checkLive?: (videoUrl: string) => Promise<'LIVE' | 'FINALIZING' | 'ENDED' | null>;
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
  const workspace = await prisma.workspace.findUnique({ where: { id: workspaceId }, select: { id: true, planTier: true, subscriptionStatus: true, createdAt: true } });
  if (!workspace) return null;
  // Whether a broadcast first seen live now is clipped while live: the server's LIVE_CLIPPING switch and the plan.
  // Fixed per broadcast when it is first seen live, so a plan change midway never half-clips one.
  const { plan } = await effectivePlan(prisma, workspace);

  const creators = await prisma.creatorAccount.findMany({
    where: {
      workspaceId,
      // Creators added from a pasted replay are not watched for new broadcasts until someone switches it on.
      ...(creatorId ? { id: creatorId, watchNewRecordings: true } : { autoMonitorEnabled: true, watchNewRecordings: true }),
      // Without automation a channel is read once when it is added (or when someone presses Scan), and again only
      // while a broadcast that was live then is still going.
      ...(creatorId || userId || plan.watching ? {} : { OR: [
        { discoveryCursor: null }, { channelVideos: { some: { detectionStatus: { in: ['LIVE', 'FINALIZING'] } } } },
      ] }),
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
    // The newest finished recording worth clipping: a Short posted after it does not take its place.
    const newestReplay = videos.find(video => (!video.streamStatus || video.streamStatus === 'REPLAY') && videoKind(video) !== 'SHORT');
    const firstWorkerScan = replayDiscoverySucceeded && !creator.discoveryCursor;
    // Watching switched on by hand ("Auto-clip my next stream"): the first scan clips nothing already
    // published, not even the newest replay; it only sets where the next scan starts.
    const baselineOnly = firstWorkerScan && Boolean(creator.watchStartedAt);

    const existing = await prisma.channelVideo.findMany({
      where: { creatorId: creator.id, externalVideoId: { in: videos.map((video) => video.externalVideoId) } },
      select: { id: true, externalVideoId: true, detectionStatus: true, detectionSource: true, durationSec: true, kind: true, analysisStartedAt: true, thumbnailUrl: true, requestedAt: true },
    });
    const known = new Map(existing.map((video) => [video.externalVideoId, video]));
    const old = backCatalogue(videos, known);
    // A channel just added is read from the upload feed first. Only its newest video starts by itself there too: the
    // older ones wait for "Find moments", so adding a channel does not spend the month's hours on its back catalogue.
    const firstFeedScan = !replayDiscoverySucceeded && !creator.discoveryCursor && existing.length === 0
      && await prisma.channelVideo.count({ where: { creatorId: creator.id } }) === 0;
    // Without automation only the newest video of a channel just added starts, because the person added it to see its
    // clips. Everything found later waits for them to pick it.
    const firstLook = plan.watching ? firstWorkerScan || firstFeedScan
      : await prisma.channelVideo.count({ where: { creatorId: creator.id, detectionSource: { not: 'PASTED_REPLAY' } } }) === 0;
    const picksOnly = !plan.watching && !firstLook;

    for (const video of videos) {
      const { streamStatus, discoveryTab: _tab, kind: _kind, ...metadata } = video;
      const detectionStatus = streamStatus === 'LIVE' || streamStatus === 'FINALIZING' ? streamStatus : 'DETECTED';
      const previous = known.get(video.externalVideoId);
      if (previous) {
        // Found before the platform had made its picture (recording-sources.ts): it has one now.
        if (video.thumbnailUrl && !previous.thumbnailUrl) {
          await prisma.channelVideo.updateMany({ where: { id: previous.id, thumbnailUrl: null }, data: { thumbnailUrl: video.thumbnailUrl } });
        }
        // A recording first seen while live gets its final length once the listing reports it.
        if (video.durationSec && previous.durationSec <= 0 && streamStatus !== 'LIVE') {
          await prisma.channelVideo.updateMany({ where: { id: previous.id, durationSec: { lte: 0 } }, data: { durationSec: video.durationSec } });
        }
        // First listed by the upload feed (no kind), now by its tab: store the kind it really is. A Short that was
        // waiting to be analysed is left for "Find moments" instead, like any Short found by watching.
        if (video.kind && video.kind !== previous.kind && video.kind !== 'LIVE') {
          const heldShort = video.kind === 'SHORT' && !creator.clipShorts && previous.detectionStatus === 'DETECTED' && !previous.analysisStartedAt && !previous.requestedAt;
          await prisma.channelVideo.updateMany({
            where: { id: previous.id, ...(heldShort ? { detectionStatus: 'DETECTED', analysisStartedAt: null, requestedAt: null, clipJobId: null } : {}) },
            data: { kind: video.kind, ...(heldShort ? { detectionStatus: 'SKIPPED', automationError: shortFormMessage(video.durationSec) } : {}) },
          });
        }
        if (streamStatus && ['LIVE', 'FINALIZING', 'DETECTED'].includes(previous.detectionStatus) &&
          previous.detectionStatus !== detectionStatus) {
          const wasLive = previous.detectionStatus === 'LIVE' || previous.detectionStatus === 'FINALIZING';
          const goesLive = detectionStatus === 'LIVE' && previous.detectionStatus === 'DETECTED';
          await prisma.channelVideo.updateMany({
            // Clips made while live never link the broadcast (clipJobId stays empty until the final pass), so a live
            // broadcast always moves on; a finished one already linked to its clips is left alone.
            where: { id: previous.id, detectionStatus: previous.detectionStatus, ...(wasLive ? {} : { clipJobId: null }) },
            // A broadcast that ended is a finished stream now: the analysis of its replay starts at once, and a plan
            // hold from live clipping is lifted (that analysis checks the plan again).
            data: {
              detectionStatus, nextAutomationAttemptAt: null,
              ...(detectionStatus === 'DETECTED' ? { kind: 'STREAM', readyAt: new Date(), ...(plan.watching ? {} : { requestedAt: new Date() }) } : {}),
              ...(wasLive && detectionStatus === 'DETECTED' ? { clipJobId: null, planHold: null } : {}),
              ...(goesLive && liveClippingAllowed(creator.platform, plan) && creator.autoMonitorEnabled
                ? { liveClipping: true, liveStartedAt: new Date() } : {}),
            },
          });
        }
        continue;
      }
      // Nothing would follow this broadcast to its end; the next Scan lists its replay.
      if (picksOnly && detectionStatus !== 'DETECTED') continue;
      const kind = videoKind(video);
      // A channel can ask for its Shorts too ("Clip Shorts"); otherwise they wait for "Find moments".
      const shortForm = detectionStatus === 'DETECTED' && kind === 'SHORT' && !creator.clipShorts;
      const waits = shortForm || picksOnly || old.has(video.externalVideoId) || (firstWorkerScan && (baselineOnly || video !== newestReplay)) ||
        (firstFeedScan && video !== newestReplay) || publishedBeforeWatching(creator.watchStartedAt, video.publishedAt);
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
          detectionStatus: detectionStatus === 'DETECTED' && waits ? 'SKIPPED' : detectionStatus,
          ...(!plan.watching && detectionStatus === 'DETECTED' && !waits ? { requestedAt: new Date() } : {}),
          kind,
          ...(shortForm ? { automationError: shortFormMessage(video.durationSec) } : {}),
          // First seen live: clip it while it is live when the server and the plan allow it.
          ...(detectionStatus === 'LIVE' && creator.autoMonitorEnabled && liveClippingAllowed(creator.platform, plan)
            ? { liveClipping: true, liveStartedAt: new Date() } : {}),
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

    if (replayDiscoverySucceeded) {
      await endFinishedBroadcasts(prisma, creator, videos, params.checkLive, !plan.watching);
    }

    await prisma.creatorAccount.update({
      where: { id: creator.id },
      data: {
        lastPolledAt: new Date(), sourceAccessCheckedAt: new Date(),
        sourceAccessError: params.discoverReplays && !replayDiscoverySucceeded
          ? 'We could only check recent uploads this time. We\'ll catch up automatically, or press Scan to try now.' : null,
        ...(replayDiscoverySucceeded ? { discoveryCursor: nextDiscoveryCursor(creator.discoveryCursor, videos, newestReplay?.externalVideoId) } : {}) },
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
