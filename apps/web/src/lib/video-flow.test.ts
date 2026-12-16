import { describe, expect, it } from 'vitest';
import { beingMade, doneOf, flowState, flowSteps, heldPost, inQueue, nextMoment, openPosts, postWhen, queueOf, type Moment, type VideoClip, type VideoPost } from './video-flow';

const post = (status: string, scheduledFor: string | null = null): VideoPost =>
  ({ id: `${status}-${scheduledFor}`, platform: 'TIKTOK', status, errorMessage: null, scheduledFor, accountHandle: '@a' });
const clip = (id: string, over: Partial<VideoClip> = {}): VideoClip => ({
  id, title: id, startSec: 0, endSec: 30, durationSec: 30, qualityIssue: null, outputFormat: null, thumbnailUrl: null, hasVideo: true,
  createdAt: '2026-01-01T00:00:00Z', finalCheck: false, executionStatus: 'COMPLETED', approvalStatus: 'AWAITING_APPROVAL', archivedAt: null,
  compliancePassed: true, publishPosts: [], ...over,
});
const APPROVED = { approvalStatus: 'APPROVED' };

describe('a clip on its way from picked to posted', () => {
  it.each([
    ['waiting', clip('a', { executionStatus: 'QUEUED', ...APPROVED, publishPosts: [post('SCHEDULED')] })],
    ['making', clip('a', { executionStatus: 'RUNNING' })],
    ['checking', clip('a', { finalCheck: true, publishPosts: [post('SCHEDULED')] })],
    ['review', clip('a', { publishPosts: [post('AWAITING_APPROVAL')] })],
    ['ready', clip('a', APPROVED)],
    ['scheduled', clip('a', { ...APPROVED, publishPosts: [post('SCHEDULED')] })],
    ['posting', clip('a', { ...APPROVED, publishPosts: [post('PUBLISHING'), post('SCHEDULED')] })],
    ['posted', clip('a', { ...APPROVED, publishPosts: [post('PUBLISHED_LIVE')] })],
    ['fix', clip('a', { executionStatus: 'FAILED' })],
    ['closed', clip('a', { approvalStatus: 'REJECTED' })],
    ['posted', clip('a', { ...APPROVED, archivedAt: '2026-01-02T00:00:00Z', publishPosts: [post('PUBLISHED_LIVE')] })],
    // Stopped on purpose, so nothing to fix.
    ['closed', clip('a', { executionStatus: 'CANCELLED', approvalStatus: 'REJECTED' })],
  ])('is %s', (state, value) => expect(flowState(value)).toBe(state));

  it('queues only what goes on by itself, next thing first', () => {
    const clips = [
      clip('late', { ...APPROVED, publishPosts: [post('SCHEDULED', '2026-02-03T00:00:00Z')] }),
      clip('soon', { ...APPROVED, publishPosts: [post('SCHEDULED', '2026-02-01T00:00:00Z')] }),
      clip('second', { executionStatus: 'QUEUED', createdAt: '2026-01-03T00:00:00Z' }),
      clip('first', { executionStatus: 'QUEUED', createdAt: '2026-01-02T00:00:00Z' }),
      clip('making', { executionStatus: 'RUNNING' }),
      // Left in review with a scheduled post: it waits for a person, so it is not in the queue.
      clip('review', { publishPosts: [post('SCHEDULED')] }),
      clip('posted', { ...APPROVED, publishPosts: [post('PUBLISHED_LIVE')] }),
    ];
    expect(queueOf(clips).map((c) => c.id)).toEqual(['making', 'first', 'second', 'soon', 'late']);
    expect(doneOf(clips).map((c) => c.id)).toEqual(['review', 'posted']);
    expect(clips.filter(beingMade).map((c) => c.id)).toEqual(['second', 'first', 'making']);
  });

  it('keeps a half-failed clip in both lists: one post to fix, one still to cancel', () => {
    const half = clip('half', { ...APPROVED, publishPosts: [post('FAILED'), post('SCHEDULED')] });
    expect(inQueue(half)).toBe(true);
    expect(doneOf([half])).toEqual([half]);
  });

  it('shows real steps only, with the posting step when it posts', () => {
    const steps = (value: VideoClip) => flowSteps(value).map((step) => `${step.label}:${step.state}`).join(' ');
    expect(steps(clip('a', { executionStatus: 'QUEUED' }))).toBe('Picked:done Making:now Ready:next');
    expect(steps(clip('a', { executionStatus: 'RUNNING', ...APPROVED, publishPosts: [post('SCHEDULED')] }))).toBe('Picked:done Making:now Ready:next Posted:next');
    expect(steps(clip('a', { finalCheck: true, publishPosts: [post('SCHEDULED')] }))).toBe('Picked:done Making:done Ready:now Posted:next');
    expect(steps(clip('a'))).toBe('Picked:done Making:done Ready:done');
    expect(steps(clip('a', { ...APPROVED, publishPosts: [post('SCHEDULED')] }))).toBe('Picked:done Making:done Ready:done Posted:now');
    expect(steps(clip('a', { ...APPROVED, publishPosts: [post('PUBLISHED_LIVE')] }))).toBe('Picked:done Making:done Ready:done Posted:done');
  });
});

describe('picking', () => {
  const moments = ['a', 'b', 'c'].map((id) => ({ id }) as Moment);
  it('moves on to the next strongest moment, and back to the first after the last', () => {
    expect(nextMoment(moments, 'a')?.id).toBe('b');
    expect(nextMoment(moments, 'c')?.id).toBe('a');
    expect(nextMoment(moments, 'gone')?.id).toBe('a');
    expect(nextMoment([moments[0]!], 'a')).toBeNull();
  });
  it('keeps watching a clip whose other post is still going out after one failed', () => {
    const half = clip('a', { ...APPROVED, publishPosts: [post('FAILED'), post('PUBLISHING')] });
    expect(flowState(half)).toBe('fix');
    expect(inQueue(half)).toBe(true);
    expect(openPosts(half)).toEqual([]);
  });

  it('names the post of an approved clip that waits for a person, and why', () => {
    const inbox = { ...post('AWAITING_APPROVAL'), errorMessage: 'Finish it in the TikTok app.' };
    expect(heldPost(clip('a', { ...APPROVED, publishPosts: [inbox] }))).toBe(inbox);
    expect(heldPost(clip('a', { publishPosts: [inbox] }))).toBeNull();
    expect(heldPost(clip('a', { ...APPROVED, publishPosts: [post('AWAITING_APPROVAL')] }))).toBeNull();
  });

  it('says when a post goes out', () => {
    const now = Date.parse('2026-01-01T00:00:00Z');
    expect(postWhen({ scheduledFor: '2026-01-01T00:00:00Z' }, false, now)).toBe('As soon as it is ready');
    expect(postWhen({ scheduledFor: '2026-01-01T00:00:00Z' }, true, now)).toBe('Going out now');
    expect(postWhen({ scheduledFor: '2026-01-02T00:00:00Z' }, true, now)).toMatch(/\d/);
  });
});
