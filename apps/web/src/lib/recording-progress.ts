import { friendlyError, humanize } from './humanize';
import { momentsLabel, type LinkedRecording } from './recording-link';

/** The fields the Recordings page reads to say where a recording is. */
export interface ProgressRecording extends LinkedRecording {
  detectionStatus: string;
  /** Set while the recording is being checked, together with the time that check may run until. */
  analysisStartedAt?: string | null;
  nextAutomationAttemptAt?: string | null;
  /** When a person asked for it: it goes on even while the creator's automatic clipping is off. */
  requestedAt?: string | null;
  /** How much of the recording the running check has been through, 0-1, as measured by the worker. */
  analysisProgress?: number | null;
  automationError?: string | null;
  planHold?: string | null;
  clipJobId?: string | null;
  /** Clipped while the broadcast is still live, and how far into it that has got. */
  liveClipping?: boolean;
  liveCoveredSec?: number | null;
  clips?: readonly { executionStatus?: string; approvalStatus?: string }[];
}

export const RECORDING_TABS = ['pick', 'working', 'done'] as const;
export type RecordingTab = (typeof RECORDING_TABS)[number];
export type TabCounts = Record<RecordingTab, number>;

export function tabFrom(value: string | null | undefined): RecordingTab | null {
  return RECORDING_TABS.find((tab) => tab === value) ?? null;
}

/** The tab to open on: the first with something in it. An empty workspace opens on the first one. */
export function firstTab(counts: TabCounts): RecordingTab {
  return RECORDING_TABS.find((tab) => counts[tab] > 0) ?? 'pick';
}

const WAITING = ['LIVE', 'FINALIZING', 'DETECTED'];
const BEING_WORKED_ON = [...WAITING, 'PROCESSING'];

export const isBeingWorkedOn = (r: ProgressRecording) => BEING_WORKED_ON.includes(r.detectionStatus);
export const isLive = (r: ProgressRecording) => r.detectionStatus === 'LIVE';

/** Which tab a recording belongs to: the same rule the server filters by (RECORDING_STATES in the API's routes.ts). */
export function tabOf(r: ProgressRecording): RecordingTab {
  if (r.momentsCount) return 'pick';
  return isBeingWorkedOn(r) ? 'working' : 'done';
}

/** A check runs only until its time is up: after that the recording waits for its next turn. */
function beingChecked(r: ProgressRecording, now: number) {
  return r.detectionStatus === 'DETECTED' && Boolean(r.analysisStartedAt)
    && Boolean(r.nextAutomationAttemptAt) && new Date(r.nextAutomationAttemptAt!).getTime() > now;
}

/** Held by a plan limit. MORE_ holds are Free's cap on clips per recording: that recording is finished, not waiting. */
export function heldByPlan(r: ProgressRecording) {
  return Boolean(r.planHold) && !r.planHold!.startsWith('MORE_') && !r.clipJobId;
}

/** It waits, so a person can take it out of the queue. One being checked, clipped live or clipped cannot be. */
export function canSkip(r: ProgressRecording, now = Date.now()) {
  if (r.momentsCount || r.clipJobId) return false;
  if (heldByPlan(r) && r.detectionStatus === 'SKIPPED') return true;
  if (isLive(r) && r.liveClipping && !heldByPlan(r)) return false;
  return WAITING.includes(r.detectionStatus) && !beingChecked(r, now);
}

/** Its creator's automatic clipping is off and nobody asked for this one, so it waits until somebody does. */
const leftWaiting = (r: ProgressRecording, creatorPaused: boolean, now: number) =>
  creatorPaused && !r.requestedAt && WAITING.includes(r.detectionStatus) && !beingChecked(r, now);

/**
 * Nothing happens to it by itself: "Find moments" starts it. That is one left out, or a finished one of a creator
 * whose automatic clipping is off; a broadcast has to end first. One held by the plan needs the plan changed instead.
 */
export function canFindMoments(r: ProgressRecording, { now = Date.now(), creatorPaused = false } = {}) {
  const idle = r.detectionStatus === 'SKIPPED' || (r.detectionStatus === 'DETECTED' && leftWaiting(r, creatorPaused, now));
  return idle && !r.clips?.length && !r.momentsCount && !r.clipJobId && !heldByPlan(r);
}

/** Clips that are ready and wait for someone to approve them. */
export function waitingForReview(r: ProgressRecording) {
  return (r.clips ?? []).filter((c) => c.executionStatus === 'COMPLETED' && ['AWAITING_APPROVAL', 'NEEDS_REVIEW'].includes(c.approvalStatus ?? '')).length;
}

/** Time into a stream as "1 h 40 min". */
function streamTime(seconds: number) {
  const minutes = Math.max(1, Math.floor(seconds / 60));
  const hours = Math.floor(minutes / 60);
  return hours ? `${hours} h ${minutes % 60} min` : `${minutes} min`;
}

const clipsWord = (count: number) => `${count} ${count === 1 ? 'clip' : 'clips'}`;

export interface RecordingLine {
  text: string;
  /** `ready` asks for a person, `held` and `problem` explain why nothing happens; the rest is quiet. */
  tone: 'quiet' | 'ready' | 'held' | 'problem';
  /** A measured share for a thin bar, or null when nothing is measured. */
  share: number | null;
}

/**
 * Where a recording stands, in one plain line. Only what is measured is shown as progress: a recording that waits,
 * or a platform that is still saving a broadcast, gets words and no bar.
 */
export function recordingLine(r: ProgressRecording, { now = Date.now(), creatorPaused = false } = {}): RecordingLine {
  const clips = r.clips ?? [];
  const made = clips.filter((c) => c.executionStatus === 'COMPLETED').length;
  const making = r.detectionStatus === 'PROCESSING' && made < clips.length;
  const line = (text: string, tone: RecordingLine['tone'] = 'quiet', share: number | null = null): RecordingLine => ({ text, tone, share });

  const moments = momentsLabel(r);
  if (moments) {
    return line(isLive(r) ? `${moments}, still live` : making ? `${moments}, ${made} of ${clips.length} clips ready` : moments, 'ready');
  }
  if (heldByPlan(r)) return line(friendlyError(r.automationError, 'Over your plan’s limit. Upgrade to continue.'), 'held');
  if (leftWaiting(r, creatorPaused, now)) {
    return line(r.detectionStatus === 'DETECTED' ? 'Not started. Automatic clipping is off for this creator.' : 'Waiting. Automatic clipping is off for this creator.');
  }

  switch (r.detectionStatus) {
    case 'LIVE':
      if (!r.liveClipping) return line('Live now. Clipping starts when the stream ends.');
      return r.liveCoveredSec
        ? line(`Clipping live: first ${streamTime(r.liveCoveredSec)} checked, ${clipsWord(clips.length)} so far`)
        : line('Clipping live. No clips yet.');
    case 'FINALIZING':
      return line('Just ended. Waiting for the platform to save the recording.');
    case 'DETECTED': {
      if (beingChecked(r, now)) {
        const share = Math.min(1, Math.max(0, r.analysisProgress ?? 0));
        return share > 0 ? line(`Finding moments, ${Math.round(share * 100)}% checked`, 'quiet', share) : line('Finding moments');
      }
      return line(r.automationError ? friendlyError(r.automationError, 'Hit a problem. Trying again by itself.') : 'Waiting its turn');
    }
    case 'PROCESSING':
      return clips.length ? line(`${made} of ${clips.length} clips ready`, 'quiet', made / clips.length) : line('Making clips');
    case 'NEEDS_REVIEW':
      return line('Some clips could not be made', 'problem');
    case 'SKIPPED': {
      const why = r.automationError ?? '';
      // Taken out of the queue by a person: the button under this line already says how to put it back.
      if (why.startsWith('Skipped.')) return line('Skipped');
      // No reason stored: it was there when the channel was added, and only new recordings are clipped.
      return line(friendlyError(why, 'Not clipped. It was already on the channel when you added it.'));
    }
    case 'CLIPPED':
    case 'MOMENTS_READY':
      if (!clips.length) return line('No moments left to pick');
      return line(made < clips.length ? `${made} of ${clips.length} clips ready` : clipsWord(clips.length));
    default:
      return line(friendlyError(r.automationError, humanize(r.detectionStatus)));
  }
}

/** A row of the list. `moved` is set after an action here sent it to another tab: it says where it went. */
export type Listed<T> = T & { moved?: string; wasLive?: boolean };

/**
 * The rows after a refresh. A row that was skipped or started here stays where it was pressed, saying where it went,
 * until the tab is left: it must not vanish under the pointer. Everything else is what the server says.
 */
export function mergeRows<T extends { id: string }>(shown: readonly Listed<T>[], fresh: readonly T[]): Listed<T>[] {
  const rows = appendRows<T>([], fresh);
  shown.forEach((row, index) => {
    if (row.moved && !rows.some((r) => r.id === row.id)) rows.splice(Math.min(index, rows.length), 0, row);
  });
  return rows;
}

/** The next page after what is shown. A row the list already has is kept once, as it is. */
export function appendRows<T extends { id: string }>(shown: readonly Listed<T>[], next: readonly T[]): Listed<T>[] {
  const seen = new Set(shown.map((row) => row.id));
  const rows = [...shown];
  for (const row of next) {
    if (seen.has(row.id)) continue;
    seen.add(row.id);
    rows.push(row);
  }
  return rows;
}

/** Live broadcasts first, the rest in the order they came. One skipped while live keeps its place. */
export function liveFirst<T extends ProgressRecording>(rows: readonly Listed<T>[]): Listed<T>[] {
  const live = (row: Listed<T>) => isLive(row) || Boolean(row.wasLive);
  return [...rows.filter(live), ...rows.filter((row) => !live(row))];
}
