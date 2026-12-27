import { describe, expect, it } from 'vitest';
import { futureDefault, rememberAccounts, rememberedAccounts, rememberFuture, startingAccounts } from './post-memory';

function memory() {
  const data = new Map<string, string>();
  return { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => { data.set(k, v); } };
}

describe('post memory', () => {
  it('remembers the accounts per creator', () => {
    const s = memory();
    expect(rememberedAccounts('c1', s)).toBeNull();
    rememberAccounts('c1', ['a', 'b', 'a'], s);
    expect(rememberedAccounts('c1', s)).toEqual(['a', 'b']);
    expect(rememberedAccounts('c2', s)).toBeNull();
  });
  it('starts with remembered accounts that can take the clip, else one per platform', () => {
    const yt = (id: string) => ({ id, platform: 'YOUTUBE_SHORTS' });
    const all = [yt('a'), yt('b'), yt('c'), { id: 't', platform: 'TIKTOK' }];
    expect(startingAccounts(all, ['b', 'x'])).toEqual(['b']);
    expect(startingAccounts(all, ['a', 'b'])).toEqual(['a', 'b']);
    expect(startingAccounts(all, ['x'])).toEqual(['a', 't']);
    expect(startingAccounts(all, null)).toEqual(['a', 't']);
    // Out on another YouTube channel already: no second one is picked for the person.
    expect(startingAccounts(all, null, [{ socialAccountId: 'z', platform: 'YOUTUBE_SHORTS', handle: '@z', live: true }])).toEqual(['t']);
  });
  it('keeps "future clips too" on until turned off', () => {
    const s = memory();
    expect(futureDefault(s)).toBe(true);
    rememberFuture(false, s);
    expect(futureDefault(s)).toBe(false);
    rememberFuture(true, s);
    expect(futureDefault(s)).toBe(true);
  });
  it('ignores bad stored values', () => {
    const s = memory();
    s.setItem('clipnetwork.postTo.c1', '{oops');
    expect(rememberedAccounts('c1', s)).toBeNull();
  });
});
