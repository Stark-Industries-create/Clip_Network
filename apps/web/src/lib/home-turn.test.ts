import { describe, expect, it } from 'vitest';
import { goingOut, turnRows, untouched, type OpenPost } from './home-turn';

const base = {
  waiting: 0, recordings: [], failedPosts: 0, signedOut: 0, failingChannels: [],
  canReview: true, canMake: true, canSchedule: true, canManage: true,
};
const recording = (id: string, momentsCount: number, clips: unknown[] = []) => ({ id, title: `Stream ${id}`, momentsCount, clips, detectionSource: 'CHANNEL_FEED_SCAN' });

describe('turnRows', () => {
  it('is empty when nothing needs the person', () => expect(turnRows(base)).toEqual([]));

  it('puts clips to review first, then moments, then problems', () => {
    const rows = turnRows({ ...base, waiting: 5, recordings: [recording('a', 12), recording('b', 4)], failedPosts: 1, signedOut: 2, failingChannels: [{ id: 'c', displayName: 'Kai' }] });
    expect(rows.map((row) => row.key)).toEqual(['review', 'pick', 'posts', 'accounts', 'channels']);
    expect(rows[0]).toMatchObject({ text: '5 clips are ready for your OK', cta: 'Review 5 clips' });
    expect(rows[1]).toMatchObject({ text: '12 moments ready to pick', detail: 'Stream a', href: '/clips/new/video/a', more: { label: '1 more recording to pick from' } });
    expect(rows[2]).toMatchObject({ text: '1 post did not go out', cta: 'Fix post', problem: true });
    expect(rows[4]).toMatchObject({ href: '/creators/c', detail: 'Kai' });
  });

  it('does not nag about a recording someone already picked from', () => {
    expect(untouched([recording('a', 11, [{}]), recording('b', 0)])).toEqual([]);
    expect(turnRows({ ...base, recordings: [recording('a', 11, [{}])] })).toEqual([]);
  });

  it('leaves out what the person has no right to do', () => {
    expect(turnRows({ ...base, waiting: 2, recordings: [recording('a', 3)], failedPosts: 1, signedOut: 1, failingChannels: [{ id: 'c', displayName: 'Kai' }],
      canReview: false, canMake: false, canSchedule: false, canManage: false })).toEqual([]);
  });
});

describe('goingOut', () => {
  const post = (id: string, clipId: string, status: string, scheduledFor: string | null): OpenPost => ({
    id, platform: 'TIKTOK', status, scheduledFor, errorMessage: null, accountHandle: '@a',
    clip: { id: clipId, title: clipId, durationSec: 30, executionStatus: 'COMPLETED', thumbnailUrl: null },
  });
  it('gathers posts per clip, soonest first, without failed ones', () => {
    const rows = goingOut([post('1', 'late', 'SCHEDULED', '2027-01-03T10:00:00Z'), post('2', 'soon', 'SCHEDULED', '2027-01-02T10:00:00Z'),
      post('3', 'late', 'SCHEDULED', '2027-01-01T10:00:00Z'), post('4', 'gone', 'FAILED', null)]);
    expect(rows.map((row) => [row.clip.id, row.posts.map((p) => p.id)])).toEqual([['late', ['1', '3']], ['soon', ['2']]]);
  });
  it('leaves out posts of a clip that could not be made', () => {
    const stuck = post('1', 'broken', 'SCHEDULED', '2027-01-01T10:00:00Z');
    expect(goingOut([{ ...stuck, clip: { ...stuck.clip, executionStatus: 'FAILED' } }])).toEqual([]);
    expect(goingOut([{ ...stuck, clip: { ...stuck.clip, executionStatus: 'QUEUED' } }])).toHaveLength(1);
  });
});
