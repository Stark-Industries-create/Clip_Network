import { describe, expect, it } from 'vitest';
import { bulkTotals } from './bulk-totals.js';

describe('bulkTotals', () => {
  it('adds up the posts of every approved clip', () => {
    expect(bulkTotals([
      { ok: true, publishedPosts: [1, 2], tiktokInboxPosts: [3], heldPosts: [] },
      { ok: true, publishedPosts: [4], tiktokInboxPosts: [], heldPosts: [5, 6] },
    ])).toEqual({ published: 3, tiktokInbox: 1, held: 2 });
  });

  it('counts nothing for a clip that was refused', () => {
    expect(bulkTotals([
      { ok: false },
      { ok: true, publishedPosts: [1], tiktokInboxPosts: [] },
    ])).toEqual({ published: 1, tiktokInbox: 0, held: 0 });
  });

  it('counts a missing heldPosts array as none held', () => {
    expect(bulkTotals([{ ok: true, publishedPosts: [], tiktokInboxPosts: [] }])).toEqual({ published: 0, tiktokInbox: 0, held: 0 });
    expect(bulkTotals([])).toEqual({ published: 0, tiktokInbox: 0, held: 0 });
  });
});
