import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clipWatched, onClipWatched } from './first-clip-offer';

describe('The upgrade question after a watched clip', () => {
  let store: Map<string, string>;
  beforeEach(() => {
    store = new Map();
    vi.stubGlobal('window', { localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); } } });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('asks a Free workspace once, and paid or overdue ones never', () => {
    const show = vi.fn();
    const stop = onClipWatched(show);
    clipWatched(null);
    clipWatched({ id: 'paid', planTier: 'STARTER' });
    clipWatched({ id: 'late', planTier: 'FREE', limitsRestricted: true });
    expect(show).not.toHaveBeenCalled();
    clipWatched({ id: 'a', planTier: 'FREE' });
    clipWatched({ id: 'a', planTier: 'FREE' });
    expect(show).toHaveBeenCalledTimes(1);
    clipWatched({ id: 'b', planTier: 'FREE' });
    expect(show).toHaveBeenCalledTimes(2);
    stop();
  });

  it('keeps the question for later when nothing can show it, and does not ask without storage', () => {
    clipWatched({ id: 'a', planTier: 'FREE' });
    expect(store.size).toBe(0);
    const show = vi.fn();
    const stop = onClipWatched(show);
    vi.stubGlobal('window', { localStorage: { getItem: () => { throw new Error('blocked'); } } });
    clipWatched({ id: 'a', planTier: 'FREE' });
    expect(show).not.toHaveBeenCalled();
    stop();
  });
});
