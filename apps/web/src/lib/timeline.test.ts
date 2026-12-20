import { describe, expect, it } from 'vitest';
import { clipTimeAfterColdOpen, clipTimeOf, layerClock, nextPlayback, segmentsOf, snapToPause } from './timeline';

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

  it('plays a cold open first, then each kept part once, then starts over with the cold open', () => {
    const parts = [{ startSec: 0, endSec: 4 }, { startSec: 6, endSec: 10 }];
    const coldOpen = { parts: [{ startSec: 7, endSec: 9 }], bodyOffsetSec: 2 };
    const state = { parts, coldOpen, durationSec: 10 };
    // Inside the repeat it keeps playing; at its end it goes to the start of the clip proper.
    expect(nextPlayback(8, { ...state, inColdOpen: true })).toEqual({ seekTo: null, inColdOpen: true });
    expect(nextPlayback(9, { ...state, inColdOpen: true })).toEqual({ seekTo: 0, inColdOpen: false });
    // The same moment later plays once, in its place.
    expect(nextPlayback(8, { ...state, inColdOpen: false })).toEqual({ seekTo: null, inColdOpen: false });
    expect(nextPlayback(5, { ...state, inColdOpen: false })).toEqual({ seekTo: 6, inColdOpen: false });
    expect(nextPlayback(10, { ...state, inColdOpen: false })).toEqual({ seekTo: 7, inColdOpen: true });
    // Without a cuts list the clip plays whole after the repeat.
    expect(nextPlayback(10, { parts: null, coldOpen, durationSec: 10, inColdOpen: false })).toEqual({ seekTo: 7, inColdOpen: true });
    expect(nextPlayback(10, { parts: null, coldOpen: null, durationSec: 10, inColdOpen: false })).toEqual({ seekTo: 0, inColdOpen: false });
  });

  it('times the layers on the finished clock: the repeat first, then the clip after it', () => {
    const parts = [{ startSec: 0, endSec: 4 }, { startSec: 6, endSec: 10 }];
    const coldOpen = { parts: [{ startSec: 7, endSec: 9 }], bodyOffsetSec: 2 };
    expect(layerClock(7.5, parts, 0, coldOpen, true)).toBe(0.5);
    expect(layerClock(7.5, parts, 0, coldOpen, false)).toBe(2 + 5.5);
    expect(layerClock(3, parts, 0, null, false)).toBe(3);
    expect(clipTimeAfterColdOpen(1, parts, 0, coldOpen)).toBeNull();
    expect(clipTimeAfterColdOpen(7, parts, 0, coldOpen)).toBe(7);
  });
});
