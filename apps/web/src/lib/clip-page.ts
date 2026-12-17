/**
 * The page of one clip: which single thing comes next, and what the page shows while a change is on its way to the
 * server. Pure (no React), so the rules are tested on their own (clip-page.test.ts).
 */
import { awaitingApproval, fixReason, type StageClip } from './clip-stages';
import { looksTechnical } from './humanize';
import type { PublishPost } from './saas-types';
import { accountsWord, flowState, FLOW_WORD, waitingPosts, type VideoClip } from './video-flow';

export type DetailPost = Omit<PublishPost, 'socialAccount'> & {
  socialAccount?: NonNullable<PublishPost['socialAccount']> & { status?: string };
  /** YouTube or Facebook already has it and holds it until its time, so it can still be cancelled. */
  heldBy?: string | null;
};

/** What this page reads from GET /api/v1/clips/:id. */
export type DetailClip = {
  id: string; title: string; startSec?: number; endSec?: number; durationSec: number; qualityIssue?: string | null;
  outputFormat?: string; thumbnailUrl?: string | null; createdAt?: string; executionStatus: string; approvalStatus: string;
  archivedAt?: string | null; approvedAt?: string | null; compliancePassed: boolean; errorMessage?: string | null;
  outputMp4Path?: string | null; campaignEvaluatedAt?: string | null; automationSourceKey?: string | null;
  publishPosts: DetailPost[];
  /** Accounts of the creator's posting rules that approving the clip adds a post for; `problem` is why it would not go out. */
  ruleAccounts?: { id: string; platform: string; accountHandle: string; problem?: string | null; signedOut?: boolean }[];
};

const MAKING = ['PENDING', 'QUEUED', 'RUNNING'];
const NOT_OUT = ['FAILED', 'BLOCKED'];

/**
 * The clip in the shape the shared action bar reads. A post that failed is only something to fix on an approved clip:
 * before that the decision comes first, and a clip made again gets its stopped posts back when it is ready.
 */
export function toVideoClip(clip: DetailClip): VideoClip {
  const fixable = clip.approvalStatus === 'APPROVED' && !MAKING.includes(clip.executionStatus);
  return {
    id: clip.id, title: clip.title, startSec: clip.startSec ?? 0, endSec: clip.endSec ?? clip.durationSec, durationSec: clip.durationSec,
    qualityIssue: clip.qualityIssue ?? null, outputFormat: clip.outputFormat ?? null, thumbnailUrl: clip.thumbnailUrl ?? null,
    createdAt: clip.createdAt ?? '', executionStatus: clip.executionStatus, approvalStatus: clip.approvalStatus,
    archivedAt: clip.archivedAt ?? null, compliancePassed: clip.compliancePassed, hasVideo: Boolean(clip.outputMp4Path),
    // The same rule as the recording's page: approved ahead with "Clip & post", and waiting for its last check.
    finalCheck: clip.executionStatus === 'COMPLETED' && clip.approvalStatus === 'AWAITING_APPROVAL' && Boolean(clip.approvedAt) && !clip.campaignEvaluatedAt,
    publishPosts: clip.publishPosts.filter((post) => fixable || !NOT_OUT.includes(post.status)).map((post) => ({
      id: post.id, platform: post.platform, status: post.heldBy ? 'SCHEDULED' : post.status, errorMessage: post.errorMessage ?? null,
      scheduledFor: post.scheduledFor ?? null, accountHandle: post.socialAccount?.accountHandle ?? '',
    })),
  };
}

/** A TikTok post that a person finishes in the TikTok app, unless the platform lets us post it directly. */
export const inboxPost = (post: Pick<DetailPost, 'platform' | 'executionMode'>) => post.platform === 'TIKTOK' && post.executionMode === 'LIVE_OAUTH';

/** Posts of an approved clip that go out when a person sends them. */
export const postsToSend = (clip: DetailClip) =>
  clip.approvalStatus === 'APPROVED' && clip.executionStatus === 'COMPLETED' && !clip.archivedAt
    ? clip.publishPosts.filter((post) => post.status === 'AWAITING_APPROVAL') : [];

/** Posts the server tries again. A blocked one waits for its brand check instead. */
export const postsToRetry = (clip: DetailClip) => clip.publishPosts.filter((post) => post.status === 'FAILED' && !post.externalPostId);

/** The server's words for a post that may be live although nothing confirmed it (UNCONFIRMED_MESSAGE in the API). */
export const maybeLive = (post: Pick<DetailPost, 'errorMessage'>) => Boolean(post.errorMessage?.includes('did not confirm this post'));

/** Posting there needs the person to sign in to the account again first. */
export const signedOut = (post: Pick<DetailPost, 'socialAccount'>) => post.socialAccount?.status === 'NEEDS_RECONNECT';

/**
 * How many accounts an approval sends the clip to, the creator's posting rules included. Not one a platform already
 * holds (it goes out as it is), nor one whose post could not go out.
 */
export const approvalReach = (clip: DetailClip) =>
  waitingPosts(toVideoClip({ ...clip, publishPosts: clip.publishPosts.filter((post) => !post.heldBy) }))
  + (clip.ruleAccounts ?? []).filter((account) => !account.problem).length;

/** A clip someone started by hand is made from a video file they add. */
export const needsUpload = (clip: DetailClip, storageMode: string | undefined) =>
  storageMode === 'S3_LIVE' && !clip.automationSourceKey && !clip.outputMp4Path && clip.executionStatus !== 'RUNNING' && clip.executionStatus !== 'COMPLETED';

/** The one thing to do next. Exactly one of these is the lime button. */
export type MainAction =
  | 'upload' | 'approve' | 'pick-accounts' | 'approve-only' | 'send' | 'retry-posts' | 'sign-in' | 'retry-clip' | 'edit'
  | 'bring-back' | 'next' | 'all-clips' | null;

export type PageRights = { canReview: boolean; canEdit: boolean; canSchedule: boolean };

export function mainAction(clip: DetailClip, at: PageRights & {
  storageMode: string | undefined;
  /** Another clip waits for a decision. */
  hasNext: boolean;
  /** Someone decided about this clip on this visit. */
  decided: boolean;
}): MainAction {
  // Making a clip and sending one post are for members and up, the only roles that can both review and edit.
  const member = at.canReview && at.canEdit;
  const onward: MainAction = at.hasNext ? 'next' : at.decided ? 'all-clips' : null;
  if (needsUpload(clip, at.storageMode) && clip.executionStatus !== 'CANCELLED') return member ? 'upload' : onward;
  if (clip.executionStatus === 'CANCELLED') return onward ?? (member ? 'retry-clip' : null);
  if (clip.archivedAt) return at.canReview ? 'bring-back' : onward;
  if (at.decided && at.hasNext && ['DRAFT', 'REJECTED'].includes(clip.approvalStatus)) return 'next';
  const video = toVideoClip(clip);
  const send = postsToSend(clip).length > 0 && member;
  switch (flowState(video)) {
    case 'review':
      if (!at.canReview || !(video.hasVideo || at.storageMode === 'LOCAL_SANDBOX')) return onward;
      if (approvalReach(clip)) return 'approve';
      // Every account it was set for has a post already: choosing accounts again would offer nothing to pick.
      return at.canSchedule && clip.publishPosts.every((post) => post.status === 'CANCELLED') ? 'pick-accounts' : 'approve-only';
    case 'ready': return send ? 'send' : at.canSchedule && !postsToSend(clip).length ? 'pick-accounts' : onward;
    case 'fix':
      switch (fixReason(video as StageClip)) {
        case 'did-not-finish': return member ? 'retry-clip' : onward;
        case 'brand-check': return at.canEdit ? 'edit' : onward;
        default: {
          const retry = postsToRetry(clip);
          if (!retry.length) return at.canEdit ? 'edit' : onward;
          // Trying again on a signed-out account only fails again.
          return !member ? onward : retry.every(signedOut) ? 'sign-in' : 'retry-posts';
        }
      }
    case 'closed': return at.canEdit && ['DRAFT', 'DISQUALIFIED'].includes(clip.approvalStatus) ? 'edit' : onward;
    case 'scheduled': case 'posted': return send ? 'send' : onward;
    default: return onward;
  }
}

/** Where the clip stands, in a few words. The page's title is already the clip's own. */
export function pageHeading(clip: DetailClip, storageMode: string | undefined): string {
  if (clip.executionStatus === 'CANCELLED') return 'Stopped';
  if (needsUpload(clip, storageMode)) return clip.executionStatus === 'FAILED' ? 'Needs a fix' : 'Needs its video';
  if (clip.archivedAt) return 'Archived';
  const state = flowState(toVideoClip(clip));
  if (state !== 'closed') return FLOW_WORD[state];
  return clip.approvalStatus === 'DRAFT' ? 'Sent back for changes' : clip.approvalStatus === 'REJECTED' ? 'Rejected'
    : clip.approvalStatus === 'DISQUALIFIED' ? 'Breaks a brand rule' : FLOW_WORD.closed;
}

/** The status line where this page knows more than the shared bar; undefined keeps the shared words. */
export function pageWords(clip: DetailClip, at: PageRights & { storageMode: string | undefined; postAt: string | null }): string | undefined {
  const reason = clip.errorMessage && !looksTechnical(clip.errorMessage) ? clip.errorMessage : null;
  if (needsUpload(clip, at.storageMode) && clip.executionStatus !== 'CANCELLED') {
    return `${clip.executionStatus === 'FAILED' ? `${reason ?? 'This clip could not be made.'} ` : ''}Add the original video and the clip is made from it.`;
  }
  if (clip.executionStatus === 'CANCELLED') return undefined;
  if (clip.archivedAt) return 'Put away in the archive. Bring it back to review or change it.';
  // Media retention deleted this clip's video; its details stay.
  if (clip.executionStatus === 'COMPLETED' && clip.errorMessage?.startsWith('Media removed')) {
    return `${clip.errorMessage}. The details are kept, the video is no longer stored.`;
  }
  const video = toVideoClip(clip);
  const state = flowState(video);
  if (state === 'review' && at.canReview) {
    if (clip.qualityIssue) return undefined;
    const reach = approvalReach(clip);
    if (reach && at.postAt) return `Goes out to ${accountsWord(reach)} on ${new Date(at.postAt).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}.`;
    return reach ? 'Watch it, then send it out.'
      : at.canSchedule && clip.publishPosts.every((post) => post.status === 'CANCELLED') ? 'Watch it, then choose where it goes.' : 'Watch it, then decide.';
  }
  const send = postsToSend(clip);
  if (send.length && ['ready', 'scheduled', 'posted'].includes(state)) {
    if (send.every(inboxPost)) return `${state === 'ready' ? 'Approved. ' : ''}TikTok needs one more step: send it to your TikTok inbox, then finish it in the TikTok app.`;
    return `${accountsWord(send.length)} ${send.length === 1 ? 'is' : 'are'} ready, but nothing has gone out there yet.`;
  }
  if (state === 'posted' && clip.publishPosts.some((post) => post.platform === 'TIKTOK' && post.status === 'SUBMITTED' && post.errorMessage)) {
    return 'Sent to your TikTok inbox. Open the TikTok app to finish the post.';
  }
  if (state === 'ready') return 'Approved. It has nowhere to post yet.';
  if (state === 'fix') {
    const fix = fixReason(video as StageClip);
    if (fix === 'did-not-finish') return reason ?? 'This clip could not be made.';
    if (fix === 'brand-check') return clip.qualityIssue ?? 'It breaks a brand rule, so it cannot be approved. Brand check says which one.';
    return undefined;
  }
  if (state === 'closed' && clip.approvalStatus === 'DRAFT') return 'The note is under Review history. A new version goes back to review.';
  if (state === 'closed' && clip.approvalStatus === 'DISQUALIFIED') return 'It cannot be posted like this. Brand check says what to change.';
  return undefined;
}

/** A change someone just made, shown before the server has answered. */
export type Change =
  | { kind: 'approve'; scheduledFor: string | null }
  | { kind: 'reject' }
  | { kind: 'ask-changes' }
  | { kind: 'retry-clip' }
  | { kind: 'send'; postIds: string[] };

/** The clip as it will be once `change` has gone through. Safe to apply again to a clip where it already has. */
export function withChange<T extends DetailClip>(clip: T, change: Change, now = Date.now()): T {
  switch (change.kind) {
    case 'approve': {
      const rules: DetailPost[] = (clip.ruleAccounts ?? []).filter((account) => !account.problem).map((account) => ({
        id: `rule-${account.id}`, platform: account.platform, captionText: '', status: 'AWAITING_APPROVAL', executionMode: '',
        socialAccount: { accountHandle: account.accountHandle, accountName: account.accountHandle },
      }));
      return {
        ...clip, approvalStatus: 'APPROVED', ruleAccounts: [],
        publishPosts: [...clip.publishPosts, ...rules].map((post) => {
          if (post.status !== 'AWAITING_APPROVAL') return post;
          // An account with its own time keeps it.
          const at = post.scheduledFor ?? change.scheduledFor;
          return { ...post, errorMessage: null, scheduledFor: at, status: at && new Date(at).getTime() > now ? 'SCHEDULED' : 'PUBLISHING' };
        }),
      };
    }
    case 'reject': return { ...clip, approvalStatus: 'REJECTED', ruleAccounts: [] };
    case 'ask-changes': return { ...clip, approvalStatus: 'DRAFT', ruleAccounts: [] };
    case 'retry-clip': return { ...clip, executionStatus: 'QUEUED', errorMessage: null, archivedAt: null };
    case 'send': return {
      ...clip,
      publishPosts: clip.publishPosts.map((post) => (change.postIds.includes(post.id) && ['AWAITING_APPROVAL', 'FAILED'].includes(post.status)
        ? { ...post, status: 'PUBLISHING', errorMessage: null } : post)),
    };
  }
}

/** Waiting for a person to decide, in the same sense as the review queue. */
export const waitsForDecision = (clip: DetailClip) => awaitingApproval({ ...clip, archivedAt: clip.archivedAt ?? null });
