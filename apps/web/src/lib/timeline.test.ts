import { describe, expect, it } from 'vitest';
import { clipTimeOf, segmentsOf, snapToPause } from './timeline';

describe('Timeline', () => {
  it('divides the clip into segments at splits and cut edges, marking cut ones', () => {
    expect(segmentsOf(10, [{ startSec: 4, endSec: 6 }], [2, 8])).toEqual([
      { startSec: 0, endSec: 2, cut: false }, { startSec: 2, endSec: 4, cut: false },
      { startSec: 4, endSec: 6, cut: true }, { startSec: 6, endSec: 8, cut: false }, { startSec: 8, endSec: 10, cut: false },
    ]);
    // Splits at the very ends are ignored.
    expect(segmentsOf(10, [], [0.01, 9.99])).toEqual([{ startSec: 0, endSec: 10, cut: false }]);
  });

  it('snaps into the nearest pause between words, only when one is close', () => {
    const words = [{ startSec: 0, endSec: 1 }, { startSec: 1.4, endSec: 2 }, { startSec: 3, endSec: 3.5 }];
    expect(snapToPause(1.1, words)).toBe(1.2);
    expect(snapToPause(2.6, words)).toBe(2.5);
    expect(snapToPause(0.5, words)).toBe(0.5);
  });

  it('turns export time back into clip time across removed parts', () => {
    const parts = [{ startSec: 0, endSec: 4 }, { startSec: 6, endSec: 10 }];
    expect(clipTimeOf(3, parts, 0)).toBe(3);
    expect(clipTimeOf(5, parts, 0)).toBe(7);
    // With a 0.5 s blend the second part starts at 3.5 on the export's timeline.
    expect(clipTimeOf(4, parts, 0.5)).toBe(6.5);
    expect(clipTimeOf(5, null, 0)).toBe(5);
  });
});
