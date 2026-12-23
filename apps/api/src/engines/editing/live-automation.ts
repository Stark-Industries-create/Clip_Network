import { Prisma, type PrismaClient } from '@prisma/client';
import { effectivePlan, ensureCurrentBillingPeriod, lapsedClipCeiling, reserveClipQuota } from '../../billing-period.js';
import { logSafeError } from '../distribution/pipeline.js';
import { allowedPlatforms } from '../distribution/campaign-limits.js';
import { isCreatorPlatformUrl } from '../../integrations/source-connector.js';
import { buildSourceBundlePrefix, type S3StorageConfig } from '../../integrations/storage.js';
import { withoutMadeOverlaps } from './first-pass.js';
import { LiveBlockedError, NotLiveError, probeLiveStream, type LiveProbe } from './live-fetch.js';
import { chargeForWindow, liveClippingConfig, liveWindowAt, momentsOwnedBy, planLiveWindows, type LiveClippingConfig, type LiveWindowSpan } from './live-windows.js';
import {
  chooseForWorkspace, creatorCompliance, liveAnalysisId, loadChoiceProfile, prepareMoments, RANKING_POLICY_VERSION, routePostsFor,
  sharedAnalysis, sharedRecordingPrefix, type RecordingAnalyzer,
} from './source-automation.js';
import { YOUTUBE_BLOCKED_REASON } from './yt-dlp-access.js';
import { clipTrends, creatorTrends } from '../trends/index.js';

/**
 * Clipping a YouTube broadcast while it is still live (docs/LIVE_CLIPPING_PLAN.md, steps 4 and 8).
 *
 * The worker picks a LIVE recording with `liveClipping` set, holds it with a lease on `nextAutomationAttemptAt` (the
 * same column the analysis queue uses, so one worker at a time works on one broadcast), asks the live playlist where
 * the edge and the DVR are, and analyses the next window on the fixed grid (live-windows.ts). The window's own row
 * (LiveWindow) is a second lease, so a retry on any replica never analyses, charges or clips a window twice.
 *
 * Writing the result is one transaction that holds both leases: it charges the window's new seconds with the same
 * guarded increment as a whole recording, reserves clip quota per clip, creates the clips (or, in moments-first
 * workspaces, the moments) and moves `liveCoveredSec` on. It never writes `detectionStatus` or `clipJobId`: the channel
 * monitor alone moves the broadcast on when it ends, and the normal analysis of the replay then fills in the rest.
 */

/** How long a live window's lease lasts without a heartbeat. */
export const LIVE_LEASE_MS = 3 * 60_000;
const LIVE_HEARTBEAT_MS = 30_000;
/** Tries per window before it is left to the final pass. */
export const LIVE_WINDOW_MAX_ATTEMPTS = 3;
/** Back-off after YouTube bot-checked this server: no failure is counted, the route is being fixed. */
const BLOCKED_BACKOFF_MS = 30 * 60_000;
/** Back-off after a window failed, or while a plan limit holds the broadcast. */
const RETRY_MS = 5 * 60_000;
const HOLD_RECHECK_MS = 30 * 60_000;

/** Whether a broadcast first seen live now may be clipped live: the server's switch and the workspace's plan. */
export function liveClippingAllowed(platform: string, plan: { liveClipping?: boolean } | null | undefined, config = liveClippingConfig()) {
  return config.enabled && platform === 'YOUTUBE' && plan?.liveClipping === true;
}

/** Live recordings of one workspace with a window due, oldest first. */
export async function readyLiveSources(prisma: PrismaClient, workspaceId: string, take = 4, now = new Date()) {
  return prisma.channelVideo.findMany({
    where: { workspaceId, ...liveReadyWhere(now) },
    orderBy: { detectedAt: 'asc' }, take, select: { id: true },
  });
}

/** "A live window is due" as a ChannelVideo filter (worker-pool.ts uses it to find workspaces with live work). */
export function liveReadyWhere(now: Date): Prisma.ChannelVideoWhereInput {
  return {
    detectionStatus: 'LIVE', liveClipping: true, planHold: null, creator: { autoMonitorEnabled: true, platform: 'YOUTUBE' },
    OR: [{ nextAutomationAttemptAt: null }, { nextAutomationAttemptAt: { lte: now } }],
  };
}

/**
 * Claims one window's row: creates it, or takes over a PENDING or FAILED one, or a RUNNING one whose lease ran out.
 * Returns the lease, or null when another worker holds it or it is already DONE or LOST.
 */
export async function claimLiveWindow(prisma: PrismaClient, input: { workspaceId: string; sourceId: string; window: LiveWindowSpan },
  now = new Date()) {
  const leaseUntil = new Date(now.getTime() + LIVE_LEASE_MS);
  const { workspaceId, sourceId, window } = input;
  try {
    const row = await prisma.liveWindow.create({ data: {
      workspaceId, sourceId, index: window.index, startSec: window.startSec, endSec: window.endSec, status: 'RUNNING', leaseUntil, attempts: 1,
    } });
    return { id: row.id, leaseUntil };
  } catch (error) {
    if (!(error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002')) throw error;
  }
  const taken = await prisma.liveWindow.updateMany({
    where: { sourceId, index: window.index, OR: [
      { status: { in: ['PENDING', 'FAILED'] }, attempts: { lt: LIVE_WINDOW_MAX_ATTEMPTS } },
      // A window whose run never finished (the worker died, for example out of memory) is retried, but not forever.
      { status: 'RUNNING', attempts: { lt: LIVE_WINDOW_MAX_ATTEMPTS }, OR: [{ leaseUntil: null }, { leaseUntil: { lt: now } }] },
    ] },
    data: { status: 'RUNNING', leaseUntil, attempts: { increment: 1 }, error: null },
  });
  if (!taken.count) return null;
  const row = await prisma.liveWindow.findUniqueOrThrow({ where: { sourceId_index: { sourceId, index: window.index } }, select: { id: true } });
  return { id: row.id, leaseUntil };
}

export interface LiveWindowDeps {
  /** Where the broadcast stands (live-fetch.ts probeLiveStream); replaceable in tests. */
  probe?: (videoUrl: string) => Promise<LiveProbe>;
  config?: LiveClippingConfig;
}

class LeaseLost extends Error {}
class HoursExhausted extends Error {}

/**
 * Analyse the next due window of a live broadcast and make its clips. Returns false when there was nothing to claim
 * (not live, not clipped live, or another worker holds it), true when this call did something with it.
 */
export async function analyzeLiveWindow(prisma: PrismaClient, sourceId: string, storage: S3StorageConfig, analyzer: RecordingAnalyzer | undefined,
  deps: LiveWindowDeps = {}) {
  const config = deps.config ?? liveClippingConfig();
  if (!config.enabled || !analyzer) return false;
  const source = await prisma.channelVideo.findUnique({
    where: { id: sourceId },
    include: { creator: { include: { routes: { where: { enabled: true }, include: { socialAccount: true } } } } },
  });
  if (!source || source.detectionStatus !== 'LIVE' || !source.liveClipping || source.planHold || !source.creator.autoMonitorEnabled ||
    source.creator.platform !== 'YOUTUBE') return false;
  const claimedAt = new Date();
  let lease = new Date(claimedAt.getTime() + LIVE_LEASE_MS);
  const claimed = await prisma.channelVideo.updateMany({
    where: { id: source.id, detectionStatus: 'LIVE', liveClipping: true,
      OR: [{ nextAutomationAttemptAt: null }, { nextAutomationAttemptAt: { lte: claimedAt } }] },
    data: { nextAutomationAttemptAt: lease },
  });
  if (!claimed.count) return false;
  // Both leases are renewed together; every write compares against the latest renewal.
  let windowLease: { id: string; leaseUntil: Date } | null = null;
  let renewal: Promise<void> = Promise.resolve();
  const heartbeat = setInterval(() => {
    renewal = renewal.then(async () => {
      const next = new Date(Date.now() + LIVE_LEASE_MS);
      const kept = await prisma.channelVideo.updateMany({ where: { id: source.id, detectionStatus: 'LIVE', nextAutomationAttemptAt: lease },
        data: { nextAutomationAttemptAt: next } });
      if (kept.count) lease = next;
      if (windowLease) {
        const held = await prisma.liveWindow.updateMany({ where: { id: windowLease.id, status: 'RUNNING', leaseUntil: windowLease.leaseUntil },
          data: { leaseUntil: next } });
        if (held.count) windowLease = { ...windowLease, leaseUntil: next };
      }
    }).catch(() => undefined);
  }, LIVE_HEARTBEAT_MS);
  const holds = () => ({ id: source.id, detectionStatus: 'LIVE', nextAutomationAttemptAt: lease });
  /** Ends this turn: the broadcast is due again at `at` (the channel monitor clears it when the stream ends). */
  const release = async (at: Date, data: Prisma.ChannelVideoUpdateManyMutationInput = {}) => {
    clearInterval(heartbeat);
    await renewal;
    await prisma.channelVideo.updateMany({ where: holds(), data: { nextAutomationAttemptAt: at, ...data } });
  };
  /** Gives a window back unfinished (it is tried again later). */
  const putBack = async (status: 'PENDING' | 'FAILED', error: string | null) => {
    if (!windowLease) return;
    await prisma.liveWindow.updateMany({ where: { id: windowLease.id, status: 'RUNNING', leaseUntil: windowLease.leaseUntil },
      data: { status, leaseUntil: null, error, ...(status === 'PENDING' ? { attempts: { decrement: 1 } } : {}) } });
  };
  const after = (ms: number) => new Date(Date.now() + ms);

  try {
    const workspaceId = source.workspaceId;
    const workspace = await ensureCurrentBillingPeriod(prisma, workspaceId);
    const { plan } = await effectivePlan(prisma, workspace);
    if (!workspace || !liveClippingAllowed(source.creator.platform, plan, config)) {
      // The plan no longer includes it (a downgrade, or a lapsed payment): the replay is clipped as usual instead.
      await release(after(HOLD_RECHECK_MS), { liveClipping: false });
      return true;
    }

    let probe: LiveProbe;
    try {
      probe = await (deps.probe ?? probeLiveStream)(source.videoUrl);
    } catch (error) {
      if (error instanceof LiveBlockedError) {
        await release(after(BLOCKED_BACKOFF_MS), { automationError: YOUTUBE_BLOCKED_REASON });
        return true;
      }
      // Ended, or not served live right now: the monitor moves it on once the listing says so.
      if (error instanceof NotLiveError) {
        await release(after(RETRY_MS));
        return true;
      }
      throw error;
    }

    const stored = await prisma.liveWindow.findMany({ where: { sourceId: source.id }, select: { index: true, status: true, attempts: true } });
    const planned = planLiveWindows({
      edgeSec: probe.edgeSec, dvrStartSec: probe.dvrStartSec, windows: stored, config,
      maxSec: plan.maxRecordingHours * 3600, maxAttempts: LIVE_WINDOW_MAX_ATTEMPTS,
    });
    // Windows that fell out of the DVR before anyone got to them: the final pass on the replay covers them.
    for (const lost of planned.lost) {
      await prisma.liveWindow.upsert({
        where: { sourceId_index: { sourceId: source.id, index: lost.index } },
        create: { workspaceId, sourceId: source.id, index: lost.index, startSec: lost.startSec, endSec: lost.endSec, status: 'LOST' },
        update: { status: 'LOST', leaseUntil: null },
      });
    }
    const lostUpTo = Math.max(source.liveCoveredSec, ...planned.lost.map((window) => window.endSec));
    if (planned.kind === 'LIMIT') {
      await release(after(HOLD_RECHECK_MS), {
        liveCoveredSec: lostUpTo, planHold: 'RECORDING_LENGTH',
        automationError: `Live clipping stopped at this plan's ${plan.maxRecordingHours}-hour limit. Upgrade to clip longer streams.`,
      });
      return true;
    }
    if (planned.kind === 'WAIT') {
      // At least a minute, so a broadcast never ties a worker up polling the playlist.
      await release(after(Math.max(60, planned.readyInSec) * 1000), { liveCoveredSec: lostUpTo });
      return true;
    }
    const window = planned.window;
    const chargeSec = chargeForWindow(window, lostUpTo);
    const limitSec = plan.monthlyAnalysisHours * 3600;
    if (workspace.analysisSecondsUsed + chargeSec > limitSec) {
      await release(after(HOLD_RECHECK_MS), { liveCoveredSec: lostUpTo, planHold: 'ANALYSIS_HOURS',
        automationError: `This plan's ${plan.monthlyAnalysisHours} hours of recording analysis are used up for this month. Upgrade to keep clipping live.` });
      return true;
    }
    if (workspace.clipMode === 'AUTOPILOT' && workspace.clipsUsedThisPeriod >= workspace.monthlyClipLimit) {
      await release(after(HOLD_RECHECK_MS), { liveCoveredSec: lostUpTo, planHold: 'CLIP_QUOTA',
        automationError: `This month's ${workspace.monthlyClipLimit} clips are used up. Upgrade the plan to keep clipping live.` });
      return true;
    }
    windowLease = await claimLiveWindow(prisma, { workspaceId, sourceId: source.id, window });
    if (!windowLease) {
      await release(after(2 * 60_000));
      return true;
    }

    const creator = source.creator;
    const outcome = await sharedAnalysis(prisma, storage, analyzer, {
      platform: creator.platform, externalVideoId: liveAnalysisId(source.externalVideoId), spokenLanguage: creator.spokenLanguage,
      videoUrl: source.videoUrl, title: source.title, maxRecordingSec: config.windowSec + 60, planTier: workspace.planTier,
      segment: { startSec: window.startSec, endSec: window.endSec },
      live: { edgeSec: probe.edgeSec, audioPlaylistUrl: probe.audioPlaylistUrl, proxy: probe.proxy },
    });
    if (outcome.status === 'BUSY') {
      // Another workspace's worker is analysing this window for everyone: come back for the shared result.
      await putBack('PENDING', null);
      await release(after(2 * 60_000));
      return true;
    }
    if (outcome.status !== 'READY') {
      const blocked = outcome.status === 'NOT_READY' && outcome.blocked;
      await putBack(blocked ? 'PENDING' : 'FAILED', outcome.status === 'NOT_READY' ? outcome.reason : 'The window was too long to analyse');
      await release(after(blocked ? BLOCKED_BACKOFF_MS : RETRY_MS), blocked ? { automationError: YOUTUBE_BLOCKED_REASON } : {});
      return true;
    }

    // This workspace's picks from the shared window, only the moments this window owns (each moment has one owner,
    // so the overlap never clips a moment twice), and none that overlap a clip an earlier window already made.
    const manifest = outcome.manifest;
    const { requiredTopics, evaluate } = creatorCompliance(creator);
    const choice = await loadChoiceProfile(prisma, workspaceId, creator.id);
    const earlierClips = await prisma.clipJob.findMany({ where: { sourceVideoId: source.id }, select: { id: true, startSec: true, endSec: true } });
    const picks = chooseForWorkspace(manifest, evaluate, choice, requiredTopics.length);
    const highlights = withoutMadeOverlaps(momentsOwnedBy(window, picks, config), earlierClips)
      .filter((highlight) => evaluate(highlight.transcript).passed);
    const prefix = buildSourceBundlePrefix(workspaceId, source.creatorId, source.id);
    const sectionUrl = manifest.mediaUrl && isCreatorPlatformUrl(creator.platform, manifest.mediaUrl) ? manifest.mediaUrl : source.videoUrl;
    const prepared = highlights.length
      ? await prepareMoments(prisma, storage, { source, creator, manifest, highlights, evaluate, requiredTopics, choice, sectionUrl, prefix,
        sourceKey: `${prefix}/source.mp4` })
      : null;
    const momentsFirst = workspace.clipMode !== 'AUTOPILOT';
    const manifestKey = `${sharedRecordingPrefix(creator.platform, `${liveAnalysisId(source.externalVideoId)}@${Math.floor(window.startSec)}-${Math.ceil(window.endSec)}`, creator.spokenLanguage)}/transcript.json`;
    clearInterval(heartbeat);
    await renewal;
    const createdBase = Date.now();
    const held = windowLease;
    // The next window is due once the edge has moved on by its new material: check back then (at least a minute).
    const next = liveWindowAt(window.index + 1, config);
    const edgeNowSec = probe.edgeSec + (Date.now() - claimedAt.getTime()) / 1000;
    const nextDue = after(Math.max(60, next.endSec - (edgeNowSec - config.edgeLagSec)) * 1000);

    // Trends for captions are looked up before the transaction: it never waits on the network.
    const trends = await creatorTrends(prisma, creator, { wait: true });
    const made = await prisma.$transaction(async (tx) => {
      // Still ours: the broadcast is still live under this worker's lease, and the window still RUNNING under its own.
      const current = await tx.channelVideo.findFirst({ where: holds(), select: { liveCoveredSec: true } });
      if (!current) throw new LeaseLost();
      const covered = Math.max(current.liveCoveredSec, lostUpTo, window.endSec);
      const kept = await tx.channelVideo.updateMany({ where: holds(), data: {
        liveCoveredSec: covered, liveChargedSec: { increment: chargeSec }, automationError: null, nextAutomationAttemptAt: nextDue,
      } });
      if (!kept.count) throw new LeaseLost();
      if (chargeSec > 0) {
        const charged = await tx.workspace.updateMany({
          where: { id: workspaceId, analysisSecondsUsed: { lte: limitSec - chargeSec } },
          data: { analysisSecondsUsed: { increment: chargeSec } },
        });
        if (!charged.count) throw new HoursExhausted();
      }
      let clipsMade = 0;
      if (prepared) {
        const { ordered, stableIds, momentClips, decisionFor, highlightRow, tags } = prepared;
        const existingClips = new Set((await tx.clipJob.findMany({ where: { id: { in: stableIds } }, select: { id: true } })).map((row) => row.id));
        const existingMoments = new Set((await tx.highlight.findMany({ where: { id: { in: stableIds } }, select: { id: true } })).map((row) => row.id));
        const clipCeiling = momentsFirst ? null : await lapsedClipCeiling(tx, workspaceId);
        const campaignPlatforms = momentsFirst ? null : await allowedPlatforms(tx, workspaceId, creator.id);
        for (const [index, { highlight }] of ordered.entries()) {
          const id = stableIds[index]!;
          if (momentsFirst) {
            // Moments first: kept for a person to pick, like the moments of a finished recording.
            if (existingMoments.has(id)) continue;
            existingMoments.add(id);
            await tx.highlight.create({ data: { id, ...highlightRow(index), clipId: null,
              clipDataJson: JSON.stringify({ clip: { ...momentClips[index]!, liveWindowIndex: window.index }, decision: decisionFor(index), tags }) } });
            continue;
          }
          // Repeating a window (a retry after a crash) links the clips it already made instead of making them again.
          if (existingClips.has(id)) continue;
          existingClips.add(id);
          if (!await reserveClipQuota(tx, workspaceId, clipCeiling)) break;
          const clipData = momentClips[index]!;
          const posts = routePostsFor({ workspaceId, clipId: id, title: clipData.title, transcript: highlight.transcript,
            durationSec: clipData.durationSec, tags, routes: creator.routes, evaluate, campaignPlatforms,
            trends: clipTrends(trends, { transcript: highlight.transcript, title: clipData.title, category: highlight.category }, creator),
            creatorName: creator.displayName, category: highlight.category });
          await tx.clipJob.create({ data: {
            ...clipData, id, workspaceId, creatorId: creator.id, quotaChargedAt: new Date(), liveWindowIndex: window.index,
            createdAt: new Date(createdBase + index), sourceVideoId: source.id, executionStatus: 'QUEUED', compliancePassed: true,
            publishPosts: { create: posts },
          } });
          await tx.highlight.create({ data: { ...highlightRow(index), clipId: id } });
          await tx.rankDecision.create({ data: { workspaceId, clipId: id, stage: 'CHOOSE', policyVersion: RANKING_POLICY_VERSION, ...decisionFor(index) } });
          clipsMade += 1;
        }
      }
      const done = await tx.liveWindow.updateMany({ where: { id: held.id, status: 'RUNNING', leaseUntil: held.leaseUntil },
        data: { status: 'DONE', leaseUntil: null, chargedSec: chargeSec, manifestKey, clipsMade, error: null } });
      if (!done.count) throw new LeaseLost();
      return clipsMade;
    }).catch((error: unknown) => {
      if (error instanceof LeaseLost) return 'LEASE_LOST' as const;
      if (error instanceof HoursExhausted) return 'NO_HOURS' as const;
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') return 'COLLIDED' as const;
      throw error;
    });
    // Another worker took the broadcast or the window over, or the stream ended meanwhile: it owns every further write.
    if (made === 'LEASE_LOST') return true;
    if (made === 'NO_HOURS') {
      await putBack('PENDING', null);
      await release(after(HOLD_RECHECK_MS), { planHold: 'ANALYSIS_HOURS',
        automationError: `This plan's ${plan.monthlyAnalysisHours} hours of recording analysis are used up for this month. Upgrade to keep clipping live.` });
      return true;
    }
    if (made === 'COLLIDED') {
      // Clips with the same ids were made by another worker at the same moment: try the window again shortly.
      await putBack('PENDING', null);
      await release(after(60_000));
      return true;
    }
    console.info(JSON.stringify({ level: 'info', event: 'LIVE_WINDOW_DONE', sourceId: source.id, window: window.index, clips: made, chargedSec: chargeSec }));
    return true;
  } catch (error) {
    await putBack('FAILED', 'This part of the broadcast could not be checked. The replay covers it.').catch(() => undefined);
    await release(after(RETRY_MS)).catch(() => undefined);
    console.error('Live window deferred', source.id, logSafeError(error));
    return true;
  } finally {
    clearInterval(heartbeat);
  }
}
