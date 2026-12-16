/**
 * Where each clip stands on its way from made to posted, for the Clips library's status rail, marks and first
 * action. Pure (no React), so the rules are tested on their own (clip-stages.test.ts) and every page that counts
 * clips can share them.
 */
import type { ClipListItem } from './saas-types';

/** The fields stage logic reads. A ClipListItem and a full ClipJob both fit. */
export type StageClip = Pick<ClipListItem, 'executionStatus' | 'approvalStatus' | 'archivedAt' | 'compliancePassed' | 'publishPosts'>;

type StagePost = NonNullable<ClipListItem['publishPosts']>[number];

/**
 * Waiting for someone to approve it (and not archived). This is the one definition of the review queue: /approvals,
 * Home and the Clips library all count with it, so their To review numbers always agree.
 */
export const awaitingApproval = (clip: Pick<ClipListItem, 'executionStatus' | 'approvalStatus' | 'archivedAt'>) =>
  clip.executionStatus === 'COMPLETED' && ['AWAITING_APPROVAL', 'NEEDS_REVIEW'].includes(clip.approvalStatus) && !clip.archivedAt;

// Post states, by what they mean for the clip. AWAITING_APPROVAL and CANCELLED posts are left out on purpose: a post
// waiting for the clip's approval has not been planned by anyone yet, and a cancelled one will never go out, so
// neither should stop an approved clip from showing as Ready to post.
// PUBLISHED is an older name for a live post that some stored rows still carry (see POSTED in momentum.ts).
const POSTED = ['SUBMITTED', 'PUBLISHED_LIVE', 'PUBLISHED_SANDBOX', 'PUBLISHED'];
const SCHEDULED = ['SCHEDULED', 'PUBLISHING'];
const FAILED = ['FAILED', 'BLOCKED'];
// The API also marks a post BLOCKED when a person stops it on purpose: a reviewer rejecting the clip
// (REVIEWER_REJECTED_MESSAGE in apps/api clip-versions.ts) or support cancelling the job (admin-jobs.ts). Those posts
// were never meant to go out, so they are not a failure to fix. The messages must match the API's exactly.
const STOPPED_ON_PURPOSE = ['Clip rejected by human reviewer.', 'Cancelled by support.'];
const isFailedPost = (post: StagePost) =>
  FAILED.includes(post.status) && !(post.status === 'BLOCKED' && STOPPED_ON_PURPOSE.includes(post.errorMessage ?? ''));

/** Render states that mean the video is still being made. */
const MAKING = ['PENDING', 'QUEUED', 'RUNNING'];
/** Render states that mean the video never finished. */
const DID_NOT_FINISH = ['FAILED', 'TIMED_OUT', 'CANCELLED'];

export interface PostPlatform {
  platform: string;
  /** True when this platform only has a post waiting to go out (its logo is shown faded). */
  scheduled: boolean;
}

export interface PostState {
  /** At least one post reached the platform. */
  posted: boolean;
  /** At least one post is waiting for its time or going out now. */
  scheduled: boolean;
  /** At least one post failed or was blocked. */
  failed: boolean;
  /** Every post that reached a platform was a test post (sandbox), so the mark reads "Test post". */
  testOnly: boolean;
  /** One entry per platform with a posted or scheduled post, posted ones first. A posted platform is never faded. */
  platforms: PostPlatform[];
  /** The soonest scheduledFor among scheduled posts, or null when none has a time. */
  nextScheduledFor: string | null;
  /** The reason the first failed post gave, for the Post failed mark's title. */
  failedMessage: string | null;
}

/** What a clip's posts add up to, with waiting and cancelled posts ignored. */
export function postState(posts: readonly StagePost[] | null | undefined): PostState {
  let posted = false; let scheduled = false; let failed = false; let liveSeen = false;
  let nextScheduledFor: string | null = null; let failedMessage: string | null = null;
  const postedPlatforms: string[] = [];
  const scheduledPlatforms: string[] = [];
  for (const post of posts ?? []) {
    if (POSTED.includes(post.status)) {
      posted = true;
      if (post.status !== 'PUBLISHED_SANDBOX') liveSeen = true;
      if (!postedPlatforms.includes(post.platform)) postedPlatforms.push(post.platform);
    } else if (SCHEDULED.includes(post.status)) {
      scheduled = true;
      if (!scheduledPlatforms.includes(post.platform)) scheduledPlatforms.push(post.platform);
      const at = post.scheduledFor ?? null;
      if (at && (!nextScheduledFor || new Date(at).getTime() < new Date(nextScheduledFor).getTime())) nextScheduledFor = at;
    } else if (isFailedPost(post)) {
      if (!failed) failedMessage = post.errorMessage ?? null;
      failed = true;
    }
  }
  const platforms: PostPlatform[] = [
    ...postedPlatforms.map((platform) => ({ platform, scheduled: false })),
    ...scheduledPlatforms.filter((platform) => !postedPlatforms.includes(platform)).map((platform) => ({ platform, scheduled: true })),
  ];
  return { posted, scheduled, failed, testOnly: posted && !liveSeen, platforms, nextScheduledFor, failedMessage };
}

/** One stage per clip; it decides the card's mark and first action. */
export type ClipStage =
  | 'archived' | 'fix' | 'making' | 'review' | 'scheduled' | 'posted' | 'ready'
  | 'draft' | 'rejected' | 'disqualified' | 'approved';

/** Why a clip needs a fix, which picks the mark word and the first action. */
export type FixReason = 'did-not-finish' | 'brand-check' | 'post-failed';

/** Why the clip needs a fix, or null when it does not. A render that never finished matters most. */
export function fixReason(clip: StageClip): FixReason | null {
  if (DID_NOT_FINISH.includes(clip.executionStatus)) return 'did-not-finish';
  if (awaitingApproval(clip) && clip.compliancePassed === false) return 'brand-check';
  // A rejected clip will not be posted, so an older failed post on it is nothing to fix; it stays under Rejected.
  if (clip.approvalStatus !== 'REJECTED' && postState(clip.publishPosts).failed) return 'post-failed';
  return null;
}

/**
 * The clip's single stage. Order of precedence: archived, fix, making, review, scheduled, posted, ready, then the
 * plain review state (draft, rejected, disqualified, approved). A clip with one post out and another waiting is
 * Scheduled, because there is still something to watch for; any failed post makes it Needs a fix.
 */
export function clipStage(clip: StageClip): ClipStage {
  if (clip.archivedAt) return 'archived';
  if (fixReason(clip)) return 'fix';
  if (MAKING.includes(clip.executionStatus)) return 'making';
  if (awaitingApproval(clip)) return 'review';
  const posts = postState(clip.publishPosts);
  if (posts.scheduled) return 'scheduled';
  if (posts.posted) return 'posted';
  if (clip.approvalStatus === 'APPROVED') return clip.executionStatus === 'COMPLETED' ? 'ready' : 'approved';
  if (clip.approvalStatus === 'DRAFT') return 'draft';
  if (clip.approvalStatus === 'REJECTED') return 'rejected';
  if (clip.approvalStatus === 'DISQUALIFIED') return 'disqualified';
  // Awaiting clips that are not finished, failed or making land here only for unknown render states.
  return 'draft';
}

/** The word on a clip's mark (also its title and screen reader text). Empty for stages with no mark. */
export function stageWord(clip: StageClip): string {
  const stage = clipStage(clip);
  switch (stage) {
    case 'archived': return 'Archived';
    case 'fix': {
      const reason = fixReason(clip);
      return reason === 'did-not-finish' ? 'Did not finish' : reason === 'brand-check' ? 'Failed brand check' : 'Post failed';
    }
    case 'making': return 'Making';
    case 'review': return 'To review';
    case 'scheduled': return 'Scheduled';
    case 'posted': return postState(clip.publishPosts).testOnly ? 'Test post' : 'Posted';
    case 'ready': return 'Ready to post';
    default: return '';
  }
}

/** The card's first action. `review` goes to /approvals?at=<id>; `post` opens the post dialog. */
export type PrimaryAction = 'review' | 'fix-clip' | 'fix-post' | 'open' | 'post';

export function primaryAction(clip: StageClip): PrimaryAction {
  const reason = fixReason(clip);
  if (reason === 'did-not-finish') return 'open';
  if (reason === 'brand-check') return 'fix-clip';
  if (reason === 'post-failed') return 'fix-post';
  if (clipStage(clip) === 'review') return 'review';
  return 'post';
}

/** The status filters, in the order the rail shows them. `more` ones sit behind the More disclosure. */
export type StatusParam =
  | 'all' | 'review' | 'fix' | 'ready' | 'scheduled' | 'posted' | 'draft'
  | 'approved' | 'rejected' | 'disqualified' | 'archived';

export const STATUS_PARAMS: readonly { value: StatusParam; label: string; more: boolean }[] = [
  { value: 'all', label: 'All', more: false },
  { value: 'review', label: 'To review', more: false },
  { value: 'fix', label: 'Needs a fix', more: false },
  { value: 'ready', label: 'Ready to post', more: false },
  { value: 'scheduled', label: 'Scheduled', more: false },
  { value: 'posted', label: 'Posted', more: false },
  { value: 'draft', label: 'Draft', more: false },
  { value: 'approved', label: 'Approved (all)', more: true },
  { value: 'rejected', label: 'Rejected', more: true },
  { value: 'disqualified', label: 'Disqualified', more: true },
  { value: 'archived', label: 'Archived', more: true },
];

const STATUS_VALUES = new Set<string>(STATUS_PARAMS.map((s) => s.value));

/** `?status=` as a filter. Anything unknown (an old or mistyped link) shows everything rather than nothing. */
export const statusFromParam = (value: string | null | undefined): StatusParam =>
  value && STATUS_VALUES.has(value) ? (value as StatusParam) : 'all';

/**
 * Whether a clip shows under a status filter. Archived clips show only under Archived. To review is the review
 * queue itself, so an awaiting clip that failed the brand check shows there and under Needs a fix: the only overlap,
 * kept so the To review count still equals /approvals and Home. Draft, Rejected, Disqualified and Approved (all)
 * read the review state, as the old chips did, so a draft that is still being made is still a draft.
 */
export function inFilter(clip: StageClip, status: StatusParam): boolean {
  if (status === 'archived') return Boolean(clip.archivedAt);
  if (clip.archivedAt) return false;
  switch (status) {
    case 'all': return true;
    case 'review': return awaitingApproval(clip);
    case 'draft': return clip.approvalStatus === 'DRAFT';
    case 'approved': return clip.approvalStatus === 'APPROVED';
    case 'rejected': return clip.approvalStatus === 'REJECTED';
    case 'disqualified': return clip.approvalStatus === 'DISQUALIFIED';
    default: return clipStage(clip) === status;
  }
}

export type StageCounts = Record<StatusParam, number>;

/** Every filter's count in one pass over the clips, with the same rules as inFilter. */
export function stageCounts(clips: readonly StageClip[]): StageCounts {
  const counts: StageCounts = {
    all: 0, review: 0, fix: 0, ready: 0, scheduled: 0, posted: 0, draft: 0, approved: 0, rejected: 0, disqualified: 0, archived: 0,
  };
  for (const clip of clips) {
    if (clip.archivedAt) { counts.archived += 1; continue; }
    counts.all += 1;
    if (awaitingApproval(clip)) counts.review += 1;
    const stage = clipStage(clip);
    if (stage === 'fix' || stage === 'ready' || stage === 'scheduled' || stage === 'posted') counts[stage] += 1;
    if (clip.approvalStatus === 'DRAFT') counts.draft += 1;
    else if (clip.approvalStatus === 'APPROVED') counts.approved += 1;
    else if (clip.approvalStatus === 'REJECTED') counts.rejected += 1;
    else if (clip.approvalStatus === 'DISQUALIFIED') counts.disqualified += 1;
  }
  return counts;
}

/**
 * Whether the Clips library uses the new layout. There is no per-workspace feature flag in the app yet (the only
 * stored platform setting holds integration keys), so release 1 switches it here: set this to false and redeploy to
 * give everyone the classic page. Anyone can still open the classic page with ?layout=classic for this release.
 */
export const CLIPS_V2_DEFAULT = true;

/** Whether to render the classic Clips page, from `?layout=` and the switch above. */
export const showClassicClipsLayout = (layoutParam: string | null | undefined, v2Enabled: boolean = CLIPS_V2_DEFAULT): boolean =>
  !v2Enabled || layoutParam === 'classic';
