import { describe, expect, it } from 'vitest';
import { dateBucket, groupClips, groupingFromParam, scoreBucket } from './clip-groups';

const NOW = new Date(2026, 11, 11, 15, 0, 0);
const at = (daysAgo: number, hour = 12) => new Date(2026, 11, 11 - daysAgo, hour).toISOString();

describe('clip groups', () => {
  it('reads the grouping from the address, defaulting to score', () => {
    expect(groupingFromParam(null)).toBe('score');
    expect(groupingFromParam('date')).toBe('date');
    expect(groupingFromParam('source')).toBe('source');
    expect(groupingFromParam('bogus')).toBe('score');
  });

  it('names recent days, then months', () => {
    expect(dateBucket(at(0, 1), NOW).label).toBe('Today');
    expect(dateBucket(at(1), NOW).label).toBe('Yesterday');
    expect(dateBucket(at(30), NOW).key).toBe('d30');
    expect(dateBucket(at(90), NOW).key).toBe('m2026-8');
    expect(dateBucket(undefined, NOW).label).toBe('Date unknown');
  });

  it('bands scores and keeps hand-made clips apart', () => {
    expect(scoreBucket(91).key).toBe('top');
    expect(scoreBucket(60).key).toBe('good');
    expect(scoreBucket(12).key).toBe('low');
    expect(scoreBucket(null).key).toBe('none');
  });

  it('orders date groups newest first and clips newest first inside', () => {
    const groups = groupClips([
      { id: 'old', createdAt: at(90) },
      { id: 'a', createdAt: at(0, 9) },
      { id: 'b', createdAt: at(0, 14) },
      { id: 'y', createdAt: at(1) },
    ], 'date', NOW);
    expect(groups.map((g) => g.label)).toEqual(['Today', 'Yesterday', expect.any(String)]);
    expect(groups[0].clips.map((c) => c.id)).toEqual(['b', 'a']);
  });

  it('puts the strongest clip first inside a date group', () => {
    const groups = groupClips([
      { id: 'new-weak', createdAt: at(0, 14), highlight: { totalScore: 40 } },
      { id: 'old-strong', createdAt: at(0, 9), highlight: { totalScore: 92 } },
      { id: 'hand', createdAt: at(0, 15) },
    ], 'date', NOW);
    expect(groups[0].clips.map((c) => c.id)).toEqual(['old-strong', 'new-weak', 'hand']);
  });

  it('orders score groups best first, clips by score inside', () => {
    const groups = groupClips([
      { id: 'hand' },
      { id: 'low', highlight: { totalScore: 30 } },
      { id: 'top1', highlight: { totalScore: 85 } },
      { id: 'top2', highlight: { totalScore: 97 } },
    ], 'score', NOW);
    expect(groups.map((g) => g.key)).toEqual(['top', 'low', 'none']);
    expect(groups.map((g) => g.label)).toEqual(['Score 80 and up', 'Score under 60', 'Made by hand']);
    expect(groups[0].clips.map((c) => c.id)).toEqual(['top2', 'top1']);
  });

  it('labels each score band in plain words, keys and order unchanged', () => {
    expect(scoreBucket(97)).toEqual({ key: 'top', label: 'Score 80 and up', order: 3 });
    expect(scoreBucket(80)).toEqual({ key: 'top', label: 'Score 80 and up', order: 3 });
    expect(scoreBucket(79)).toEqual({ key: 'good', label: 'Score 60 to 79', order: 2 });
    expect(scoreBucket(60)).toEqual({ key: 'good', label: 'Score 60 to 79', order: 2 });
    expect(scoreBucket(59)).toEqual({ key: 'low', label: 'Score under 60', order: 1 });
    expect(scoreBucket(null)).toEqual({ key: 'none', label: 'Made by hand', order: -1 });
    expect(scoreBucket(undefined)).toEqual({ key: 'none', label: 'Made by hand', order: -1 });
  });

  it('groups by source video, newest recording first, uploads last', () => {
    const v1 = { id: 'v1', title: 'Stream one', thumbnailUrl: null };
    const v2 = { id: 'v2', title: 'Stream two', thumbnailUrl: 'x.jpg' };
    const groups = groupClips([
      { id: 'u', createdAt: at(0) },
      { id: 'c1', createdAt: at(5), sourceVideo: v1 },
      { id: 'c2', createdAt: at(2), sourceVideo: v2, creator: { displayName: 'speed' } },
      { id: 'c3', createdAt: at(1), sourceVideo: v1 },
    ], 'source', NOW);
    expect(groups.map((g) => g.key)).toEqual(['v1', 'v2', 'no-source']);
    expect(groups[0].clips.map((c) => c.id)).toEqual(['c3', 'c1']);
    expect(groups[1]).toMatchObject({ detail: 'speed', thumbnailUrl: 'x.jpg', sourceId: 'v2' });
  });

  it('keeps the given order with no groups', () => {
    expect(groupClips([{ id: '2' }, { id: '1' }], 'none', NOW)[0].clips.map((c) => c.id)).toEqual(['2', '1']);
    expect(groupClips([], 'none', NOW)).toEqual([]);
  });
});

describe('group by creator', () => {
  it('makes one section per creator, newest first', () => {
    const clips = [
      { id: '1', creatorId: 'a', creator: { displayName: 'Ann' }, createdAt: '2026-12-01T00:00:00Z' },
      { id: '2', creatorId: 'b', creator: { displayName: 'Ben' }, createdAt: '2026-12-10T00:00:00Z' },
      { id: '3', creatorId: 'a', creator: { displayName: 'Ann' }, createdAt: '2026-12-02T00:00:00Z' },
      { id: '4' },
    ];
    const groups = groupClips(clips, 'creator');
    expect(groups.map((g) => g.label)).toEqual(['Ben', 'Ann', 'Other clips']);
    expect(groups[1]!.clips.map((c) => c.id).sort()).toEqual(['1', '3']);
    expect(groupingFromParam('creator')).toBe('creator');
  });
});
