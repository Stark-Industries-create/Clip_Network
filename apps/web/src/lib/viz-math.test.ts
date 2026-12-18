import { describe, expect, it } from 'vitest';
import { dailyCounts, funnelShares, percent, share, sparkPath, splitWidths } from './viz-math';

describe('share and percent', () => {
  it('clamps to 0..1 and handles an empty max', () => {
    expect(share(5, 10)).toBe(0.5);
    expect(share(15, 10)).toBe(1);
    expect(share(-1, 10)).toBe(0);
    expect(share(3, 0)).toBe(0);
    expect(percent(1, 3)).toBe(33);
  });
});

describe('splitWidths', () => {
  it('sums to 100 and keeps a small real part visible', () => {
    const widths = splitWidths([1, 999]);
    expect(widths[0]).toBeGreaterThanOrEqual(2);
    expect(widths.reduce((a, b) => a + b, 0)).toBeCloseTo(100, 5);
  });
  it('gives zero parts no width and all zeros nothing', () => {
    expect(splitWidths([0, 4, 4])).toEqual([0, 50, 50]);
    expect(splitWidths([0, 0])).toEqual([0, 0]);
  });
});

describe('sparkPath', () => {
  it('draws a level line for a flat series and nothing for none', () => {
    expect(sparkPath([], 100, 20)).toBe('');
    expect(sparkPath([3, 3], 100, 20)).toBe('M2.0 10.0 L98.0 10.0');
  });
  it('puts the highest point at the top', () => {
    expect(sparkPath([0, 10], 100, 20)).toBe('M2.0 18.0 L98.0 2.0');
  });
});

describe('dailyCounts', () => {
  it('buckets times into days, oldest first, skipping ones outside the window', () => {
    const now = new Date(2026, 11, 18, 12);
    const today = new Date(2026, 11, 18, 9).toISOString();
    const yesterday = new Date(2026, 11, 17, 20).toISOString();
    const old = new Date(2026, 10, 1).toISOString();
    expect(dailyCounts([today, today, yesterday, old, 'nonsense'], 3, now)).toEqual([0, 1, 2]);
  });
});

describe('funnelShares', () => {
  it('measures every step against the first', () => {
    expect(funnelShares([10, 5, 0])).toEqual([1, 0.5, 0]);
    expect(funnelShares([0, 3])).toEqual([0, 0]);
  });
});
