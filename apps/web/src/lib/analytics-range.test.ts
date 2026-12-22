import { describe, expect, it } from 'vitest';
import { usualText, chartBars, rangeDates, rangeOf } from './analytics-range';

const NOW = Date.parse('2026-12-22T15:00:00Z');

describe('analytics range', () => {
  it('counts today as the last day of a preset', () => {
    expect(rangeDates('7', NOW)).toEqual({ from: '2026-12-16', to: '2026-12-22' });
    expect(rangeDates('all', NOW)).toEqual({ from: '', to: '' });
  });
  it('knows a preset from its dates and leaves custom dates unnamed', () => {
    expect(rangeOf('2026-12-16', '2026-12-22', NOW)).toBe('7');
    expect(rangeOf('', '', NOW)).toBe('all');
    expect(rangeOf('2026-12-01', '2026-12-22', NOW)).toBeNull();
  });
});

describe('chart bars', () => {
  const days = [{ label: '2026-12-01', posts: 1, views: 10 }, { label: '2026-12-04', posts: 2, views: 5 }];
  it('shows days without posts at zero', () => {
    expect(chartBars(days, 'views', '', '').bars.map((bar) => bar.value)).toEqual([10, 0, 0, 5]);
    expect(chartBars(days, 'views', '2026-11-30', '2026-12-05').bars).toHaveLength(6);
  });
  it('adds long ranges up by week without losing anything', () => {
    const long = [{ label: '2026-01-01', posts: 1, views: 3 }, { label: '2026-01-03', posts: 1, views: 4 }, { label: '2026-12-22', posts: 1, views: 7 }];
    const { byWeek, bars } = chartBars(long, 'views', '', '');
    expect(byWeek).toBe(true);
    expect(bars[0]).toMatchObject({ value: 7, posts: 2 });
    expect(bars.reduce((sum, bar) => sum + bar.value, 0)).toBe(14);
  });
  it('reads a number an older server does not send as zero, and nothing at all as no bars', () => {
    expect(chartBars(days, 'shares', '', '').bars.every((bar) => bar.value === 0)).toBe(true);
    expect(chartBars([], 'views', '', '').bars).toEqual([]);
  });
});

describe('usualText', () => {
  const at = (views: number, hours = 24) => usualText({ hours, views, usualViews: 100, changePct: views - 100, comparedWith: 5 });
  it('says how a clip compares, and calls a small gap usual', () => {
    expect(at(240)).toBe('2.4x your usual first day');
    expect(at(200, 72)).toBe('2x your usual first 3 days');
    expect(at(135, 168)).toBe('35% above your usual first week');
    expect(at(60)).toBe('40% below your usual first day');
    expect(at(95)).toBe('About your usual first day');
  });
});
