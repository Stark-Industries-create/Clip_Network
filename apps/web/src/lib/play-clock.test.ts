import { describe, expect, it, vi } from 'vitest';
import { createClock, wordAt } from './play-clock';

describe('play clock', () => {
  it('tells listeners about a new time, and not about the same one', () => {
    const clock = createClock();
    const listener = vi.fn();
    const stop = clock.subscribe(listener);
    clock.set(1.5);
    clock.set(1.5);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(clock.get()).toBe(1.5);
    stop();
    clock.set(2);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('finds the word being spoken, and none in a pause', () => {
    const words = [{ startSec: 0, endSec: 0.4 }, { startSec: 0.5, endSec: 0.9 }, { startSec: 2, endSec: 2.4 }];
    expect([0, 0.45, 0.5, 0.9, 2.1, 3].map((t) => wordAt(words, t))).toEqual([0, -1, 1, -1, 2, -1]);
    expect(wordAt([], 1)).toBe(-1);
  });
});
