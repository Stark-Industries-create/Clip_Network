import { describe, expect, it } from 'vitest';
import { approvalReach, mainAction, pageHeading, pageWords, postsToSend, toVideoClip, withChange, type DetailClip, type DetailPost } from './clip-page';
import { flowState } from './video-flow';

const post = (id: string, status: string, over: Partial<DetailPost> = {}): DetailPost =>
  ({ id, platform: 'YOUTUBE_SHORTS', captionText: 'words', status, executionMode: 'LIVE_OAUTH', socialAccount: { accountHandle: `@${id}`, accountName: id }, ...over });
const clip = (over: Partial<DetailClip> = {}): DetailClip => ({
  id: 'a', title: 'A clip', durationSec: 30, executionStatus: 'COMPLETED', approvalStatus: 'AWAITING_APPROVAL', compliancePassed: true,
  outputMp4Path: 'a.mp4', automationSourceKey: 'auto', publishPosts: [], ruleAccounts: [], ...over,
});
const APPROVED = { approvalStatus: 'APPROVED' };
const RULE = { ruleAccounts: [{ id: 'r', platform: 'X', accountHandle: '@r' }] };
const at = (over: Partial<Parameters<typeof mainAction>[1]> = {}) =>
  ({ canReview: true, canEdit: true, canSchedule: true, storageMode: 'S3_LIVE', hasNext: false, decided: false, ...over });

describe('the one thing to do next', () => {
  it.each([
    ['approve', clip({ publishPosts: [post('p', 'AWAITING_APPROVAL')] })],
    // The creator's posting rule adds the account, so there is nothing to choose.
    ['approve', clip(RULE)],
    ['pick-accounts', clip()],
    ['pick-accounts', clip({ publishPosts: [post('p', 'CANCELLED')] })],
    // A new version of a clip that went out: its account is taken, so the account window would be empty.
    ['approve-only', clip({ publishPosts: [post('p', 'PUBLISHED_LIVE')] })],
    ['approve-only', clip({ publishPosts: [post('p', 'FAILED')] })],
    ['pick-accounts', clip(APPROVED)],
    ['send', clip({ ...APPROVED, publishPosts: [post('p', 'AWAITING_APPROVAL')] })],
    ['send', clip({ ...APPROVED, publishPosts: [post('p', 'PUBLISHED_LIVE'), post('q', 'AWAITING_APPROVAL')] })],
    ['retry-posts', clip({ ...APPROVED, publishPosts: [post('p', 'FAILED')] })],
    // Trying again on a signed-out account only fails again.
    ['sign-in', clip({ ...APPROVED, publishPosts: [post('p', 'FAILED', { socialAccount: { accountHandle: '@p', accountName: 'p', status: 'NEEDS_RECONNECT' } })] })],
    // A rule's account that cannot take the clip is no reason to promise a post.
    ['pick-accounts', clip({ ruleAccounts: [{ id: 'r', platform: 'X', accountHandle: '@r', problem: 'This account needs a new sign-in.' }] })],
    // YouTube already holds the old version until its time: approving sends nothing.
    ['approve-only', clip({ publishPosts: [post('p', 'SUBMITTED', { heldBy: 'YouTube', scheduledFor: '2099-01-01T00:00:00Z' })] })],
    ['edit', clip({ ...APPROVED, publishPosts: [post('p', 'BLOCKED', { errorMessage: 'A campaign rule stopped it.' })] })],
    ['retry-clip', clip({ executionStatus: 'FAILED', outputMp4Path: null })],
    ['upload', clip({ executionStatus: 'PENDING', outputMp4Path: null, automationSourceKey: null })],
    ['edit', clip({ compliancePassed: false })],
    ['edit', clip({ approvalStatus: 'DRAFT' })],
    ['retry-clip', clip({ executionStatus: 'CANCELLED', approvalStatus: 'REJECTED', outputMp4Path: null })],
    ['bring-back', clip({ ...APPROVED, archivedAt: '2026-01-01T00:00:00Z' })],
    [null, clip({ ...APPROVED, publishPosts: [post('p', 'PUBLISHED_LIVE')] })],
    // The video was deleted to save space: there is nothing to approve.
    [null, clip({ outputMp4Path: null })],
  ] as const)('is %s', (action, value) => expect(mainAction(value, at())).toBe(action));

  it('is the next clip after a decision, and the library after the last one', () => {
    for (const value of [clip({ approvalStatus: 'REJECTED' }), clip({ approvalStatus: 'DRAFT' }), clip({ ...APPROVED, publishPosts: [post('p', 'PUBLISHING')] })]) {
      expect(mainAction(value, at({ decided: true, hasNext: true }))).toBe('next');
    }
    expect(mainAction(clip({ approvalStatus: 'REJECTED' }), at({ decided: true }))).toBe('all-clips');
  });

  it('offers nobody what their role cannot do', () => {
    const operator = at({ canEdit: false });
    const editor = at({ canReview: false, canSchedule: false });
    expect(mainAction(clip(RULE), operator)).toBe('approve');
    expect(mainAction(clip({ ...APPROVED, publishPosts: [post('p', 'FAILED')] }), operator)).toBeNull();
    expect(mainAction(clip({ ...APPROVED, publishPosts: [post('p', 'AWAITING_APPROVAL')] }), operator)).toBeNull();
    expect(mainAction(clip(RULE), editor)).toBeNull();
    expect(mainAction(clip({ approvalStatus: 'DRAFT' }), editor)).toBe('edit');
    expect(mainAction(clip(), at({ canSchedule: false }))).toBe('approve-only');
  });
});

describe('what the page reads from the clip', () => {
  it('counts waiting posts and posting rules as where an approval goes', () => {
    expect(approvalReach(clip({ ...RULE, publishPosts: [post('p', 'AWAITING_APPROVAL'), post('q', 'CANCELLED')] }))).toBe(2);
  });
  it('treats a post the platform holds as scheduled, and an old failure as no reason to stop a review', () => {
    expect(flowState(toVideoClip(clip({ ...APPROVED, publishPosts: [post('p', 'SUBMITTED', { heldBy: 'YouTube', scheduledFor: '2999-01-01T00:00:00Z' })] })))).toBe('scheduled');
    expect(flowState(toVideoClip(clip({ publishPosts: [post('p', 'FAILED')] })))).toBe('review');
    expect(flowState(toVideoClip(clip({ ...APPROVED, executionStatus: 'QUEUED', publishPosts: [post('p', 'BLOCKED')] })))).toBe('waiting');
    expect(flowState(toVideoClip(clip({ approvedAt: '2026-01-01T00:00:00Z' })))).toBe('checking');
  });
  it('says where it stands in plain words', () => {
    const words = (value: DetailClip) => pageWords(value, { ...at(), postAt: null });
    expect(pageHeading(clip({ approvalStatus: 'REJECTED' }), 'S3_LIVE')).toBe('Rejected');
    expect(words(clip())).toContain('choose where it goes');
    expect(words(clip(RULE))).toBe('Watch it, then send it out.');
    expect(words(clip(APPROVED))).toContain('nowhere to post');
    expect(words(clip({ ...APPROVED, publishPosts: [post('p', 'PUBLISHING')] }))).toBeUndefined();
    expect(words(clip({ ...APPROVED, publishPosts: [post('p', 'AWAITING_APPROVAL', { platform: 'TIKTOK' })] }))).toContain('TikTok inbox');
    expect(words(clip({ executionStatus: 'FAILED', errorMessage: 'TypeError: x is undefined' }))).toBe('This clip could not be made.');
  });
});

describe('a change shown before the server answers', () => {
  const now = Date.parse('2026-01-01T00:00:00Z');
  it('sends an approved clip out, its posting rules included, and keeps an own time', () => {
    const before = clip({ ...RULE, publishPosts: [post('p', 'AWAITING_APPROVAL'), post('q', 'AWAITING_APPROVAL', { scheduledFor: '2026-01-02T00:00:00Z' })] });
    const after = withChange(before, { kind: 'approve', scheduledFor: null }, now);
    expect(after.publishPosts.map((p) => p.status)).toEqual(['PUBLISHING', 'SCHEDULED', 'PUBLISHING']);
    expect(flowState(toVideoClip(after))).toBe('posting');
    expect(withChange(after, { kind: 'approve', scheduledFor: null }, now)).toEqual(after);
    expect(before.approvalStatus).toBe('AWAITING_APPROVAL');
  });
  it('gives every account the chosen time', () => {
    const after = withChange(clip(RULE), { kind: 'approve', scheduledFor: '2026-01-03T00:00:00Z' }, now);
    expect(after.publishPosts[0]).toMatchObject({ status: 'SCHEDULED', scheduledFor: '2026-01-03T00:00:00Z' });
  });
  it('tries only the posts asked for, and puts a failed clip back in line', () => {
    const failed = clip({ ...APPROVED, publishPosts: [post('p', 'FAILED'), post('q', 'PUBLISHED_LIVE')] });
    expect(withChange(failed, { kind: 'send', postIds: ['p', 'q'] }).publishPosts.map((p) => p.status)).toEqual(['PUBLISHING', 'PUBLISHED_LIVE']);
    expect(postsToSend(failed)).toEqual([]);
    expect(flowState(toVideoClip(withChange(clip({ executionStatus: 'FAILED' }), { kind: 'retry-clip' })))).toBe('waiting');
  });
});
