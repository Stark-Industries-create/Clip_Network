import { describe, expect, it } from 'vitest';
import { blockLabel, postingHeatmap } from './posting-heatmap';

describe('postingHeatmap', () => {
  it('averages views per post by weekday and three-hour block', () => {
    // 2026-12-14 is a Monday.
    const map = postingHeatmap([
      { publishedAt: '2026-12-14T13:10:00Z', views: 100 },
      { publishedAt: '2026-12-14T14:50:00Z', views: 300 },
      { publishedAt: '2026-12-20T22:00:00Z', views: 50 },
    ], 'UTC');
    expect(map.posts).toBe(3);
    expect(map.rows[0]![4]).toEqual({ posts: 2, avgViews: 200 });
    expect(map.rows[6]![7]).toEqual({ posts: 1, avgViews: 50 });
    expect(map.max).toBe(200);
  });

  it('uses the given time zone', () => {
    const map = postingHeatmap([{ publishedAt: '2026-12-14T23:30:00Z', views: 10 }], 'Asia/Kathmandu');
    // 05:15 on Tuesday in Kathmandu.
    expect(map.rows[1]![1]).toEqual({ posts: 1, avgViews: 10 });
  });

  it('labels blocks by their start hour', () => {
    expect(blockLabel(0)).toBe('12 AM');
    expect(blockLabel(15)).toBe('3 PM');
  });
});
