import { describe, expect, it } from 'vitest';
import { length, movePart, parseClock } from './replay-length';

describe('length', () => {
  it('shows seconds under a minute instead of 0 min', () => {
    expect(length(19)).toBe('19 s');
    expect(length(0.2)).toBe('1 s');
  });
  it('shows minutes and hours above that', () => {
    expect(length(45 * 60)).toBe('45 min');
    expect(length(2 * 3600 + 5 * 60)).toBe('2 h 5 min');
    expect(length(3600)).toBe('1 h');
  });
});

describe('parseClock', () => {
  it('reads hours, minutes and seconds, and plain minutes', () => {
    expect(parseClock('4:08:59')).toBe(14_939);
    expect(parseClock(' 12:30 ')).toBe(750);
    expect(parseClock('90')).toBe(5400);
  });
  it('refuses anything else', () => {
    for (const text of ['', 'abc', '1:75', '1:2:3:4', '-5', '1:']) expect(parseClock(text)).toBeNull();
  });
});

describe('movePart', () => {
  const limits = { duration: 3600, min: 60, max: 1800 };
  it('stops a handle at the shortest part', () => {
    expect(movePart({ startSec: 0, endSec: 600 }, 'startSec', 590, limits)).toEqual({ startSec: 540, endSec: 600 });
    expect(movePart({ startSec: 300, endSec: 600 }, 'endSec', 100, limits)).toEqual({ startSec: 300, endSec: 360 });
  });
  it('drags the other end along at the longest part', () => {
    expect(movePart({ startSec: 0, endSec: 1800 }, 'endSec', 2400, limits)).toEqual({ startSec: 600, endSec: 2400 });
    expect(movePart({ startSec: 1000, endSec: 2800 }, 'startSec', 400, limits)).toEqual({ startSec: 400, endSec: 2200 });
  });
  it('stays inside the video, also one that is not a whole number of steps long', () => {
    expect(movePart({ startSec: 0, endSec: 600 }, 'endSec', 3615, { ...limits, max: 3600 })).toEqual({ startSec: 0, endSec: 3600 });
    expect(movePart({ startSec: 0, endSec: 40 }, 'startSec', 30, { duration: 40, min: 60, max: 1800 })).toEqual({ startSec: 0, endSec: 40 });
  });
});

describe('Rounded lengths', () => {
  it('never says 60 minutes', () => {
    expect(length(5 * 3600 - 12)).toBe('5 h');
    expect(length(3600 - 20)).toBe('1 h');
    expect(length(2 * 3600 + 300)).toBe('2 h 5 min');
  });
});
