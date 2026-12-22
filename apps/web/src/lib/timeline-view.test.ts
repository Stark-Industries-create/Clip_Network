import { describe, expect, it } from 'vitest';
import { clampTrim, rulerMarks, timelineView } from './timeline-view';

const limits = { earliestSec: -20, latestSec: 50, minSec: 3, maxSec: 40 };

describe('editor timeline view', () => {
  it('shows some recording on both sides, never more than there is', () => {
    expect(timelineView(30, limits)).toEqual({ fromSec: -4.5, toSec: 34.5 });
    expect(timelineView(30, { earliestSec: -1, latestSec: 30 })).toEqual({ fromSec: -1, toSec: 30 });
    expect(timelineView(30, null)).toEqual({ fromSec: 0, toSec: 30 });
  });

  it('keeps a trim inside the recording and the allowed lengths', () => {
    expect(clampTrim('start', -15, 30, limits)).toBe(-10);
    expect(clampTrim('start', 29, 30, limits)).toBe(27);
    expect(clampTrim('end', 60, 30, limits)).toBe(40);
    expect(clampTrim('end', 1, 30, limits)).toBe(3);
  });

  it('does not move the end of a clip that is already longer than allowed', () => {
    expect(clampTrim('end', 45, 45, limits)).toBe(45);
  });

  it('spaces ruler marks for the zoom', () => {
    expect(rulerMarks({ fromSec: 0, toSec: 30 }, 30, 1200)).toEqual([0, 2, 4, 6, 8, 10, 12, 14, 16, 18, 20, 22, 24, 26, 28, 30]);
    expect(rulerMarks({ fromSec: 0, toSec: 30 }, 30, 300)).toEqual([0, 10, 20, 30]);
  });
});
