import { useCallback, useSyncExternalStore } from 'react';

/**
 * The playhead's time, kept outside React state. It changes on every screen refresh while a clip plays, so only
 * the parts that draw it listen, and each listens to just what it needs (the current word, a tenth of a second).
 */
export interface PlayClock {
  get(): number;
  set(t: number): void;
  subscribe(listener: () => void): () => void;
}

export function createClock(start = 0): PlayClock {
  let now = start;
  const listeners = new Set<() => void>();
  return {
    get: () => now,
    set(t) {
      if (t === now) return;
      now = t;
      for (const listener of [...listeners]) listener();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}

/** What `select` makes of the time; the component draws again only when that value changes (so return a plain value). */
export function useClock<T extends string | number | boolean | null>(clock: PlayClock, select: (t: number) => T): T {
  const read = () => select(clock.get());
  return useSyncExternalStore(useCallback((listener: () => void) => clock.subscribe(listener), [clock]), read, read);
}

/** The word being spoken at `t`, or -1. Words are in time order, so this searches by halves. */
export function wordAt(words: readonly { startSec: number; endSec: number }[], t: number): number {
  let low = 0;
  let high = words.length - 1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    const word = words[middle]!;
    if (t < word.startSec) high = middle - 1;
    else if (t >= word.endSec) low = middle + 1;
    else return middle;
  }
  return -1;
}
