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
  it('starts with remembered accounts that can take the clip, else all', () => {
    expect(startingAccounts(['a', 'b', 'c'], ['b', 'x'])).toEqual(['b']);
    expect(startingAccounts(['a', 'b'], ['x'])).toEqual(['a', 'b']);
    expect(startingAccounts(['a'], null)).toEqual(['a']);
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
