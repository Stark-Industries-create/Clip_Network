import type { PrismaClient } from '@prisma/client';
import { planFor } from '@clip-network/shared';
import { ensureCurrentBillingPeriod } from '../../billing-period.js';

/**
 * What clipping a recording by hand will use, shown before it is queued: the recording, its length, the
 * analysis hours it takes from this month's plan and what is left, and whether the plan lets it run now.
 * The same limits the worker applies when it picks the recording up (source-automation.ts), so the answer
 * here matches what happens. The whole recording is checked; analysis is shared between workspaces that
 * clip the same recording, but each is charged its length once.
 */

export type EstimateVerdict = 'OK' | 'UNKNOWN_LENGTH' | 'TOO_LONG' | 'NOT_ENOUGH_HOURS' | 'NO_CLIPS_LEFT';

export interface ClipEstimate {
  videoId: string;
  title: string;
  /** Null when the platform did not report a length yet. */
  durationSec: number | null;
  /** Hours this recording uses (its length), null when the length is not known. */
  hoursNeeded: number | null;
  hoursLeft: number;
  monthlyHours: number;
  maxRecordingHours: number;
  clipsLeft: number;
  verdict: EstimateVerdict;
  /** MOMENTS: the video is checked for moments and a person picks which become clips; AUTOPILOT: every moment is clipped. */
  clipMode?: 'MOMENTS' | 'AUTOPILOT';
  /** One plain sentence for the person about to queue it. */
  message: string;
  /** Already charged: clipping it again uses no more hours. */
  alreadyCharged: boolean;
}

const tenths = (hours: number) => Math.round(hours * 10) / 10;

/** The estimate for given plan numbers and usage. Pure, so the rules can be tested without a database. */
export function estimateClipping(input: {
  videoId: string; title: string; durationSec: number; alreadyCharged: boolean;
  plan: { monthlyAnalysisHours: number; maxRecordingHours: number };
  analysisSecondsUsed: number; clipsUsed: number; clipLimit: number;
}): ClipEstimate {
  const { plan } = input;
  const known = input.durationSec > 0;
  const remainingSec = Math.max(0, plan.monthlyAnalysisHours * 3600 - input.analysisSecondsUsed);
  const hoursLeft = tenths(remainingSec / 3600);
  const hoursNeeded = known ? (input.alreadyCharged ? 0 : tenths(input.durationSec / 3600)) : null;
  const clipsLeft = Math.max(0, input.clipLimit - input.clipsUsed);
  const base = {
    videoId: input.videoId, title: input.title, durationSec: known ? input.durationSec : null, hoursNeeded, hoursLeft,
    monthlyHours: plan.monthlyAnalysisHours, maxRecordingHours: plan.maxRecordingHours, clipsLeft, alreadyCharged: input.alreadyCharged,
  };
  if (clipsLeft === 0) {
    return { ...base, verdict: 'NO_CLIPS_LEFT', message: `This month's ${input.clipLimit} clips are used up. It waits until an upgrade or the monthly reset.` };
  }
  if (known && input.durationSec > plan.maxRecordingHours * 3600) {
    return { ...base, verdict: 'TOO_LONG', message: `This recording is longer than the plan allows (${plan.maxRecordingHours} hours). It waits until an upgrade.` };
  }
  if (!input.alreadyCharged && (remainingSec <= 0 || (known && input.durationSec > remainingSec))) {
    return { ...base, verdict: 'NOT_ENOUGH_HOURS', message: `Not enough analysis hours left this month (${hoursLeft} of ${plan.monthlyAnalysisHours}). It waits until an upgrade or the monthly reset.` };
  }
  if (!known) {
    return { ...base, verdict: 'UNKNOWN_LENGTH', message: `Its length is not known yet; it uses as many hours as it is long (${hoursLeft} left this month).` };
  }
  return {
    ...base, verdict: 'OK',
    message: input.alreadyCharged
      ? 'Already paid for this month: clipping it uses no more hours.'
      : `Uses about ${hoursNeeded} of the ${hoursLeft} analysis hours left this month.`,
  };
}

/** The estimate for one recording of the workspace; null when it is not theirs. */
export async function clipEstimate(prisma: PrismaClient, workspaceId: string, videoId: string): Promise<ClipEstimate | null> {
  const video = await prisma.channelVideo.findFirst({
    where: { id: videoId, workspaceId },
    select: { id: true, title: true, durationSec: true, analysisCostJson: true, segmentStartSec: true, segmentEndSec: true },
  });
  if (!video) return null;
  const workspace = await ensureCurrentBillingPeriod(prisma, workspaceId);
  if (!workspace) return null;
  const plan = planFor(workspace);
  const estimate = estimateClipping({
    videoId: video.id, title: video.title,
    // A pasted replay with a chosen part uses that part's length; a plan that checks one stretch per run, that stretch.
    durationSec: video.segmentEndSec != null && video.segmentStartSec != null ? video.segmentEndSec - video.segmentStartSec
      : Math.min(video.durationSec, (plan.maxRunHours ?? Infinity) * 3600),
    alreadyCharged: video.analysisCostJson !== '{}',
    plan, analysisSecondsUsed: workspace.analysisSecondsUsed, clipsUsed: workspace.clipsUsedThisPeriod, clipLimit: workspace.monthlyClipLimit,
  });
  return { ...estimate, durationSec: video.durationSec > 0 ? video.durationSec : null, clipMode: workspace.clipMode === 'AUTOPILOT' ? 'AUTOPILOT' : 'MOMENTS' };
}
