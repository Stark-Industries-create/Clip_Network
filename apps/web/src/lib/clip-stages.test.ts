import { describe, expect, it } from 'vitest';
import {
  CLIPS_V2_DEFAULT, STATUS_PARAMS, awaitingApproval, clipStage, fixReason, inFilter, postState, primaryAction,
  showClassicClipsLayout, stageCounts, stageWord, statusFromParam, type StageClip, type StatusParam,
} from './clip-stages';

type Post = NonNullable<StageClip['publishPosts']>[number];
let nextId = 0;
const post = (status: string, extra: Partial<Post> = {}): Post => ({ id: `p${nextId++}`, platform: 'YOUTUBE_SHORTS', status, ...extra });
const clip = (overrides: Partial<StageClip> = {}): StageClip => ({
  executionStatus: 'COMPLETED', approvalStatus: 'APPROVED', archivedAt: null, compliancePassed: true, publishPosts: [], ...overrides,
});
const approvedWith = (...posts: Post[]) => clip({ publishPosts: posts });

describe('postState', () => {
  it('reads every post status on its own', () => {
    const one = (status: string) => postState([post(status)]);
    expect(one('SUBMITTED')).toMatchObject({ posted: true, scheduled: false, failed: false, testOnly: false });
    expect(one('PUBLISHED_LIVE')).toMatchObject({ posted: true, testOnly: false });
    expect(one('PUBLISHED_SANDBOX')).toMatchObject({ posted: true, testOnly: true });
    expect(one('PUBLISHED')).toMatchObject({ posted: true, testOnly: false });
    expect(one('SCHEDULED')).toMatchObject({ posted: false, scheduled: true, failed: false });
    expect(one('PUBLISHING')).toMatchObject({ posted: false, scheduled: true });
    expect(one('FAILED')).toMatchObject({ posted: false, scheduled: false, failed: true });
    expect(one('BLOCKED')).toMatchObject({ failed: true });
    for (const ignored of ['AWAITING_APPROVAL', 'CANCELLED']) {
      expect(one(ignored), ignored).toEqual({
        posted: false, scheduled: false, failed: false, testOnly: false, platforms: [], nextScheduledFor: null, failedMessage: null,
      });
    }
    expect(postState(undefined).platforms).toEqual([]);
  });

  it('is a test post only when every post out was a sandbox one', () => {
    expect(postState([post('PUBLISHED_SANDBOX'), post('PUBLISHED_LIVE')]).testOnly).toBe(false);
    expect(postState([post('PUBLISHED_SANDBOX'), post('PUBLISHED_SANDBOX', { platform: 'TIKTOK' })]).testOnly).toBe(true);
  });

  it('lists each platform once, posted ones first and never faded', () => {
    const state = postState([
      post('SCHEDULED', { platform: 'TIKTOK' }),
      post('PUBLISHED_LIVE', { platform: 'YOUTUBE_SHORTS' }),
      post('SCHEDULED', { platform: 'YOUTUBE_SHORTS' }),
      post('PUBLISHED_LIVE', { platform: 'YOUTUBE_SHORTS' }),
      post('CANCELLED', { platform: 'X' }),
      post('FAILED', { platform: 'INSTAGRAM' }),
    ]);
    expect(state.platforms).toEqual([{ platform: 'YOUTUBE_SHORTS', scheduled: false }, { platform: 'TIKTOK', scheduled: true }]);
  });

  it('gives the soonest scheduled time and the first failure reason', () => {
    const state = postState([
      post('SCHEDULED', { scheduledFor: '2027-01-05T18:00:00.000Z' }),
      post('SCHEDULED', { scheduledFor: '2027-01-03T09:00:00.000Z' }),
      post('SCHEDULED', { scheduledFor: null }),
      post('FAILED', { errorMessage: 'Token expired' }),
      post('BLOCKED', { errorMessage: 'Second reason' }),
    ]);
    expect(state.nextScheduledFor).toBe('2027-01-03T09:00:00.000Z');
    expect(state.failedMessage).toBe('Token expired');
    expect(postState([post('SCHEDULED')]).nextScheduledFor).toBeNull();
  });
});

describe('clipStage', () => {
  it('maps a single post on an approved clip', () => {
    expect(clipStage(approvedWith(post('SUBMITTED')))).toBe('posted');
    expect(clipStage(approvedWith(post('PUBLISHED_LIVE')))).toBe('posted');
    expect(clipStage(approvedWith(post('PUBLISHED_SANDBOX')))).toBe('posted');
    expect(clipStage(approvedWith(post('SCHEDULED')))).toBe('scheduled');
    expect(clipStage(approvedWith(post('PUBLISHING')))).toBe('scheduled');
    expect(clipStage(approvedWith(post('FAILED')))).toBe('fix');
    expect(clipStage(approvedWith(post('BLOCKED')))).toBe('fix');
    expect(clipStage(approvedWith())).toBe('ready');
  });

  it('does not count posts a reviewer or support stopped as failures', () => {
    const rejected = post('BLOCKED', { errorMessage: 'Clip rejected by human reviewer.' });
    const cancelled = post('BLOCKED', { errorMessage: 'Cancelled by support.' });
    expect(postState([rejected, cancelled])).toMatchObject({ failed: false, failedMessage: null });
    const rejectedClip = clip({ approvalStatus: 'REJECTED', publishPosts: [rejected] });
    expect(fixReason(rejectedClip)).toBeNull();
    expect(clipStage(rejectedClip)).toBe('rejected');
    expect(inFilter(rejectedClip, 'fix')).toBe(false);
    expect(stageCounts([rejectedClip])).toMatchObject({ fix: 0, rejected: 1 });
    // A rejected clip is never posted, so even a real failure on it stays under Rejected.
    expect(clipStage(clip({ approvalStatus: 'REJECTED', publishPosts: [post('FAILED')] }))).toBe('rejected');
  });

  it('settles mixed posts', () => {
    expect(clipStage(approvedWith(post('PUBLISHED_LIVE'), post('FAILED')))).toBe('fix');
    expect(clipStage(approvedWith(post('PUBLISHED_LIVE'), post('SCHEDULED')))).toBe('scheduled');
    expect(clipStage(approvedWith(post('CANCELLED')))).toBe('ready');
    expect(clipStage(approvedWith(post('CANCELLED'), post('CANCELLED')))).toBe('ready');
    // Posts made while the clip waited for approval do not hide it from Ready to post once it is approved.
    expect(clipStage(approvedWith(post('AWAITING_APPROVAL')))).toBe('ready');
  });

  it('puts archived above everything', () => {
    expect(clipStage(clip({ archivedAt: '2026-12-01T00:00:00Z', executionStatus: 'FAILED' }))).toBe('archived');
    expect(clipStage(clip({ archivedAt: '2026-12-01T00:00:00Z', approvalStatus: 'AWAITING_APPROVAL' }))).toBe('archived');
    expect(clipStage({ ...approvedWith(post('FAILED')), archivedAt: '2026-12-01T00:00:00Z' })).toBe('archived');
  });

  it('shows clips being made as making, and unfinished renders as a fix', () => {
    for (const status of ['PENDING', 'QUEUED', 'RUNNING']) {
      expect(clipStage(clip({ executionStatus: status, approvalStatus: 'AWAITING_APPROVAL' })), status).toBe('making');
    }
    for (const status of ['FAILED', 'TIMED_OUT', 'CANCELLED']) {
      expect(clipStage(clip({ executionStatus: status })), status).toBe('fix');
      expect(fixReason(clip({ executionStatus: status }))).toBe('did-not-finish');
    }
  });

  it('keeps the plain review states', () => {
    expect(clipStage(clip({ approvalStatus: 'AWAITING_APPROVAL' }))).toBe('review');
    expect(clipStage(clip({ approvalStatus: 'NEEDS_REVIEW' }))).toBe('review');
    expect(clipStage(clip({ approvalStatus: 'DRAFT' }))).toBe('draft');
    expect(clipStage(clip({ approvalStatus: 'REJECTED' }))).toBe('rejected');
    expect(clipStage(clip({ approvalStatus: 'DISQUALIFIED' }))).toBe('disqualified');
  });

  it('puts an awaiting clip that failed the brand check in both To review and Needs a fix', () => {
    const failedCheck = clip({ approvalStatus: 'AWAITING_APPROVAL', compliancePassed: false });
    expect(clipStage(failedCheck)).toBe('fix');
    expect(fixReason(failedCheck)).toBe('brand-check');
    expect(inFilter(failedCheck, 'review')).toBe(true);
    expect(inFilter(failedCheck, 'fix')).toBe(true);
    // A brand check that has not run yet (null) is not a failure.
    expect(clipStage(clip({ approvalStatus: 'AWAITING_APPROVAL', compliancePassed: null as unknown as boolean }))).toBe('review');
  });
});

describe('marks and first actions', () => {
  it('words each stage', () => {
    expect(stageWord(clip({ approvalStatus: 'AWAITING_APPROVAL' }))).toBe('To review');
    expect(stageWord(approvedWith())).toBe('Ready to post');
    expect(stageWord(approvedWith(post('SCHEDULED')))).toBe('Scheduled');
    expect(stageWord(approvedWith(post('PUBLISHED_LIVE')))).toBe('Posted');
    expect(stageWord(approvedWith(post('PUBLISHED_SANDBOX')))).toBe('Test post');
    expect(stageWord(approvedWith(post('FAILED')))).toBe('Post failed');
    expect(stageWord(clip({ approvalStatus: 'AWAITING_APPROVAL', compliancePassed: false }))).toBe('Failed brand check');
    expect(stageWord(clip({ executionStatus: 'TIMED_OUT' }))).toBe('Did not finish');
    expect(stageWord(clip({ executionStatus: 'RUNNING' }))).toBe('Making');
    expect(stageWord(clip({ archivedAt: '2026-12-01T00:00:00Z' }))).toBe('Archived');
    for (const status of ['DRAFT', 'REJECTED', 'DISQUALIFIED']) expect(stageWord(clip({ approvalStatus: status })), status).toBe('');
  });

  it('picks the first action from the stage', () => {
    expect(primaryAction(clip({ approvalStatus: 'AWAITING_APPROVAL' }))).toBe('review');
    expect(primaryAction(clip({ approvalStatus: 'AWAITING_APPROVAL', compliancePassed: false }))).toBe('fix-clip');
    expect(primaryAction(approvedWith(post('FAILED')))).toBe('fix-post');
    expect(primaryAction(clip({ executionStatus: 'FAILED' }))).toBe('open');
    expect(primaryAction(approvedWith())).toBe('post');
    expect(primaryAction(approvedWith(post('PUBLISHED_LIVE')))).toBe('post');
  });
});

describe('filters and counts', () => {
  const clips: StageClip[] = [
    clip({ approvalStatus: 'AWAITING_APPROVAL' }),
    clip({ approvalStatus: 'NEEDS_REVIEW' }),
    clip({ approvalStatus: 'AWAITING_APPROVAL', compliancePassed: false }),
    clip({ approvalStatus: 'AWAITING_APPROVAL', executionStatus: 'RUNNING' }),
    approvedWith(),
    approvedWith(post('AWAITING_APPROVAL')),
    approvedWith(post('SCHEDULED')),
    approvedWith(post('PUBLISHED_LIVE')),
    approvedWith(post('PUBLISHED_SANDBOX')),
    approvedWith(post('FAILED')),
    clip({ executionStatus: 'TIMED_OUT', approvalStatus: 'DRAFT' }),
    clip({ approvalStatus: 'DRAFT' }),
    clip({ approvalStatus: 'REJECTED' }),
    clip({ approvalStatus: 'DISQUALIFIED' }),
    clip({ approvalStatus: 'AWAITING_APPROVAL', archivedAt: '2026-12-01T00:00:00Z' }),
    { ...approvedWith(), archivedAt: '2026-12-01T00:00:00Z' },
  ];

  it('counts every filter in one pass, matching inFilter', () => {
    const counts = stageCounts(clips);
    expect(counts).toEqual({
      all: 14, review: 3, fix: 3, ready: 2, scheduled: 1, posted: 2, draft: 2, approved: 6, rejected: 1, disqualified: 1, archived: 2,
    });
    for (const { value } of STATUS_PARAMS) {
      expect(clips.filter((c) => inFilter(c, value)).length, value).toBe(counts[value]);
    }
  });

  it('keeps To review equal to the review queue', () => {
    expect(stageCounts(clips).review).toBe(clips.filter(awaitingApproval).length);
  });

  it('shows archived clips only under Archived', () => {
    const archived = clips[14]!;
    for (const { value } of STATUS_PARAMS) expect(inFilter(archived, value), value).toBe(value === 'archived');
  });

  it('reads ?status, with unknown values showing everything', () => {
    for (const { value } of STATUS_PARAMS) expect(statusFromParam(value)).toBe(value);
    for (const bogus of [null, undefined, '', 'bogus', 'READY', 'AWAITING_APPROVAL', 'constructor']) {
      expect(statusFromParam(bogus), String(bogus)).toBe<StatusParam>('all');
    }
  });

  it('labels the filters in plain sentence case', () => {
    expect(STATUS_PARAMS.filter((s) => !s.more).map((s) => s.label))
      .toEqual(['All', 'To review', 'Needs a fix', 'Ready to post', 'Scheduled', 'Posted', 'Draft']);
    expect(STATUS_PARAMS.filter((s) => s.more).map((s) => s.label)).toEqual(['Approved (all)', 'Rejected', 'Disqualified', 'Archived']);
  });
});

describe('layout switch', () => {
  it('shows the new library by default and the classic page on request or when switched off', () => {
    expect(CLIPS_V2_DEFAULT).toBe(true);
    expect(showClassicClipsLayout(null)).toBe(false);
    expect(showClassicClipsLayout('grid')).toBe(false);
    expect(showClassicClipsLayout('classic')).toBe(true);
    expect(showClassicClipsLayout(null, false)).toBe(true);
  });
});
