/**
 * The page of one pasted or uploaded recording: what it waits for, when it has clips to show, and which single thing
 * comes next. Pure (no React), so the rules are tested on their own (replay-page.test.ts).
 */
import { friendlyError } from './humanize';
import { beingMade, flowState, heldPost, inQueue, waitingPosts, type VideoClip } from './video-flow';

export type ReplayClip = VideoClip & { score: number | null; excerpt: string; errorMessage: string | null };

export type ReplayEmbed = { kind: 'YOUTUBE' | 'TWITCH'; id: string } | null;

/** `GET /api/v1/replays/:id`: one recording, its clips strongest first, and whether its channel is watched. */
export interface ReplayStatus {
  video: {
    id: string; title: string; thumbnailUrl: string | null; videoUrl: string; durationSec: number;
    detectionStatus: string; analysisProgress: number | null; automationError: string | null; planHold: string | null;
    /** Seconds since the analysis started (server clock); null while not being analysed. */
    analysisElapsedSec?: number | null;
    /** Nothing happens until someone asks: the creator's automatic clipping is off. */
    waitsForRequest?: boolean;
    segment: { startSec: number; endSec: number } | null;
    /** A long recording is checked about an hour at a time: how many of its parts are done. */
    parts?: { done: number; total: number } | null;
    /** The next stretch nobody checked yet, when it is up to a person to go on; `runSec` is how much one press checks. */
    nextStretch?: { startSec: number; endSec: number; runSec: number } | null;
    /** Clipped while the broadcast is live, and how far into the stream that has looked (seconds). */
    liveClipping?: boolean; liveCoveredSec?: number;
  };
  creator: { id: string; displayName: string; platform: string; channelUrl: string; watchNewRecordings: boolean };
  clips: ReplayClip[];
  firstReadyClipId: string | null;
  /** Moments found that nobody has picked yet (recordings of a watched channel). */
  momentsCount?: number;
  /** Clips somebody stopped, which `clips` leaves out. */
  stoppedClips?: number;
  /** Where the original plays in the page (YouTube, Twitch). */
  embed: ReplayEmbed;
  /** Moments picked from captions before the full analysis, until the clips exist. */
  draftMoments: { startSec: number; endSec: number; transcript: string }[];
}

/**
 * A plan limit holding the recording back until an upgrade or the monthly reset. MORE_MOMENTS (Free's per-recording
 * cap, more moments ready on request) and MORE_REQUESTED (those being made) are not: the person can act on them.
 */
export const limitHold = (planHold: string | null) => Boolean(planHold && !planHold.startsWith('MORE_'));

/** Stream time as 1:40:00 (or 25:00 under an hour). */
export function streamTime(seconds: number) {
  const total = Math.max(0, Math.floor(seconds));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const pad = (n: number) => String(n).padStart(2, '0');
  return h ? `${h}:${pad(m)}:${pad(total % 60)}` : `${m}:${pad(total % 60)}`;
}

/**
 * Nothing to wait for here: its moments are picked, and its stopped clips are listed, on the video page. A recording
 * held back with clips still to make stays: only this page can make the rest.
 */
export const belongsOnVideoPage = (status: ReplayStatus) =>
  !status.clips.length && Boolean(status.momentsCount || (status.stoppedClips && !status.video.planHold));

/**
 * From here on the page is the player, not the wait: a clip can be watched, or every clip went wrong. One that failed
 * while others are still being made does not end the wait.
 */
export const clipArrived = (clips: readonly VideoClip[]) =>
  clips.some((clip) => clip.executionStatus === 'COMPLETED') || (clips.length > 0 && !clips.some(beingMade));

export interface Wait {
  label: string;
  /** Nothing happens until a person does something. */
  stuck: boolean;
  /** What that something is. */
  way: 'upgrade' | 'find' | 'more' | 'next' | 'new-video' | null;
  /** Follows the three steps; a live broadcast, an import or a retry is told in its own sentence instead. */
  steps: boolean;
}

const UPLOADING = 'Uploading…';
const IMPORTING = 'Importing from the link…';

/** Shown as waiting for a person, but the file may still be on its way from another tab: keep checking. */
export const stillUploading = (status: ReplayStatus) =>
  status.video.detectionStatus === 'SKIPPED' && status.video.automationError === UPLOADING;

/** Where the recording is, in one line, while there is no clip to show yet. Never a made-up share of progress. */
export function waitFor(status: ReplayStatus): Wait {
  const { video, clips } = status;
  const uploaded = status.creator.platform === 'UPLOAD';
  const going = (label: string, steps = false): Wait => ({ label, stuck: false, way: null, steps });
  const stuck = (label: string, way: Wait['way']): Wait => ({ label, stuck: true, way, steps: false });
  const count = (n: number, word: string) => `${n} ${n === 1 ? word : `${word}s`}`;

  // Clips already made still render under a hold: only the rest of the moments wait for it.
  if (!clips.length && limitHold(video.planHold)) return stuck(friendlyError(video.automationError, 'This recording is on hold.'), 'upgrade');
  if (!clips.length && video.planHold === 'MORE_MOMENTS') return stuck(video.automationError ?? 'More moments were found in this recording.', 'more');
  if (!clips.length && video.detectionStatus === 'SKIPPED') {
    // A link import still downloading (POST /api/v1/uploads/from-link): keep checking.
    if (video.automationError === IMPORTING) return going('Downloading the video from the link.');
    if (stillUploading(status)) return stuck('The upload has not finished. If you closed the page that was sending it, upload the video again.', 'new-video');
    if (!video.automationError) return stuck('Nobody has asked for clips from this recording yet.', 'find');
    const skipped = video.automationError.startsWith('Skipped.');
    if (!skipped && video.nextStretch) return stuck('No moment strong enough to clip was found in the part that was checked.', 'next');
    // Without its file an upload cannot be searched again; a recording on a platform can.
    return skipped ? stuck('You skipped this recording.', 'find')
      : stuck(friendlyError(video.automationError, 'This recording is on hold.'), uploaded ? 'new-video' : 'find');
  }
  if (!clips.length && video.waitsForRequest) return stuck('Automatic clipping is off for this creator, so this recording has not started.', 'find');
  // A broadcast still going out has no replay to clip yet: say so, instead of looking queued and stuck.
  // Clipped while live: clips arrive every 20 minutes or so of stream, and the rest once the stream ends.
  if (video.detectionStatus === 'LIVE') {
    if (!video.liveClipping) return going('Live now. Clipping starts on its own once the broadcast ends.');
    return going(video.liveCoveredSec ? `Clipping live. Watched up to ${streamTime(video.liveCoveredSec)}, ${count(clips.length, 'clip')} so far.`
      : 'Clipping live. The first clips arrive about 25 minutes into the stream.');
  }
  if (video.detectionStatus === 'FINALIZING') return going('The broadcast ended. Waiting for the platform to finish the replay.');
  if (clips.length) return going(`Making your strongest clip first (${count(clips.length, 'moment')} found)`, true);
  if (!['DETECTED', 'PROCESSING'].includes(video.detectionStatus)) {
    return stuck(video.detectionStatus === 'MOMENTS_READY' ? 'No moments were found in this recording.'
      : friendlyError(video.automationError, 'No clips could be made from this recording.'), 'new-video');
  }
  if (status.draftMoments.length) return going(`${count(status.draftMoments.length, 'moment')} found. Checking their exact edges, then making the clips`, true);
  if (video.analysisProgress != null) return going(video.parts ? `Finding the best moments, part ${video.parts.done + 1} of ${video.parts.total}` : 'Finding the best moments', true);
  if (video.automationError) return going(friendlyError(video.automationError, 'Hit a problem. Trying again automatically.'));
  return going('Your video is next in line', true);
}

/** New clips still come by themselves: asked for, the rest of a quick first pass, or a broadcast clipped live. */
export function moreComing(status: ReplayStatus): string | null {
  const { video } = status;
  if (limitHold(video.planHold) || video.waitsForRequest) return null;
  if (video.detectionStatus === 'LIVE' && video.liveClipping) {
    return video.liveCoveredSec ? `Clipping live. Watched up to ${streamTime(video.liveCoveredSec)}.` : 'Clipping live. More clips arrive as the stream goes on.';
  }
  if (video.detectionStatus === 'FINALIZING') return 'The broadcast ended. The last clips come once its replay is up.';
  if (video.parts && video.detectionStatus === 'DETECTED' && video.planHold !== 'MORE_REQUESTED') {
    return `Checking part ${Math.min(video.parts.done + 1, video.parts.total)} of ${video.parts.total}. More clips arrive as it goes.`;
  }
  if (video.planHold === 'MORE_REQUESTED' || video.detectionStatus === 'DETECTED') return 'Finding more clips in this recording.';
  return null;
}

/** Every clip is in exactly one place: waiting for a person, going on by itself (queueOf), or over. */
export const forYou = <T extends VideoClip>(clips: readonly T[]) =>
  clips.filter((clip) => !inQueue(clip) && ['fix', 'review', 'ready'].includes(flowState(clip)));
export const over = <T extends VideoClip>(clips: readonly T[]) =>
  clips.filter((clip) => !inQueue(clip) && ['posted', 'closed'].includes(flowState(clip)));

/** The clip as it is once its approval has gone through: its posts are on their way. */
export function approvedAhead<T extends VideoClip>(clip: T, now = Date.now()): T {
  return {
    ...clip, approvalStatus: 'APPROVED',
    publishPosts: clip.publishPosts.map((post) => (post.status !== 'AWAITING_APPROVAL' ? post : {
      ...post, errorMessage: null, status: post.scheduledFor && new Date(post.scheduledFor).getTime() > now ? 'SCHEDULED' : 'PUBLISHING',
    })),
  };
}

/** Whether the bar under the player (ClipActions) has its lime button; it must say the same as the bar does. */
export function barHasMain(clip: VideoClip, at: { canReview: boolean; canSchedule: boolean; hasNext: boolean }): boolean {
  switch (flowState(clip)) {
    case 'fix': return true;
    case 'review': return at.canReview && (waitingPosts(clip) > 0 || at.canSchedule);
    case 'ready': return at.canSchedule;
    case 'posted': return heldPost(clip) ? at.canSchedule || at.hasNext : at.hasNext;
    default: return at.hasNext;
  }
}

/** The button that checks the next stretch: "Clip the next hour", or "Clip the rest" when one press finishes it. */
export function nextLabel(next: { startSec: number; endSec: number; runSec: number }) {
  if (next.endSec - next.startSec <= next.runSec) return 'Clip the rest';
  return next.runSec === 3600 ? 'Clip the next hour' : `Clip the next ${Math.round(next.runSec / 3600)} hours`;
}

export type Offer = 'more' | 'pick' | 'next' | 'upgrade' | 'watch' | 'another';

/**
 * What this recording still offers besides its clips, the most useful first. The first one is the main action of the
 * page once the bar under the player has none left. "Another video" is only for when there is nothing else.
 */
export function offersOf(status: ReplayStatus, canMake: boolean): Offer[] {
  const offers: Offer[] = [];
  if (canMake && status.video.planHold === 'MORE_MOMENTS') offers.push('more');
  if (canMake && status.momentsCount) offers.push('pick');
  if (canMake && status.video.nextStretch) offers.push('next');
  if (limitHold(status.video.planHold)) offers.push('upgrade');
  if (canMake && !status.creator.watchNewRecordings && status.creator.platform !== 'UPLOAD') offers.push('watch');
  return offers.length || !canMake ? offers : ['another'];
}

/** The original recording at one moment, in the platform's own player; null when it cannot play in the page. */
export function originalSrc(embed: ReplayEmbed, at: { startSec: number; endSec: number; host: string; autoplay: boolean }): string | null {
  const start = Math.max(0, Math.floor(at.startSec));
  if (embed?.kind === 'YOUTUBE') {
    return `https://www.youtube-nocookie.com/embed/${embed.id}?rel=0&start=${start}&end=${Math.ceil(at.endSec)}${at.autoplay ? '&autoplay=1' : ''}`;
  }
  if (embed?.kind === 'TWITCH' && at.host) {
    return `https://player.twitch.tv/?video=${embed.id}&parent=${encodeURIComponent(at.host)}&autoplay=${at.autoplay}&time=${Math.floor(start / 3600)}h${Math.floor((start % 3600) / 60)}m${start % 60}s`;
  }
  return null;
}
