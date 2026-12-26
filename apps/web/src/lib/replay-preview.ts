import { useEffect } from 'react';
import { pastedVideo } from '@/components/home/stream-links';
import { activeWorkspaceId } from './active-workspace';
import { apiRequest } from './saas-types';

export interface Segment { startSec: number; endSec: number }

/** What a run may use and make this month (`runPlanView` in apps/api/src/engines/editing/replays.ts). */
export interface RunPlan {
  maxSegmentSec: number;
  suggestedSegment: Segment | null;
  verdict: 'OK' | 'UNKNOWN_LENGTH' | 'TOO_LONG' | 'NOT_ENOUGH_HOURS' | 'NO_CLIPS_LEFT';
  message: string;
  clipsLeft: number;
  /** Hours of video the plan checks in a month. */
  monthlyHours?: number;
  /** Seconds of video that can still be checked this month. */
  secondsLeft?: number;
  /** This month already counted the video: clipping it takes nothing more off. */
  alreadyCharged?: boolean;
  /** Clips one run of a recording makes at most on this plan; null when only its length limits it. */
  clipsPerRun?: number | null;
}

/** Shortest part that can be clipped (MIN_SEGMENT_SEC on the server). */
export const MIN_PART_SEC = 60;

/** Which of the month's limits has nothing left for this video, however short a part is picked; null when it can run. */
export function limitSpent(plan: Pick<RunPlan, 'clipsLeft' | 'maxSegmentSec'>): 'clips' | 'time' | null {
  if (plan.clipsLeft <= 0) return 'clips';
  return plan.maxSegmentSec < MIN_PART_SEC ? 'time' : null;
}

/** What the API says about a pasted replay (`POST /api/v1/replays/preview`). Asking spends nothing. */
export interface ReplayPreview extends RunPlan {
  platform: 'TWITCH' | 'YOUTUBE' | 'KICK';
  title: string;
  durationSec: number;
  thumbnailUrl: string | null;
  channel: { handle: string; displayName: string; channelUrl: string };
}

type Answer = Awaited<ReturnType<typeof apiRequest<ReplayPreview>>>;
const KEPT_MS = 60_000;
let kept: { key: string; at: number; answer: Promise<Answer> } | null = null;

/**
 * Reads a pasted video, once: the paste box asks as soon as it sees a link, and the page that opens next gets the
 * answer already on its way instead of starting over. A refusal is not kept, so trying again asks again.
 */
export function readReplay(url: string, token: string): Promise<Answer> {
  const key = `${activeWorkspaceId() ?? ''} ${url.trim()}`;
  if (kept?.key === key && Date.now() - kept.at < KEPT_MS) return kept.answer;
  const answer = apiRequest<ReplayPreview>('/api/v1/replays/preview', { method: 'POST', token, body: { url: url.trim() } });
  const mine = { key, at: Date.now(), answer };
  kept = mine;
  const drop = () => { if (kept === mine) kept = null; };
  answer.then((res) => { if (!res.ok) drop(); }, drop);
  return answer;
}

/** After a run started its time and clips are counted, so what was read before is out of date. */
export function forgetReplay() { kept = null; }

/** Reads a video while its link is still being looked at. Waits for typing to pause, so a half-typed link is not sent. */
export function useReadAhead(link: string, token: string | null | undefined) {
  useEffect(() => {
    const video = token ? pastedVideo(link) : null;
    if (!video || !token) return;
    const timer = window.setTimeout(() => { void readReplay(video, token).catch(() => undefined); }, 400);
    return () => window.clearTimeout(timer);
  }, [link, token]);
}
