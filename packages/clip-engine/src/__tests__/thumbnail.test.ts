import { describe, expect, it } from 'vitest';
import type { StoryBeat } from '@clip-network/shared';
import { THUMBNAIL_WINDOW_SEC, thumbnailSeekSec } from '../index.js';

const beat = (kind: StoryBeat['kind'], startSec: number, endSec: number): StoryBeat => ({ kind, startSec, endSec, text: 'line' });

describe('thumbnailSeekSec', () => {
  it('opens the frame window on the peak line', () => {
    expect(thumbnailSeekSec([beat('HOOK', 0, 3), beat('PEAK', 20, 25), beat('PAYOFF', 26, 30)], 30)).toBe(20.5);
  });

  it('falls back to the payoff, then to 40% in', () => {
    expect(thumbnailSeekSec([beat('HOOK', 0, 3), beat('PAYOFF', 10, 20)], 40)).toBe(12);
    expect(thumbnailSeekSec([], 30)).toBe(11);
    expect(thumbnailSeekSec(null, 30)).toBe(11);
  });

  it('keeps away from the first and last tenth', () => {
    expect(thumbnailSeekSec([beat('PEAK', 0, 1)], 40)).toBe(4);
    expect(thumbnailSeekSec([beat('PEAK', 38, 40)], 40)).toBe(34);
  });

  it('gives 0 for clips too short to choose in', () => {
    expect(thumbnailSeekSec([beat('PEAK', 0, 1)], 1.5)).toBe(0);
    expect(thumbnailSeekSec([], Number.NaN)).toBe(0);
  });

  it('always leaves a whole frame window inside the clip', () => {
    // A small seeded generator: many shapes of clip and beat, the same every run.
    let seed = 7;
    const random = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
    const kinds = ['HOOK', 'SETUP', 'PEAK', 'PAYOFF'] as const;
    for (let run = 0; run < 2000; run++) {
      const durationSec = random() * 180;
      const beats = Array.from({ length: Math.floor(random() * 5) }, () => {
        const startSec = random() * 200;
        return beat(kinds[Math.floor(random() * 4)]!, startSec, startSec + random() * 31 - 1);
      });
      const seek = thumbnailSeekSec(beats, durationSec);
      expect(seek).toBeGreaterThanOrEqual(0);
      if (durationSec > THUMBNAIL_WINDOW_SEC) expect(seek + THUMBNAIL_WINDOW_SEC).toBeLessThanOrEqual(durationSec + 0.01);
    }
  });
});
