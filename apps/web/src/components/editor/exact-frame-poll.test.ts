import { describe, expect, it } from 'vitest';
import { pollDelay } from './exact-frame-poll';

describe('Exact frame polling', () => {
  it('asks quickly at first, then less often, never more often than every 3 seconds once settled', () => {
    expect([0, 1, 2, 3, 4, 5].map(pollDelay)).toEqual([500, 750, 1000, 1500, 2000, 3000]);
    expect(pollDelay(6)).toBe(3000);
    expect(pollDelay(100)).toBe(3000);
    // An idle paused editor asks far fewer times in 10 seconds than the old fixed 600 ms wait did (about 14).
    let waited = 0;
    let asks = 0;
    while (waited < 10_000) { waited += pollDelay(asks); asks += 1; }
    expect(asks).toBeLessThanOrEqual(7);
  });
});
