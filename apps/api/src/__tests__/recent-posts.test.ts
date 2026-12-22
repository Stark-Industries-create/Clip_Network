import { describe, expect, it } from 'vitest';
import { againstUsual, type StagedPost } from '../engines/distribution/recent-posts.js';

const post = (day: number, stages: Record<number, number>, accountId = 'a'): StagedPost => ({
  postId: `${accountId}${day}`, accountId, publishedAt: day * 86_400_000, stages: new Map(Object.entries(stages).map(([k, v]) => [Number(k), v])),
});

describe('a new post against the usual', () => {
  const earlier = [post(1, { 1: 100, 3: 900 }), post(2, { 1: 200, 3: 1000 }), post(3, { 1: 300, 3: 5000 })];

  it('compares at the same age, with the median so one hit does not move the usual', () => {
    expect(againstUsual(post(9, { 1: 400 }), earlier)).toEqual({ hours: 24, views: 400, usualViews: 200, changePct: 100, comparedWith: 3 });
    expect(againstUsual(post(9, { 1: 400, 3: 500 }), earlier)).toMatchObject({ hours: 168, usualViews: 1000, changePct: -50 });
  });

  it('falls back to an age that enough earlier posts reached', () => {
    expect(againstUsual(post(9, { 1: 200, 2: 800 }), earlier)).toMatchObject({ hours: 24, changePct: 0 });
  });

  it('says nothing with too few posts, another account, later posts or a usual of zero', () => {
    expect(againstUsual(post(9, { 1: 400 }), earlier.slice(1))).toBeNull();
    expect(againstUsual(post(9, { 1: 400 }, 'b'), earlier)).toBeNull();
    expect(againstUsual(post(0, { 1: 400 }), earlier)).toBeNull();
    expect(againstUsual(post(9, { 1: 5 }), [1, 2, 3].map((day) => post(day, { 1: 0 })))).toBeNull();
    expect(againstUsual(post(9, {}), earlier)).toBeNull();
  });
});
