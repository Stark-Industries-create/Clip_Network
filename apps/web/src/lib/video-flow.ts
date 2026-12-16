/**
 * One recording's page: which moment comes next, and where each clip cut from it stands between "picked" and
 * "posted". Pure (no React), so the rules are tested on their own (video-flow.test.ts).
 */
import { clipStage, postState, type StageClip } from './clip-stages';

export type Moment = {
  id: string; startSec: number; endSec: number; durationSec: number; category: string; totalScore: number;
  reason: string | null; title: string | null; transcript: string;
};

export type VideoPost = {
  id: string; platform: string; status: string; errorMessage: string | null; scheduledFor: string | null; accountHandle: string;
};

export type VideoClip = Omit<StageClip, 'publishPosts'> & {
  id: string; title: string; startSec: number; endSec: number; durationSec: number; qualityIssue: string | null;
  outputFormat: string | null; thumbnailUrl: string | null; hasVideo: boolean; createdAt: string;
  /** Made, approved ahead with "Clip & post", and waiting for its last automatic check. */
  finalCheck: boolean;
  publishPosts: VideoPost[];
};

/** Every state a clip can be in on this page, in the order it passes through them. */
export type FlowState = 'waiting' | 'making' | 'checking' | 'review' | 'ready' | 'scheduled' | 'posting' | 'posted' | 'fix' | 'closed';

export function flowState(clip: VideoClip): FlowState {
  if (clip.finalCheck) return 'checking';
  // Put away in the archive: what its posts did still counts.
  if (clip.archivedAt) return postedCount(clip) ? 'posted' : 'closed';
  // Someone stopped it on purpose: nothing to fix.
  if (clip.executionStatus === 'CANCELLED' && !postedCount(clip)) return 'closed';
  switch (clipStage(clip as StageClip)) {
    case 'making': return clip.executionStatus === 'RUNNING' ? 'making' : 'waiting';
    case 'fix': return 'fix';
    case 'review': return 'review';
    case 'scheduled': return clip.publishPosts.some((post) => post.status === 'PUBLISHING') ? 'posting' : 'scheduled';
    case 'posted': return 'posted';
    case 'ready': return 'ready';
    default: return 'closed';
  }
}

export const FLOW_WORD: Record<FlowState, string> = {
  waiting: 'Waiting', making: 'Making', checking: 'Last check', review: 'Ready to watch', ready: 'Ready to post',
  scheduled: 'Scheduled', posting: 'Posting', posted: 'Posted', fix: 'Needs a fix', closed: 'Not posted',
};

/** Still being made, so it can be stopped and its moment goes back on the list. */
export const beingMade = (clip: VideoClip) => ['waiting', 'making'].includes(flowState(clip));

/** Posts that will still go out on their own, so they can be cancelled. */
export const openPosts = (clip: VideoClip) => clip.publishPosts.filter((post) => post.status === 'SCHEDULED');

/**
 * Clips something will still happen to without anyone doing anything: being made, or with a post on its way. A clip in
 * review is not one of them, even with posts ready: those wait for a person.
 */
export const inQueue = (clip: VideoClip) => {
  const state = flowState(clip);
  return ['waiting', 'making', 'checking', 'scheduled', 'posting'].includes(state) 
    // One post failed, another is still on its way.
    || (state === 'fix' && clip.publishPosts.some((post) => ['SCHEDULED', 'PUBLISHING'].includes(post.status)));
};

const QUEUE_ORDER: FlowState[] = ['posting', 'checking', 'making', 'waiting', 'scheduled', 'fix'];

/** What happens next first: posting, then being made in the order picked, then scheduled posts by time. */
export function queueOf(clips: readonly VideoClip[]): VideoClip[] {
  const at = (clip: VideoClip) => new Date(postState(clip.publishPosts).nextScheduledFor ?? 0).getTime();
  return clips.filter(inQueue).sort((a, b) => {
    const order = QUEUE_ORDER.indexOf(flowState(a)) - QUEUE_ORDER.indexOf(flowState(b));
    if (order) return order;
    return flowState(a) === 'scheduled' ? at(a) - at(b) : new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
  });
}

const DONE_ORDER: FlowState[] = ['fix', 'review', 'ready', 'posted', 'closed'];

/** Clips that are made, the ones that need someone first. */
export function doneOf(clips: readonly VideoClip[]): VideoClip[] {
  return clips.filter((clip) => DONE_ORDER.includes(flowState(clip))).sort((a, b) =>
    DONE_ORDER.indexOf(flowState(a)) - DONE_ORDER.indexOf(flowState(b))
    || new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
}

/** The strongest moment after this one, or the strongest of all when it was the last. */
export function nextMoment(moments: readonly Moment[], id: string | null): Moment | null {
  const index = moments.findIndex((moment) => moment.id === id);
  return moments[index + 1] ?? moments.find((moment) => moment.id !== id) ?? null;
}

/** How many accounts the clip reached. */
export const postedCount = (clip: VideoClip) =>
  clip.publishPosts.filter((post) => ['SUBMITTED', 'PUBLISHED', 'PUBLISHED_LIVE', 'PUBLISHED_SANDBOX'].includes(post.status)).length;

/** A post of an approved clip that waits for a person, with the reason: a TikTok post to finish in the app, say. */
export const heldPost = (clip: VideoClip) =>
  clip.approvalStatus === 'APPROVED' ? clip.publishPosts.find((post) => post.status === 'AWAITING_APPROVAL' && post.errorMessage) ?? null : null;

/** Made, but its checks or Autopilot can still change it without anyone doing anything. */
export const unsettled = (clip: VideoClip) => ['review', 'ready'].includes(flowState(clip));

/** Posts made for a clip in review: approving it sends them. */
export const waitingPosts = (clip: VideoClip) => clip.publishPosts.filter((post) => ['AWAITING_APPROVAL', 'SCHEDULED'].includes(post.status)).length;

/** When a post goes out, in words. */
export function postWhen(post: Pick<VideoPost, 'scheduledFor'>, made: boolean, now = Date.now()): string {
  const at = post.scheduledFor ? new Date(post.scheduledFor).getTime() : 0;
  if (at > now + 60_000) return new Date(at).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  return made ? 'Going out now' : 'As soon as it is ready';
}

export const accountsWord = (count: number) => `${count} ${count === 1 ? 'account' : 'accounts'}`;

/** The steps of "Clip & post" and how far a clip is, for the progress shown while it is made. */
export function flowSteps(clip: VideoClip): { label: string; state: 'done' | 'now' | 'next' }[] {
  const state = flowState(clip);
  const posts = openPosts(clip).length > 0 || ['posting', 'posted', 'scheduled'].includes(state);
  const at = state === 'waiting' ? 0 : state === 'making' ? 1 : state === 'checking' || state === 'review' || state === 'ready' ? 2 : state === 'posted' ? 4 : 3;
  return ['Picked', 'Making', 'Ready', ...(posts ? ['Posted'] : [])].map((label, index) => ({
    // "Picked" is behind every clip here: someone chose it, so the line never starts empty.
    label, state: index === 0 || index < at || (index === 2 && at === 2 && state !== 'checking') ? 'done' : index === Math.max(1, at) ? 'now' : 'next',
  }));
}
